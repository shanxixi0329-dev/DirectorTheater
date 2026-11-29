'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const aiCore = require('../src/ai-core');
const { extractLicenseToken } = require('../src/membership-service');
const { buildQueueFromAssetsRegistry } = require('../src/codex-queue-service');
const { createAutomationService } = require('../src/automation-service');
const { CATALOG } = require('../src/template-library');
const { createApiService } = require('../src/api-integration');

test('extractLicenseToken extracts DT1 token embedded inside WeChat chat text', () => {
  const sample = 'DT1.eyJwcm9kdWN0IjoiZGlyZWN0b3ItdGhlYXRlciJ9.abc123_-XYZ';
  assert.equal(extractLicenseToken(`你好，这是你的永久激活码：${sample} 直接复制激活就行`), sample);
  assert.equal(extractLicenseToken(`  ${sample}\r\n  `), sample);
  assert.equal(extractLicenseToken(''), '');
});

test('ai-core accepts local Magpie gateway without API key while remote providers still require API key', () => {
  const magpieCfg = aiCore.normalizeRunnerConfig({
    aiRunner: { provider: 'magpie', baseUrl: 'http://127.0.0.1:3425/v1', model: 'codex/gpt-6.2-sol', apiKey: '' }
  });
  assert.deepEqual(aiCore.configProblems(magpieCfg), []);

  const deepseekCfg = aiCore.normalizeRunnerConfig({
    aiRunner: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', apiKey: '' }
  });
  assert.ok(aiCore.configProblems(deepseekCfg).some(msg => msg.includes('API Key')));
});

test('buildQueueFromAssetsRegistry builds layered L0 parent and L1 child references', () => {
  const registry = {
    assets: [
      {
        id: 'C001', type: 'character', name: '林青', episodes: [1, 2],
        variants: [
          { name: '居家常服', prompt: '年轻女子居家常服白底三联', episodes: [1, 2] },
          { name: '雨夜风衣', prompt: '年轻女子雨夜风衣白底三联', episodes: [2] }
        ]
      },
      {
        id: 'S001', type: 'scene', name: '老茶馆', episodes: [1],
        variants: [
          { name: '正打空景', prompt: '九十年代老茶馆正打空景', episodes: [1] },
          { name: '空间四视图', prompt: '九十年代老茶馆空间四视图', episodes: [1] }
        ]
      },
      {
        id: 'P001', type: 'prop', name: '旧怀表', episodes: [1],
        variants: [{ name: '特写', prompt: '黄铜旧怀表白底特写', episodes: [1] }]
      }
    ]
  };
  const queue = buildQueueFromAssetsRegistry(registry, { projectTitle: '测试剧' });
  assert.equal(queue.schemaVersion, 1);
  assert.equal(queue.jobs.length, 5);
  const charBase = queue.jobs.find(j => j.id === 'C001-base');
  const charChild = queue.jobs.find(j => j.id === 'C001-v2');
  assert.deepEqual(charBase.references, []);
  assert.deepEqual(charChild.references, ['C001-base']);
  const sceneChild = queue.jobs.find(j => j.id === 'S001-v2');
  assert.deepEqual(sceneChild.references, ['S001-base']);
});

