'use strict';
const path = require('node:path');
// Cache parsed project metadata, never unverified document bytes. The episode
// reader still checks every selected document's on-disk signature.
function createProjectSessionCache({ signature, read, key, maxEntries = 6 }) {
  const entries = new Map();
  const pending = new Map();
  const generations = new Map();
  function invalidate(projectPath) {
    const id = key(projectPath);
    entries.delete(id);
    generations.set(id, (generations.get(id) || 0) + 1);
    pending.delete(id);
  }
  async function load(projectPath) {
    const id = key(projectPath);
    if (pending.has(id)) return pending.get(id);
    const generation = generations.get(id) || 0;
    const operation = (async () => {
      const stamp = await signature(projectPath);
      const cached = entries.get(id);
      if (cached && cached.stamp === stamp) {
        entries.delete(id); entries.set(id, cached);
        return cached.project;
      }
      const project = await read(projectPath);
      if ((generations.get(id) || 0) === generation) {
        entries.delete(id); entries.set(id, { stamp, project });
        while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
      }
      return project;
    })();
    pending.set(id, operation);
    try { return await operation; }
    finally { if (pending.get(id) === operation) pending.delete(id); }
  }
  return { load, invalidate, isLoading: projectPath => pending.has(key(projectPath)),
    clear: () => { for (const id of new Set([...entries.keys(), ...pending.keys()])) invalidate(id); } };
}
function recentProject(project) {
  const result = {};
  for (const field of ['id', 'title', 'projectPath', 'updatedAt', 'createdAt', 'currentEpisode', 'genre', 'status', 'unavailable']) {
    if (project[field] !== undefined) result[field] = project[field];
  }
  return result;
}

const chineseNumerals = new Map([
  ['零', 0], ['〇', 0], ['一', 1], ['二', 2], ['两', 2], ['三', 3], ['四', 4],
  ['五', 5], ['六', 6], ['七', 7], ['八', 8], ['九', 9]
]);
const chineseUnits = new Map([['十', 10], ['百', 100], ['千', 1000], ['万', 10000]]);

function parseChineseNumber(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const char of text) {
    if (chineseNumerals.has(char)) {
      digit = chineseNumerals.get(char);
      continue;
    }
    const unit = chineseUnits.get(char);
    if (!unit) return null;
    if (!digit) digit = 1;
    if (unit === 10000) {
      section = (section + digit) * unit;
      total += section;
      section = 0;
    } else {
      section += digit * unit;
    }
    digit = 0;
  }
  return total + section + digit;
}

function seasonNumber(value) {
  const matches = [...String(value || '').matchAll(/第?\s*(\d+|[零〇一二三四五六七八九十百千万两]+)\s*季/gu)];
  if (!matches.length) return null;
  return parseChineseNumber(matches.at(-1)[1]);
}

function projectTitleForSelectedFolder(currentTitle, selectedRoot) {
  const title = String(currentTitle || '').trim();
  const selected = String(selectedRoot || '').trim();
  if (!selected) return title;
  const folderTitle = path.basename(path.resolve(selected)).trim();
  if (!folderTitle) return title;
  const folderSeason = seasonNumber(folderTitle);
  const titleSeason = seasonNumber(title);
  // The selected project root is the source of truth for an explicitly
  // numbered season. This also covers copied metadata whose old title has no
  // season marker at all, such as "九零包租婆" in "九零包租婆第二季".
  if (folderSeason !== null && (titleSeason === null || folderSeason !== titleSeason)) return folderTitle;
  return title || folderTitle;
}

function projectPathKey(value) {
  return String(value || '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
}

function projectTimestamp(project) {
  const value = Date.parse(project?.updatedAt || project?.createdAt || '');
  return Number.isFinite(value) ? value : 0;
}

function reconcileProjectIndex(projects) {
  const source = Array.isArray(projects) ? projects : [];
  const byPath = new Map();
  let changed = false;
  for (const input of source) {
    if (!input || typeof input !== 'object') continue;
    const key = projectPathKey(input.projectPath);
    if (!key) continue;
    const title = projectTitleForSelectedFolder(input.title, input.projectPath);
    const project = title === String(input.title || '').trim() ? input : { ...input, title };
    if (project !== input) changed = true;
    const previous = byPath.get(key);
    if (!previous) byPath.set(key, project);
    else {
      changed = true;
      if (projectTimestamp(project) >= projectTimestamp(previous)) byPath.set(key, project);
    }
  }
  const result = [...byPath.values()];
  if (result.length !== source.length) changed = true;
  return { projects: result, changed };
}

function relocateProjectReferences(project, previousRoot, selectedRoot) {
  if (!previousRoot || path.resolve(previousRoot).toLowerCase() === path.resolve(selectedRoot).toLowerCase()) return project;
  const paths = new Set(['path', 'localPath', 'filePath', 'outputPath', 'plainTextPath', 'docxPath', 'image']);
  const maps = new Set(['activeFiles', 'folders', 'seedFiles']);
  const text = new Set(['content', 'prompt', 'instruction', 'memory', 'system', 'user', 'assistant']);
  const rebase = value => {
    if (typeof value !== 'string' || !path.isAbsolute(value)) return value;
    const relative = path.relative(previousRoot, value);
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) ? path.join(selectedRoot, relative) : value;
  };
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    for (const [field, child] of Object.entries(value)) {
      if (paths.has(field)) value[field] = rebase(child);
      else if (maps.has(field) && child && typeof child === 'object') {
        for (const item of Object.keys(child)) child[item] = rebase(child[item]);
      } else if (!text.has(field)) visit(child);
    }
  }
  visit(project);
  return project;
}
module.exports = { createProjectSessionCache, recentProject, relocateProjectReferences, projectTitleForSelectedFolder, reconcileProjectIndex };
