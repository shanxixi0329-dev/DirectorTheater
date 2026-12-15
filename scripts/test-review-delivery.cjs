'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createDirectorService } = require('../src/director-service');
const { createReviewService, timeLabel } = require('../src/review-service');
const { createQualityService } = require('../src/quality-service');
const { protectShots } = require('../src/shot-dialogue');
const { check } = require('../src/production-qa');
const production = require('../src/production');

async function fixture(t) {
  const projectPath = await fs.mkdtemp(path.join(os.tmpdir(), 'review-delivery-'));
  t.after(() => fs.rm(projectPath, { recursive: true, force: true, maxRetries: 5 }));
  const p = { projectPath, currentEpisode: 17, episodes: [{ number: 17 }], title: '测试', verifyReviewVersions: true };
  const folder = path.join(projectPath, '样片'), file = path.join(folder, '第17集.mp4');
  await fs.mkdir(folder);
  // Versioning and locking depend only on bytes. No decoder or external service is required.
  await fs.writeFile(file, 'AAAA');
  const review = createReviewService(), scan = (verifyReviewVersions = true) => review.act(p, { action: 'scan', folder, verifyReviewVersions });
  const videoId = (await scan()).videos[0].id;
  const act = input => review.act(p, { videoId, verifyReviewVersions: true, ...input });
  const director = createDirectorService({ loadDocuments: async () => ({}), loadReview: review.load });
  const confirm = async () => director.save(p, { action: 'stage', stage: 'review', revision: (await director.snapshot(p)).revision });
  return { p, folder, file, review, scan, videoId, act, confirm, director };
}

test('审片版本核验默认关闭，刷新只更新列表且不沿用内容变化判定', async t => {
  const projectPath = await fs.mkdtemp(path.join(os.tmpdir(), 'review-default-'));
  t.after(() => fs.rm(projectPath, { recursive: true, force: true, maxRetries: 5 }));
  const p = { projectPath, currentEpisode: 17, episodes: [{ number: 17 }], title: '测试' };
  const folder = path.join(projectPath, '样片'), file = path.join(folder, '第17集.mp4');
  await fs.mkdir(folder);
  await fs.writeFile(file, 'AAAA');
  const review = createReviewService();
  const first = await review.act(p, { action: 'scan', folder });
  const videoId = first.videos[0].id;
  assert.equal(first.videos[0].contentHash, undefined);
  assert.equal(first.videos[0].unverified, false);
  await review.act(p, { action: 'status', videoId, status: 'passed' });
  const { mtime, atime } = await fs.stat(file);
  await fs.writeFile(file, 'BBBB');
  await fs.utimes(file, atime, mtime);
  const refreshed = await review.act(p, { action: 'scan', folder });
  assert.equal(refreshed.videos[0].id, videoId);
  assert.equal(refreshed.videos[0].status, 'passed');
  assert.equal(refreshed.videos[0].unverified, false);
  assert.equal(refreshed.warnings.length, 0);
  const checked = await review.act(p, { action: 'scan', folder, verifyReviewVersions: true });
  assert.equal(checked.videos[0].id, videoId);
  assert.equal(checked.videos[0].status, 'pending');
  assert.equal(checked.videos[0].unverified, true);
  assert.ok(checked.videos[0].contentHash);
  assert.ok(checked.warnings.length);
});

