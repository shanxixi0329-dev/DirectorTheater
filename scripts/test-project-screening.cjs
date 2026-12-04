'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createProjectScreening } = require('../src/project-screening');
const { decisionCard } = require('../src/project-screening-summary');

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function waitFor(check, message = 'condition was not reached') {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(20);
  }
  throw new Error(message);
}

async function exists(file) {
  try { await fs.access(file); return true; }
  catch { return false; }
}

function createFixture(temporary) {
  const runtimeDirectory = path.join(temporary, 'runtime');
  const userData = path.join(temporary, 'user-data');
  const sourceDirectory = path.join(temporary, 'incoming');
  const firstProject = path.join(temporary, '项目甲');
  const secondProject = path.join(temporary, '项目乙');
  const calls = [];
  return {
    runtimeDirectory, userData, sourceDirectory, firstProject, secondProject, calls,
    async prepare() {
      await fs.mkdir(runtimeDirectory, { recursive: true });
      await fs.writeFile(path.join(runtimeDirectory, 'screening-engine.exe'), 'fixture');
      await fs.mkdir(sourceDirectory, { recursive: true });
      await fs.writeFile(path.join(sourceDirectory, '同名来稿.txt'), '甲的原文');
      await fs.writeFile(path.join(sourceDirectory, '另一部来稿.md'), '# 乙的原文');
      await fs.mkdir(firstProject, { recursive: true });
      await fs.mkdir(secondProject, { recursive: true });
    },
    screening() {
      const fixture = this;
      return createProjectScreening({
        runtimeDirectory,
        userData: () => userData,
        readDocument: async file => fs.readFile(file, 'utf8'),
        writeAtomic: async (file, content, options) => {
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, content, options);
        },
        openPath: async file => { fixture.calls.push({ kind: 'open', file }); },
        spawnWorker: (_executable, args, options) => {
          const child = new EventEmitter();
          const manifest = args[1];
          fixture.calls.push({ kind: 'spawn', manifest, key: options.env.DIRECTOR_SCREENING_API_KEY });
          setTimeout(async () => {
            const directory = path.dirname(manifest);
            if (await exists(path.join(directory, 'cancel'))) {
              await fs.writeFile(path.join(directory, 'worker-result.json'), JSON.stringify({ status: 'cancelled' }));
              child.emit('close', 2);
              return;
            }
            await fs.writeFile(path.join(directory, '报告', 'report.html'), '<h1>初审报告</h1>');
            await fs.writeFile(path.join(directory, '报告', 'summary.json'), JSON.stringify([
              { title: '同名来稿', verdict: 'PASS', quadrant: '抢', pot_avg: 4, feas_avg: 5, flags: [], parse_failed: false }
            ]));
            await fs.writeFile(path.join(directory, '报告', 'adapt_index.html'), '<h1>分季规划</h1>');
            await fs.writeFile(path.join(directory, '报告', 'adapt_同名来稿.html'), '<h1>作品规划</h1>');
            await fs.writeFile(path.join(directory, 'worker-result.json'), JSON.stringify({ status: 'completed' }));
            child.emit('close', 0);
          }, 35);
          return child;
        }
      });
    }
  };
}

test('独立初审记录支持报告、停止、建项种子和并行归档', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'director-screening-test-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const fixture = createFixture(temporary);
  await fixture.prepare();
  const screening = fixture.screening();

  const picked = await screening.select('file', path.join(fixture.sourceDirectory, '同名来稿.txt'));
  const initial = await screening.load();
  assert.equal(initial.installed, true);
  assert.equal(initial.runs.length, 0);
  const id = await screening.start({ sourceId: picked.id, baseUrl: 'http://127.0.0.1:3425/v1', model: 'fixture-model', apiKey: 'secret-key', adapt: true });
  await waitFor(async () => (await screening.details(id)).stage === 'completed');
  const savedOptions = await fs.readFile(path.join(fixture.userData, 'project-screening', 'options.json'), 'utf8');
  assert.equal(JSON.parse(savedOptions).model, 'fixture-model');
  assert.equal(savedOptions.includes('secret-key'), false);
  const details = await screening.details(id);
  assert.equal(details.results[0].verdict, 'PASS');
  assert.equal(details.results[0].recommendation, '优先推荐');
  assert.equal(details.hasAdaptation, true);
  assert.equal((await screening.report(id, undefined, 'report')).name, 'report.html');
  assert.equal((await screening.report(id, undefined, 'adapt_同名来稿.html')).name, 'adapt_同名来稿.html');
  assert.deepEqual(await screening.seed(id), { path: path.join(fixture.userData, 'project-screening', '批次', id, '输入', '同名来稿.txt'), name: '同名来稿.txt' });
  const run = JSON.parse(await fs.readFile(path.join(fixture.userData, 'project-screening', '批次', id, 'run.json'), 'utf8'));
  assert.equal(JSON.stringify(run).includes('secret-key'), false);
  assert.equal(fixture.calls.find(call => call.kind === 'spawn').key, 'secret-key');

  await Promise.all([
    screening.archive(id, { projectPath: fixture.firstProject, title: '项目甲' }),
    screening.archive(id, { projectPath: fixture.secondProject, title: '项目乙' })
  ]);
  const linked = JSON.parse(await fs.readFile(path.join(fixture.userData, 'project-screening', '批次', id, 'run.json'), 'utf8')).linkedProjects;
  assert.equal(linked.length, 2);
  assert.equal((await screening.load(fixture.firstProject)).runs[0].hasReport, true);
  assert.equal((await screening.load(fixture.secondProject)).runs[0].hasReport, true);
  await screening.archive(id, { projectPath: fixture.firstProject, title: '项目甲' });
  await screening.openFolder(id, fixture.firstProject);
  assert.equal(fixture.calls.find(call => call.kind === 'open').file,
    path.join(fixture.firstProject, '08 项目初审', '批次', id));

  const cancelPicked = await screening.select('file', path.join(fixture.sourceDirectory, '另一部来稿.md'));
  const cancelId = await screening.start({ sourceId: cancelPicked.id, baseUrl: 'http://127.0.0.1:3425/v1', model: 'cancel-model' });
  await waitFor(async () => (await screening.details(cancelId)).stage === 'running');
  assert.equal(await screening.cancel(cancelId, true), true);
  assert.equal((await screening.details(cancelId)).stage, 'cancelled');
  await assert.rejects(screening.seed(cancelId), /等初审报告/);

  const removed = path.join(fixture.sourceDirectory, '另一部来稿.md');
  const missingPicked = await screening.select('file', removed);
  await fs.unlink(removed);
  const failedId = await screening.start({ sourceId: missingPicked.id, baseUrl: 'http://127.0.0.1:3425/v1', model: 'failure-fixture' });
  await waitFor(async () => (await screening.details(failedId)).stage === 'failed');
  assert.match((await screening.details(failedId)).error, /重新选择/);
});

