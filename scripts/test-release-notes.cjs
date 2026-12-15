'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createReleaseNotes } = require('../src/release-notes');
const notes = require('../src/release-notes.json');
const pkg = require('../package.json');

function fixture(t, returning = true) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-notes-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'src');
  for (const folder of ['renderer', 'workflow-templates']) fs.mkdirSync(path.join(root, folder), { recursive: true });
  const review = path.join(root, 'renderer', 'review-ui.js');
  const state = path.join(directory, 'release-notes-state.json');
  const log = path.join(directory, 'performance-diagnostics.jsonl');
  fs.writeFileSync(review, 'v1');
  if (returning) fs.writeFileSync(log, '');
  return {
    start: (options = {}) => createReleaseNotes({ root, directory, ...options }),
    state, review, log, directory
  };
}

test('the installed version has dated, nonempty, bundled release notes', () => {
  assert.equal(notes.version, pkg.version);
  assert.match(notes.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(notes.changes.length);
  for (const item of [...notes.changes, ...(notes.recent || [])]) {
    assert.ok(item.title.trim() && item.detail.trim());
  }
  assert.ok(pkg.build.files.includes('src/**/*'));
});

test('first install records a baseline silently, with manual access offline', async t => {
  const f = fixture(t, false);
  const first = f.start();
  fs.writeFileSync(f.log, '');
  assert.equal(await first.startup(), null);
  assert.deepEqual(await first.read(), notes);
  assert.equal(await f.start().startup(), null);
});

test('existing installation offers once per session, retries after interruption, and persists dismissal', async t => {
  const f = fixture(t);
  const preferences = path.join(f.directory, 'update-preferences.json');
  fs.writeFileSync(preferences, '{"automatic":false}');
  const first = f.start();
  assert.deepEqual(await Promise.all([first.startup(), first.startup()]), [notes, null]);
  assert.equal(fs.existsSync(f.state), false);
  const retry = f.start();
  assert.deepEqual(await retry.startup(), notes);
  await retry.acknowledge();
  const restart = f.start();
  assert.equal(await restart.startup(), null);
  assert.deepEqual(await restart.read(), notes);
  assert.equal(fs.readFileSync(preferences, 'utf8'), '{"automatic":false}');
});

test('both same-version notes and later releases prompt, a downgrade does not', async t => {
  const f = fixture(t, false);
  await f.start().startup();
  for (const version of [pkg.version, '99.0.0']) {
    const updated = { ...notes, version, changes: [{ title: '改动', detail: '本次更新 ' + version }] };
    const app = f.start({ current: version, notes: updated });
    assert.deepEqual(await app.startup(), updated);
    await app.acknowledge();
    assert.equal(await f.start({ current: version, notes: updated }).startup(), null);
  }
  assert.equal(await f.start().startup(), null);
});

test('an identical repack stays quiet, an undocumented patch lists changed areas even on manual replay', async t => {
  const f = fixture(t, false);
  await f.start({ stamp: () => 'one' }).startup();
  assert.equal(await f.start({ stamp: () => 'two' }).startup(), null);
  fs.writeFileSync(f.review, 'v2');
  const next = f.start({ stamp: () => 'three' });
  const summary = await next.startup();
  assert.match(summary.changes[0].title, /审片与意见/);
  assert.equal(summary.recent, undefined);
  await next.acknowledge();
  const restart = f.start({ stamp: () => 'three' });
  assert.equal(await restart.startup(), null);
  assert.deepEqual(await restart.read(), summary);
});

test('a corrupted receipt can be replaced without touching the project store', async t => {
  const f = fixture(t, false);
  fs.writeFileSync(f.state, '{');
  const project = path.join(f.directory, 'director-theater-store.json');
  fs.writeFileSync(project, '{"projects":[]}');
  const app = f.start();
  assert.deepEqual(await app.startup(), notes);
  await app.acknowledge();
  assert.equal(await f.start().startup(), null);
  assert.equal(fs.readFileSync(project, 'utf8'), '{"projects":[]}');
});

test('a completed local patch can show notes alone or open the workspace, never both reminders', async t => {
  for (const response of [0, 1]) {
    const f = fixture(t);
    const app = f.start();
    let messages = 0;
    const dialog = { async showMessageBox(options) {
      messages++;
      assert.equal(fs.existsSync(f.state), false);
      assert.ok(options.message.includes(pkg.version));
      assert.ok(options.detail.includes(notes.changes[0].detail));
      assert.deepEqual(options.buttons, ['知道了', '打开导演台']);
      return { response };
    } };
    assert.equal(await app.showAfterUpdate(dialog), response === 1);
    assert.equal(await app.startup(), null);
    assert.equal(await f.start().showAfterUpdate(dialog), false);
    assert.equal(await f.start().startup(), null);
    assert.equal(messages, 1);
  }
});

test('a failed notification leaves the next normal startup pending', async t => {
  const f = fixture(t);
  await assert.rejects(f.start().showAfterUpdate({ showMessageBox: () => Promise.reject(Error('unavailable')) }));
  assert.deepEqual(await f.start().startup(), notes);
});