test('同大小换片不继承审核结论，未刷新也不能确认交付或导出通过报告', async t => {
  const f = await fixture(t);
  await f.act({ action: 'status', status: 'passed' });
  await f.confirm();
  const { mtime, atime } = await fs.stat(f.file);
  await fs.writeFile(f.file, 'BBBB');
  await fs.utimes(f.file, atime, mtime);
  await assert.rejects(f.act({ action: 'status', status: 'passed' }), /变化/);
  await assert.rejects(f.confirm(), /复核/);
  assert.equal((await f.review.exportReport(f.p, { scope: 'passed', verifyReviewVersions: true })).videoCount, 0);
  const db = await f.scan(), fresh = db.videos.find(v => !v.missing);
  assert.equal(fresh.status, 'pending');
  assert.notEqual(fresh.id, f.videoId);
  assert.equal(db.videos.find(v => v.id === f.videoId).missing, true);
  await assert.rejects(f.act({ action: 'status', status: 'passed' }), /换版/);
  await f.act({ action: 'status', status: 'passed', videoId: fresh.id });
  const stage = snapshot => snapshot.stages.find(s => s.id === 'review').status;
  assert.equal(stage(await f.director.snapshot(f.p)), 'stale');
  assert.equal(stage(await f.confirm()), 'confirmed');
  assert.equal((await f.review.exportReport(f.p, { scope: 'passed', includeHistory: true, verifyReviewVersions: true })).videoCount, 1);
});

test('改名只重绑唯一匹配，出现相同内容的多个候选时保留历史意见', async t => {
  const f = await fixture(t);
  await f.act({ action: 'note', seconds: 0, text: '动作衔接' });
  const renamed = path.join(f.folder, '重命名.mp4');
  await fs.rename(f.file, renamed);
  const first = await f.scan();
  assert.equal(first.videos[0].id, f.videoId);
  assert.equal(first.videos[0].path, renamed);
  assert.equal(first.videos[0].openCount, 1);
  await fs.rename(renamed, f.file);
  await fs.copyFile(f.file, path.join(f.folder, '另一份.mp4'));
  const next = await f.scan();
  assert.ok(next.warnings.length);
  assert.equal(next.videos.find(v => v.id === f.videoId).missing, true);
  assert.ok(next.videos.filter(v => !v.missing).every(v => !v.openCount && v.status === 'pending'));
  assert.equal((await f.review.exportReport(f.p, { scope: 'issues', includeHistory: true })).count, 1);
});

test('两个独立进程同时各写 20 条意见，40 个成功 ID 全部可回读', async t => {
  const f = await fixture(t);
  const code = `
    const service = require(process.argv[1]).createReviewService();
    const p = {projectPath:process.argv[2]}, videoId = process.argv[3];
    (async () => {
      const ids = [];
      for (let i=0;i<20;i++) {
        const result=await service.act(p,{action:'note',videoId,seconds:i,text:process.argv[4]+i});
        ids.push(result.savedNoteId);
      }
      console.log(JSON.stringify(ids));
    })().catch(e=>{console.error(e);process.exitCode=1;});
  `;
  const results = await Promise.all(['甲', '乙'].map(prefix => promisify(execFile)(process.execPath,
    ['-e', code, require.resolve('../src/review-service'), f.p.projectPath, f.videoId, prefix],
    { windowsHide: true, timeout: 30000 })));
  const ids = results.flatMap(r => JSON.parse(r.stdout)), { notes } = await f.review.load(f.p);
  assert.equal(new Set(ids).size, 40);
  assert.equal(new Set(notes.map(n => n.text)).size, 40);
  assert.deepEqual(notes.map(n => n.id).sort(), ids.sort());
});

test('重试不重复建意见，过期的编辑、解决与删除均被拦截', async t => {
  const f = await fixture(t);
  const input = { action: 'note', operationId: '一次提交', text: '旧意见', seconds: 1.25 };
  const saved = (await f.act(input)).notes[0];
  const replay = await f.act(input);
  assert.equal(replay.notes.length, 1);
  assert.equal(replay.savedNoteId, saved.id);
  const edit = { id: saved.id, updatedAt: saved.updatedAt };
  await f.act({ ...edit, action: 'note', seconds: 1, text: '新意见' });
  for (const action of ['resolve', 'delete', 'note']) {
    await assert.rejects(f.act({ ...edit, action, resolved: true, text: '覆盖' }), /更新|刷新/);
  }
  const { notes } = await f.review.load(f.p);
  assert.equal(notes[0].text, '新意见');
  assert.equal(notes[0].resolved, false);
  assert.equal(timeLabel(59.999), '00:01:00.00');
  assert.equal(timeLabel(3599.999), '01:00:00.00');
});

