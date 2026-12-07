'use strict';

const crypto = require('node:crypto');
const { PLANS, CLOCK_ROLLBACK_TOLERANCE_MS, normalizeMachineCode } = require('./membership-core');
const { resolveEntitlements } = require('./entitlement-core');

const LEASE_PREFIX = 'DT2';
const DEFAULT_GRACE_WARNING_DAYS = 3;
const ROLLBACK_TOLERANCE_MS = Number.isFinite(CLOCK_ROLLBACK_TOLERANCE_MS)
  ? CLOCK_ROLLBACK_TOLERANCE_MS
  : 6 * 60 * 60 * 1000;

function encodeBase64Url(input) {
  return Buffer.from(input).toString('base64url');
}

function decodeBase64Url(input) {
  return Buffer.from(String(input || ''), 'base64url');
}

function signLeasePayload(payload, privateKeyPem) {
  const encodedPayload = encodeBase64Url(JSON.stringify(payload));
  const signature = crypto.sign('sha256', Buffer.from(`${LEASE_PREFIX}.${encodedPayload}`, 'utf8'), {
    key: privateKeyPem,
    padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
    saltLength: 32
  });
  return `${LEASE_PREFIX}.${encodedPayload}.${signature.toString('base64url')}`;
}

function verifyLeaseToken(token, publicKeyPem, machineCode, now = Date.now()) {
  const raw = String(token || '').trim();
  if (!raw) return { valid: false, reason: '未提供租约令牌。' };
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== LEASE_PREFIX) {
    return { valid: false, reason: '在线租约格式不正确（需要 DT2 令牌）。' };
  }
  const [prefix, encodedPayload, encodedSignature] = parts;
  let payload;
  try {
    payload = JSON.parse(decodeBase64Url(encodedPayload).toString('utf8'));
  } catch {
    return { valid: false, reason: '租约数据无法解析。' };
  }
  if (!payload || payload.product !== 'director-theater' || payload.version !== 2) {
    return { valid: false, reason: '租约产品标识或版本不匹配。' };
  }
  const keys = (Array.isArray(publicKeyPem) ? publicKeyPem : [publicKeyPem]).filter(Boolean);
  let verified = false;
  try {
    const sigBuf = decodeBase64Url(encodedSignature);
    const dataBuf = Buffer.from(`${prefix}.${encodedPayload}`, 'utf8');
    verified = keys.some(key => crypto.verify('sha256', dataBuf, {
      key,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32
    }, sigBuf));
  } catch {
    verified = false;
  }
  if (!verified) return { valid: false, reason: '在线租约签名校验失败。' };

  const plan = PLANS[payload.plan];
  if (!plan || plan.id === 'free') return { valid: false, reason: '租约包含不支持的会员等级。' };

  const boundDevice = normalizeMachineCode(payload.deviceId || payload.machineCode);
  const currentDevice = normalizeMachineCode(machineCode);
  if (boundDevice && boundDevice !== '*' && currentDevice && boundDevice !== currentDevice) {
    return { valid: false, reason: '该账号租约绑定在另一台设备上，请在设备管理中切换绑定。' };
  }

  const serverTime = Date.parse(payload.serverTime || payload.issuedAt || '');
  if (Number.isFinite(serverTime) && now + ROLLBACK_TOLERANCE_MS < serverTime) {
    return { valid: false, reason: '检测到系统时间早于服务端签发时间，请校准时间后重新同步账号。', clockTampered: true };
  }

  const planExpiresAt = payload.planExpiresAt ? Date.parse(payload.planExpiresAt) : null;
  if (planExpiresAt !== null && Number.isFinite(planExpiresAt) && now >= planExpiresAt) {
    return { valid: false, expired: true, reason: `${plan.label} 已到期，请续费后刷新授权。`, payload, plan };
  }

  const leaseExpiresAt = Date.parse(payload.leaseExpiresAt || '');
  if (!Number.isFinite(leaseExpiresAt) || now >= leaseExpiresAt) {
    return { valid: false, leaseExpired: true, reason: '离线宽限租约已到期，请联网刷新账号登录状态。', payload, plan };
  }

  const leaseRemainingDays = Math.max(0, Math.ceil((leaseExpiresAt - now) / 86400000));
  const planRemainingDays = planExpiresAt ? Math.max(0, Math.ceil((planExpiresAt - now) / 86400000)) : null;
  const entitlements = resolveEntitlements({
    plan: plan.id,
    active: true,
    customFlags: payload.entitlements,
    quota: payload.quota
  });

  return {
    valid: true,
    source: 'account-lease',
    payload,
    plan,
    accountId: String(payload.accountId || ''),
    accountLabel: String(payload.accountLabel || payload.memberName || ''),
    deviceId: boundDevice || currentDevice,
    leaseExpiresAt: new Date(leaseExpiresAt).toISOString(),
    leaseRemainingDays,
    graceWarning: leaseRemainingDays <= DEFAULT_GRACE_WARNING_DAYS,
    planExpiresAt: planExpiresAt ? new Date(planExpiresAt).toISOString() : null,
    planRemainingDays,
    entitlements
  };
}

module.exports = { LEASE_PREFIX, signLeasePayload, verifyLeaseToken };