test('automation-service runs assetImages stage and invokes runAssetImages hook', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-auto-img-'));
  try {
    await fs.mkdir(path.join(root, '00 小说原文'), { recursive: true });
    await fs.mkdir(path.join(root, '03 剧本'), { recursive: true });
    await fs.writeFile(path.join(root, '00 小说原文', '1集.txt'), '第1章 雨夜来信\n林青在老茶馆打开旧怀表。', 'utf8');
    await fs.writeFile(path.join(root, '03 剧本', '1集.txt'), '1-1 老茶馆 [内] [夜]\n林青：信到了。', 'utf8');
    const calls = [];
    const svc = createAutomationService({
      readDocument: f => fs.readFile(f, 'utf8'),
      readTemplate: async () => '',
      quality: { check: async () => ({ blocked: false, issues: [] }), cancel: () => {} },
      runAssetImages: async (_proj, payload) => {
        calls.push(payload);
        return { batchId: `auto-ep${payload.episode}`, total: 1, staged: 1 };
      }
    });
    const project = {
      title: '自动化联动测试',
      projectPath: root,
      currentEpisode: 1,
      episodes: [{ number: 1, activeFiles: { source: path.join(root, '00 小说原文', '1集.txt'), script: path.join(root, '03 剧本', '1集.txt') } }],
      activeFiles: { source: path.join(root, '00 小说原文', '1集.txt'), script: path.join(root, '03 剧本', '1集.txt') }
    };
    const job = await svc.run(project, { start: 1, end: 1, stages: ['assetImages'], imageProvider: 'magpie', imageModel: 'codex/gpt-image-2' });
    assert.equal(job.status, 'done');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].episode, 1);
    assert.equal(calls[0].options.imageProvider, 'magpie');
    assert.equal(calls[0].options.imageModel, 'codex/gpt-image-2');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('template-library defaults vertical 9:16 shotlist and supports custom save/override/reset', async () => {
  const shotDefault = CATALOG.find(item => item.category === 'shotlist' && item.default);
  assert.equal(shotDefault?.id, 'shotlist-9.16');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-tpl-custom-'));
  const customDir = path.join(tmpRoot, 'custom');
  const fakeSrcDir = path.join(tmpRoot, 'src');
  const fakeTplDir = path.join(fakeSrcDir, 'templates');
  try {
    await fs.mkdir(fakeTplDir, { recursive: true });
    await fs.copyFile(path.join(__dirname, '../src/template-library.js'), path.join(fakeSrcDir, 'template-library.js'));
    const crypto = require('node:crypto');
    const key = crypto.randomBytes(32);
    await fs.writeFile(path.join(fakeTplDir, '.key'), key.toString('hex'), 'utf8');
    const factoryText = '# 原版测试剧本提示词\n严格遵循默认结构。';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(factoryText, 'utf8'), cipher.final()]);
    const payload = Buffer.concat([Buffer.from('DTP1', 'ascii'), iv, cipher.getAuthTag(), encrypted]);
    const scriptEntry = CATALOG.find(item => item.id === 'script-6.0');
    await fs.writeFile(path.join(fakeTplDir, `${scriptEntry.fileName}.dtp`), payload);

    const tplLib = require(path.join(fakeSrcDir, 'template-library.js'));
    tplLib.setCustomTemplateDir(customDir);
    const initial = await tplLib.readBuiltinTemplate('script-6.0');
    assert.equal(initial.customized, false);
    assert.equal(initial.content, factoryText);

    const editedText = '# 我自定义的剧本提示词\n每集必须控制在180秒以内。';
    const saved = await tplLib.saveCustomBuiltinTemplate('script-6.0', editedText);
    assert.equal(saved.customized, true);
    assert.equal(saved.content, editedText);

    const reloaded = await tplLib.readBuiltinTemplate('script-6.0');
    assert.equal(reloaded.customized, true);
    assert.equal(reloaded.content, editedText);
    assert.equal(reloaded.originalContent, factoryText);
    assert.equal(tplLib.listBuiltinTemplates().find(x => x.id === 'script-6.0')?.customized, true);

    const reset = await tplLib.resetCustomBuiltinTemplate('script-6.0');
    assert.equal(reset.customized, false);
    assert.equal(reset.content, factoryText);
    assert.equal(tplLib.listBuiltinTemplates().find(x => x.id === 'script-6.0')?.customized, false);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('api-integration ignores disabled ruleDocuments and respects enabled explicit choice', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-api-rules-'));
  try {
    await fs.mkdir(path.join(root, '00 小说原文'), { recursive: true });
    await fs.mkdir(path.join(root, '07 AI规则与记忆'), { recursive: true });
    await fs.writeFile(path.join(root, '00 小说原文', '1集.txt'), '第1章 测试原文内容。', 'utf8');
    const junkRule = path.join(root, '07 AI规则与记忆', '随便放的杂项笔记.txt');
    const chosenRule = path.join(root, '07 AI规则与记忆', '我的剧本规范.txt');
    await fs.writeFile(junkRule, '这是杂项笔记，不应该被自动当成提示词。', 'utf8');
    await fs.writeFile(chosenRule, '这是明确选中的剧本规范。', 'utf8');

    const svc = createApiService({
      readTextDocument: f => fs.readFile(f, 'utf8'),
      archiveReply: async () => ({}),
      onEvent: () => {}
    });
    const project = {
      title: '规则测试项目',
      projectPath: root,
      currentEpisode: 1,
      episodes: [{ number: 1 }],
      ruleDocuments: [
        { id: 'r1', name: '我的剧本规范.txt', path: chosenRule, category: 'script', enabled: true },
        { id: 'r2', name: '随便放的杂项笔记.txt', path: junkRule, category: 'script', enabled: false }
      ],
      workflowTemplates: {}
    };
    const preview = await svc.preview(project, 'script', 1, '', true);
    assert.deepEqual(preview.ruleNames, ['我的剧本规范.txt']);
    assert.ok(preview.system.includes('这是明确选中的剧本规范。'));
    assert.ok(!preview.system.includes('这是杂项笔记'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
