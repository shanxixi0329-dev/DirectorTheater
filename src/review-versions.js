'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { fileHash } = require('./media-probe');

const fileKey = file => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
const signature = stat => [stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino].join(':');

// Only reuse a digest for an identical file identity and change stamp.
// Delivery and export always hash the bytes again.
async function forEachLimited(items, limit, visit) {
  let index = 0;
  const run = async () => {
    while (index < items.length) await visit(items[index++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}
async function fingerprint(file, cached) {
  const before = await fs.stat(file, { bigint: true });
  if (!before.isFile()) throw Error('找不到视频文件。');
  const fileStamp = signature(before);
  if (cached?.contentHash && cached.fileStamp === fileStamp) return { fileStamp, contentHash: cached.contentHash };
  const contentHash = await fileHash(file);
  if (signature(await fs.stat(file, { bigint: true })) !== fileStamp) throw Error('视频正在写入，请稍后刷新。');
  return { fileStamp, contentHash };
}

async function verifyVersion(video, full = true) {
  if (video.missing || !video.contentHash) throw Error('视频版本待核验，请刷新视频列表后复核。');
  const current = await fingerprint(video.path, full ? null : video);
  if (current.contentHash !== video.contentHash) throw Error('视频内容已变化，请刷新视频列表，重新审片。');
  return current;
}

function groupBy(items, key) {
  const result = new Map();
  for (const item of items) {
    const value = key(item);
    if (!result.has(value)) result.set(value, []);
    result.get(value).push(item);
  }
  return result;
}

async function reconcile(db, files, warnings, { verify = true } = {}) {
  const previous = db.videos.filter(v => !v.missing);
  const paths = new Map(previous.map(v => [fileKey(v.path), v]));
  const retained = new Set();
  if (!verify) {
    const current = files.map(file => {
      const prior = paths.get(fileKey(file.path));
      if (prior) retained.add(prior.id);
      const item = { id: randomUUID(), status: 'pending', ...prior, ...file, missing: false };
      if (prior?.episode != null || prior?.assigned) item.episode = prior.episode;
      return item;
    });
    const history = db.videos.filter(v => !retained.has(v.id)).map(v => ({ ...v, missing: true }));
    return [...current, ...history].sort((a, b) => (a.episode ?? Infinity) - (b.episode ?? Infinity)
      || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  }
  const oldHashes = groupBy(previous.filter(v => v.contentHash), v => v.contentHash);
  await forEachLimited(files, 3, async file => {
    const prior = paths.get(fileKey(file.path));
    Object.assign(file, await fingerprint(file.path, prior));
  });
  const newHashes = groupBy(files, file => file.contentHash);
  const current = files.map(file => {
    const samePath = paths.get(fileKey(file.path));
    const matches = oldHashes.get(file.contentHash) || [];
    let prior, legacyUnverified = false;
    if (samePath?.contentHash === file.contentHash) prior = samePath;
    else if (matches.length === 1 && newHashes.get(file.contentHash).length === 1) prior = matches[0];
    else if (matches.length) warnings.push(`${file.name} 有多份相同内容，未自动关联，请对照历史意见复核。`);
    else if (samePath && !samePath.contentHash) {
      // Keep legacy opinions accessible, but never certify what an old approval referred to.
      prior = samePath;
      legacyUnverified = true;
      warnings.push(`${file.name} 的旧记录没有内容指纹，已保留意见，请重新核验。`);
    }
    if (prior) retained.add(prior.id);
    const item = { id: randomUUID(), status: 'pending', ...prior, ...file, missing: false };
    if (prior?.episode != null || prior?.assigned) item.episode = prior.episode;
    if (samePath && !prior) {
      item.replaces = samePath.id;
      if (samePath.assigned) { item.episode = samePath.episode; item.assigned = true; }
      warnings.push(`${file.name} 已换片，请重新审核。原版意见和截图保留在历史记录中。`);
    }
    if (prior?.contentHash === file.contentHash) delete item.unverified;
    if (legacyUnverified) {
      item.status = 'pending'; item.unverified = true;
    }
    return item;
  });
  const history = db.videos.filter(v => !retained.has(v.id)).map(v => ({ ...v, missing: true }));
  return [...current, ...history].sort((a, b) => (a.episode ?? Infinity) - (b.episode ?? Infinity)
    || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
}

module.exports = { verifyVersion, reconcile, forEachLimited };