test('历史项目初审可读取，报告目标采用白名单', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'director-screening-legacy-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const fixture = createFixture(temporary);
  await fixture.prepare();
  const directory = path.join(fixture.firstProject, '08 项目初审', '批次', '20261203-023040-b7a9affa319d');
  await fs.mkdir(path.join(directory, '报告'), { recursive: true });
  await fs.writeFile(path.join(directory, 'run.json'), JSON.stringify({ version: 1, id: path.basename(directory),
    inputName: '旧稿.txt', name: '旧稿.txt', createdAt: '2026-12-03T02:30:40.000Z' }));
  await fs.writeFile(path.join(directory, '报告', 'report.html'), '<h1>旧报告</h1>');
  const screening = fixture.screening();
  assert.equal((await screening.load(fixture.firstProject)).runs[0].hasReport, true);
  await assert.rejects(screening.report(path.basename(directory), fixture.firstProject, '../run.json'), /找不到/);
  await assert.rejects(screening.report(path.basename(directory), fixture.firstProject, 'constructor'), /找不到/);
  const { url } = await screening.report(path.basename(directory), fixture.firstProject, 'report');
  const response = await screening.loadReportPreview({ url, method: 'GET' });
  const preview = await response.text();
  assert.match(preview, /旧报告/);
  assert.match(preview, /dt-report-table/);
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(await fs.readFile(path.join(directory, '报告', 'report.html'), 'utf8'), '<h1>旧报告</h1>');
  await fs.writeFile(path.join(directory, '报告', 'adapt_旧稿.html'), '<h1>旧分季报告</h1>');
  const detail = await screening.details(path.basename(directory), fixture.firstProject);
  assert.equal(detail.hasAdaptation, true);
  assert.equal(detail.adaptationIndex, false);
  const offTarget = await screening.loadReportPreview({ url: url.replace(/report\.html$/, 'run.json'), method: 'GET' });
  assert.equal(offTarget.status, 404);
  assert.equal((await screening.loadReportPreview({ url: 'director-screening://report/no-token/report.html', method: 'GET' })).status, 404);
});

test('简报从原判定、分章证据与改编意见得出结论，缺失或失败时不推断通过', () => {
  const row = {
    title: '雾桥来稿', verdict: 'REVISE', quadrant: '走量', pot_avg: 3.7, feas_avg: 3.5,
    needs_human_review: true,
    note: '起改章：第1章桥上捡到信。\n主线：从信件找人，主CP为向秋×沈河（有反差）；最大风险：第6章涉嫌胁迫；第9章为支线。',
    evidence: ['章2：无钩，日常收尾。', '章4：失踪的人突然回来，危机悬置。'],
    to_revise: ['补足第6章的整改。']
  };
  const raw = { adapt: { coverage_note: '全本9章，抽读3章。', chapter_checks: [
    { ch: 1, hook: false }, { ch: 2, hook: false }, { ch: 4, hook: true }
  ] } };
  const decision = decisionCard(row, raw);
  assert.deepEqual([decision.feasibility, decision.recommendation, decision.coverage], ['有条件可做', '整改后再决定', '抽查 3/9 章']);
  assert.match(decision.hooks, /第1章.*第4章/);
  assert.doesNotMatch(decision.hooks, /章2/);
  assert.match(decision.strengths, /向秋×沈河/);
  assert.equal(decision.risk, '第6章涉嫌胁迫');
  assert.match(decision.weakness, /3 章中，有 1 章/);
  assert.match(decision.basis, /整改.*走量/);
  assert.match(decision.note, /第9章为支线/);

  assert.equal(decisionCard({ verdict: 'BLOCK', quadrant: '抢' }).recommendation, '不推荐立项');
  assert.equal(decisionCard({ verdict: 'PASS', quadrant: '走量' }).recommendation, '可作备选');
  assert.equal(decisionCard({ verdict: 'PASS', quadrant: '抢', needs_human_review: true }).recommendation, '复核后再决定');
  const missing = decisionCard({ verdict: 'PASS', quadrant: '抢', parse_failed: true });
  assert.equal(missing.recommendation, '暂缓立项');
  assert.equal(missing.verdict, '');
  assert.equal(missing.risk, '');
});
