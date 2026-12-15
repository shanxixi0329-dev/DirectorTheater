'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const os = require('node:os');
const { writeFileAtomically } = require('./atomic-fs');
const { verifyLeaseToken } = require('./account-core');
const { createSerialQueue } = require('./workspace-sync');

function normalizeServerUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('账号服务端地址无效，请填写完整的 http(s):// 地址。'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('账号服务端仅支持 http 或 https 协议。');
  return parsed.href.replace(/\/+$/, '');
}

function isLocalServerUrl(raw) {
  try {
    const hostname = new URL(String(raw || '')).hostname.toLowerCase().replace(/\.$/, '');
    return hostname === 'localhost'
      || hostname.endsWith('.localhost')
      || /^127(?:\.\d{1,3}){3}$/.test(hostname)
      || hostname === '0.0.0.0'
      || hostname === '::1'
      || hostname === '[::1]';
  } catch {
    return false;
  }
}

function isSecureServerUrl(raw) {
  try { return new URL(String(raw || '')).protocol === 'https:'; }
  catch { return false; }
}

function isAllowedServerUrl(raw, allowLocalServer) {
  if (!raw) return true;
  if (isLocalServerUrl(raw)) return allowLocalServer;
  return allowLocalServer || isSecureServerUrl(raw);
}

function defaultHttpRequest(urlString, { method = 'GET', headers = {}, body = null, timeoutMs = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const transport = parsed.protocol === 'https:' ? https : http;
    const payload = body != null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    let settled = false;
    const done = (err, val) => { if (settled) return; settled = true; clearTimeout(timer); if (err) reject(err); else resolve(val); };
    const req = transport.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...headers
      }
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { if (raw.length < 2 * 1024 * 1024) raw += chunk; });
      res.on('end', () => {
        let data = null;
        try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
        done(null, { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data });
      });
      res.on('error', err => done(err));
    });
    req.on('error', err => done(err));
    const timer = setTimeout(() => { req.destroy(); done(new Error('账号服务请求超时')); }, timeoutMs);
    if (payload) req.write(payload);
    req.end();
  });
}

