'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { signLeasePayload, verifyLeaseToken } = require('../src/account-core');
const { resolveEntitlements, checkQuotaAllowance } = require('../src/entitlement-core');
const { createAccountService, isLocalServerUrl, isSecureServerUrl } = require('../src/account-service');

function generateTestKeyPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
}

test('DT2 signed lease verifies validly, enforces device binding, clock rollback, and offline grace expiry', () => {
  const { publicKey, privateKey } = generateTestKeyPair();
  const now = Date.now();
  const payload = {
    product: 'director-theater',
    version: 2,
    accountId: 'usr_001',
    accountLabel: 'director@example.com',
    deviceId: 'DT-AAAAAA-BBBBBB-CCCCCC-DDDDDD',
    plan: 'pro',
    issuedAt: new Date(now).toISOString(),
    serverTime: new Date(now).toISOString(),
    leaseExpiresAt: new Date(now + 14 * 86400000).toISOString(),
    planExpiresAt: new Date(now + 365 * 86400000).toISOString(),
    quota: { monthlyTokenLimit: 100000, monthlyTokensUsed: 12000 }
  };
  const token = signLeasePayload(payload, privateKey);

  // Valid on bound device
  const ok = verifyLeaseToken(token, publicKey, 'DT-AAAAAA-BBBBBB-CCCCCC-DDDDDD', now + 1000);
  assert.equal(ok.valid, true);
  assert.equal(ok.plan.id, 'pro');
  assert.equal(ok.entitlements.capabilities.builtinTemplates, true);
  assert.equal(ok.graceWarning, false);

  // Tampered payload rejected
  const parts = token.split('.');
  const fakePayload = Buffer.from(JSON.stringify({ ...payload, plan: 'lifetime' })).toString('base64url');
  const tampered = verifyLeaseToken(`${parts[0]}.${fakePayload}.${parts[2]}`, publicKey, payload.deviceId, now + 1000);
  assert.equal(tampered.valid, false);

  // Wrong device rejected
  const wrongDevice = verifyLeaseToken(token, publicKey, 'DT-111111-222222-333333-444444', now + 1000);
  assert.equal(wrongDevice.valid, false);

  // Clock rollback rejected
  const rollback = verifyLeaseToken(token, publicKey, payload.deviceId, now - 10 * 3600 * 1000);
  assert.equal(rollback.valid, false);
  assert.equal(rollback.clockTampered, true);

  // Offline grace period expired rejected
  const leaseExpired = verifyLeaseToken(token, publicKey, payload.deviceId, now + 15 * 86400000);
  assert.equal(leaseExpired.valid, false);
  assert.equal(leaseExpired.leaseExpired, true);
});

test('entitlement-core resolves role capabilities and enforces quota limits', () => {
  const inactive = resolveEntitlements({ plan: 'pro', active: false });
  assert.equal(inactive.capabilities.edit, false);
  assert.equal(inactive.capabilities.aiGeneration, false);

  const active = resolveEntitlements({
    plan: 'pro',
    active: true,
    customFlags: { advancedAgentTier: true },
    quota: { monthlyTokenLimit: 50000, monthlyTokensUsed: 49500 }
  });
  assert.equal(checkQuotaAllowance(active, { kind: 'tokens', amount: 400 }).allowed, true);
  assert.equal(checkQuotaAllowance(active, { kind: 'tokens', amount: 1000 }).allowed, false);
});

