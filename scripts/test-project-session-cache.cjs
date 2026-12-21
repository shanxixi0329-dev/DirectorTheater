'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { projectTitleForSelectedFolder, reconcileProjectIndex } = require('../src/project-session-cache');

test('复制旧季项目资料后，以当前选中的季文件夹修正项目名称', () => {
  const folder = '我的崽都不简单第六季';
  assert.equal(projectTitleForSelectedFolder('我的崽第五季', folder), folder);
  assert.equal(projectTitleForSelectedFolder('我的崽第五季', '项目资料'), '我的崽第五季');
});

test('项目名称没有季数冲突时保留用户自定义名称', () => {
  assert.equal(projectTitleForSelectedFolder('九零包租婆', '九零包租婆'), '九零包租婆');
  assert.equal(projectTitleForSelectedFolder('', '我的崽第六季'), '我的崽第六季');
});

test('旧标题没有季数时，也按当前季文件夹修正项目名称', () => {
  assert.equal(projectTitleForSelectedFolder('九零包租婆', '九零包租婆第二季'), '九零包租婆第二季');
  assert.equal(projectTitleForSelectedFolder('九零包租婆第一季', '九零包租婆第二季'), '九零包租婆第二季');
});

test('启动时按路径合并重复项目记录并修正季名称', () => {
  const result = reconcileProjectIndex([
    { id: 'old', title: '九零包租婆', projectPath: 'C:/projects/九零包租婆第二季', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 'new', title: '九零包租婆', projectPath: 'C:/projects/九零包租婆第二季', updatedAt: '2026-01-02T00:00:00Z' },
    { id: 'other', title: '自定义项目', projectPath: 'C:/projects/自定义项目', updatedAt: '2026-01-01T00:00:00Z' }
  ]);
  assert.equal(result.changed, true);
  assert.equal(result.projects.length, 2);
  assert.equal(result.projects.find(item => item.id === 'new').title, '九零包租婆第二季');
});
