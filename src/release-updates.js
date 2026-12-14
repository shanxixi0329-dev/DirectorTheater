'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { writeFileAtomically } = require('./atomic-fs');

const releases = 'https://github.com/shanxixi0329-dev/DirectorTheater/releases';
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
  return target.protocol === 'https:' && !target.port &&
    ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname);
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
        signal: AbortSignal.any([signal, connection.signal]), credentials: 'omit', cache: 'no-store'
      });
    } catch (error) {
      if (attempt || signal.aborted) throw error;
    } finally { clearTimeout(timer); }
  }
}

async function* readAsset(fetch, url, signal, limit, progress) {
  const response = await connect(fetch, url, signal);
  const size = Number(response.headers.get('content-length'));
  if (response.status !== 200 || !githubUrl(response.url || url) || size > limit) {
    await response.body?.cancel();
    throw Error('Unexpected GitHub response');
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
    set({ phase: 'checking', latest: '', error: '' });
    try {
      const chunks = [];
      for await (const chunk of readAsset(fetch, manifestUrl, AbortSignal.timeout(20000), 65536)) chunks.push(chunk);
      release = parseRelease(Buffer.concat(chunks).toString('utf8'));
      const available = newer(release.version, current);
      set({ phase: available ? 'available' : 'current', latest: release.version, checked: Date.now() });
      if (background && state.automatic && available && notified !== release.version) {
        notified = release.version;
        notify();
      }
    } catch {
      set({ phase: 'error', error: '无法读取 GitHub 版本信息，请稍后重试或手动更新。' });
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
