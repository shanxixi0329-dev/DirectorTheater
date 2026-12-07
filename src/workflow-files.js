'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeFileAtomically } = require('./atomic-fs');
const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function inside(project, relative) {
  const root = path.resolve(project.projectPath), dest = path.resolve(root, relative);
  const rel = path.relative(root, dest);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw Error('文件必须保存在当前项目内。');
  return dest;
}
async function read(file) { try { return await fs.readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } }
async function write(file, content) {
  await writeFileAtomically(file, content, 'utf8');
}
async function publish(project, file, content) {
  inside(project, path.relative(project.projectPath, file));
  const before = await read(file);
  let backup = '';
  if (before && before !== content) {
    backup = inside(project, `.ai-director/制作备份/${Date.now()}-${crypto.randomUUID()}/${path.relative(project.projectPath, file)}`);
    await write(backup, before);
  }
  if (before !== content) await write(file, content);
  return { file, backup, hash: hash(content) };
}
function extractBalancedJson(text) {
  const startObj = text.indexOf('{');
  const startArr = text.indexOf('[');
  const candidates = [startObj, startArr].filter(i => i >= 0).sort((a, b) => a - b);
  for (const start of candidates) {
    const open = text[start];
    const close = open === '{' ? '}' : ']';
    let depth = 0, inStr = false, escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth === 0) {
          const slice = text.slice(start, i + 1);
          try { return JSON.parse(slice); } catch { break; }
        }
      }
    }
  }
  return null;
}
function parseJSON(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const clean = (fenced ? fenced[1] : raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(clean); } catch {
    const extracted = extractBalancedJson(clean) ?? extractBalancedJson(raw);
    if (extracted !== null) return extracted;
    throw Error('模型返回的数据不完整，请重试本步骤。原稿没有被替换。');
  }
}
async function listFiles(root) {
  let entries; try { entries = await fs.readdir(root, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const out = [];
  for (const entry of entries) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...await listFiles(file));
    else if (/\.(txt|md|markdown|docx)$/i.test(entry.name)) out.push(file);
  }
  return out.sort((a,b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
}
module.exports = { hash, inside, read, write, publish, parseJSON, listFiles, escapeHTML };
