'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');

const folderName = '08 项目初审';
const extensions = new Set(['.txt', '.docx', '.md', '.markdown']);
const runIdPattern = /^\d{8}-\d{6}-[a-f0-9]{12}$/;
const reportFiles = { report: 'report.html', adaptation: 'adapt_index.html' };

async function lstat(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function list(directory) {
  const info = await lstat(directory);
  if (!info) return [];
  if (!info.isDirectory()) throw new Error(`初审路径需要是普通文件夹：${path.basename(directory)}`);
  return fs.readdir(directory, { withFileTypes: true });
}

async function ensureDirectory(directory) {
  try { await fs.mkdir(directory); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (!(await lstat(directory))?.isDirectory()) throw new Error(`初审路径需要是普通文件夹：${path.basename(directory)}`);
}

function createProjectScreening({ runtimeDirectory, originalDirectory, readDocument, writeAtomic, openPath, onChanged = () => {} }) {
  const executable = path.join(runtimeDirectory, 'project-screening.exe');
  const active = new Map();
  const installationReady = async () => process.platform === 'win32' && Boolean((await lstat(executable))?.isFile());

  async function locations(projectPath) {
    const root = await fs.realpath(projectPath);
    const screening = path.join(root, folderName);
    const originals = originalDirectory(root);
    const imports = path.join(screening, '来稿');
    const runs = path.join(screening, '批次');
    const info = await lstat(screening);
    if (info && !info.isDirectory()) throw new Error('项目初审的存放路径需要是普通文件夹。');
    return { root, screening, originals, imports, runs };
  }

  async function sourcesAt({ root, originals, imports }) {
    const groups = await Promise.all([list(originals), list(imports)]);
    return groups.flatMap((entries, index) => {
      const directory = index ? imports : originals;
      return entries.filter(entry => entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())).map(entry => ({
        id: path.relative(root, path.join(directory, entry.name)), name: entry.name, imported: Boolean(index)
      })).sort((left, right) => left.name.localeCompare(right.name, 'zh-CN', { numeric: true }));
    });
  }

  async function getRun(directory, id) {
    // The manifest is written only after the input snapshot is complete.
    const manifest = path.join(directory, 'run.json');
    if (!(await lstat(manifest))?.isFile()) return null;
    let record;
    try { record = JSON.parse(await fs.readFile(manifest, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
    if (record?.version !== 1 || record.id !== id || !Number.isFinite(Date.parse(record.createdAt))) return null;
    const reportPath = path.join(directory, '报告');
    const reportDirectory = (await lstat(reportPath))?.isDirectory();
    const [hasReport, hasAdaptation] = reportDirectory ? await Promise.all(Object.values(reportFiles).map(async name =>
      Boolean((await lstat(path.join(reportPath, name)))?.isFile()))) : [false, false];
    return { id, sourceId: String(record.sourceId || ''), name: String(record.name || ''), createdAt: record.createdAt, hasReport, hasAdaptation };
  }

  async function load(projectPath) {
    const dirs = await locations(projectPath);
    const [sources, entries, installed] = await Promise.all([sourcesAt(dirs), list(dirs.runs), installationReady()]);
    const ids = entries.filter(entry => entry.isDirectory() && runIdPattern.test(entry.name)).map(entry => entry.name).sort().reverse();
    const runs = await Promise.all(ids.map(id => getRun(path.join(dirs.runs, id), id)));
    const activeId = active.get(dirs.root)?.id || null;
    const windowReady = Boolean(activeId && (await lstat(path.join(dirs.runs, activeId, '.window-ready')))?.isFile());
    return { installed, sources, runs: runs.filter(Boolean), activeId, windowReady };
  }

  async function importSource(projectPath, selectedFile) {
    const dirs = await locations(projectPath);
    const file = await fs.realpath(selectedFile);
    const name = path.basename(selectedFile);
    const extension = path.extname(name);
    if (!extensions.has(extension.toLowerCase()) || !(await lstat(file))?.isFile()) throw new Error('请选择 TXT、Markdown 或 Word（.docx）文件。');
    const existing = (await sourcesAt(dirs)).find(source => path.relative(file, path.join(dirs.root, source.id)) === '');
    if (existing) return existing.id;
    await ensureDirectory(dirs.screening);
    await ensureDirectory(dirs.imports);
    const stem = path.basename(name, extension);
    for (let number = 1; ; number += 1) {
      const target = path.join(dirs.imports, number === 1 ? name : `${stem} (${number})${extension}`);
      try {
        await fs.copyFile(file, target, constants.COPYFILE_EXCL);
        onChanged(projectPath);
        return path.relative(dirs.root, target);
      } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
  }

  async function start({ projectPath, title }, sourceId) {
    const dirs = await locations(projectPath);
    if (active.has(dirs.root)) throw new Error('这个项目的初审小程序已经打开。关闭窗口后可以开启新一轮。');
    const now = new Date();
    const id = `${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${randomBytes(6).toString('hex')}`;
    const directory = path.join(dirs.runs, id);
    active.set(dirs.root, { id });
    try {
      if (!await installationReady()) throw new Error('本机尚未安装短剧二审组件。');
      const source = (await sourcesAt(dirs)).find(item => item.id === sourceId);
      if (!source) throw new Error('所选来稿已移动或删除，请重新选稿。');
      const original = path.join(dirs.root, source.id);
      const info = await lstat(original);
      if (!info?.isFile() || !info.size) throw new Error('来稿文件已不可用或为空，请重新选择。');

      await ensureDirectory(dirs.screening);
      await ensureDirectory(dirs.runs);
      await fs.mkdir(directory);
      const inputs = path.join(directory, '输入');
      await fs.mkdir(inputs);
      await fs.mkdir(path.join(directory, '报告'));
      const ext = path.extname(source.name).toLowerCase();
      const markdown = ext === '.md' || ext === '.markdown';
      const inputName = markdown ? `${path.parse(source.name).name}.txt` : source.name;
      const snapshot = path.join(inputs, inputName);
      if (markdown) await fs.writeFile(snapshot, await readDocument(original), 'utf8');
      else await fs.copyFile(original, snapshot, constants.COPYFILE_EXCL);
      const manifest = path.join(directory, 'run.json');
      await writeAtomic(manifest, JSON.stringify({ version: 1, id, projectTitle: title, sourceId, name: source.name,
        createdAt: now.toISOString(), inputName }, null, 2), 'utf8');

      const child = spawn(executable, ['--director-theater-run', manifest], { cwd: runtimeDirectory, detached: true, stdio: 'ignore' });
      const exited = () => {
        if (active.get(dirs.root)?.id === id) active.delete(dirs.root);
        onChanged(projectPath);
      };
      child.once('exit', exited);
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', resolve);
      });
      child.unref();
      onChanged(projectPath);
      return id;
    } catch (error) {
      active.delete(dirs.root);
      onChanged(projectPath);
      throw error;
    }
  }

  async function open(projectPath, runId, target) {
    const dirs = await locations(projectPath);
    const report = reportFiles[target];
    if (typeof runId !== 'string' || !runIdPattern.test(runId) || (target !== 'folder' && typeof report !== 'string')) {
      throw new Error('找不到该初审记录。');
    }
    if (!(await lstat(dirs.runs))?.isDirectory()) throw new Error('此项目还没有初审记录。');
    const run = path.join(dirs.runs, runId);
    if (!(await lstat(run))?.isDirectory() || !await getRun(run, runId)) throw new Error('找不到该初审记录。');
    const output = path.join(run, '报告');
    const file = report ? path.join(output, report) : run;
    if (report && (!(await lstat(output))?.isDirectory() || !(await lstat(file))?.isFile())) throw new Error('报告尚未生成。');
    const error = await openPath(file);
    if (error) throw new Error('无法打开本轮初审文件，请检查项目文件夹是否可访问。');
  }

  return { load, importSource, start, open };
}

module.exports = { createProjectScreening };
