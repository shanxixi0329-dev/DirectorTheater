const path = require('path');
const fs = require('fs/promises');
const { existsSync, readFileSync } = require('fs');
const crypto = require('crypto');

async function writeAtomicSelfContained(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(tempPath, content, 'utf8');
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try { await fs.rename(tempPath, filePath); return; }
      catch (err) {
        if (!['EACCES', 'EBUSY', 'EPERM'].includes(err?.code) || attempt === 5) throw err;
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

function resolveContentKey() {
  const envHex = String(process.env.DIRECTOR_THEATER_TEMPLATE_KEY || '').trim();
  if (/^[a-f0-9]{64}$/i.test(envHex)) return Buffer.from(envHex, 'hex');
  const keyFile = path.join(__dirname, 'templates', '.key');
  if (existsSync(keyFile)) {
    try {
      const fileHex = readFileSync(keyFile, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(fileHex)) return Buffer.from(fileHex, 'hex');
    } catch { /* Treat unreadable key file as absent. */ }
  }
  return null;
}

const contentKey = resolveContentKey();
let customTemplateDir = null;
let cachedCatalogList = null;

function invalidateCatalogCache() {
  cachedCatalogList = null;
}

function setCustomTemplateDir(dir) {
  customTemplateDir = dir ? path.resolve(String(dir)) : null;
  invalidateCatalogCache();
}

function getCustomTemplateDir() {
  return customTemplateDir;
}

function customTemplatePath(id) {
  if (!customTemplateDir || !id) return null;
  const safeId = String(id).replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeId) return null;
  return path.join(customTemplateDir, `${safeId}.md`);
}

const CATALOG = Object.freeze([
  { id: 'duration-1.0', category: 'planning', slot: 'duration', label: '短剧时长配置 1.0', fileName: '小说原文生成短剧时长配置提示词 1.0.md' },
  { id: 'outline-1.0', category: 'planning', slot: 'seriesOutline', label: 'AI漫剧全剧大纲 1.0', fileName: '小说原文生成AI漫剧全剧大纲提示词 1.0.md' },
  { id: 'script-6.0', category: 'script', slot: 'script', label: '原文生成剧本 6.0 精简生产版', fileName: '原文生成剧本_6.0_精简生产版（居导）.md', default: true },
  { id: 'script-6.1', category: 'script', slot: 'script', label: '原文生成剧本 6.1 深度思考版', fileName: '原文生成剧本_6.1_深度思考生产版.md' },
  { id: 'shotlist-9.16', category: 'shotlist', slot: 'shotlist', label: '剧本转分镜 9:16（竖屏默认）', fileName: '剧本转分镜9.16.md', default: true },
  { id: 'shotlist-16.9', category: 'shotlist', slot: 'shotlist', label: '剧本转分镜 16:9', fileName: '剧本转分镜16.9.md' },
  { id: 'shotlist-16.9-exaggerated', category: 'shotlist', slot: 'shotlist', label: '剧本转分镜 16:9 夸张表现版', fileName: '剧本转分镜16.9_夸张表现版.md' },
  { id: 'prompt-30', category: 'prompt', slot: 'prompt30', label: '分镜转提示词 30秒（默认）', fileName: '分镜转提示词30s.md', default: true },
  { id: 'prompt-30-exaggerated', category: 'prompt', slot: 'prompt30', label: '分镜转提示词 30秒 夸张表现版', fileName: '分镜转提示词30s_夸张表现版.md' },
  { id: 'prompt-15', category: 'prompt', slot: 'prompt15', label: '分镜转提示词 15秒', fileName: '分镜转提示词15s.md', default: true }
]);

function descriptor(item) {
  const customPath = customTemplatePath(item.id);
  const customized = Boolean(customPath && existsSync(customPath));
  return {
    id: item.id,
    category: item.category,
    slot: item.slot,
    label: item.label,
    name: item.fileName,
    path: path.join(__dirname, 'templates', `${item.fileName}.dtp`),
    customPath: customized ? customPath : '',
    customized,
    builtin: true,
    encrypted: true
  };
}

function listBuiltinTemplates() {
  if (!contentKey) return [];
  if (cachedCatalogList) return cachedCatalogList.map(item => ({ ...item }));
  cachedCatalogList = CATALOG.map(descriptor).filter(item => existsSync(item.path));
  return cachedCatalogList.map(item => ({ ...item }));
}

function builtinTemplateById(id) {
  return listBuiltinTemplates().find(item => item.id === id) || null;
}

function builtinDefaults() {
  const output = { promptMode: '30' };
  for (const item of listBuiltinTemplates()) {
    if (item.category === 'planning' || CATALOG.find(entry => entry.id === item.id)?.default) {
      output[item.slot] = item;
    }
  }
  return output;
}

async function decryptTemplateFile(filePath) {
  if (!contentKey) throw new Error('当前版本请使用自行导入的要求文件。');
  const payload = await fs.readFile(filePath);
  if (payload.subarray(0, 4).toString('ascii') !== 'DTP1' || payload.length < 33) throw new Error('内置提示词文件已损坏。');
  const iv = payload.subarray(4, 16);
  const tag = payload.subarray(16, 32);
  const encrypted = payload.subarray(32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', contentKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

async function readBuiltinTemplate(id) {
  const selected = builtinTemplateById(id);
  if (!selected) throw new Error('没有找到这份内置提示词。');
  const originalContent = await decryptTemplateFile(selected.path);
  const customPath = customTemplatePath(selected.id);
  if (customPath && existsSync(customPath)) {
    const customContent = await fs.readFile(customPath, 'utf8');
    if (String(customContent || '').trim()) {
      return {
        template: { ...selected, customized: true, customPath },
        content: customContent,
        originalContent,
        customized: true
      };
    }
  }
  return {
    template: { ...selected, customized: false, customPath: '' },
    content: originalContent,
    originalContent,
    customized: false
  };
}

async function saveCustomBuiltinTemplate(id, content) {
  const selected = builtinTemplateById(id);
  if (!selected) throw new Error('没有找到这份内置提示词。');
  if (!customTemplateDir) throw new Error('当前环境未配置本地自定义提示词目录。');
  const text = String(content ?? '').replace(/\r\n/g, '\n');
  if (!text.trim()) throw new Error('提示词正文不能为空；如需还原请点击「恢复原版默认」。');
  const originalContent = await decryptTemplateFile(selected.path);
  const customPath = customTemplatePath(selected.id);
  if (text.replace(/\r\n/g, '\n') === originalContent.replace(/\r\n/g, '\n')) {
    await fs.rm(customPath, { force: true });
    invalidateCatalogCache();
    return {
      template: { ...selected, customized: false, customPath: '' },
      content: originalContent,
      originalContent,
      customized: false
    };
  }
  await writeAtomicSelfContained(customPath, text);
  invalidateCatalogCache();
  return {
    template: { ...selected, customized: true, customPath },
    content: text,
    originalContent,
    customized: true
  };
}

async function resetCustomBuiltinTemplate(id) {
  const selected = builtinTemplateById(id);
  if (!selected) throw new Error('没有找到这份内置提示词。');
  const customPath = customTemplatePath(selected.id);
  if (customPath) await fs.rm(customPath, { force: true });
  invalidateCatalogCache();
  const originalContent = await decryptTemplateFile(selected.path);
  return {
    template: { ...selected, customized: false, customPath: '' },
    content: originalContent,
    originalContent,
    customized: false
  };
}

async function materializeBuiltinTemplate(id, targetRoot) {
  const result = await readBuiltinTemplate(id);
  const directory = path.join(targetRoot, 'director-theater-templates');
  await fs.mkdir(directory, { recursive: true });
  const outputPath = path.join(directory, result.template.name);
  await fs.writeFile(outputPath, result.content, 'utf8');
  return { ...result.template, path: outputPath, materialized: true };
}

module.exports = {
  CATALOG,
  setCustomTemplateDir,
  getCustomTemplateDir,
  listBuiltinTemplates,
  builtinTemplateById,
  builtinDefaults,
  decryptTemplateFile,
  readBuiltinTemplate,
  saveCustomBuiltinTemplate,
  resetCustomBuiltinTemplate,
  materializeBuiltinTemplate
};
