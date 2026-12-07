'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { spawn, execFile } = require('node:child_process');
const { randomUUID, randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const { decisionCard } = require('./project-screening-summary');
const { formatReportPreview } = require('./project-screening-report');

// Use Node http/https directly so local Magpie (127.0.0.1:3425) is never broken by Windows system proxies.
function nodeFetchJson(urlString, { headers = {}, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(urlString); } catch { return reject(new Error('Invalid URL')); }
    const transport = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const done = (err, val) => { if (settled) return; settled = true; clearTimeout(timer); if (err) reject(err); else resolve(val); };
    const req = transport.get({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      headers
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        return done(new Error('Redirect rejected'));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { if (body.length < 4 * 1024 * 1024) body += chunk; });
      res.on('end', () => done(null, {
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        async json() { return JSON.parse(body); }
      }));
      res.on('error', err => done(err));
    });
    req.on('error', err => done(err));
    const timer = setTimeout(() => { req.destroy(); done(new Error('Timeout')); }, timeoutMs);
  });
}

const reportScheme = 'director-screening';
const manuscriptExtensions = new Set(['.txt', '.docx', '.md', '.markdown']);
const runIdPattern = /^\d{8}-\d{6}-[a-f0-9]{12}$/;
const states = new Set(['completed', 'failed', 'cancelled']);
const folderName = '08 项目初审';
const reportNames = { report: 'report.html', adaptation: 'adapt_index.html' };

function isReportName(file) {
  return path.basename(file) === file && (Object.values(reportNames).includes(file) || /^adapt_.+\.html$/i.test(file));
}

