'use strict';

/**
 * Unified Role & Fine-Grained Entitlement Resolution Layer.
 * Decouples feature flags & AI quota controls from commercial pricing strings,
 * supporting both offline DT1 licenses and online-leased DT2 commercial accounts.
 */

const ROLE_CAPABILITIES = Object.freeze({
  free: Object.freeze({
    edit: true, // gated by active trial
    builtinTemplates: false,
    aiGeneration: true,
    projectScreening: true,
    assetBatch: true,
    multiWindow: true,
    advancedAgentTier: true,
    maxDevices: 1
  }),
  plus: Object.freeze({
    edit: true,
    builtinTemplates: true,
    aiGeneration: true,
    projectScreening: true,
    assetBatch: true,
    multiWindow: true,
    advancedAgentTier: true,
    maxDevices: 2
  }),
  pro: Object.freeze({
    edit: true,
    builtinTemplates: true,
    aiGeneration: true,
    projectScreening: true,
    assetBatch: true,
    multiWindow: true,
    advancedAgentTier: true,
    maxDevices: 3
  }),
  lifetime: Object.freeze({
    edit: true,
    builtinTemplates: true,
    aiGeneration: true,
    projectScreening: true,
    assetBatch: true,
    multiWindow: true,
    advancedAgentTier: true,
    maxDevices: 3
  }),
  developer: Object.freeze({
    edit: true,
    builtinTemplates: true,
    aiGeneration: true,
    projectScreening: true,
    assetBatch: true,
    multiWindow: true,
    advancedAgentTier: true,
    maxDevices: 10
  }),
  admin: Object.freeze({
    edit: true,
    builtinTemplates: true,
    aiGeneration: true,
    projectScreening: true,
    assetBatch: true,
    multiWindow: true,
    advancedAgentTier: true,
    maxDevices: 10
  })
});

function resolveEntitlements({ plan = 'free', active = false, customFlags = null, quota = null } = {}) {
  const roleKey = Object.hasOwn(ROLE_CAPABILITIES, plan) ? plan : 'free';
  const base = ROLE_CAPABILITIES[roleKey];
  const merged = { ...base };
  if (customFlags && typeof customFlags === 'object' && !Array.isArray(customFlags)) {
    for (const [key, value] of Object.entries(customFlags)) {
      if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
        merged[key] = value;
      }
    }
  }
  if (!active) {
    merged.edit = false;
    merged.builtinTemplates = false;
    merged.aiGeneration = false;
    merged.projectScreening = false;
    merged.assetBatch = false;
    merged.advancedAgentTier = false;
  }
  return {
    role: roleKey,
    active: Boolean(active),
    capabilities: merged,
    quota: quota && typeof quota === 'object'
      ? {
          monthlyTokenLimit: Number.isFinite(Number(quota.monthlyTokenLimit)) ? Number(quota.monthlyTokenLimit) : null,
          monthlyTokensUsed: Number.isFinite(Number(quota.monthlyTokensUsed)) ? Number(quota.monthlyTokensUsed) : 0,
          monthlyImageLimit: Number.isFinite(Number(quota.monthlyImageLimit)) ? Number(quota.monthlyImageLimit) : null,
          monthlyImagesUsed: Number.isFinite(Number(quota.monthlyImagesUsed)) ? Number(quota.monthlyImagesUsed) : 0,
          resetAt: typeof quota.resetAt === 'string' ? quota.resetAt : null
        }
      : null
  };
}

function checkQuotaAllowance(entitlements, { kind = 'tokens', amount = 0 } = {}) {
  if (!entitlements?.active) return { allowed: false, reason: '当前会员或账号授权未激活。' };
  const q = entitlements.quota;
  if (!q) return { allowed: true, unlimited: true };
  if (kind === 'tokens' && q.monthlyTokenLimit != null && (q.monthlyTokensUsed + amount) > q.monthlyTokenLimit) {
    return { allowed: false, reason: '本月 AI 额度已用尽，请等待重置或升级额度。' };
  }
  if (kind === 'images' && q.monthlyImageLimit != null && (q.monthlyImagesUsed + amount) > q.monthlyImageLimit) {
    return { allowed: false, reason: '本月图像生成额度已用尽，请等待重置或升级额度。' };
  }
  return { allowed: true, unlimited: false };
}

module.exports = { ROLE_CAPABILITIES, resolveEntitlements, checkQuotaAllowance };
