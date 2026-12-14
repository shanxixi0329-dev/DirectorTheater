'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReleaseUpdates, parseRelease, newer } = require('../src/release-updates');

const installer = Buffer.from('test payload');
const hash = crypto.createHash('sha256').update(installer).digest('hex');
const name = 'DirectorTheater-Setup-0.1.20-win-x64.exe';
const manifest = hash + '  ' + name + '\r\n';

function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-release-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls = [], events = [], opened = [];
  let notices = 0;
  const config = {
    current: '0.1.19', directory, canInstall: true, publish: state => events.push(state),
    notify: () => notices++,
    shell: { openPath: file => { opened.push(file); return ''; }, openExternal: url => opened.push(url) },
    async fetch(url, { signal }) {
      calls.push(url);
      const data = url.endsWith('.txt') ? (options.manifest ?? manifest) : (options.bytes ?? installer);
      if (options.disconnectOnce && calls.length === 2) throw Error('connection dropped');
      if (options.hang && url.endsWith('.exe')) {
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      }
      const response = new Response(data, { headers: { 'content-length': String(Buffer.byteLength(data)) } });
      Object.defineProperty(response, 'url', { value: options.redirect || url });
      return response;
    }, ...options
  };
  return { ...createReleaseUpdates(config), calls, events, opened, directory, notices: () => notices,
    restart: () => createReleaseUpdates(config) };
}

test('stable numeric versions only, unambiguous Windows x64 release', () => {
  assert.deepEqual(parseRelease('\ufeff' + manifest), { hash, name, version: '0.1.20' });
  assert.equal(newer('0.1.10', '0.1.9'), true);
  for (const version of ['0.1.19', '0.1.18', '0.1.20-beta', '0.2', '0.01.22']) {
    assert.equal(newer(version, '0.1.19'), false);
  }
  for (const text of [manifest.repeat(2), manifest.replace(name, '../' + name), manifest.slice(1),
    manifest.replace('win-x64', 'Pro-1Year-win-x64')]) assert.throws(() => parseRelease(text));
});

test('automatic notice once per version, opt-out persists and manual check still works', async t => {
  const service = fixture(t);
  await service.check(true);
  await service.check(true);
  assert.equal(service.notices(), 1);
  await service.command('disable');
  const restarted = service.restart();
  await restarted.check(true);
  assert.equal(service.calls.length, 2);
  assert.equal((await restarted.command('check')).phase, 'available');
  assert.equal(service.notices(), 1);
  await restarted.command('manual');
  assert.deepEqual(service.opened, ['https://github.com/shanxixi0329-dev/DirectorTheater/releases/latest']);
});

test('same and older releases never download or launch', async t => {
  for (const current of ['0.1.20', '0.2.0']) {
    const service = fixture(t, { current });
    assert.equal((await service.command('check')).phase, 'current');
    await service.command('download');
    await service.command('schedule');
    await service.installOnExit();
    assert.equal(service.calls.length, 1);
    assert.deepEqual(service.opened, []);
  }
});

test('download pinned to version, verify, schedule explicitly and allow cancellation', async t => {
  const service = fixture(t);
  await service.check();
  assert.equal((await service.command('download')).phase, 'ready');
  assert.ok(service.calls[1].endsWith('/download/v0.1.20/' + name));
  assert.ok(service.events.some(e => e.received === installer.length));
  await service.installOnExit();
  await service.command('schedule');
  await service.command('unschedule');
  await service.installOnExit();
  assert.deepEqual(service.opened, []);
  await service.command('schedule');
  await service.installOnExit();
  assert.deepEqual(service.opened, [path.join(service.directory, 'updates', name)]);
});

test('reject invalid manifest, foreign responses, corrupt or modified packages', async t => {
  for (const options of [{ manifest: 'unavailable' }, { redirect: 'https://example.org/file' }]) {
    const service = fixture(t, options);
    assert.equal((await service.command('check')).phase, 'error');
  }
  const broken = fixture(t, { bytes: 'broken' });
  await broken.check();
  assert.match((await broken.command('download')).error, /校验失败/);
  assert.deepEqual(fs.readdirSync(path.join(broken.directory, 'updates')), []);
  const service = fixture(t);
  await service.check();
  await service.command('download');
  await service.command('schedule');
  fs.writeFileSync(path.join(service.directory, 'updates', name), 'changed');
  await assert.rejects(service.installOnExit(), /已变更/);
  assert.deepEqual(service.opened, []);
});

test('retry a dropped GitHub connection once before reading the installer', async t => {
  const service = fixture(t, { disconnectOnce: true });
  await service.check();
  assert.equal((await service.command('download')).phase, 'ready');
  assert.equal(service.calls.length, 3);
  assert.equal(service.calls[1], service.calls[2]);
});

test('local builds cannot launch the public installer', async t => {
  const service = fixture(t, { canInstall: false });
  await service.check();
  await service.command('download');
  assert.equal((await service.command('schedule')).phase, 'ready');
  await service.installOnExit();
  assert.deepEqual(service.opened, []);
});

test('deduplicate and abort download without leaving a partial file', { timeout: 4000 }, async t => {
  const service = fixture(t, { hang: true });
  await service.check();
  const pending = service.command('download');
  while (service.calls.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  await service.command('download');
  await service.command('cancel');
  assert.match((await pending).error, /已取消/);
  assert.equal(service.calls.length, 2);
  assert.deepEqual(fs.readdirSync(path.join(service.directory, 'updates')), []);
});
