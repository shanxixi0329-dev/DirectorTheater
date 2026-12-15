'use strict';
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const slots = require('./episode-slots');
const { spreadsheet, esc } = require('./review-export');
const { writeFileAtomically } = require('./atomic-fs');
const { exclusive } = require('./writer-lock');
const { verifyVersion, reconcile, forEachLimited } = require('./review-versions');
const EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.wmv', '.flv', '.ts', '.mts', '.m2ts']);
const stamp = () => new Date().toISOString();
const nextStamp = previous => new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
function timeLabel(seconds) {
  const ticks = Math.round(Math.max(0, Number(seconds) || 0) * 100);
  const two = value => String(Math.floor(value)).padStart(2, '0');
  return `${two(ticks / 360000)}:${two(ticks / 6000 % 60)}:${two(ticks / 100 % 60)}.${two(ticks % 100)}`;
}
function checkNoteVersion(note, input) {
  if ((note.updatedAt || note.createdAt || '') !== (input.updatedAt || '')) {
    throw Error('这条审片意见已在其他窗口更新，请先刷新并核对最新版本。本窗草稿已保留。');
  }
}
const queues = new Map();
function identifyEpisode(project, filename) {
  const name = filename.replace(/\.[^.]+$/, '');
  const match = name.match(/(?:第\s*|EP[\s_-]*)(\d{1,4})\s*(?:集|话)?\s*(上|下)?/i)
    || name.match(/^(\d{1,4})\s*(?:集|话)\s*(上|下)?/)
    || name.match(/^(\d{1,4})\s*(?:集|话)?\s*(上|下)?(?:$|[\s_\-（(])/);
  if (!match) return null;
  const key = Number(match[1]) + (match[2] === '下' ? 0.5 : 0);
  // 视频文件名可以先于项目拆集：保留“第17集下”的归类，用户之后仍可在项目中拆分或手动调整。
  // 审片视频可能先于项目集数计划生成，文件名本身仍是可靠的集数来源。
  // 先按项目已有集数校验，校验不到时保留正整数及其“下”半集，避免整批视频变成未匹配。
  return key > 0 ? key : null;
}
function createReviewService() {
  const preferredRootOf = (project) => {
    if (!project?.projectPath || !path.isAbsolute(project.projectPath)) throw Error('请先打开项目。');
    return path.join(project.projectPath, '07 AI规则与记忆', '审片意见');
  };
  const legacyRootOf = (project) => path.join(project.projectPath, '审片意见');
  const rootOf = (project) => {
    const preferred = preferredRootOf(project);
    try { if (fsSync.existsSync(preferred)) return preferred; } catch {}
    try { if (fsSync.existsSync(legacyRootOf(project))) return legacyRootOf(project); } catch {}
    return preferred;
  };
  async function read(project) {
    const roots = [preferredRootOf(project), legacyRootOf(project)];
    for (const root of roots) {
      try {
        const db = JSON.parse(await fs.readFile(path.join(root, '审片记录.json'), 'utf8'));
        if (!Array.isArray(db.videos) || !Array.isArray(db.notes)) throw Error('记录格式不正确');
        for (const video of db.videos) {
          if (!video.missing && !video.contentHash && video.status === 'passed') video.legacyStatus = video.status;
        }
        return { ...db, storageRoot: root };
      } catch (e) {
        if (e.code === 'ENOENT') continue;
        throw Error(`审片记录读取失败，请保留文件并检查：${e.message}`);
      }
    }
    return { version: 1, folder: '', videos: [], notes: [], storageRoot: preferredRootOf(project) };
  }
  async function write(project, db) {
    const root = preferredRootOf(project), sourceRoot = db.storageRoot || rootOf(project);
    await fs.mkdir(root, { recursive: true });
    if (sourceRoot !== root) {
      for (const note of db.notes || []) {
        if (!note.screenshot) continue;
        const from = path.join(sourceRoot, note.screenshot), to = path.join(root, note.screenshot);
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.copyFile(from, to).catch((error) => { if (error.code !== 'ENOENT') throw error; });
      }
    }
    db.storageRoot = root;
    const previous = db.updatedAt;
    db.updatedAt = nextStamp(previous);
    const persisted = { ...db }; delete persisted.storageRoot;
    const dest = path.join(root, '审片记录.json');
    const content = JSON.stringify(persisted, null, 2);
    await writeFileAtomically(dest, content, { encoding: 'utf8', backup: true, beforeReplace: async () => {
      if ((await read(project)).updatedAt !== previous) throw Error('审片记录已在其他窗口更新，请刷新并重试。');
    } });
    if (await fs.readFile(dest, 'utf8') !== content) throw Error('审片记录保存后校验失败，请刷新并重试。');
  }
  function present(project, db, { verifyReviewVersions = false } = {}) {
    const root = db.storageRoot || rootOf(project);
    const notes = db.notes.filter(n => !n.deleted), counts = new Map();
    for (const n of notes) counts.set(n.videoId, (counts.get(n.videoId) || 0) + (n.resolved ? 0 : 1));
    return { ...db, root, videos: db.videos.map((v) => ({ ...v, url: v.missing ? '' : pathToFileURL(v.path).href,
      unverified: verifyReviewVersions && (!v.contentHash || Boolean(v.unverified)),
      needsRevision: v.status === 'issues' && !counts.has(v.id), openCount: counts.get(v.id) || 0 })),
    notes: notes.map((n) => ({
      ...n,
      updatedAt: n.updatedAt || n.createdAt || '',
      screenshotUrl: n.screenshot
        ? `${pathToFileURL(path.join(root, n.screenshot)).href}?v=${encodeURIComponent(n.updatedAt || n.createdAt || '')}`
        : ''
    })) };
  }
  async function load(project, { episode, verify = false, verifyReviewVersions = false } = {}) {
    const db = await read(project);
    if (verifyReviewVersions) {
      await forEachLimited(db.videos, verify ? 2 : 8, async v => {
        if (v.missing || v.status !== 'passed' || (episode != null && Number(v.episode) !== Number(episode))) return;
        try { await verifyVersion(v, verify); delete v.unverified; }
        catch {
          v.status = 'pending'; v.unverified = true;
          (db.warnings ||= []).push(`${v.name} 已变化、尚未核验或无法读取，请刷新并复核。`);
        }
      });
    }
    return present(project, db, { verifyReviewVersions });
  }
  async function scan(project, db, folder, verifyReviewVersions = false) {
    if (!folder || !path.isAbsolute(folder)) throw Error('请选择视频文件夹。');
    const directory = path.resolve(folder), found = [], warnings = [];
    const info = await fs.stat(directory); if (!info.isDirectory()) throw Error('请选择视频文件夹。');
    async function visit(current) {
      let entries;
      try { entries = await fs.readdir(current, { withFileTypes: true }); }
      catch (e) { warnings.push(`无法读取 ${current}：${e.message}`); return; }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const file = path.join(current, entry.name);
        if (entry.isDirectory()) await visit(file);
        else if (EXTENSIONS.has(path.extname(file).toLowerCase())) {
          found.push({ path: file, name: entry.name, relative: path.relative(directory, file),
            episode: identifyEpisode(project, entry.name) });
        }
      }
    }
    await visit(directory);
    // A partial scan cannot establish a unique rename or safely retire a missing file.
    if (warnings.length) throw Error(warnings.join('\n'));
    db.videos = await reconcile(db, found, warnings, { verify: verifyReviewVersions });
    db.folder = directory;
    db.warnings = warnings.length <= 3 ? warnings : [...warnings.slice(0, 2), `共 ${warnings.length} 条版本提醒，请对照审片意见中的历史版本。`];
  }
  async function mutate(project, input, scanned) {
    const db = await read(project), video = db.videos.find((v) => v.id === input.videoId);
    let savedNoteId;
    if (input.expectedRevision !== undefined && input.expectedRevision !== (db.updatedAt || '')) {
      throw Error('审片记录已在其他窗口更新，请刷新并重试。');
    }
    if (video?.missing && ['status', 'assign'].includes(input.action)) throw Error('视频已换版，请刷新后复核新片。');
    if (input.action === 'scan') {
      if (scanned.updatedAt !== db.updatedAt) throw Error('扫描期间审片记录有更新，请重新刷新。');
      Object.assign(db, scanned);
    }
    else if (input.action === 'assign') {
      if (!video) throw Error('视频不存在。');
      const episode = input.episode === '' || input.episode == null ? null : Number(input.episode);
      if (episode != null && !slots.validKey(episode)) throw Error('请选择有效的集数。');
      video.episode = episode; video.assigned = true;
    } else if (input.action === 'status') {
      if (!video || !['pending', 'passed', 'issues'].includes(input.status)) throw Error('审核状态不正确。');
      if (input.status === 'passed' && db.notes.some((n) => !n.deleted && n.videoId === video.id && !n.resolved)) throw Error('还有未解决的意见。请先逐条确认已解决，再审核通过。');
      if (input.status === 'passed' && input.verifyReviewVersions === true) {
        Object.assign(video, await verifyVersion(video, false));
        delete video.unverified;
      }
      video.status = input.status; video.reviewedAt = stamp();
    } else if (input.action === 'note') {
      if (!video) throw Error('请先选择视频。');
      const text = String(input.text || '').trim(), prompt = String(input.prompt || '').trim();
      if (!text && !prompt) throw Error('请填写问题描述或提示词修改意见。');
      const operationId = input.operationId;
      if (operationId) {
        const existing = db.notes.find(n => n.operationId === operationId || n.createdByOperation === operationId);
        if (existing) {
          if (existing.deleted || existing.operationId !== operationId || existing.videoId !== video.id || existing.text !== text || existing.prompt !== prompt)
            throw Error('这条意见已有更新，请刷新后核对。');
          return { ...present(project, db, { verifyReviewVersions: input.verifyReviewVersions === true }), savedNoteId: existing.id };
        }
      }
      const current = input.id ? db.notes.find((n) => n.id === input.id && !n.deleted && n.videoId === video.id) : null;
      if (input.id && !current) throw Error('这条意见不存在。');
      if (current) checkNoteVersion(current, input);
      const note = current || { id: crypto.randomUUID(), videoId: video.id, createdAt: stamp(), resolved: false };
      if (!current) note.createdByOperation = operationId;
      note.operationId = operationId;
      savedNoteId = note.id;
      const seconds = Number(input.seconds); if (!Number.isFinite(seconds) || seconds < 0) throw Error('时间点不正确。');
      note.seconds = seconds; note.text = text; note.prompt = prompt;
      if(input.shotId!==undefined){note.shotId=String(input.shotId||'');note.shotLabel=String(input.shotLabel||'');note.shotFile=String(input.shotFile||'');}
      note.category = ['画面', '剧情', '台词', '声音', '字幕', '提示词', '其他'].includes(input.category) ? input.category : '其他';
      note.updatedAt = nextStamp(note.updatedAt);
      if (input.screenshot) {
        const data = String(input.screenshot);
        if (!data.startsWith('data:image/png;base64,') || data.length > 24 * 1024 * 1024) throw Error('截图格式不正确或过大。');
        const png = Buffer.from(data.slice(22), 'base64');
        if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw Error('截图不是 PNG。');
        const targetRoot = preferredRootOf(project);
        note.screenshot = path.join('截图', `${current ? crypto.randomUUID() : note.id}.png`);
        await writeFileAtomically(path.join(targetRoot, note.screenshot), png, { encoding: null });
      }
      if (!current) db.notes.push(note);
      if (current) note.resolved = false;
      video.status = 'issues';
    } else if (input.action === 'resolve' || input.action === 'delete') {
      const note = db.notes.find((n) => n.id === input.id && !n.deleted);
      if (!note) throw Error('这条意见不存在。');
      checkNoteVersion(note, input);
      if (input.action === 'delete') note.deleted = true; else note.resolved = Boolean(input.resolved);
      note.updatedAt = nextStamp(note.updatedAt);
      delete note.operationId;
      const linked = db.videos.find((v) => v.id === note.videoId);
      if (linked && !note.resolved && !note.deleted) linked.status = 'issues';
    } else throw Error('未知审片操作。');
    await write(project, db);
    return { ...present(project, db, { verifyReviewVersions: input.verifyReviewVersions === true }), savedNoteId };
  }
  async function act(project, input) {
    // Never hold the project writer lock while traversing or hashing a folder.
    let scanned;
    if (input.action === 'scan') {
      scanned = await read(project);
      await scan(project, scanned, input.folder || scanned.folder, input.verifyReviewVersions === true);
    }
    // Always key serial queue by canonical preferred root so legacy-folder migration never splits the queue.
    const key = preferredRootOf(project).toLowerCase(), prior = queues.get(key) || Promise.resolve();
    const next = prior.catch(() => {}).then(async () => {
      const root = preferredRootOf(project);
      await fs.mkdir(root, { recursive: true });
      return exclusive(root, '.review-writer.sqlite', () => mutate(project, input, scanned), { waitMs: 5000, code: 'REVIEW_BUSY' });
    });
    queues.set(key, next);
    next.finally(() => { if (queues.get(key) === next) queues.delete(key); }).catch(() => {});
    return next;
  }
  async function exportReport(project, options = {}) {
    const scope = options.scope || 'issues';
    if (!['issues', 'passed', 'all'].includes(scope)) throw Error('请选择正确的审片导出范围。');
    const db = await read(project), scopeLabel = { issues: '待整改', passed: '已通过', all: '全部视频' }[scope];
    const warnings = [], byVideo = new Map();
    for (const note of db.notes) {
      if (note.deleted) continue;
      if (!byVideo.has(note.videoId)) byVideo.set(note.videoId, []);
      byVideo.get(note.videoId).push(note);
    }
    const videos = [];
    for (const video of db.videos) {
      if (video.missing && (!options.includeHistory || scope === 'passed')) continue;
      const hasOpen = byVideo.get(video.id)?.some(note => !note.resolved);
      if (scope === 'issues' && !hasOpen && video.status !== 'issues') continue;
      if (scope === 'passed' && (video.status !== 'passed' || hasOpen)) continue;
      if (!video.missing && options.verifyReviewVersions === true) {
        if (!video.contentHash) {
          warnings.push(`${video.name} 尚未核验，请刷新后复核。`);
          if (scope === 'passed') continue;
          if (video.status === 'passed') video.status = 'pending';
          video.unverified = true;
        } else {
          try { await verifyVersion(video); delete video.unverified; }
          catch {
            warnings.push(`${video.name} 的内容无法核实，请刷新后复核。`);
            if (scope === 'passed') continue;
            if (video.status === 'passed') video.status = 'pending';
            video.unverified = true;
          }
        }
      }
      videos.push(video);
    }
    videos.sort((a, b) => (a.episode ?? Infinity) - (b.episode ?? Infinity) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    if (!videos.length) return { empty: true, directory: null, count: 0, videoCount: 0, scope, scopeLabel, warnings };
    const storageRoot = db.storageRoot || rootOf(project);
    const directory = path.join(storageRoot, '导出', `审片意见-${scopeLabel}-${stamp().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`);
    await fs.mkdir(directory, { recursive: true });
    const rows = [['集数', '视频文件', '审核状态', '时间点', '问题描述', '提示词修改意见', '截图文件', '意见状态', '记录时间', '视频版本 SHA-256']];
    const cards = [], images = new Map();
    let imageCount = 0, imageBytes = 0;
    const inlineLimit = 16 * 1024 * 1024;
    for (const video of videos) {
      const notes = (byVideo.get(video.id) || []).sort((a, b) => a.seconds - b.seconds);
      const label = video.episode == null ? '未匹配集数' : `第${slots.label(project, video.episode)}集`;
      const status = notes.some((n) => !n.resolved) ? '有待解决意见' : ({ pending: '待审', passed: '审核通过', issues: notes.length ? '待复核' : '需修改' }[video.status] || '待审');
      const includedNotes = scope === 'issues' ? notes.filter((note) => !note.resolved) : notes;
      const summary = scope === 'issues' ? (notes.length ? '已记录的意见已解决，请复核视频后确认通过。' : '已标记需修改，尚未添加详细意见。') : '';
      for (const note of includedNotes.length ? includedNotes : [null]) {
        let image = '';
        if (note?.screenshot) {
          imageCount++;
          const targetImage = `截图/${note.id}.png`;
          try {
            await fs.mkdir(path.join(directory, '截图'), { recursive: true });
            await fs.copyFile(path.join(storageRoot, note.screenshot), path.join(directory, targetImage));
            image = targetImage;
            const copy = path.join(directory, image);
            imageBytes += (await fs.stat(copy)).size;
            images.set(image, copy);
          } catch (error) {
            if (error?.code !== 'ENOENT') throw error;
            warnings.push(`截图缺失：${note.screenshot}`);
          }
        }
        const version = video.contentHash || '旧版未核验';
        const state = status + (video.missing ? ' · 历史版本' : options.verifyReviewVersions === true && video.unverified ? ' · 待核验' : '');
        rows.push([label, video.relative || video.name, state, note ? timeLabel(note.seconds) : '', (note?.shotLabel?'【镜头 '+note.shotLabel+'】\n':'')+(note?.text || summary), note?.prompt || '', image, note ? (note.resolved ? '已解决' : '待解决') : '', note?.createdAt || video.reviewedAt || '', version]);
        cards.push(() => `<article><h2>${esc(label)} · ${esc(video.relative || video.name)}</h2><p>${esc(state)} · 版本 ${esc(version.slice(0, 12))}${note ? ` · ${timeLabel(note.seconds)} · ${note.resolved ? '已解决' : '待解决'}` : ''}</p>${image ? `<img loading="lazy" src="${embedded ? images.get(image) : esc(image)}" alt="视频截图"/>` : note?.screenshot ? '<p>（原截图文件缺失）</p>' : ''}<h3>问题描述</h3><pre>${esc((note?.shotLabel?'【镜头 '+note.shotLabel+'】\n':'')+(note?.text || summary || '无'))}</pre>${note?.prompt ? `<h3>提示词修改意见</h3><pre>${esc(note.prompt)}</pre>` : ''}</article>`);
      }
    }
    await fs.writeFile(path.join(directory, '审片意见.xlsx'), spreadsheet(rows));
    await fs.writeFile(path.join(directory, '审片意见.csv'), '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""').replace(/^[=+@-]/, "'$&")}"`).join(',')).join('\r\n'), 'utf8');
    const embedded = imageBytes <= inlineLimit;
    if (embedded) {
      for (const [name, file] of images) images.set(name, 'data:image/png;base64,' + await fs.readFile(file, 'base64'));
    }
    const screenshotSummary = `应有 ${imageCount} 张截图，实有 ${images.size} 张，缺失 ${imageCount - images.size} 张`;
    await fs.writeFile(path.join(directory, '审片意见.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${esc(project.title)} 审片意见 · ${scopeLabel}</title><style>body{font:16px/1.6 system-ui;background:#f4f5f7;color:#19212b;max-width:1100px;margin:32px auto;padding:0 20px}article{background:white;border:1px solid #ddd;border-radius:12px;padding:24px;margin:20px 0}img{max-width:100%;max-height:460px}pre{white-space:pre-wrap;font:inherit}h2{font-size:20px}@media print{article{break-inside:avoid}}</style><h1>${esc(project.title)} · 审片意见 · ${scopeLabel}</h1><p>导出时间：${esc(stamp())} · ${videos.length} 个视频 · ${rows.length - 1} 条记录 · ${options.includeHistory === true && scope !== 'passed' ? '包含历史版本' : '仅当前视频'}</p><p>${screenshotSummary} · ${embedded ? '截图已内嵌' : '请连同截图文件夹一起交接'}</p>${cards.map(render => render()).join('')}</html>`, 'utf8');
    return { directory, count: rows.length - 1, videoCount: videos.length, scope, scopeLabel, empty: false, warnings, embedded, screenshotSummary };
  }
  async function currentVideo(project, id, { verifyReviewVersions = false } = {}) {
    const video = (await read(project)).videos.find(v => v.id === id && !v.missing);
    if (!video) throw Error('视频已换版或不存在，请刷新列表。');
    if (verifyReviewVersions && video.contentHash) await verifyVersion(video, false);
    return video;
  }
  return { load, act, exportReport, rootOf, currentVideo, read };
}
module.exports = { createReviewService, identifyEpisode, timeLabel, EXTENSIONS };
