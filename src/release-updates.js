'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { writeFileAtomically } = require('./atomic-fs');

const repository = 'shanxixi0329-dev/DirectorTheater';
const releases = `https://github.com/${repository}/releases`;
const apiUrl = `https://api.github.com/repos/${repository}/releases/latest`;
const manifestUrl = releases + '/latest/download/SHA256SUMS.txt';
const maxBytes = 512 * 1024 * 1024;
const stable = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;

function parseRelease(text) {
  const entries = text.split(/\r?\n/).map(line => line.trim().match(
    /^([a-f\d]{64})[ \t]+\*?(DirectorTheater-Setup-([\d.]+)-win-x64\.exe)$/i
  )).filter(Boolean);
  if (entries.length !== 1 || !stable.test(entries[0][3])) throw Error('Invalid release manifest');
  const [, hash, name, version] = entries[0];
  return { hash: hash.toLowerCase(), name, version };
}

function parseApiRelease(text) {
  const data = JSON.parse(text);
  const tag = data?.tag_name;
  if (data?.draft !== false || data.prerelease !== false || typeof tag !== 'string' ||
      !tag.startsWith('v') || !stable.test(tag.slice(1)) || !Array.isArray(data.assets)) {
    throw Error('Invalid release metadata');
  }
  const version = tag.slice(1);
  const name = `DirectorTheater-Setup-${version}-win-x64.exe`;
  const matches = data.assets.filter(asset => asset?.name === name);
  const asset = matches[0];
  if (matches.length !== 1 || asset.state !== 'uploaded' ||
      asset.browser_download_url !== `${releases}/download/${tag}/${name}` ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxBytes ||
      !/^sha256:[a-f\d]{64}$/i.test(asset.digest)) throw Error('Invalid release metadata');
  return { version, name, hash: asset.digest.slice(7).toLowerCase() };
}

function newer(version, current) {
  if (!stable.test(version) || !stable.test(current)) return false;
  const local = current.split('.').map(Number);
  for (const [i, n] of version.split('.').map(Number).entries()) {
    if (n !== local[i]) return n > local[i];
  }
  return false;
}

function githubUrl(value) {
  const target = new URL(value);
  return target.href === apiUrl || (target.protocol === 'https:' && !target.port && !target.username && !target.password &&
    ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname));
}

// Electron may leave Response.url empty. Enforce the host list on every
// request, including redirects, inside a dedicated in-memory session.
function githubFetch(session) {
  const client = session.fromPartition('director-release-updates', { cache: false });
  client.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !githubUrl(details.url) }));
  return (url, options) => client.fetch(url, options);
}

async function connect(fetch, url, signal) {
  // Retry only the connection. Never append a second response to a partial file.
  for (let attempt = 0; ; attempt++) {
    const connection = new AbortController();
    const timer = setTimeout(() => connection.abort(), 30000);
    try {
      return await fetch(url, {
        ...(url === apiUrl ? { redirect: 'error', headers: { Accept: 'application/vnd.github+json' } } : {}),
        signal: AbortSignal.any([signal, connection.signal]), credentials: 'omit', cache: 'no-store'
      });
    } catch (error) {
      if (url === apiUrl || attempt || signal.aborted) throw error;
    } finally { clearTimeout(timer); }
  }
}

