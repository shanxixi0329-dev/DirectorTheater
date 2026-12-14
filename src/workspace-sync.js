(function exposeWorkspaceSync(root) {
'use strict';

// Apply only changes made by this window. Stable identities let two windows
// save different episodes without replacing each other's episode records.
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = value => value === undefined ? undefined : structuredClone(value);

// These fields describe the chapter open in this window. Keep them together
// with activeFiles.source, but still merge the file index and shared metadata.
const sourceViewFields = ['name', 'path', 'currentPath', 'content', 'updatedAt', 'workspaceVersion'];
function mergeSourceSelection(base, local, latest) {
  const shared = source => {
    const fields = { ...source };
    for (const field of sourceViewFields) delete fields[field];
    return fields;
  };
  const result = mergeProject(shared(base), shared(local), shared(latest), 'source');
  for (const field of sourceViewFields) {
    if (Object.hasOwn(local, field)) result[field] = clone(local[field]);
  }
  return result;
}

function mergeProject(base, local, latest, trail = '') {
  const differentChapters = !trail && local?.source && latest?.source &&
    (local.source.name !== latest.source.name || local.activeFiles?.source !== latest.activeFiles?.source);
  if (!differentChapters && equal(base, local)) return clone(latest);
  if (equal(base, latest) || equal(local, latest)) return clone(local);
  if (Array.isArray(base) && Array.isArray(local) && Array.isArray(latest)) {
    const key = ['id', 'number', 'path'].find(field => [...base, ...local, ...latest].every(item =>
      item && typeof item === 'object' && item[field] !== undefined)
      && [base, local, latest].every(items => new Set(items.map(item => String(item[field]))).size === items.length));
    if (key) {
      const maps = [base, local, latest].map(items => new Map(items.map(item => [String(item[key]), item])));
      const ids = new Set([...latest, ...local].map(item => String(item[key])));
      return [...ids].map(id => mergeProject(maps[0].get(id), maps[1].get(id), maps[2].get(id), trail + '[' + id + ']')).filter(item => item !== undefined);
    }
  }
  if ([base, local, latest].every(value => value && typeof value === 'object' && !Array.isArray(value))) {
    const result = {};
    for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(latest)])) {
      // Selection and derived display fields belong to the saving window.
      if (!trail && ['currentEpisode', 'targetDuration', 'activeFiles', 'outline', 'script', 'shotlist', 'storyboard'].includes(key)) {
        result[key] = clone(local[key]);
      } else if (differentChapters && key === 'source') {
        result.source = mergeSourceSelection(base.source, local.source, latest.source);
      } else if (key === 'updatedAt') result[key] = clone(local[key]);
      else {
        const value = mergeProject(base[key], local[key], latest[key], trail ? trail + '.' + key : key);
        if (value !== undefined) Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
      }
    }
    return result;
  }
  const fieldNames = { title: '项目名称', genre: '题材', status: '制作状态', 'memory.project': '项目记忆',
    'memory.characters': '角色与素材记忆', 'memory.continuity': '剧情连续性记忆' };
  const label = Object.hasOwn(fieldNames, trail) ? fieldNames[trail] : (trail || '项目');
  throw Object.assign(new Error('其他窗口或设备也改了同一项项目资料（' + label + '）。请核对两边的修改。'), { code: 'PROJECT_METADATA_CONFLICT' });
}

function createSerialQueue() {
  const pending = new Map();
  return async (key, action) => {
    const previous = pending.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(action);
    pending.set(key, next);
    try { return await next; }
    finally { if (pending.get(key) === next) pending.delete(key); }
  };
}
if (typeof module === 'object' && module.exports) module.exports = { mergeProject, createSerialQueue };
else root.DirectorProjectSync = { mergeProject };
})(typeof window === 'object' ? window : globalThis);