function callbackResultHtml(ok, message) {
  const safeMsg = String(message || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><title>导演台剧场 · 授权结果</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f5f1;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif;color:#191c1a}
.box{max-width:440px;padding:28px;border-radius:14px;background:#fff;border:1px solid #dfddd5;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.05)}
h1{margin:0 0 10px;font-size:20px;color:${ok ? '#166534' : '#b42318'}}p{margin:0;color:#606560}</style></head>
<body><div class="box"><h1>${ok ? '桌面端登录成功' : '授权未完成'}</h1><p>${safeMsg}</p></div></body></html>`;
}

function createAccountService({
  userData,
  encodeSecret = v => String(v || ''),
  decodeSecret = v => String(v || ''),
  getMachineCode = () => '',
  getPublicKeys = () => [],
  getDeviceName = () => os.hostname(),
  httpRequest = defaultHttpRequest,
  bundledConfigPath = path.join(__dirname, 'licensing', 'account-server.json'),
  allowLocalServer = true
}) {
  const configPath = () => path.join(userData(), 'account-config.json');
  const sessionPath = () => path.join(userData(), 'account-session.json');
  const serializeSession = createSerialQueue();
  let pendingBrowserAuth = null;
  let sessionGeneration = 0;
  let refreshFlight = null;
  let lastRefreshAttempt = 0;
  let leaseSync = null;

  function changeSession() {
    sessionGeneration += 1;
    lastRefreshAttempt = 0;
    leaseSync = null;
  }

  function clearPendingBrowserAuth() {
    if (!pendingBrowserAuth) return;
    clearTimeout(pendingBrowserAuth.timer);
    if (pendingBrowserAuth.server) {
      try { pendingBrowserAuth.server.close(); } catch {}
    }
    pendingBrowserAuth = null;
  }

  async function readJson(filePath) {
    try { return JSON.parse((await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')); }
    catch { return null; }
  }

  async function getConfig() {
    const saved = await readJson(configPath());
    if (saved && Object.prototype.hasOwnProperty.call(saved, 'serverBaseUrl')) {
      const url = normalizeServerUrl(saved.serverBaseUrl || '');
      if (isAllowedServerUrl(url, allowLocalServer)) {
        return { serverBaseUrl: url, serverSource: url ? 'user' : 'none' };
      }
    }
    const envUrl = String(process.env.DIRECTOR_THEATER_ACCOUNT_API || '').trim();
    if (envUrl) {
      const url = normalizeServerUrl(envUrl);
      if (isAllowedServerUrl(url, allowLocalServer)) return { serverBaseUrl: url, serverSource: 'env' };
    }
    const bundled = bundledConfigPath ? await readJson(bundledConfigPath) : null;
    const bundledUrl = String(bundled?.defaultServerBaseUrl || '').trim();
    if (bundledUrl) {
      const url = normalizeServerUrl(bundledUrl);
      if (isAllowedServerUrl(url, allowLocalServer)) return { serverBaseUrl: url, serverSource: 'bundled' };
    }
    return { serverBaseUrl: '', serverSource: 'none' };
  }

  async function configureServer(serverBaseUrl) {
    const normalized = normalizeServerUrl(serverBaseUrl);
    if (!isAllowedServerUrl(normalized, allowLocalServer)) {
      throw new Error('正式版只接受已部署的 HTTPS 账号服务，不能连接本机或明文 HTTP 地址。');
    }
    await serializeSession('account', async () => {
      const previous = await getConfig();
      if (normalized !== previous.serverBaseUrl) {
        changeSession();
        clearPendingBrowserAuth();
        // Legacy sessions predate endpoint binding. Bind them to the previous
        // endpoint before saving the new address.
        const session = await readSession();
        if (session && !session.serverBaseUrl && previous.serverBaseUrl) {
          await saveSession({ ...session, serverBaseUrl: previous.serverBaseUrl });
        } else if (session && !session.serverBaseUrl) {
          await fs.rm(sessionPath(), { force: true });
        }
      }
      await writeFileAtomically(configPath(), JSON.stringify({ serverBaseUrl: normalized, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    });
    return status();
  }

  async function readSession() {
    const raw = await readJson(sessionPath());
    if (!raw || typeof raw !== 'object') return null;
    return {
      accountId: String(raw.accountId || ''),
      serverBaseUrl: String(raw.serverBaseUrl || ''),
      accountLabel: String(raw.accountLabel || ''),
      displayName: String(raw.displayName || ''),
      accessToken: raw.accessTokenEnc ? decodeSecret(raw.accessTokenEnc) : '',
      refreshToken: raw.refreshTokenEnc ? decodeSecret(raw.refreshTokenEnc) : '',
      leaseToken: String(raw.leaseToken || ''),
      updatedAt: String(raw.updatedAt || '')
    };
  }

  async function saveSession(session) {
    const stored = {
      accountId: String(session.accountId || ''),
      serverBaseUrl: String(session.serverBaseUrl || ''),
      accountLabel: String(session.accountLabel || ''),
      displayName: String(session.displayName || ''),
      accessTokenEnc: session.accessToken ? encodeSecret(session.accessToken) : '',
      refreshTokenEnc: session.refreshToken ? encodeSecret(session.refreshToken) : '',
      leaseToken: String(session.leaseToken || ''),
      updatedAt: new Date().toISOString()
    };
    await writeFileAtomically(sessionPath(), JSON.stringify(stored, null, 2), 'utf8');
  }

  async function sessionFor(serverBaseUrl) {
    const session = await readSession();
    return session && (!session.serverBaseUrl || session.serverBaseUrl === serverBaseUrl) ? session : null;
  }

  async function getVerifiedLease(now = Date.now()) {
    const session = await sessionFor((await getConfig()).serverBaseUrl);
    if (!session?.leaseToken) return null;
    return verifyLeaseToken(session.leaseToken, getPublicKeys(), getMachineCode(), now);
  }

  async function status() {
    const cfg = await getConfig();
    const session = await sessionFor(cfg.serverBaseUrl);
    const lease = session?.leaseToken ? verifyLeaseToken(session.leaseToken, getPublicKeys(), getMachineCode()) : null;
    return {
      configured: Boolean(cfg.serverBaseUrl),
      serverBaseUrl: cfg.serverBaseUrl,
      serverSource: cfg.serverSource || (cfg.serverBaseUrl ? 'user' : 'none'),
      mode: cfg.serverBaseUrl ? (session?.accountId ? 'authenticated' : 'online-ready') : 'local-offline',
      authenticated: Boolean(session?.accountId && (session?.accessToken || session?.refreshToken || lease?.valid)),
      accountId: session?.accountId || '',
      accountLabel: session?.accountLabel || '',
      displayName: session?.displayName || '',
      deviceId: getMachineCode(),
      pendingBrowserAuth: Boolean(pendingBrowserAuth),
      leaseSync,
      lease: lease ? {
        valid: Boolean(lease.valid),
        reason: lease.reason || '',
        plan: lease.plan?.id || '',
        planLabel: lease.plan?.label || '',
        leaseExpiresAt: lease.leaseExpiresAt || lease.payload?.leaseExpiresAt || null,
        leaseRemainingDays: lease.leaseRemainingDays ?? null,
        graceWarning: Boolean(lease.graceWarning),
        planExpiresAt: lease.planExpiresAt || lease.payload?.planExpiresAt || null,
        entitlements: lease.entitlements || null
      } : null
    };
  }

  async function getServerHealth() {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) return { configured: false, online: false };
    try {
      const res = await httpRequest(`${cfg.serverBaseUrl}/health`, { method: 'GET', timeoutMs: 5000 });
      if (!res.ok) return { configured: true, online: false, status: res.status };
      return {
        configured: true,
        online: true,
        mailConfigured: Boolean(res.data?.mailConfigured ?? res.data?.smtpConfigured),
        mailProvider: String(res.data?.mailProvider || (res.data?.smtpConfigured ? 'smtp' : 'console')),
        requireCaptcha: res.data?.requireCaptcha !== false,
        emailCooldownSeconds: Number(res.data?.emailCooldownSeconds) || 60,
        portalEnabled: Boolean(res.data?.portalEnabled)
      };
    } catch (err) {
      return { configured: true, online: false, error: err?.message || String(err) };
    }
  }

  async function fetchCaptcha() {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/captcha`, { method: 'GET', timeoutMs: 8000 });
    if (!res.ok) throw new Error(res.data?.message || `获取图形验证码失败（HTTP ${res.status}）`);
    return {
      captchaId: String(res.data?.captchaId || ''),
      imageDataUrl: String(res.data?.imageDataUrl || ''),
      expiresIn: Number(res.data?.expiresIn) || 300
    };
  }

  async function sendCode({ email = '', purpose = 'login', captchaId = '', captchaCode = '' } = {}) {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) {
      throw new Error('当前为纯本地离线模式，请先配置正式账号服务端地址。');
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail) throw new Error('请输入邮箱地址。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/send-code`, {
      method: 'POST',
      body: {
        email: cleanEmail,
        purpose,
        ...(captchaId ? { captchaId: String(captchaId).trim() } : {}),
        ...(captchaCode ? { captchaCode: String(captchaCode).trim() } : {})
      }
    });
    if (!res.ok) {
      const err = new Error(res.data?.message || `发送验证码失败（HTTP ${res.status}）`);
      if (res.data?.code) err.code = res.data.code;
      if (res.data?.retryAfterSeconds) err.retryAfterSeconds = res.data.retryAfterSeconds;
      throw err;
    }
    return {
      ok: true,
      channel: res.data?.channel || 'smtp',
      provider: res.data?.provider || res.data?.channel || 'smtp',
      cooldownSeconds: Number(res.data?.cooldownSeconds) || 60,
      message: res.data?.message || '验证码已发送。',
      ...(res.data?.devCode ? { devCode: res.data.devCode } : {})
    };
  }

  async function persistAuthenticatedPayload(data, cfg, generation, fallbackLabel = '') {
    if (!data?.accountId || !data?.accessToken) throw new Error('服务端返回了不完整的登录会话。');
    if (data.leaseToken) {
      const check = verifyLeaseToken(data.leaseToken, getPublicKeys(), getMachineCode());
      if (!check.valid || check.accountId !== data.accountId) {
        throw new Error(`服务端返回的授权租约校验失败：${check.reason || '授权对应的账号与登录账号不符。'}`);
      }
    }
    return serializeSession('account', async () => {
      if (generation !== sessionGeneration || cfg.serverBaseUrl !== (await getConfig()).serverBaseUrl) {
        throw new Error('账号设置已变更，请重新登录。');
      }
      changeSession();
      await saveSession({
        accountId: data.accountId,
        serverBaseUrl: cfg.serverBaseUrl,
        accountLabel: data.accountLabel || fallbackLabel,
        displayName: data.displayName || '',
        accessToken: data.accessToken,
        refreshToken: data.refreshToken || '',
        leaseToken: data.leaseToken || ''
      });
      return status();
    });
  }

  async function register({ email = '', code = '', password = '', displayName = '', acceptedTerms = true, deviceName = '' } = {}) {
    const generation = sessionGeneration;
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) {
      throw new Error('当前为纯本地离线模式，尚未配置正式账号服务端地址。为保障安全，软件不提供模拟假登录。');
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !String(code || '').trim() || !String(password || '')) {
      throw new Error('请填写邮箱、6 位验证码与密码（至少 8 位，包含字母和数字）。');
    }
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/register`, {
      method: 'POST',
      body: {
        email: cleanEmail,
        code: String(code).trim(),
        password: String(password),
        displayName: String(displayName || '').trim().slice(0, 40),
        acceptedTerms: Boolean(acceptedTerms),
        clientType: 'desktop',
        deviceId: getMachineCode(),
        deviceName: String(deviceName || getDeviceName() || '').slice(0, 80)
      }
    });
    if (!res.ok) throw new Error(res.data?.message || `注册失败（HTTP ${res.status}）`);
    return persistAuthenticatedPayload(res.data, cfg, generation, cleanEmail);
  }

  async function login({ identifier = '', credential = '', method = 'password', deviceName = '' } = {}) {
    const generation = sessionGeneration;
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) {
      throw new Error('当前为纯本地离线模式，尚未配置正式账号服务端地址。为保障安全，软件不提供模拟假登录。');
    }
    const id = String(identifier || '').trim();
    const secret = String(credential || '').trim();
    if (!id || !secret) throw new Error('请输入账号和登录凭证。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/login`, {
      method: 'POST',
      body: {
        identifier: id,
        credential: secret,
        method,
        clientType: 'desktop',
        deviceId: getMachineCode(),
        deviceName: String(deviceName || getDeviceName() || '').slice(0, 80)
      }
    });
    if (!res.ok) throw new Error(res.data?.message || `登录失败（HTTP ${res.status}）`);
    return persistAuthenticatedPayload(res.data, cfg, generation, id);
  }

  async function exchangeDesktopGrant({ grantCode = '', codeVerifier = '', deviceName = '' } = {}) {
    const generation = sessionGeneration;
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const cleanGrant = String(grantCode || '').trim();
    const verifier = String(codeVerifier || pendingBrowserAuth?.codeVerifier || '').trim();
    if (!cleanGrant) throw new Error('请输入一次性桌面授权码。');
    if (!verifier) throw new Error('当前没有待完成的官网授权会话，请重新点击「前往官网登录 / 注册」。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/desktop-exchange`, {
      method: 'POST',
      body: {
        grantCode: cleanGrant,
        codeVerifier: verifier,
        deviceId: getMachineCode(),
        deviceName: String(deviceName || getDeviceName() || '').slice(0, 80)
      }
    });
    if (!res.ok) throw new Error(res.data?.message || `官网授权兑换失败（HTTP ${res.status}）`);
    clearPendingBrowserAuth();
    return persistAuthenticatedPayload(res.data, cfg, generation);
  }

  async function startBrowserAuth({ mode = 'login', openExternal, deviceName = '', onCompleted } = {}) {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址，无法打开官网登录。');
    clearPendingBrowserAuth();

    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
    const state = crypto.randomBytes(16).toString('base64url');
    const finalDeviceName = String(deviceName || getDeviceName() || 'Windows 桌面端').slice(0, 80);

    const loopbackServer = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== '/auth/callback') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const code = reqUrl.searchParams.get('code') || '';
      const returnedState = reqUrl.searchParams.get('state') || '';
      if (!code || returnedState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(callbackResultHtml(false, '安全校验参数不匹配，请回到导演台剧场重新发起官网登录。'));
        return;
      }
      void exchangeDesktopGrant({ grantCode: code, codeVerifier, deviceName: finalDeviceName })
        .then(nextStatus => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(callbackResultHtml(true, `已登录账号 ${nextStatus.accountLabel}，你可以关闭此网页并回到导演台剧场。`));
          if (typeof onCompleted === 'function') onCompleted(null, nextStatus);
        })
        .catch(err => {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(callbackResultHtml(false, err?.message || '授权失败，请重试。'));
          if (typeof onCompleted === 'function') onCompleted(err, null);
        });
    });

    await new Promise((resolve, reject) => {
      loopbackServer.once('error', reject);
      loopbackServer.listen(0, '127.0.0.1', resolve);
    });
    const port = loopbackServer.address().port;
    const redirectUri = `http://127.0.0.1:${port}/auth/callback`;

    const timer = setTimeout(() => { clearPendingBrowserAuth(); }, 10 * 60 * 1000);
    pendingBrowserAuth = { state, codeVerifier, codeChallenge, server: loopbackServer, timer, onCompleted, deviceName: finalDeviceName };

    const authUrl = new URL(`${cfg.serverBaseUrl}/auth`);
    authUrl.searchParams.set('client', 'desktop');
    authUrl.searchParams.set('mode', ['register', 'reset'].includes(mode) ? mode : 'login');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('device_id', getMachineCode());
    authUrl.searchParams.set('device_name', finalDeviceName);
    authUrl.searchParams.set('redirect_uri', redirectUri);

    if (typeof openExternal === 'function') {
      await openExternal(authUrl.toString());
    }
    return { ok: true, authUrl: authUrl.toString(), redirectUri, state };
  }

  async function handleAuthCallbackUrl(rawUrl) {
    if (!pendingBrowserAuth) return { handled: false };
    let parsed;
    try { parsed = new URL(String(rawUrl || '')); } catch { return { handled: false }; }
    if (parsed.protocol !== 'directortheater:') return { handled: false };
    const code = parsed.searchParams.get('code') || '';
    const returnedState = parsed.searchParams.get('state') || '';
    if (!code || returnedState !== pendingBrowserAuth.state) return { handled: false };
    const { codeVerifier, onCompleted, deviceName } = pendingBrowserAuth;
    const nextStatus = await exchangeDesktopGrant({ grantCode: code, codeVerifier, deviceName });
    if (typeof onCompleted === 'function') onCompleted(null, nextStatus);
    return { handled: true, status: nextStatus };
  }

  async function openPortal({ page = 'account', openExternal } = {}) {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const allowed = { home: '/', workflow: '/workflow', pricing: '/pricing', auth: '/auth', register: '/auth?mode=register', account: '/account', terms: '/legal/terms', privacy: '/legal/privacy', admin: '/admin' };
    const suffix = allowed[page] || '/';
    const targetUrl = `${cfg.serverBaseUrl}${suffix}`;
    if (typeof openExternal === 'function') await openExternal(targetUrl);
    return { ok: true, url: targetUrl };
  }

  async function getPurchaseGuide() {
    const fallback = {
      purchaseUrl: '',
      purchaseLabel: '获取兑换码 / 购买会员',
      contactWechat: '',
      contactNote: 'Plus ¥7/月（2台设备）· Pro ¥50/年（3台设备）· 永久会员 ¥99（5台设备）。获取兑换码后直接输入即可秒开通。'
    };
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) return fallback;
    try {
      const res = await httpRequest(`${cfg.serverBaseUrl}/v1/public/purchase-guide`, { method: 'GET', timeoutMs: 5000 });
      if (!res.ok || !res.data) return fallback;
      return {
        purchaseUrl: String(res.data.purchaseUrl || '').trim(),
        purchaseLabel: String(res.data.purchaseLabel || '').trim() || fallback.purchaseLabel,
        contactWechat: String(res.data.contactWechat || '').trim(),
        contactNote: String(res.data.contactNote || '').trim() || fallback.contactNote
      };
    } catch {
      return fallback;
    }
  }

  async function openPurchaseLink({ openExternal } = {}) {
    const guide = await getPurchaseGuide();
    if (guide.purchaseUrl && /^https?:\/\//i.test(guide.purchaseUrl)) {
      if (typeof openExternal === 'function') await openExternal(guide.purchaseUrl);
      return { ok: true, url: guide.purchaseUrl };
    }
    return openPortal({ page: 'pricing', openExternal });
  }

  async function resetPassword({ email = '', code = '', newPassword = '' } = {}) {
    const generation = sessionGeneration;
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !String(code || '').trim() || !String(newPassword || '')) {
      throw new Error('请填写邮箱、6 位验证码与新密码（至少 8 位，含字母和数字）。');
    }
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/reset-password`, {
      method: 'POST',
      body: { email: cleanEmail, code: String(code).trim(), newPassword: String(newPassword) }
    });
    if (!res.ok) throw new Error(res.data?.message || `重置密码失败（HTTP ${res.status}）`);
    await clearSession(generation, cfg.serverBaseUrl);
    return { ok: true, message: res.data?.message || '密码已重置，请使用新密码登录。', status: await status() };
  }

  async function changePassword({ currentPassword = '', newPassword = '', revokeOtherSessions = true } = {}) {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const session = await sessionFor(cfg.serverBaseUrl);
    if (!session?.accessToken) throw new Error('请先登录账号。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/change-password`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.accessToken}` },
      body: { currentPassword: String(currentPassword), newPassword: String(newPassword), revokeOtherSessions: Boolean(revokeOtherSessions) }
    });
    if (!res.ok) throw new Error(res.data?.message || `修改密码失败（HTTP ${res.status}）`);
    return { ok: true, message: res.data?.message || '密码修改成功。' };
  }

  async function refreshLease({ automatic = false, minIntervalMs = 60000 } = {}) {
    const generation = sessionGeneration;
    const cfg = await getConfig();
    const session = await sessionFor(cfg.serverBaseUrl);
    if (generation !== sessionGeneration) return null;
    if (!cfg.serverBaseUrl || (!session?.accessToken && !session?.refreshToken)) {
      if (automatic) return null;
      throw new Error(cfg.serverBaseUrl ? '当前未登录账号。' : '尚未配置账号服务端地址。');
    }
    if (refreshFlight?.generation === generation && refreshFlight.serverBaseUrl === cfg.serverBaseUrl) return refreshFlight.promise;
    if (automatic && Date.now() - lastRefreshAttempt < minIntervalMs) return null;
    lastRefreshAttempt = Date.now();
    const promise = (async () => {
      let res;
      try {
        res = await httpRequest(`${cfg.serverBaseUrl}/v1/lease/refresh`, {
          method: 'POST', timeoutMs: 8000,
          headers: session.accessToken ? { Authorization: `Bearer ${session.accessToken}` } : {},
          body: { deviceId: getMachineCode(), refreshToken: session.refreshToken || undefined }
        });
      } catch {}
      return serializeSession('account', async () => {
        const current = await sessionFor(cfg.serverBaseUrl);
        if (generation !== sessionGeneration || !current || current.updatedAt !== session.updatedAt
            || current.leaseToken !== session.leaseToken || (await getConfig()).serverBaseUrl !== cfg.serverBaseUrl) return null;
        const at = new Date().toISOString();
        const data = res?.data;
        if ([401, 403].includes(res?.status)
            && /登录会话已失效|账号状态异常|账号已被禁用|设备识别码与当前会话不匹配/.test(data?.message || '')) {
          await fs.rm(sessionPath(), { force: true });
          changeSession();
          leaseSync = { state: 'signed-out', at, message: data.message };
        } else if (!res?.ok) {
          leaseSync = { state: 'unreachable', at, message: '暂时无法同步会员状态。' };
        } else {
          const leaseToken = typeof data?.leaseToken === 'string' ? data.leaseToken.trim() : null;
          const check = leaseToken && verifyLeaseToken(leaseToken, getPublicKeys(), getMachineCode());
          const valid = leaseToken ? check.valid && check.accountId === current.accountId
            : leaseToken === '' && data?.accountId === current.accountId && data?.plan === 'free';
          if ((data?.accountId && data.accountId !== current.accountId) || !valid) {
            leaseSync = { state: 'invalid', at, message: check?.reason || '账号服务返回的会员状态无法验证。' };
          } else {
            await saveSession({
              ...current,
              serverBaseUrl: cfg.serverBaseUrl,
              displayName: data.displayName ?? current.displayName,
              accessToken: data.accessToken || current.accessToken,
              refreshToken: data.refreshToken || current.refreshToken,
              leaseToken
            });
            leaseSync = { state: 'synced', at };
          }
        }
        return status();
      });
    })();
    const flight = { generation, serverBaseUrl: cfg.serverBaseUrl, promise };
    refreshFlight = flight;
    try { return await promise; }
    finally { if (refreshFlight === flight) refreshFlight = null; }
  }

  async function redeemCode(code = '') {
    const generation = sessionGeneration;
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const session = await sessionFor(cfg.serverBaseUrl);
    if (!session?.accessToken) throw new Error('请先登录账号后再使用兑换码。');
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!cleanCode) throw new Error('请输入兑换码。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/redeem`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.accessToken}` },
      body: { code: cleanCode }
    });
    if (!res.ok) throw new Error(res.data?.message || `兑换失败（HTTP ${res.status}）`);
    const leaseToken = String(res.data?.leaseToken || '').trim();
    if (leaseToken) {
      const check = verifyLeaseToken(leaseToken, getPublicKeys(), getMachineCode());
      if (!check.valid || check.accountId !== session.accountId) {
        throw new Error(`兑换后签发的租约校验失败：${check.reason || '授权对应的账号与登录账号不符。'}`);
      }
    }
    await serializeSession('account', async () => {
      const current = await sessionFor(cfg.serverBaseUrl);
      if (generation !== sessionGeneration || current?.accountId !== session.accountId
          || (await getConfig()).serverBaseUrl !== cfg.serverBaseUrl) throw new Error('账号已切换，请到官网核对兑换记录。');
      await saveSession({ ...current, serverBaseUrl: cfg.serverBaseUrl, leaseToken: leaseToken || current.leaseToken });
      leaseSync = { state: 'synced', at: new Date().toISOString() };
    });
    return {
      ok: true,
      message: res.data?.message || '兑换成功。',
      plan: res.data?.plan || '',
      status: await status()
    };
  }

  async function listDevices() {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) return { configured: false, maxDevices: 0, devices: [] };
    const session = await sessionFor(cfg.serverBaseUrl);
    if (!session?.accessToken) throw new Error('请先登录账号后再查看设备列表。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/devices`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    if (!res.ok) throw new Error(res.data?.message || `获取设备列表失败（HTTP ${res.status}）`);
    return {
      configured: true,
      maxDevices: Number(res.data?.maxDevices) || 0,
      devices: Array.isArray(res.data?.devices) ? res.data.devices : []
    };
  }

  async function unbindDevice(deviceId = '') {
    const generation = sessionGeneration;
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const session = await sessionFor(cfg.serverBaseUrl);
    if (!session?.accessToken) throw new Error('请先登录账号。');
    const target = String(deviceId || '').trim().toUpperCase();
    if (!target) throw new Error('缺少目标设备识别码。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/devices/${encodeURIComponent(target)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    if (!res.ok) throw new Error(res.data?.message || `解绑设备失败（HTTP ${res.status}）`);
    if (target === String(getMachineCode() || '').trim().toUpperCase()) {
      await clearSession(generation, cfg.serverBaseUrl);
    }
    return { ok: true, status: await status() };
  }

  async function clearSession(generation, serverBaseUrl) {
    return serializeSession('account', async () => {
      if (generation !== sessionGeneration || serverBaseUrl !== (await getConfig()).serverBaseUrl) return false;
      await fs.rm(sessionPath(), { force: true });
      changeSession();
      clearPendingBrowserAuth();
      return true;
    });
  }

  async function logout() {
    const generation = sessionGeneration;
    const { serverBaseUrl } = await getConfig();
    const session = await sessionFor(serverBaseUrl);
    if (await clearSession(generation, serverBaseUrl) && serverBaseUrl && session?.accessToken) {
      await httpRequest(`${serverBaseUrl}/v1/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.accessToken}` },
        body: { deviceId: getMachineCode() }
      }).catch(() => {});
    }
    await fs.rm(sessionPath(), { force: true }).catch(() => {});
    return status();
  }

  return {
    status,
    getServerHealth,
    configureServer,
    fetchCaptcha,
    sendCode,
    register,
    login,
    resetPassword,
    changePassword,
    startBrowserAuth,
    handleAuthCallbackUrl,
    exchangeDesktopGrant,
    openPortal,
    getPurchaseGuide,
    openPurchaseLink,
    refreshLease,
    redeemCode,
    listDevices,
    unbindDevice,
    logout,
    getVerifiedLease,
    dispose: clearPendingBrowserAuth
  };
}

module.exports = { createAccountService, normalizeServerUrl, isLocalServerUrl, isSecureServerUrl };
