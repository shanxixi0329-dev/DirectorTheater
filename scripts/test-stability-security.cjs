'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { writeFileAtomically } = require('../src/atomic-fs');
const { createBackgroundDocumentChecks } = require('../src/background-document-checks');

test('writeFileAtomically writes atomically, creates optional .bak, and leaves zero .tmp files', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-atomic-'));
  try {
    const file = path.join(dir, 'sample.json');
    await writeFileAtomically(file, JSON.stringify({ v: 1 }), { backup: true });
    assert.equal(await fs.readFile(file, 'utf8'), '{"v":1}');

    await writeFileAtomically(file, JSON.stringify({ v: 2 }), { backup: true });
    assert.equal(await fs.readFile(file, 'utf8'), '{"v":2}');
    assert.equal(await fs.readFile(`${file}.bak`, 'utf8'), '{"v":1}');

    const entries = await fs.readdir(dir);
    assert.equal(entries.some(name => name.endsWith('.tmp')), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('background-document-checks reuses worker, caches repeated checks, and supersedes stale jobs', async () => {
  const runner = createBackgroundDocumentChecks();
  try {
    const sample = '**1-1 客厅 [内][日]**\n**角色A**：你好。\n';
    const r1 = await runner.run('script', [sample, '“你好。”', {}], 'win-1');
    const r2 = await runner.run('script', [sample, '“你好。”', {}], 'win-1');
    assert.deepEqual(r1, r2);

    const pOld = runner.run('script', ['**1-1 客厅 [内][日]**\n**角色A**：旧版。\n', '“旧版。”', {}], 'win-2');
    const pNew = runner.run('script', ['**1-1 客厅 [内][日]**\n**角色A**：新版。\n', '“新版。”', {}], 'win-2');
    await assert.rejects(pOld, err => err && err.code === 'CHECK_SUPERSEDED');
    const latest = await pNew;
    assert.ok(Array.isArray(latest));
  } finally {
    runner.close();
  }
});

test('security hardening: preload removes openSourceFile and workspace-windows enables sandbox', async () => {
  const preloadSrc = await fs.readFile(path.join(__dirname, '../src/preload.js'), 'utf8');
  const mainSrc = await fs.readFile(path.join(__dirname, '../src/main.js'), 'utf8');
  const windowsSrc = await fs.readFile(path.join(__dirname, '../src/workspace-windows.js'), 'utf8');

  assert.equal(preloadSrc.includes('openSourceFile'), false, 'preload must not expose arbitrary source:open-file');
  assert.equal(mainSrc.includes("ipcMain.handle('source:open-file'"), false, 'main must not register source:open-file');
  assert.doesNotMatch(preloadSrc, /accountStatus:/);
  assert.match(preloadSrc, /aiTiers:/);
  assert.match(preloadSrc, /aiUsage:/);
  assert.match(windowsSrc, /sandbox:\s*true/);
  assert.match(windowsSrc, /contextIsolation:\s*true/);
  assert.match(windowsSrc, /nodeIntegration:\s*false/);
});
