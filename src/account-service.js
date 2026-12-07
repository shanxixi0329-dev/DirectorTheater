'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { writeFileAtomically } = require('./atomic-fs');
const { verifyLeaseToken } = require('./account-core');

function normalizeServerUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('账号服务端地址无效，请填写完整的 http(s):// 地址。'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('账号服务端仅支持 http 或 https 协议。');
  return parsed.href.replace(/\/+$/, '');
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

function createAccountService({
  userData,
  encodeSecret = v => String(v || ''),
  decodeSecret = v => String(v || ''),
  getMachineCode = () => '',
  getPublicKeys = () => [],
  httpRequest = defaultHttpRequest,
  bundledConfigPath = path.join(__dirname, 'licensing', 'account-server.json')
}) {
  const configPath = () => path.join(userData(), 'account-config.json');
  const sessionPath = () => path.join(userData(), 'account-session.json');

  async function readJson(filePath) {
    try { return JSON.parse((await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')); }
    catch { return null; }
  }

  async function getConfig() {
    const saved = await readJson(configPath());
    if (saved && Object.prototype.hasOwnProperty.call(saved, 'serverBaseUrl')) {
      const url = normalizeServerUrl(saved.serverBaseUrl || '');
      return { serverBaseUrl: url, serverSource: url ? 'user' : 'none' };
    }
    const envUrl = String(process.env.DIRECTOR_THEATER_ACCOUNT_API || '').trim();
    if (envUrl) {
      return { serverBaseUrl: normalizeServerUrl(envUrl), serverSource: 'env' };
    }
    const bundled = bundledConfigPath ? await readJson(bundledConfigPath) : null;
    const bundledUrl = String(bundled?.defaultServerBaseUrl || '').trim();
    if (bundledUrl) {
      return { serverBaseUrl: normalizeServerUrl(bundledUrl), serverSource: 'bundled' };
    }
    return { serverBaseUrl: '', serverSource: 'none' };
  }

  async function configureServer(serverBaseUrl) {
    const normalized = normalizeServerUrl(serverBaseUrl);
    await writeFileAtomically(configPath(), JSON.stringify({ serverBaseUrl: normalized, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    return status();
  }

  async function readSession() {
    const raw = await readJson(sessionPath());
    if (!raw || typeof raw !== 'object') return null;
    return {
      accountId: String(raw.accountId || ''),
      accountLabel: String(raw.accountLabel || ''),
      accessToken: raw.accessTokenEnc ? decodeSecret(raw.accessTokenEnc) : '',
      refreshToken: raw.refreshTokenEnc ? decodeSecret(raw.refreshTokenEnc) : '',
      leaseToken: String(raw.leaseToken || ''),
      updatedAt: String(raw.updatedAt || '')
    };
  }

  async function saveSession(session) {
    const stored = {
      accountId: String(session.accountId || ''),
      accountLabel: String(session.accountLabel || ''),
      accessTokenEnc: session.accessToken ? encodeSecret(session.accessToken) : '',
      refreshTokenEnc: session.refreshToken ? encodeSecret(session.refreshToken) : '',
      leaseToken: String(session.leaseToken || ''),
      updatedAt: new Date().toISOString()
    };
    await writeFileAtomically(sessionPath(), JSON.stringify(stored, null, 2), 'utf8');
  }

  async function getVerifiedLease(now = Date.now()) {
    const session = await readSession();
    if (!session?.leaseToken) return null;
    return verifyLeaseToken(session.leaseToken, getPublicKeys(), getMachineCode(), now);
  }

  async function status() {
    const cfg = await getConfig();
    const session = await readSession();
    const lease = session?.leaseToken ? verifyLeaseToken(session.leaseToken, getPublicKeys(), getMachineCode()) : null;
    return {
      configured: Boolean(cfg.serverBaseUrl),
      serverBaseUrl: cfg.serverBaseUrl,
      serverSource: cfg.serverSource || (cfg.serverBaseUrl ? 'user' : 'none'),
      mode: cfg.serverBaseUrl ? (session?.accountId ? 'authenticated' : 'online-ready') : 'local-offline',
      authenticated: Boolean(session?.accountId && (session?.accessToken || lease?.valid)),
      accountId: session?.accountId || '',
      accountLabel: session?.accountLabel || '',
      deviceId: getMachineCode(),
      lease: lease ? {
        valid: Boolean(lease.valid),
        reason: lease.reason || '',
        plan: lease.plan?.id || '',
        planLabel: lease.plan?.label || '',
        leaseExpiresAt: lease.leaseExpiresAt || null,
        leaseRemainingDays: lease.leaseRemainingDays ?? null,
        graceWarning: Boolean(lease.graceWarning),
        planExpiresAt: lease.planExpiresAt || null,
        entitlements: lease.entitlements || null
      } : null
    };
  }

  async function sendCode({ email = '', purpose = 'login' } = {}) {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) {
      throw new Error('当前为纯本地离线模式，请先配置正式账号服务端地址。');
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail) throw new Error('请输入邮箱地址。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/send-code`, {
      method: 'POST',
      body: { email: cleanEmail, purpose }
    });
    if (!res.ok) throw new Error(res.data?.message || `发送验证码失败（HTTP ${res.status}）`);
    return {
      ok: true,
      channel: res.data?.channel || 'smtp',
      message: res.data?.message || '验证码已发送。',
      ...(res.data?.devCode ? { devCode: res.data.devCode } : {})
    };
  }

  async function register({ email = '', code = '', password = '', displayName = '', deviceName = '' } = {}) {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) {
      throw new Error('当前为纯本地离线模式，尚未配置正式账号服务端地址。为保障安全，软件不提供模拟假登录。');
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !String(code || '').trim() || !String(password || '')) {
      throw new Error('请填写邮箱、6 位验证码与密码（至少 8 位）。');
    }
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/register`, {
      method: 'POST',
      body: {
        email: cleanEmail,
        code: String(code).trim(),
        password: String(password),
        displayName: String(displayName || '').trim().slice(0, 40),
        deviceId: getMachineCode(),
        deviceName: String(deviceName || '').slice(0, 80)
      }
    });
    if (!res.ok) throw new Error(res.data?.message || `注册失败（HTTP ${res.status}）`);
    if (!res.data?.accountId || !res.data?.accessToken) throw new Error('服务端返回了不完整的注册会话。');
    if (res.data.leaseToken) {
      const check = verifyLeaseToken(res.data.leaseToken, getPublicKeys(), getMachineCode());
      if (!check.valid) throw new Error(`服务端返回的授权租约校验失败：${check.reason}`);
    }
    await saveSession({
      accountId: res.data.accountId,
      accountLabel: res.data.accountLabel || cleanEmail,
      accessToken: res.data.accessToken,
      refreshToken: res.data.refreshToken || '',
      leaseToken: res.data.leaseToken || ''
    });
    return status();
  }

  async function login({ identifier = '', credential = '', method = 'password', deviceName = '' } = {}) {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) {
      throw new Error('当前为纯本地离线模式，尚未配置正式账号服务端地址。为保障安全，软件不提供模拟假登录。');
    }
    const id = String(identifier || '').trim();
    const secret = String(credential || '').trim();
    if (!id || !secret) throw new Error('请输入账号和登录凭证。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/login`, {
      method: 'POST',
      body: { identifier: id, credential: secret, method, deviceId: getMachineCode(), deviceName: String(deviceName || '').slice(0, 80) }
    });
    if (!res.ok) throw new Error(res.data?.message || `登录失败（HTTP ${res.status}）`);
    if (!res.data?.accountId || !res.data?.accessToken) throw new Error('服务端返回了不完整的登录会话。');
    if (res.data.leaseToken) {
      const check = verifyLeaseToken(res.data.leaseToken, getPublicKeys(), getMachineCode());
      if (!check.valid) throw new Error(`服务端返回的授权租约校验失败：${check.reason}`);
    }
    await saveSession({
      accountId: res.data.accountId,
      accountLabel: res.data.accountLabel || id,
      accessToken: res.data.accessToken,
      refreshToken: res.data.refreshToken || '',
      leaseToken: res.data.leaseToken || ''
    });
    return status();
  }

  async function resetPassword({ email = '', code = '', newPassword = '' } = {}) {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !String(code || '').trim() || !String(newPassword || '')) {
      throw new Error('请填写邮箱、6 位验证码与新密码（至少 8 位）。');
    }
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/auth/reset-password`, {
      method: 'POST',
      body: { email: cleanEmail, code: String(code).trim(), newPassword: String(newPassword) }
    });
    if (!res.ok) throw new Error(res.data?.message || `重置密码失败（HTTP ${res.status}）`);
    await fs.rm(sessionPath(), { force: true }).catch(() => {});
    return { ok: true, message: res.data?.message || '密码已重置，请使用新密码登录。', status: await status() };
  }

  async function refreshLease() {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const session = await readSession();
    if (!session?.accessToken && !session?.refreshToken) throw new Error('当前未登录账号。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/lease/refresh`, {
      method: 'POST',
      headers: session.accessToken ? { Authorization: `Bearer ${session.accessToken}` } : {},
      body: { deviceId: getMachineCode(), refreshToken: session.refreshToken || undefined }
    });
    if (!res.ok) throw new Error(res.data?.message || `刷新租约失败（HTTP ${res.status}）`);
    const leaseToken = String(res.data?.leaseToken || '').trim();
    if (leaseToken) {
      const check = verifyLeaseToken(leaseToken, getPublicKeys(), getMachineCode());
      if (!check.valid) throw new Error(`新租约签名或状态无效：${check.reason}`);
    }
    await saveSession({
      ...session,
      accessToken: res.data.accessToken || session.accessToken,
      refreshToken: res.data.refreshToken || session.refreshToken,
      leaseToken
    });
    return status();
  }

  async function redeemCode(code = '') {
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const session = await readSession();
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
      if (!check.valid) throw new Error(`兑换后签发的租约校验失败：${check.reason}`);
    }
    await saveSession({
      ...session,
      leaseToken: leaseToken || session.leaseToken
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
    const session = await readSession();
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
    const cfg = await getConfig();
    if (!cfg.serverBaseUrl) throw new Error('尚未配置账号服务端地址。');
    const session = await readSession();
    if (!session?.accessToken) throw new Error('请先登录账号。');
    const target = String(deviceId || '').trim().toUpperCase();
    if (!target) throw new Error('缺少目标设备识别码。');
    const res = await httpRequest(`${cfg.serverBaseUrl}/v1/devices/${encodeURIComponent(target)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    if (!res.ok) throw new Error(res.data?.message || `解绑设备失败（HTTP ${res.status}）`);
    if (target === String(getMachineCode() || '').trim().toUpperCase()) {
      await fs.rm(sessionPath(), { force: true }).catch(() => {});
    }
    return { ok: true, status: await status() };
  }

  async function logout() {
    const cfg = await getConfig();
    const session = await readSession();
    if (cfg.serverBaseUrl && session?.accessToken) {
      await httpRequest(`${cfg.serverBaseUrl}/v1/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.accessToken}` },
        body: { deviceId: getMachineCode() }
      }).catch(() => {});
    }
    await fs.rm(sessionPath(), { force: true }).catch(() => {});
    return status();
  }

  return { status, configureServer, sendCode, register, login, resetPassword, refreshLease, redeemCode, listDevices, unbindDevice, logout, getVerifiedLease };
}

module.exports = { createAccountService, normalizeServerUrl };
