'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createProjectScreening } = require('../src/project-screening');

test('项目初审按项目归档，重开时只读取该项目的稿件与报告', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'director-screening-test-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const first = path.join(temporary, '项目甲');
  const second = path.join(temporary, '项目乙');
  const originalDirectory = project => path.join(project, '00 小说原文');
  await fs.mkdir(originalDirectory(first), { recursive: true });
  await fs.mkdir(originalDirectory(second), { recursive: true });
  await fs.writeFile(path.join(originalDirectory(first), '同名来稿.txt'), '甲的原文');
  await fs.writeFile(path.join(originalDirectory(second), '同名来稿.txt'), '乙的原文');

  const opened = [];
  const options = { runtimeDirectory: path.join(temporary, 'runtime'), originalDirectory, openPath: async file => { opened.push(file); } };
  const screening = createProjectScreening(options);
  const screenDir = path.join(first, '08 项目初审');
  const initial = await screening.load(first);
  assert.equal(initial.installed, false);
  assert.deepEqual(initial.sources.map(source => source.name), ['同名来稿.txt']);
  await assert.rejects(fs.stat(screenDir), { code: 'ENOENT' });
  await assert.rejects(screening.start({ projectPath: first, title: '项目甲' }, initial.sources[0].id), /尚未安装/);
  assert.equal((await screening.load(first)).activeId, null);

  const external = path.join(temporary, '备选来稿.md');
  await fs.writeFile(external, '独立来稿');
  const imported = await screening.importSource(first, external);
  assert.equal(await fs.readFile(path.join(first, imported), 'utf8'), '独立来稿');
  assert.equal(await fs.readFile(external, 'utf8'), '独立来稿');
  assert.equal(await screening.importSource(first, path.join(first, imported)), imported);
  assert.notEqual(await screening.importSource(first, external), imported);
  assert.equal((await screening.load(second)).sources.length, 1);

  const id = '20261203-023040-b7a9affa319d';
  const record = path.join(screenDir, '批次', id);
  const reports = path.join(record, '报告');
  await fs.mkdir(reports, { recursive: true });
  await fs.writeFile(path.join(record, 'run.json'), JSON.stringify({ version: 1, id, sourceId: imported, name: '备选来稿.md', createdAt: '2026-12-03T02:30:40.000Z' }));
  await fs.writeFile(path.join(reports, 'report.html'), '<h1>项目甲报告</h1>');
  const reopened = createProjectScreening(options);
  assert.equal((await reopened.load(first)).runs[0].hasReport, true);
  assert.deepEqual((await reopened.load(second)).runs, []);
  await assert.rejects(reopened.open(second, id, 'report'), /还没有初审记录/);
  await assert.rejects(reopened.open(first, '../run', 'report'), /找不到/);
  await assert.rejects(reopened.open(first, id, 'adaptation'), /尚未生成/);
  await reopened.open(first, id, 'report');
  await reopened.open(first, id, 'folder');
  assert.deepEqual(opened, [path.join(reports, 'report.html'), record]);
});