test('packaged builds ignore stale localhost account settings and require a deployed HTTPS service', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-account-production-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  await fs.writeFile(path.join(tmp, 'account-config.json'), JSON.stringify({ serverBaseUrl: 'http://127.0.0.1:8787' }), 'utf8');
  const bundledFile = path.join(tmp, 'account-server.json');
  await fs.writeFile(bundledFile, JSON.stringify({ defaultServerBaseUrl: 'http://localhost:8787' }), 'utf8');
  const svc = createAccountService({
    userData: () => tmp,
    getMachineCode: () => 'DT-ABCDEF-123456-ABCDEF-123456',
    getPublicKeys: () => [],
    bundledConfigPath: bundledFile,
    allowLocalServer: false
  });
  assert.equal(isLocalServerUrl('http://127.0.0.1:8787'), true);
  assert.equal(isLocalServerUrl('http://127.0.0.2:8787'), true);
  assert.equal(isLocalServerUrl('http://localhost.:8787'), true);
  assert.equal(isLocalServerUrl('https://auth.example.com'), false);
  assert.equal(isSecureServerUrl('https://auth.example.com'), true);
  assert.equal(isSecureServerUrl('http://auth.example.com'), false);
  const offline = await svc.status();
  assert.equal(offline.configured, false);
  assert.equal(offline.mode, 'local-offline');
  await assert.rejects(() => svc.configureServer('http://127.0.0.1:8787'), /HTTPS/);
  await assert.rejects(() => svc.configureServer('http://auth.example.com'), /HTTPS/);
  const online = await svc.configureServer('https://auth.example.com');
  assert.equal(online.configured, true);
  assert.equal(online.serverBaseUrl, 'https://auth.example.com');
});