async function stat(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function filesIn(directory) {
  const info = await stat(directory);
  if (!info) return [];
  if (!info.isDirectory()) throw new Error('初审存放位置需要是普通文件夹。');
  return fs.readdir(directory, { withFileTypes: true });
}

async function json(file, limit = 8 * 1024 * 1024) {
  const info = await stat(file);
  if (!info?.isFile() || info.size > limit) return null;
  try { return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')); }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
}

function endpointOf(value) {
  let url;
  try {
    const supplied = String(value || '').trim();
    url = new URL(supplied.includes('://') ? supplied : 'https://' + supplied);
  } catch { throw new Error('请输入有效的模型接口地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('模型接口地址请填写 HTTP(S) 基址。');
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '') || '/v1';
  return url.href.replace(/\/$/, '');
}

function cleanOptions(input = {}) {
  return { baseUrl: endpointOf(input.baseUrl), model: String(input.model || '').trim().slice(0, 240), adapt: input.adapt !== false };
}

function requestKey(options, key) {
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(options.baseUrl).hostname);
  const plain = String(key || '').trim();
  if (!plain && !local) throw new Error('请填写这个模型接口的 API Key。');
  return plain || 'director-theater-local';
}

function rulesOf(value) {
  return Array.isArray(value) ? value.slice(0, 80).map(item => ({
    name: String(item?.name || '').trim().slice(0, 80),
    note: String(item?.note || '').trim().slice(0, 2500)
  })).filter(item => item.name) : [];
}

function createProjectScreening({ runtimeDirectory, userData, readDocument, writeAtomic, openPath,
  encodeSecret = null, decodeSecret = null,
  onChanged = () => {}, spawnWorker = spawn, fetchModels = (url, opts) => nodeFetchJson(url, opts) }) {
  const engineName = 'screening-engine.exe';
  const localRoot = () => path.join(userData(), 'project-screening');
  const localRuns = () => path.join(localRoot(), '批次');
  const componentFile = () => path.join(localRoot(), 'component.json');
  const picked = new Map();
  const archives = new Map();
  const previews = new Map();
  let active = null;

  async function component() {
    const saved = await json(componentFile());
    if (typeof saved?.directory === 'string' && path.isAbsolute(saved.directory)) {
      if ((await stat(path.join(saved.directory, engineName)).catch(() => null))?.isFile()) {
        return { installed: true, source: 'linked', directory: saved.directory };
      }
    }
    if ((await stat(path.join(runtimeDirectory, engineName)).catch(() => null))?.isFile()) {
      return { installed: true, source: 'bundled', directory: runtimeDirectory, missingDirectory: saved?.directory || '' };
    }
    return { installed: false, source: 'missing', directory: '', missingDirectory: saved?.directory || '' };
  }

  async function linkComponent(directory) {
    if (active) throw new Error('请等本轮初审结束后再更换组件。');
    if (!directory) {
      await fs.rm(componentFile(), { force: true });
    } else {
      const resolved = await fs.realpath(directory);
      const executable = path.join(resolved, engineName);
      if (!(await stat(executable))?.isFile()) throw new Error('请选择直接包含 screening-engine.exe 的初审组件文件夹。');
      const file = await fs.open(executable, 'r');
      try {
        const header = Buffer.alloc(64);
        const { bytesRead } = await file.read(header);
        const signature = Buffer.alloc(4);
        if (bytesRead !== header.length || header.toString('ascii', 0, 2) !== 'MZ'
            || (await file.read(signature, 0, 4, header.readUInt32LE(60))).bytesRead !== 4
            || signature.readUInt32LE() !== 0x4550) throw new Error('该文件无法识别为 Windows 初审组件。');
      } finally { await file.close(); }
      if (active) throw new Error('请等本轮初审结束后再更换组件。');
      await writeAtomic(componentFile(), JSON.stringify({ directory: resolved }, null, 2), 'utf8');
    }
    onChanged();
    return component();
  }

  async function projectRuns(projectPath, create = false) {
    const root = await fs.realpath(projectPath);
    const screening = path.join(root, folderName);
    const runs = path.join(screening, '批次');
    for (const dir of [screening, runs]) {
      if (create) await fs.mkdir(dir, { recursive: true });
      const info = await stat(dir);
      if (info && !info.isDirectory()) throw new Error('项目初审的存放位置需要是普通文件夹。');
    }
    return runs;
  }

  async function select(kind, file) {
    if (!['file', 'directory', 'sheet'].includes(kind)) throw new Error('无法识别文件类型。');
    const resolved = await fs.realpath(file);
    const info = await stat(resolved);
    const ext = path.extname(resolved).toLowerCase();
    let sources;
    if (kind === 'directory' && info?.isDirectory()) {
      sources = (await filesIn(resolved)).filter(item => item.isFile() && manuscriptExtensions.has(path.extname(item.name).toLowerCase()))
        .map(item => path.join(resolved, item.name)).sort((left, right) => left.localeCompare(right, 'zh-CN', { numeric: true }));
      if (!sources.length) throw new Error('这个文件夹没有 TXT、Markdown 或 Word 来稿。');
    } else if (info?.isFile() && (kind === 'sheet' ? ext === '.xlsx' : kind === 'file' && manuscriptExtensions.has(ext))) {
      sources = [resolved];
    } else throw new Error(kind === 'sheet' ? '请选择 .xlsx 数据表。' : '请选择 TXT、Markdown 或 Word 来稿。');
    const id = randomUUID();
    picked.set(id, { kind, name: path.basename(resolved), sources });
    while (picked.size > 60) picked.delete(picked.keys().next().value);
    return { id, name: path.basename(resolved), count: sources.length };
  }

  async function options(directory) {
    const saved = await json(path.join(localRoot(), 'options.json'));
    if (saved?.baseUrl && typeof saved.model === 'string') {
      try {
        const cleaned = cleanOptions(saved);
        const savedKey = saved.apiKeyEnc && typeof decodeSecret === 'function' ? decodeSecret(saved.apiKeyEnc) : '';
        return { ...cleaned, hasSavedApiKey: Boolean(savedKey) };
      } catch { /* Read the bundled defaults below. */ }
    }
    const legacy = directory ? await json(path.join(directory, 'app_settings.json')) : null;
    const preset = String(legacy?.endpoint || '');
    const baseUrl = preset.includes('赞奇') ? 'https://www.zqknow.cn/v1'
      : preset.includes('豆包') || preset.includes('火山') ? 'https://ark.cn-beijing.volces.com/api/v3'
      : preset.includes('通义') || preset.includes('百炼') ? 'https://dashscope.aliyuncs.com/compatible-mode/v1'
      : preset.includes('://') ? endpointOf(preset) : 'http://127.0.0.1:3425/v1';
    return { baseUrl, model: String(legacy?.model || 'auto/gpt-6.2-sol'), adapt: true, hasSavedApiKey: false };
  }

  async function resolveApiKey(optionsForRun, suppliedKey) {
    const direct = String(suppliedKey || '').trim();
    if (direct) return direct;
    const saved = await json(path.join(localRoot(), 'options.json'));
    if (saved?.apiKeyEnc && typeof decodeSecret === 'function') {
      const decoded = String(decodeSecret(saved.apiKeyEnc) || '').trim();
      if (decoded) return decoded;
    }
    return requestKey(optionsForRun, '');
  }

  async function getRules(directory) {
    const local = await json(path.join(localRoot(), 'redlines.json'));
    if (local) return rulesOf(local);
    const engineFolder = directory || (await component()).directory;
    return rulesOf(engineFolder ? await json(path.join(engineFolder, 'redlines.json')) : []);
  }

  async function saveRules(value) {
    const rules = rulesOf(value);
    await writeAtomic(path.join(localRoot(), 'redlines.json'), JSON.stringify(rules, null, 2), 'utf8');
    onChanged();
    return rules;
  }

  async function models(input) {
    const config = cleanOptions(input);
    const key = await resolveApiKey(config, input.apiKey);
    const response = await fetchModels(config.baseUrl + '/models', {
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000), redirect: 'error'
    }).catch(() => { throw new Error('无法连接模型接口。请检查地址，或直接填写模型名。'); });
    if (!response.ok) throw new Error('读取模型列表失败（HTTP ' + response.status + '）。请核对接口与 Key，或直接填写模型名。');
    const responseData = await response.json().catch(() => { throw new Error('接口未返回可读取的模型列表，可直接填写模型名。'); });
    return [...new Set((Array.isArray(responseData?.data) ? responseData.data : []).map(item => item?.id)
      .filter(id => typeof id === 'string').map(id => id.trim()).filter(id => id && id.length <= 240))];
  }

  async function findRun(id, projectPath) {
    if (!runIdPattern.test(String(id || ''))) throw new Error('找不到该初审记录。');
    const base = projectPath ? await projectRuns(projectPath) : localRuns();
    if (!(await stat(base))?.isDirectory()) throw new Error('这里还没有初审记录。');
    const directory = path.join(base, id);
    if (!(await stat(directory))?.isDirectory()) throw new Error('找不到该初审记录。');
    const record = await json(path.join(directory, 'run.json'));
    if (!record || ![1, 2].includes(record.version) || record.id !== id || !Number.isFinite(Date.parse(record.createdAt))) {
      throw new Error('该初审记录无法读取。');
    }
    return { directory, record };
  }

  async function describe({ record, directory }) {
    const output = path.join(directory, '报告');
    const hasOutput = (await stat(output))?.isDirectory();
    const [hasReport, hasAdaptation] = hasOutput
      ? await Promise.all(Object.values(reportNames).map(async name => Boolean((await stat(path.join(output, name)))?.isFile())))
      : [false, false];
    const worker = await json(path.join(directory, 'worker-result.json'));
    let stage = active?.directory === directory ? (active.cancelled ? 'stopping' : 'running')
      : states.has(worker?.status) ? worker.status : record.version !== 1 ? 'interrupted' : hasReport ? 'completed' : 'unreported';
    if (stage === 'completed' && !hasReport) stage = 'unreported';
    return { id: record.id, name: String(record.name || ''), count: Array.isArray(record.inputNames) ? record.inputNames.length : 1,
      createdAt: record.createdAt, stage, hasReport, hasAdaptation, model: record.options?.model || '',
      linkedProjects: Array.isArray(record.linkedProjects) ? record.linkedProjects : [],
      error: typeof worker?.error === 'string' ? worker.error : '' };
  }

  async function load(projectPath) {
    const directory = projectPath ? await projectRuns(projectPath) : localRuns();
    const ids = (await filesIn(directory)).filter(entry => entry.isDirectory() && runIdPattern.test(entry.name))
      .map(entry => entry.name).sort().reverse();
    const runs = await Promise.all(ids.map(async id => {
      try { return await describe(await findRun(id, projectPath)); }
      catch { return null; }
    }));
    const engine = await component();
    return { installed: engine.installed, component: engine, runs: runs.filter(Boolean),
      activeId: active?.ready ? active.id : '', options: await options(engine.directory) };
  }

  async function progressTail(directory) {
    const file = path.join(directory, 'progress.log');
    const info = await stat(file);
    if (!info?.isFile() || !info.size) return '';
    const offset = Math.max(0, info.size - 24 * 1024);
    const descriptor = await fs.open(file, 'r');
    try {
      const buffer = Buffer.alloc(info.size - offset);
      const result = await descriptor.read(buffer, 0, buffer.length, offset);
      const tail = buffer.toString('utf8', 0, result.bytesRead);
      return offset > 0 ? tail.slice(tail.indexOf('\n') + 1) : tail;
    } finally { await descriptor.close(); }
  }

  async function details(id, projectPath) {
    const run = await findRun(id, projectPath);
    const status = await describe(run);
    const reportDirectory = path.join(run.directory, '报告');
    const files = (await filesIn(reportDirectory)).filter(file => file.isFile()).map(file => file.name);
    const plans = files.filter(name => /^adapt_.+\.html$/iu.test(name) && name !== reportNames.adaptation);
    const summary = files.includes('summary.json') ? await json(path.join(reportDirectory, 'summary.json')) : null;
    const rows = Array.isArray(summary) ? summary.filter(row => row && typeof row === 'object') : [];
    const names = new Set(files);
    const results = [];
    for (const row of rows) {
      const filename = row.stem + '.json';
      const raw = typeof row.stem === 'string' && filename !== 'summary.json' && names.has(filename)
        ? await json(path.join(reportDirectory, filename)) : null;
      results.push(decisionCard(row, raw));
    }
    return { ...status, hasAdaptation: status.hasAdaptation || plans.length > 0, adaptationIndex: status.hasAdaptation,
      log: await progressTail(run.directory), results, plans };
  }

  function nameInputs(files) {
    const stems = new Set();
    return files.map(file => {
      const parsed = path.parse(file);
      const markdown = ['.md', '.markdown'].includes(parsed.ext.toLowerCase());
      const extension = markdown ? '.txt' : parsed.ext.toLowerCase();
      let stem = parsed.name;
      for (let suffix = 2; stems.has(stem.toLowerCase()); suffix += 1) stem = parsed.name + ' (' + suffix + ')';
      stems.add(stem.toLowerCase());
      return { file, name: stem + extension, markdown };
    });
  }

  async function snapshotInputs(inputs, job) {
    for (const { file, name, markdown } of inputs) {
      if (job.cancelled) return;
      const info = await stat(file);
      if (!info?.isFile() || !info.size) throw new Error('来稿已移动或为空，请重新选择。');
      const destination = path.join(job.directory, '输入', name);
      if (markdown) await fs.writeFile(destination, await readDocument(file), { encoding: 'utf8', flag: 'wx' });
      else await fs.copyFile(file, destination, constants.COPYFILE_EXCL);
    }
  }

  async function runWorker(job, manifest, apiKey) {
    const logPath = path.join(job.directory, 'progress.log');
    job.child = spawnWorker(path.join(job.engineFolder, engineName), ['--director-theater-worker', manifest], {
      cwd: job.engineFolder, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, DIRECTOR_SCREENING_API_KEY: apiKey, DIRECTOR_SCREENING_PARENT_PID: String(process.pid) }
    });
    if (job.child.stderr) {
      job.child.stderr.on('data', chunk => {
        const text = String(chunk || '').replaceAll(apiKey, '[API Key]');
        if (text.trim()) void fs.appendFile(logPath, text, 'utf8').catch(() => {});
      });
    }
    return new Promise((resolve, reject) => {
      job.child.once('error', reject);
      job.child.once('close', resolve);
    });
  }

  async function prepareAndRun(job, manifest, inputs, sheet, optionsForRun, apiKey) {
    const result = path.join(job.directory, 'worker-result.json');
    const recordResult = (status, error) => writeAtomic(result, JSON.stringify({ status, error }), 'utf8');
    try {
      await snapshotInputs(inputs, job);
      if (sheet && !job.cancelled) {
        await fs.copyFile(sheet.sources[0], path.join(job.directory, '红果数据.xlsx'), constants.COPYFILE_EXCL);
      }
      if (!job.cancelled) {
        const rules = await getRules(job.engineFolder);
        await writeAtomic(path.join(job.directory, 'redlines.json'), JSON.stringify(rules, null, 2), 'utf8');
        const persistedOptions = { ...optionsForRun };
        if (apiKey && apiKey !== 'director-theater-local' && typeof encodeSecret === 'function') {
          persistedOptions.apiKeyEnc = encodeSecret(apiKey);
        }
        await writeAtomic(path.join(localRoot(), 'options.json'), JSON.stringify(persistedOptions, null, 2), 'utf8');
      }
      if (job.cancelled) {
        await recordResult('cancelled');
        return;
      }
      const code = await runWorker(job, manifest, apiKey);
      if (!states.has((await json(result))?.status)) {
        if (job.cancelled || code === 2) await recordResult('cancelled');
        else await recordResult('failed', '初审引擎异常退出（' + code + '）。');
      }
    } catch (error) {
      await (job.cancelled ? recordResult('cancelled')
        : recordResult('failed', String(error?.message || error).replaceAll(apiKey, '[API Key]').slice(0, 1500)))
        .catch(() => {});
    } finally {
      if (active === job) active = null;
      onChanged();
    }
  }

  async function start(input = {}) {
    if (active) throw new Error('已有初审在运行。');
    const source = picked.get(input.sourceId);
    const sheet = input.sheetId ? picked.get(input.sheetId) : null;
    if (!source || source.kind === 'sheet') throw new Error('请先选择待审来稿。');
    if (input.sheetId && sheet?.kind !== 'sheet') throw new Error('请重新选择红果数据表。');
    const optionsForRun = cleanOptions(input);
    const apiKey = await resolveApiKey(optionsForRun, input.apiKey);
    if (!optionsForRun.model) throw new Error('请先填写模型名。');
    const engine = await component();
    if (!engine.installed) throw new Error('请先关联 Windows 初审组件。');
    if (active) throw new Error('已有初审在运行。');
    const now = new Date();
    const id = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-') + '-' + randomBytes(6).toString('hex');
    const directory = path.join(localRuns(), id);
    const manifest = path.join(directory, 'run.json');
    const inputs = nameInputs(source.sources);
    const inputNames = inputs.map(item => item.name);
    const job = { id, directory, engineFolder: engine.directory, cancelled: false, ready: false };
    active = job;
    try {
      await fs.mkdir(path.join(directory, '输入'), { recursive: true });
      await fs.mkdir(path.join(directory, '报告'));
      const record = { version: 2, id, name: inputNames.length === 1 ? inputNames[0] : source.name,
        inputNames, options: optionsForRun, hasSheet: Boolean(sheet), createdAt: now.toISOString(), linkedProjects: [] };
      await writeAtomic(manifest, JSON.stringify(record, null, 2), 'utf8');
    } catch (error) {
      if (active === job) active = null;
      onChanged();
      throw error;
    }
    job.ready = true;
    job.finished = prepareAndRun(job, manifest, inputs, sheet, optionsForRun, apiKey);
    onChanged();
    return id;
  }

  async function cancel(id, wait = false) {
    const job = active;
    if (!job || (id && job.id !== id)) return false;
    job.cancelled = true;
    if (job.child) {
      await fs.writeFile(path.join(job.directory, 'cancel'), '').catch(() => {});
      // Schedule a hard-kill fallback if the PyInstaller worker hangs before/inside native code.
      const pid = job.child.pid;
      const forceKillTimer = setTimeout(() => {
        if (active === job && job.child && !job.child.killed && job.child.exitCode === null) {
          if (process.platform === 'win32' && pid) {
            execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
          } else {
            try { job.child.kill('SIGKILL'); } catch {}
          }
        }
      }, 3000);
      forceKillTimer.unref?.();
    }
    onChanged();
    if (wait && job.finished) await Promise.race([job.finished, delay(4000, undefined, { ref: false })]);
    return true;
  }

  async function report(id, projectPath, target) {
    const run = await findRun(id, projectPath);
    const output = path.join(run.directory, '报告');
    const key = String(target || '');
    const file = Object.hasOwn(reportNames, key) ? reportNames[key] : key;
    if (!(await stat(output))?.isDirectory() || !isReportName(file)) throw new Error('找不到该初审报告。');
    const result = path.join(output, file);
    if (!(await stat(result))?.isFile()) throw new Error('报告尚未生成。');
    const token = [...previews].find(([, directory]) => directory === output)?.[0] || randomUUID();
    previews.delete(token);
    previews.set(token, output);
    if (previews.size > 120) previews.delete(previews.keys().next().value);
    return { name: file, url: reportScheme + '://report/' + token + '/' + encodeURIComponent(file) };
  }

  async function loadReportPreview(request) {
    try {
      const url = new URL(request.url);
      const [, token, segment, ...rest] = url.pathname.split('/');
      const directory = previews.get(token);
      const file = decodeURIComponent(segment || '');
      if (request.method === 'GET' && url.hostname === 'report' && directory && !rest.length && isReportName(file)
          && (await stat(directory))?.isDirectory()) {
        const reportPath = path.join(directory, file);
        if ((await stat(reportPath))?.isFile()) return new Response(formatReportPreview(await fs.readFile(reportPath, 'utf8')), {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'",
            'Cache-Control': 'no-store'
          }
        });
      }
    } catch { /* A moved or invalid report cannot be opened here. */ }
    return new Response('报告无法读取。', { status: 404 });
  }

  async function openFolder(id, projectPath) {
    const { directory } = await findRun(id, projectPath);
    const error = await openPath(directory);
    if (error) throw new Error('无法打开本轮初审文件。');
  }

  async function archive(id, project) {
    if (!runIdPattern.test(String(id || ''))) throw new Error('找不到该初审记录。');
    const previous = archives.get(id) || Promise.resolve();
    const pending = previous.catch(() => {}).then(() => archiveRun(id, project));
    archives.set(id, pending);
    try {
      return await pending;
    } finally {
      if (archives.get(id) === pending) archives.delete(id);
    }
  }

  async function archiveRun(id, project) {
    const run = await findRun(id);
    if ((await describe(run)).stage !== 'completed') throw new Error('请等初审报告生成后再归档。');
    const base = await projectRuns(project.projectPath, true);
    const destination = path.join(base, id);
    if (!await stat(destination)) {
      const staging = await fs.mkdtemp(path.join(base, '.screening-'));
      try {
        for (const name of ['输入', '报告', 'run.json', 'worker-result.json', '红果数据.xlsx', 'redlines.json']) {
          const file = path.join(run.directory, name);
          const info = await stat(file);
          if (info?.isDirectory() || info?.isFile()) await fs.cp(file, path.join(staging, name),
            { recursive: info.isDirectory(), errorOnExist: true, force: false, filter: async item => {
              const childInfo = await stat(item);
              return childInfo?.isDirectory() || childInfo?.isFile();
            } });
        }
        try { await fs.rename(staging, destination); }
        catch (error) {
          if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code) || !await stat(destination)) throw error;
        }
      } finally {
        if (path.dirname(staging) === base) await fs.rm(staging, { recursive: true, force: true });
      }
    }
    const archived = await findRun(id, project.projectPath);
    if (!(await describe(archived)).hasReport) throw new Error('项目中同名初审的报告不完整。');
    const linkedProjects = Array.isArray(run.record.linkedProjects) ? run.record.linkedProjects : [];
    if (!linkedProjects.some(item => typeof item?.path === 'string' && path.relative(item.path, project.projectPath) === '')) {
      linkedProjects.push({ path: project.projectPath, title: project.title });
      await writeAtomic(path.join(run.directory, 'run.json'), JSON.stringify({ ...run.record, linkedProjects }, null, 2), 'utf8');
    }
    onChanged();
    return true;
  }

  async function seed(id) {
    const run = await findRun(id);
    if ((await describe(run)).stage !== 'completed') throw new Error('请等初审报告生成后再建项。');
    const name = run.record.inputNames?.length === 1 ? run.record.inputNames[0] : '';
    if (!name || path.basename(name) !== name) throw new Error('一键建项需要单份初审来稿。');
    const file = path.join(run.directory, '输入', name);
    if (!(await stat(file))?.isFile()) throw new Error('本轮来稿无法读取。');
    return { path: file, name };
  }

  return { select, load, linkComponent, details, start, cancel, models, getRules, saveRules, report, loadReportPreview, openFolder, archive, seed,
    isBusy: () => Boolean(active) };
}

module.exports = { createProjectScreening, reportScheme };