async function* readAsset(fetch, url, signal, limit, progress) {
  const response = await connect(fetch, url, signal);
  const size = Number(response.headers.get('content-length'));
  const finalUrl = response.url || url;
  const trusted = url === apiUrl ? finalUrl === apiUrl : finalUrl !== apiUrl && githubUrl(finalUrl);
  if (response.status !== 200 || !trusted || size > limit) {
    await response.body?.cancel();
    const limited = response.status === 429 || (response.status === 403 &&
      (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')));
    throw Object.assign(Error('Unexpected GitHub response'), { status: response.status, limited });
  }
  let received = 0;
  for await (const chunk of response.body) {
    received += chunk.length;
    if (received > limit) throw Error('Oversize asset');
    progress?.(received, size);
    yield chunk;
  }
  if (!received || (progress && size && size !== received)) throw Error('Incomplete asset');
}

async function readRelease(fetch, url, signal) {
  const chunks = [];
  const limit = url === apiUrl ? 256 * 1024 : 65536;
  for await (const chunk of readAsset(fetch, url, signal, limit)) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  return url === apiUrl ? parseApiRelease(text) : parseRelease(text);
}

function checkFailure(error, signal) {
  if (signal.aborted || error.name === 'TimeoutError' || /TIMED_OUT/i.test(error.message)) return '请求超时';
  if (error.limited) return '请求次数受限';
  if (error.status === 404) return '未找到发布文件';
  if (error.status >= 400) return `返回 HTTP ${error.status}`;
  if (error instanceof SyntaxError || /Invalid release|Oversize asset|Incomplete asset|Unexpected GitHub response/.test(error.message)) {
    return '返回的版本信息无效';
  }
  if (/ERR_NAME_NOT_RESOLVED/.test(error.message)) return '域名解析失败';
  if (/ERR_CERT_|ERR_SSL_/.test(error.message)) return '安全连接失败';
  return '连接失败';
}

async function verify(file, expected) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === expected;
}

function createReleaseUpdates({ current, directory, canInstall, fetch, publish, notify, shell }) {
  const preferences = path.join(directory, 'update-preferences.json');
  const cache = path.join(directory, 'updates');
  let automatic = true;
  try { automatic = JSON.parse(fs.readFileSync(preferences, 'utf8')).automatic !== false; }
  catch (error) { if (error.code !== 'ENOENT') automatic = false; }
  let state = { current, automatic, canInstall, phase: 'idle' };
  let release, controller, readyFile, notified;
  const set = patch => { state = { ...state, ...patch }; publish(state); };
  const busy = () => ['checking', 'downloading', 'verifying', 'scheduled'].includes(state.phase);

  async function check(background = false) {
    if (busy() || state.phase === 'ready' || (background && !state.automatic)) return;
    set({ phase: 'checking', checkSource: 'api', latest: '', error: '' });
    const primary = AbortSignal.timeout(7000);
    try {
      release = await readRelease(fetch, apiUrl, primary);
    } catch (apiError) {
      const reason = checkFailure(apiError, primary);
      set({ checkSource: 'manifest' });
      const fallback = AbortSignal.timeout(20000);
      try {
        release = await readRelease(fetch, manifestUrl, fallback);
      } catch (manifestError) {
        const detail = checkFailure(manifestError, fallback);
        set({ phase: 'error', error: `GitHub API ${reason}，备用版本清单${detail}。请稍后重试，或点击「手动更新」。` });
        return;
      }
    }
    const available = newer(release.version, current);
    set({ phase: available ? 'available' : 'current', latest: release.version, checked: Date.now() });
    if (background && state.automatic && available && notified !== release.version) {
      notified = release.version;
      notify();
    }
  }

  async function download() {
    if (state.phase !== 'available' || !release) return;
    controller = new AbortController();
    const stalled = new AbortController();
    const signal = AbortSignal.any([controller.signal, stalled.signal]);
    const idleTimer = setTimeout(() => stalled.abort(), 120000);
    const destination = path.join(cache, release.name);
    const partial = destination + '.part';
    set({ phase: 'downloading', received: 0, size: 0, error: '' });
    try {
      await fsp.mkdir(cache, { recursive: true });
      await fsp.rm(partial, { force: true });
      const url = releases + '/download/v' + release.version + '/' + release.name;
      let last = 0;
      const stream = readAsset(fetch, url, signal, maxBytes, (received, size) => {
        idleTimer.refresh();
        if (Date.now() - last < 250 && received !== size) return;
        last = Date.now();
        set({ received, size });
      });
      await pipeline(stream, fs.createWriteStream(partial, { flags: 'wx' }), { signal });
      set({ phase: 'verifying' });
      if (!await verify(partial, release.hash)) throw Error('checksum');
      await fsp.rename(partial, destination);
      readyFile = destination;
      set({ phase: 'ready' });
    } catch (error) {
      await fsp.rm(partial, { force: true }).catch(() => {});
      set({ phase: 'available', error: controller.signal.aborted ? '已取消下载。' :
        error.message === 'checksum' ? '安装包校验失败，已停止更新。' : '下载未完成，请检查网络和磁盘空间后重试。' });
    } finally {
      clearTimeout(idleTimer);
      controller = null;
    }
  }

  async function command(action) {
    switch (action) {
      case 'check': await check(); break;
      case 'download': await download(); break;
      case 'cancel': if (state.phase === 'downloading') controller.abort(); break;
      case 'manual': await shell.openExternal(releases + '/latest'); break;
      case 'reveal': if (readyFile) shell.showItemInFolder(readyFile); break;
      case 'enable': case 'disable': {
        const automatic = action === 'enable';
        await writeFileAtomically(preferences, JSON.stringify({ automatic }));
        set({ automatic });
        break;
      }
      case 'schedule': if (canInstall && state.phase === 'ready') set({ phase: 'scheduled' }); break;
      case 'unschedule': if (state.phase === 'scheduled') set({ phase: 'ready' }); break;
      case 'status': break;
      default: throw Error('未知的更新操作');
    }
    return state;
  }

  async function installOnExit() {
    if (state.phase !== 'scheduled' || !canInstall || !readyFile) return;
    if (!await verify(readyFile, release.hash)) throw Error('安装包已变更，请重新下载。');
    const error = await shell.openPath(readyFile);
    if (error) throw Error('无法打开安装包，请从 GitHub 手动更新。');
  }

  return { command, check, installOnExit, scheduled: () => state.phase === 'scheduled',
    stop: () => controller?.abort() };
}

module.exports = { createReleaseUpdates, githubFetch, parseRelease, newer };
