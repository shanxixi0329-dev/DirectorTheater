'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeProject } = require('../src/workspace-sync');
const { createWorkspaceService } = require('../src/workspace-service');

function chapter(n) {
  const name = n ? '第' + n + '章.txt' : '';
  return {
    id: 'book', projectPath: 'book', currentEpisode: n || 4, title: '测试项目',
    activeFiles: { source: name },
    source: { name, content: n ? '正文' + n : '', updatedAt: n || null,
      files: [{ path: '1.txt' }] },
    episodes: [{ number: 1, sourceBinding: '第1章.txt' }]
  };
}

test('切集与共享项目更新并发，当前原文和路径保持一致，文件列表按路径合并', () => {
  const base = chapter(1), local = chapter(2), remote = chapter(3);
  local.source.files.push({ path: '2.txt' });
  remote.source.files.push({ path: '3.txt' });
  remote.source.workspaceVersion = 'other';
  remote.source.path = remote.activeFiles.source;
  remote.title = '共享版';
  const result = mergeProject(base, local, remote);
  assert.equal(result.title, remote.title);
  assert.deepEqual(result.activeFiles, local.activeFiles);
  assert.deepEqual(result.source, { ...local.source, files: [{path:'1.txt'}, {path:'3.txt'}, {path:'2.txt'}] });
  assert.equal(remote.source.files.length, 2);
});

test('另一窗口切集时，本窗即使仅保存其他资料也不能串章', () => {
  const base = chapter(1), remote = chapter(3);
  for (const local of [chapter(1), { ...chapter(1), genre: '古装' }, chapter(null)]) {
    const result = mergeProject(base, local, remote);
    assert.deepEqual(result.source, local.source);
    assert.deepEqual(result.activeFiles, local.activeFiles);
    assert.equal(result.currentEpisode, local.currentEpisode);
  }
});

test('同一份正文、项目名、绑定和其他共享字段的真实冲突仍需核对', () => {
  for (const edit of [
    (p, text) => { p.source.content = text; },
    (p, text) => { p.title = text; },
    (p, text) => { p.episodes[0].sourceBinding = text; },
    (p, text) => { p.source.notes = text; }
  ]) {
    const local = chapter(1), remote = chapter(1);
    edit(local, '本地'); edit(remote, '共享');
    assert.throws(() => mergeProject(chapter(1), local, remote), { code: 'PROJECT_METADATA_CONFLICT' });
  }
  const local = chapter(2), remote = chapter(3);
  local.source.notes = '甲'; remote.source.notes = '乙';
  assert.throws(() => mergeProject(chapter(1), local, remote), /source.notes/);
});

test('两个窗口分别切集、保存并再次保存，原文文件的外部写入保护仍生效', async () => {
  let latest = chapter(1);
  const service = createWorkspaceService({
    key: value => value, projectByPath: () => latest, outputPath: () => '第1章.txt',
    readDocument: async () => '外部修改', broadcast() {}
  });
  const sender = id => ({ sender: { id } });
  for (const id of [1, 2]) await service.handle('projects:open', [sender(id)], () => latest);
  for (const [id, n] of [[1, 2], [2, 3], [1, 2]]) {
    const args = [sender(id), chapter(n), { deferRemote: id === 1 }];
    const saved = await service.handle('projects:save', args, () => (latest = args[1]));
    assert.deepEqual(saved.source, chapter(n).source);
    assert.equal(saved.activeFiles.source, saved.source.name);
    await service.handle('workspace:accept', [sender(id), saved], () => {});
  }
  await assert.rejects(service.handle('documents:save',
    [sender(1), { project: chapter(1), kind: 'source', content: '本地修改' }],
    () => assert.fail('不应写入')), /本窗草稿已保留/);
});
