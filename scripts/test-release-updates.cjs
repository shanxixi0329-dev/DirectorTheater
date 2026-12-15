'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReleaseUpdates, githubFetch, parseRelease, newer } = require('../src/release-updates');

const installer = Buffer.from('test payload');
const hash = crypto.createHash('sha256').update(installer).digest('hex');
const name = 'DirectorTheater-Setup-0.1.20-win-x64.exe';
const manifest = hash + '  ' + name + '\r\n';
const apiUrl = 'https://api.github.com/repos/shanxixi0329-dev/DirectorTheater/releases/latest';
const releases = 'https://github.com/shanxixi0329-dev/DirectorTheater/releases';
const manifestUrl = releases + '/latest/download/SHA256SUMS.txt';
const asset = {
  name, digest: 'sha256:' + hash, state: 'uploaded', size: installer.length,
  browser_download_url: releases + '/download/v0.1.20/' + name
};
const metadata = { tag_name: 'v0.1.20', draft: false, prerelease: false, assets: [asset] };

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
      const data = url === apiUrl ? JSON.stringify(options.metadata ?? metadata)
        : url === manifestUrl ? (options.manifest ?? manifest) : (options.bytes ?? installer);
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

test('API digest is sufficient without the manifest, download stays pinned to this repository', async t => {
  const service = fixture(t, { manifest: 'unreachable', metadata: { ...metadata, assets: [{ name: 'notes.txt' }, asset] } });
  const result = await service.command('check');
  assert.equal(result.phase, 'available');
  assert.equal(result.checkSource, 'api');
  assert.equal(result.latest, '0.1.20');
  assert.equal((await service.command('download')).phase, 'ready');
  assert.deepEqual(service.calls, [apiUrl, asset.browser_download_url]);
});

test('isolated release requests only allow the exact metadata endpoint and trusted asset hosts', () => {
  let filter;
  githubFetch({ fromPartition: () => ({ webRequest: { onBeforeRequest(listener) { filter = listener; } } }) });
  for (const url of [apiUrl, manifestUrl, 'https://release-assets.githubusercontent.com/file']) {
    filter({ url }, result => assert.equal(result.cancel, false));
  }
  for (const url of [apiUrl + '?token=test', apiUrl.replace('DirectorTheater', 'other'), 'http://github.com/file',
    'https://github.com.example.org/file', 'https://user@github.com/file']) {
    filter({ url }, result => assert.equal(result.cancel, true));
  }
});

test('unusable API metadata never supplies a download, validated manifest still works', async t => {
  for (const invalid of [
    { draft: true }, { prerelease: true }, { tag_name: 'v0.1.21' }, { tag_name: 'v0.1.20-beta' },
    { assets: [] }, { assets: [asset, asset] }, { assets: [{ ...asset, digest: null }] },
    { assets: [{ ...asset, digest: 'md5:' + hash }] }, { assets: [{ ...asset, size: 1e10 }] },
    { assets: [{ ...asset, state: 'starter' }] }, { assets: [{ ...asset, browser_download_url: 'https://example.com/installer.exe' }] }
  ]) {
    const service = fixture(t, { metadata: { ...metadata, ...invalid } });
    const result = await service.command('check');
    assert.deepEqual(service.calls, [apiUrl, manifestUrl]);
    assert.equal(result.checkSource, 'manifest');
    assert.equal(result.phase, 'available');
    assert.equal(result.error, '');
  }
});

test('a failed API request falls back immediately with a fresh timeout and no credentials', async t => {
  for (const kind of ['offline','timeout','rate','unreadable','oversized']) {
    const requests = [];
    const service = fixture(t, { async fetch(url, options) {
      requests.push({ url, options });
      if (url === manifestUrl) return new Response(manifest);
      if (kind === 'offline') throw Error('net::ERR_CONNECTION_RESET');
      if (kind === 'timeout') throw new DOMException('timed out', 'TimeoutError');
      if (kind === 'rate') return new Response('', { status: 429 });
      return new Response(kind === 'unreadable' ? 'bad JSON' : 'a'.repeat(262145));
    } });
    await service.check(true);
    assert.equal(service.notices(), 1);
    assert.deepEqual(requests.map(request => request.url), [apiUrl, manifestUrl]);
    assert.equal(requests[0].options.redirect, 'error');
    assert.notEqual(requests[0].options.signal, requests[1].options.signal);
    assert.ok(requests.every(request => request.options.credentials === 'omit' && !request.options.signal.aborted));
    assert.ok(service.events.some(event => event.phase === 'checking' && event.checkSource === 'manifest'));
    assert.equal(service.events.at(-1).phase, 'available');
  }
});

test('two failures report the causes without leaking raw data, retry starts with API again', async t => {
  let online = false;
  const service = fixture(t, { async fetch(url) {
    if (online) return new Response(JSON.stringify(metadata));
    if (url === apiUrl) return new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
    throw Error('net::ERR_TIMED_OUT private detail');
  } });
  const failed = await service.command('check');
  assert.equal(failed.phase, 'error');
  assert.match(failed.error, /请求次数受限.*备用版本清单请求超时/);
  assert.doesNotMatch(failed.error, /private detail/);
  assert.equal(service.notices(), 0);
  assert.equal((await service.command('download')).phase, 'error');
  online = true;
  const retried = await service.command('check');
  assert.equal(retried.checkSource, 'api');
  assert.equal(retried.phase, 'available');
  assert.equal(retried.error, '');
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
  for (const options of [{ metadata: {}, manifest: 'unavailable' }, { redirect: 'https://example.org/file' }]) {
    const service = fixture(t, options);
    const result = await service.command('check');
    assert.equal(result.phase, 'error');
    assert.match(result.error, /版本信息无效/);
    assert.deepEqual(service.calls, [apiUrl, manifestUrl]);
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