const head = '|镜号|时长|景别|摄法|拍摄角度|构图|画面内容|台词|音效|入镜角色|场景|时间地点|\n|' + '--|'.repeat(12) + '\n';
const row = (id, text) => `|${id}|2秒|近景|固定|平视|居中|看窗外|${text}|无|甲|书房|日内|`;
const table = head + row(1, '甲（V.O.）：好。') + '\n' + row(2, '无');
test('整表逐字锁定镜序、台词和发声标记，无法核对时不放行', () => {
  protectShots(table, table.replaceAll('看窗外', '转身看门口'));
  for (const changed of [
    table.replace('甲（', '乙（'), table.replace('好。', '好！'), table.replace('V.O.', 'O.S.'),
    table.replace('|1|', '|2|'), table.split('\n').slice(0,-1).join('\n'),
    head + row(2,'无') + '\n' + row(1,'甲（V.O.）：好。'), table.replace('台词', '备注'), '无法解析'
  ]) assert.throws(() => protectShots(table, changed), /台词|镜号/);
});

test('保存后的候选被改词时拒绝应用，缺材料明确标为未完成', async t => {
  const { p } = await fixture(t);
  const file = path.join(p.projectPath, '分镜.md');
  await fs.writeFile(file, table);
  p.activeFiles = {shotlist:file};
  p.aiRunner = {provider:'magpie', baseUrl:'http://127.0.0.1:3425/v1', model:'codex/mock'};
  const svc = createQualityService({
    readDocument: f => fs.readFile(f,'utf8'), saveDocument: assert.fail,
    complete: async () => ({content: JSON.stringify({content:table.replace('看窗外','看门口'),changes:['画面']})})
  });
  const report = await svc.check(p, {kind:'shotlist',content:table,persist:false,settings:{items:['dialogue'],semantic:false}});
  assert.equal(report.incomplete, true);
  const candidate = await svc.propose(p,report);
  candidate.content = candidate.content.replace('V.O.', 'O.S.');
  await fs.writeFile(path.join(p.projectPath,'检查报告',`候选-${candidate.id}.json`),JSON.stringify(candidate));
  await assert.rejects(svc.apply(p,candidate.id),/镜 1/);
  assert.equal(await fs.readFile(file,'utf8'),table);
});

test('制作台逐句按序匹配，保留原行号，允许同人连续拆句', () => {
  const script = '对应小说章节：第17章\n预计时长：120秒\n正文剧本：\n甲：好。别走。\n乙：好。';
  const shotlist = head + [row(1,'甲：好。'),row(2,'甲：别走。'),row(3,'乙：好。')].join('\n');
  const result = check({script,shotlist});
  assert.equal(result.counts.dialogues, 2);
  assert.deepEqual(result.findings, []);
  const wrong = check({script,shotlist:shotlist.replace('甲：别走。','乙（O.S.）：别走。')});
  assert.ok(wrong.findings.some(f => f.category==='发声人' && f.location.includes('第4行')));
  assert.ok(wrong.findings.some(f => f.category==='V.O./O.S.'));
});

test('制作台上下集同步、导出和重新打开互不覆盖', async t => {
  const { p } = await fixture(t);
  p.episodes = [{number:17,part:'上'},{number:17.5,part:'下'}];
  const service = production.createService();
  for (const { number, part } of p.episodes) {
    p.currentEpisode = number;
    p.script = {content:part};
    const act = async action => service.act(p, {action,episode:number,revision:(await service.load(p)).revision});
    await act('sync');
    const result = await act('export');
    const data = JSON.parse(await fs.readFile(path.join(result.outputPath,'制作记录.json'),'utf8'));
    assert.equal(data.episode.documents.script.content, part);
  }
  const db = await production.createService().load(p);
  assert.deepEqual([db.episodes[17],db.episodes[17.5]].map(ep=>ep.documents.script.content),['上','下']);
  await assert.rejects(service.act(p,{action:'sync',episode:17,revision:db.revision}),/当前集/);
});