test('account-service refuses fake login when unconfigured, and executes real HTTP login + encrypted token storage + lease refresh + logout when configured', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-account-svc-'));
  const { publicKey, privateKey } = generateTestKeyPair();
  const deviceId = 'DT-ABCDEF-123456-ABCDEF-123456';

  const makeLease = (days) => signLeasePayload({
    product: 'director-theater',
    version: 2,
    accountId: 'acc_42',
    accountLabel: 'studio@example.com',
    deviceId,
    plan: 'pro',
    issuedAt: new Date().toISOString(),
    serverTime: new Date().toISOString(),
    leaseExpiresAt: new Date(Date.now() + days * 86400000).toISOString(),
    planExpiresAt: new Date(Date.now() + 365 * 86400000).toISOString()
  }, privateKey);

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, mailConfigured: true, mailProvider: 'smtp', requireCaptcha: true, emailCooldownSeconds: 60, portalEnabled: true }));
        return;
      }
      if (req.url === '/v1/auth/captcha') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ captchaId: 'cap_test', imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', expiresIn: 300 }));
        return;
      }
      if (req.url === '/v1/auth/desktop-exchange') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          accountId: 'acc_42',
          accountLabel: 'studio@example.com',
          displayName: '总导演',
          accessToken: 'tok_access_browser',
          refreshToken: 'tok_refresh_browser',
          leaseToken: makeLease(14)
        }));
        return;
      }
      if (req.url === '/v1/auth/send-code') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, channel: 'console', devCode: '654321', message: '验证码已发送' }));
        return;
      }
      if (req.url === '/v1/auth/register') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          accountId: 'acc_42',
          accountLabel: 'studio@example.com',
          accessToken: 'tok_access_1',
          refreshToken: 'tok_refresh_1',
          leaseToken: ''
        }));
        return;
      }
      if (req.url === '/v1/redeem') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, plan: 'pro', message: '兑换成功', leaseToken: makeLease(14) }));
        return;
      }
      if (req.url === '/v1/devices' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ maxDevices: 3, devices: [{ deviceId, deviceName: '本机', current: true }] }));
        return;
      }
      if (req.url.startsWith('/v1/devices/') && req.method === 'DELETE') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, revoked: true }));
        return;
      }
      if (req.url === '/v1/auth/login') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          accountId: 'acc_42',
          accountLabel: 'studio@example.com',
          accessToken: 'tok_access_1',
          refreshToken: 'tok_refresh_1',
          leaseToken: makeLease(14)
        }));
        return;
      }
      if (req.url === '/v1/lease/refresh') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ leaseToken: makeLease(30) }));
        return;
      }
      if (req.url === '/v1/auth/logout') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const svc = createAccountService({
      userData: () => tmp,
      encodeSecret: v => `ENC:${Buffer.from(v).toString('base64')}`,
      decodeSecret: v => Buffer.from(String(v).replace(/^ENC:/, ''), 'base64').toString('utf8'),
      getMachineCode: () => deviceId,
      getPublicKeys: () => [publicKey]
    });

    // 1. Unconfigured -> local-offline, refuses fake login
    const st0 = await svc.status();
    assert.equal(st0.configured, false);
    assert.equal(st0.mode, 'local-offline');
    await assert.rejects(() => svc.login({ identifier: 'a@b.com', credential: '123' }), /不提供模拟假登录/);

    // 2. Configure real server -> send code -> register -> redeem Pro -> verify encrypted session on disk
    await svc.configureServer(`http://127.0.0.1:${server.address().port}`);
    const sent = await svc.sendCode({ email: 'studio@example.com', purpose: 'register' });
    assert.equal(sent.devCode, '654321');
    const stReg = await svc.register({ email: 'studio@example.com', code: '654321', password: 'Password123!' });
    assert.equal(stReg.authenticated, true);
    const redeemed = await svc.redeemCode('DT-PRO-TEST-CODE');
    assert.equal(redeemed.ok, true);
    assert.equal(redeemed.status.lease.valid, true);
    assert.equal(redeemed.status.lease.plan, 'pro');

    const devs = await svc.listDevices();
    assert.equal(devs.devices.length, 1);

    const st1 = await svc.login({ identifier: 'studio@example.com', credential: 'secret' });
    assert.equal(st1.authenticated, true);
    assert.equal(st1.lease.valid, true);
    assert.equal(st1.lease.plan, 'pro');

    const rawSessionFile = await fs.readFile(path.join(tmp, 'account-session.json'), 'utf8');
    assert.ok(!rawSessionFile.includes('tok_access_1'), 'Access token must be encrypted on disk');
    assert.ok(rawSessionFile.includes('ENC:'), 'Encrypted token prefix expected');

    // 3. Refresh lease
    const st2 = await svc.refreshLease();
    assert.ok(st2.lease.leaseRemainingDays >= 29);

    // 4. Logout clears session
    const st3 = await svc.logout();
    assert.equal(st3.authenticated, false);

    // 4b. Health, graphic captcha, and Official Website browser PKCE loopback callback flow
    const health = await svc.getServerHealth();
    assert.equal(health.online, true);
    assert.equal(health.mailConfigured, true);
    const cap = await svc.fetchCaptcha();
    assert.equal(cap.captchaId, 'cap_test');

    let openedAuthUrl = '';
    let completedStatus = null;
    const donePromise = new Promise((resolve, reject) => {
      void svc.startBrowserAuth({
        mode: 'register',
        openExternal: async u => { openedAuthUrl = u; },
        onCompleted: (err, st) => { if (err) reject(err); else { completedStatus = st; resolve(st); } }
      }).then(async started => {
        const parsedAuth = new URL(started.authUrl);
        assert.equal(parsedAuth.searchParams.get('client'), 'desktop');
        assert.equal(parsedAuth.searchParams.get('mode'), 'register');
        assert.ok(parsedAuth.searchParams.get('code_challenge'));
        const cbUrl = new URL(started.redirectUri);
        cbUrl.searchParams.set('code', 'DTG-mock-one-time-code');
        cbUrl.searchParams.set('state', started.state);
        const cbRes = await fetch(cbUrl.toString());
        assert.equal(cbRes.status, 200);
        const cbHtml = await cbRes.text();
        assert.ok(cbHtml.includes('桌面端登录成功'));
      }).catch(reject);
    });
    await donePromise;
    assert.ok(openedAuthUrl.includes('/auth?'));
    assert.equal(completedStatus.authenticated, true);
    assert.equal(completedStatus.lease.plan, 'pro');
    await svc.logout();

    // 5. Bundled default server config works automatically when user has not explicitly configured
    const bundledTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-account-bundled-'));
    try {
      const bundledFile = path.join(bundledTmp, 'account-server.json');
      await fs.writeFile(bundledFile, JSON.stringify({ defaultServerBaseUrl: `http://127.0.0.1:${server.address().port}` }), 'utf8');
      const svcBundled = createAccountService({
        userData: () => bundledTmp,
        getMachineCode: () => deviceId,
        getPublicKeys: () => [publicKey],
        bundledConfigPath: bundledFile
      });
      const stB = await svcBundled.status();
      assert.equal(stB.configured, true);
      assert.equal(stB.serverSource, 'bundled');
      // User clearing server explicitly overrides bundled default back to local-offline
      const stOff = await svcBundled.configureServer('');
      assert.equal(stOff.configured, false);
      assert.equal(stOff.mode, 'local-offline');
    } finally {
      await fs.rm(bundledTmp, { recursive: true, force: true });
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
