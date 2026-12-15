'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EXTENSIONS } = require('./review-service');
const { validKey } = require('./episode-slots');

const fail = (status, message) => { throw Object.assign(Error(message), { remoteStatus:status }); };
const pick = (obj, fields) => Object.fromEntries(fields.split(' ').filter(k =>
  Object.hasOwn(obj,k) && ['string','number','boolean'].includes(typeof obj[k])).map(k => [k,obj[k]]));
const inside = (root, file) => {
  const rel = path.relative(root,file);
  return rel && !path.isAbsolute(rel) && !/^\.\.(?:[\\/]|$)/.test(rel) && !rel.includes(':');
};
async function checked(root, file, extensions) {
  if (typeof root!=='string' || typeof file!=='string' || !root || !file || !inside(root, file) || !extensions.has(path.extname(file).toLowerCase())) fail(403,'文件不在共享范围内。');
  const real = await fs.realpath(file);
  if (!inside(await fs.realpath(root), real) || !extensions.has(path.extname(real).toLowerCase())) fail(403,'文件不在共享范围内。');
  return real;
}
const texts = new Set(['.txt','.md','.markdown','.docx']);
const images = new Set(['.png']);
const folders = ['00 小说原文','01 故事梗概','02 大纲','03 剧本','04 分镜','05 seedance提示词'];
function reviewInput(raw) {
  if (!raw || typeof raw !== 'object') fail(400,'操作无效。');
  const fields = new Map([
    ['note','videoId id operationId updatedAt text prompt category seconds screenshot shotId'],
    ['resolve','id updatedAt resolved'], ['delete','id updatedAt'],
    ['status','videoId status expectedRevision'], ['assign','videoId episode expectedRevision']
  ]).get(raw.action);
  if (!fields) fail(403,'此操作仅限主机。');
  const input = { action:raw.action, ...pick(raw,fields) };
  if (['status','assign'].includes(raw.action) && typeof input.expectedRevision !== 'string') fail(409,'请刷新后重试。');
  if (raw.action === 'resolve' && typeof input.resolved !== 'boolean') fail(400,'操作无效。');
  if (raw.action === 'note' && (!input.operationId || typeof input.operationId !== 'string')) fail(400,'保存标识缺失。');
  for (const [key,value] of Object.entries(input)) {
    if (typeof value === 'string' && value.length > (key === 'screenshot' ? 24*1024*1024 : 32000)) fail(413,'提交的内容过大。');
  }
  return input;
}

function createSharedProject({ project, review, reviewAction, readText, shots, frames, assertEdit, changed }) {
  const id = randomUUID(), documents = new Map(), handles = new Map();
  const root = project.projectPath;
  let mediaRoot;
  const info = () => ({id, title:String(project.title || '未命名项目'),
    currentEpisode:Number(project.currentEpisode)||1,
    episodes:(project.episodes || []).map(e => pick(e,'number part'))});
  async function prepare() {
    // The host explicitly approves the folder shown in the desktop settings.
    const db = await review.read(project);
    mediaRoot = db.folder || '';
    return mediaRoot;
  }
  function present(db) {
    return { ...pick(db,'updatedAt savedNoteId'), folder:mediaRoot ? '主机已共享' : '',
      videos:db.videos.map(v => ({
        ...pick(v,'id name relative part episode missing status unverified needsRevision openCount'),
        url:v.missing ? '' : '/media/' + id + '/video/' + encodeURIComponent(v.id)
      })),
      notes:db.notes.map(n => ({
        ...pick(n,'id videoId updatedAt createdAt seconds text prompt category resolved shotId shotLabel'),
        screenshotUrl:n.screenshot ? '/media/' + id + '/image/' + encodeURIComponent(n.id) + '?v=' + encodeURIComponent(n.updatedAt) : ''
      })) };
  }
  async function media(type, key) {
    const db = await review.read(project);
    if (type === 'video') {
      const v = db.videos.find(v => v.id === key && !v.missing);
      if (!v || db.folder !== mediaRoot) fail(404,'请在主机重新共享视频目录。');
      return checked(mediaRoot,v.path,EXTENSIONS);
    }
    const note = db.notes.find(n => n.id === key && !n.deleted);
    if (!note?.screenshot) fail(404,'没有截图。');
    const real = await checked(db.storageRoot, path.join(db.storageRoot,note.screenshot),images);
    return checked(root,real,images);
  }
  async function list() {
    const result = [];
    for (const folder of folders) {
      const dir = path.join(root,folder);
      let entries;
      try {
        if ((await fs.lstat(dir)).isSymbolicLink()) continue;
        entries = await fs.readdir(dir,{withFileTypes:true});
      } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      for (const entry of entries) {
        if (!entry.isFile() || !texts.has(path.extname(entry.name).toLowerCase()) || entry.name.startsWith('~$')) continue;
        const file = path.join(dir,entry.name);
        if (!handles.has(file)) handles.set(file,randomUUID());
        const key = handles.get(file);
        documents.set(key,file);
        result.push({id:key, folder, name:entry.name});
      }
    }
    return result.sort((a,b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
  }
  async function document(key) {
    const file = await checked(root,documents.get(key),texts);
    if ((await fs.stat(file)).size > 12*1024*1024) fail(413,'文件过大，请在主机查看。');
    return {content:await readText(file)};
  }
  async function act(raw) {
    const input = reviewInput(raw);
    await assertEdit();
    // No remote paths, renderer project objects or arbitrary shot labels are accepted.
    if (input.action === 'status' && input.status === 'passed') await media('video',input.videoId);
    let db;
    try { db = await reviewAction(project,input); }
    catch (err) {
      if (/其他窗口|其他进程|请刷新|已换版|已变化|已有更新|已被/.test(err.message)) fail(409,'记录或视频已更新，草稿已保留。请刷新后核对。');
      if (/未解决的意见/.test(err.message)) fail(409,'请先处理未解决的意见。');
      fail(400,'未能保存，请核对输入、主机授权和共享盘连接。');
    }
    changed(project.projectPath);
    return present(db);
  }
  return {id,info,prepare,list,document,media,act,project,load:async()=>present(await review.load(project)),
    async shots(episode) {
      if (!validKey(episode)) fail(400,'无效集数。');
      return {shots:(await shots(project,Number(episode))).shots.map(s=>pick(s,'id label heading line'))};
    },
    async frames(key,seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) fail(400,'无效时间。');
      return frames(await media('video', key),seconds);
    }
  };
}
module.exports = {createSharedProject,fail};
