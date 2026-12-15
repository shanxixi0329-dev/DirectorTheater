'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { writeFileAtomically } = require('./atomic-fs');
const { newer } = require('./release-updates');

// A local patch can replace app.asar without changing the public version.
// If it also omitted the notes, identify the affected areas instead of replaying old text.
function areaFor(file) {
  if (/review|media-probe/.test(file)) return '审片与意见';
  if (/remote/.test(file)) return '远程访问';
  if (/release-/.test(file)) return '软件更新';
  if (/asset|image-/.test(file)) return '素材与生图';
  if (/account|membership|entitlement/.test(file)) return '账号与会员';
  if (/screening/.test(file)) return '项目初审';
  if (/editor|document|episode|shot|save-|composition/.test(file)) return '文档与分集';
  if (/ai-|assistant|director-|api-|codex/.test(file)) return 'AI 与导演助手';
  if (/production|automation|quality|workflow/.test(file)) return '制作与质检';
  if (/\.css$|theme-|ui-motion/.test(file)) return '界面与外观';
  return '工作台';
}

async function fingerprints(root) {
  const groups = new Map();
  for (const folder of ['', 'renderer', 'workflow-templates']) {
    const dir = path.join(root, folder);
    const files = (await fs.promises.readdir(dir)).filter(name => /\.(js|html|css)$/.test(name)).sort();
    for (const name of files) {
      const area = areaFor(name);
      if (!groups.has(area)) groups.set(area, createHash('sha256'));
      groups.get(area).update(folder + '/' + name).update(await fs.promises.readFile(path.join(dir, name)));
    }
  }
  return Object.fromEntries([...groups].map(([area, hash]) => [area, hash.digest('hex')]));
}

function archiveStamp() {
  const archive = path.dirname(__dirname);
  if (!archive.endsWith('.asar')) return '';
  const stat = require('original-fs').statSync(archive);
  return [stat.size, stat.mtimeMs, stat.ctimeMs].join('-');
}

function bundledNotes() {
  // An incomplete local patch must never prevent the workspace from starting.
  try { return require('./release-notes.json'); }
  catch { return null; }
}

function createReleaseNotes({ directory, current = require('../package.json').version,
  notes = bundledNotes(), root = __dirname, stamp = archiveStamp }) {
  const file = path.join(directory, 'release-notes-state.json');
  // Capture this before runtimeSupport.start() creates the first launch log.
  const returning = ['performance-diagnostics.jsonl', 'director-theater-store.json']
    .some(name => fs.existsSync(path.join(directory, name)));
  let prepared, offered = false;

  async function prepare() {
    let last;
    try { last = JSON.parse(await fs.promises.readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    const key = createHash('sha256').update(JSON.stringify(notes)).digest('hex');
    const build = stamp();
    const cached = build && build === last?.build && last.areas;
    const areas = cached || await fingerprints(root);
    const changed = last?.areas ? [...new Set([...Object.keys(last.areas), ...Object.keys(areas)])]
      .filter(area => areas[area] !== last.areas[area]) : [];
    const different = !last || last.version !== current || last.key !== key || changed.length > 0;
    // Keep the same summary on manual replay, even after restarting.
    const hasDetails = notes?.version === current && notes.changes?.length && key !== last?.key;
    const affected = different ? (hasDetails ? null : changed) : last.affected;
    const receipt = { version: current, key, build, areas, affected };
    const info = Array.isArray(affected) ? {
      version: current, changes: [{
        title: affected?.length ? '本次更新涉及' + affected.join('、') : '导演台已更新',
        detail: '这个版本没有附带详细的改动说明。'
      }]
    } : notes;
    const pending = last ? different && !newer(last.version, current) : returning;
    return { receipt, info, pending, saveBaseline: !last || (!different && last.build !== build) };
  }

  const get = () => prepared ||= prepare();
  async function acknowledge() {
    const data = await get();
    await writeFileAtomically(file, JSON.stringify(data.receipt));
    data.pending = false;
  }

  async function startup() {
    if (offered) return null;
    offered = true;
    const data = await get();
    if (data.pending) return data.info;
    if (data.saveBaseline) await acknowledge();
    return null;
  }

  // Local deployments finish with the workspace closed. Show only the notes,
  // without opening the last project or starting background work.
  async function showAfterUpdate(dialog) {
    const info = await startup();
    if (!info) return false;
    const describe = items => items.map(item => item.title + '\n' + item.detail).join('\n\n');
    const parts = [describe(info.changes)];
    if (info.recent?.length) parts.push('近期改动\n' + describe(info.recent));
    parts.push('可在「帮助 → 本次更新内容」回看');
    const { response } = await dialog.showMessageBox({
      type: 'info', title: '导演台剧场 · 更新完成',
      message: '导演台剧场 V' + info.version + ' 已更新',
      detail: parts.join('\n\n'), buttons: ['知道了', '打开导演台'], defaultId: 0, cancelId: 0, noLink: true
    });
    await acknowledge();
    return response === 1;
  }

  return {
    startup, showAfterUpdate,
    async read() { return (await get()).info; },
    acknowledge
  };
}

module.exports = { createReleaseNotes };
