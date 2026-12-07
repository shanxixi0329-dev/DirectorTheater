const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { TRIAL_DAYS, PLANS, resolveMembership, verifyLicenseToken, signLicensePayload, normalizeMachineCode } = require('./membership-core');
const { resolveEntitlements } = require('./entitlement-core');
const { listBuiltinTemplates } = require('./template-library');
const { writeFileAtomically } = require('./atomic-fs');

const execFileAsync = promisify(execFile);

function extractLicenseToken(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const match = text.match(/DT1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
  return match ? match[0] : text.replace(/\s+/g, '');
}

function addCalendarMonths(iso, months) {
  const value = new Date(iso);
  const day = value.getUTCDate();
  value.setUTCDate(1);
  value.setUTCMonth(value.getUTCMonth() + months);
  const finalDay = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 0)).getUTCDate();
  value.setUTCDate(Math.min(day, finalDay));
  return value.toISOString();
}

function addCalendarYears(iso, years) {
  const value = new Date(iso);
  const month = value.getUTCMonth();
  const day = value.getUTCDate();
  value.setUTCDate(1);
  value.setUTCFullYear(value.getUTCFullYear() + years);
  const finalDay = new Date(Date.UTC(value.getUTCFullYear(), month + 1, 0)).getUTCDate();
  value.setUTCDate(Math.min(day, finalDay));
  return value.toISOString();
}

function defaultLocalSigningKeyPath() {
  return path.resolve(
    process.env.DIRECTOR_THEATER_SIGNING_KEY
    || path.join(process.env.LOCALAPPDATA || os.homedir(), 'DirectorTheater', 'Licensing', 'director-theater-v013-private.pem')
  );
}

async function windowsMachineGuid() {
  if (process.platform !== 'win32') return '';
  try {
    const { stdout } = await execFileAsync('reg.exe', [
      'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'
    ], { windowsHide: true, encoding: 'utf8' });
    return String(stdout).match(/MachineGuid\s+REG_\w+\s+([^\r\n]+)/i)?.[1]?.trim() || '';
  } catch {
    return '';
  }
}

async function createMachineCode() {
  const stable = await windowsMachineGuid() || `${os.hostname()}|${os.platform()}|${os.arch()}`;
  const digest = crypto.createHash('sha256').update(`director-theater|${stable}`).digest('hex').toUpperCase().slice(0, 24);
  return `DT-${digest.match(/.{1,6}/g).join('-')}`;
}

function registryDisabled(app) {
  if (process.env.DIRECTOR_THEATER_DISABLE_REGISTRY !== '1') return false;
  // Never allow the env-var registry bypass in packaged production builds
  // unless running under explicit isolated QA/test userData.
  if (app?.isPackaged && !process.env.DIRECTOR_THEATER_QA_USER_DATA) return false;
  return true;
}

async function readRegistryValue(name, app) {
  if (process.platform !== 'win32' || registryDisabled(app)) return '';
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', 'HKCU\\Software\\DirectorTheater', '/v', name], { windowsHide: true, encoding: 'utf8' });
    return String(stdout).match(new RegExp(`${name}\\s+REG_\\w+\\s+([^\\r\\n]+)`, 'i'))?.[1]?.trim() || '';
  } catch {
    return '';
  }
}

async function writeRegistryValue(name, value, app) {
  if (process.platform !== 'win32' || !value || registryDisabled(app)) return;
  try {
    await execFileAsync('reg.exe', ['add', 'HKCU\\Software\\DirectorTheater', '/v', name, '/t', 'REG_SZ', '/d', String(value), '/f'], { windowsHide: true, encoding: 'utf8' });
  } catch {
    // The normal user-data copy still keeps membership state when registry access is restricted.
  }
}

function createMembershipService({ app, dialog, mainWindow: getMainWindow, getAccountLease = null }) {
  let statePath = '';
  let licensePath = '';
  let publicKeys = [];
  let bundledToken = '';
  let machineCode = '';
  let state = null;
  let persistPending = null;
  let lastPersistedAt = 0;
  let registryStartedAtWritten = '';
  let cachedLicenseSig = null;
  let cachedBundledVerification = undefined;
  let cachedStatus = null;
  let cachedStatusAt = 0;

  function invalidateStatusCache() {
    cachedLicenseSig = null;
    cachedStatus = null;
    cachedStatusAt = 0;
  }

  async function persist({ syncRegistry = true } = {}) {
    if (persistPending) return persistPending;
    persistPending = persistState({ syncRegistry }).finally(() => { persistPending = null; });
    return persistPending;
  }

  async function persistState({ syncRegistry = true } = {}) {
    const current = Date.now();
    const previous = Date.parse(state.lastSeenAt || '');
    if (!Number.isFinite(previous) || current > previous) state.lastSeenAt = new Date(current).toISOString();
    const snapshot = { ...state };
    await writeFileAtomically(statePath, JSON.stringify(snapshot, null, 2), 'utf8');
    const regWork = Promise.all([
      registryStartedAtWritten === snapshot.startedAt ? Promise.resolve() : writeRegistryValue('TrialStartedAt', snapshot.startedAt, app),
      writeRegistryValue('TrialLastSeenAt', snapshot.lastSeenAt, app)
    ]).then(() => { registryStartedAtWritten = snapshot.startedAt; }).catch(() => {});
    if (syncRegistry) await regWork;
    lastPersistedAt = Date.now();
  }

  async function init() {
    statePath = path.join(app.getPath('userData'), 'membership.json');
    licensePath = path.join(app.getPath('userData'), 'membership.dtlicense');
    const licensingDir = path.join(__dirname, 'licensing');
    const [loadedKeys, loadedBundled, loadedMachine, storedRaw, registryStartedAt, registryLastSeenAt] = await Promise.all([
      Promise.all(['director-theater-public.pem', 'director-theater-public-v013.pem']
        .map(file => fs.readFile(path.join(licensingDir, file), 'utf8'))),
      fs.readFile(path.join(__dirname, 'licensing', 'bundled-lifetime.dtlicense'), 'utf8').then(value => value.trim()).catch(() => ''),
      createMachineCode(),
      fs.readFile(statePath, 'utf8').catch(() => ''),
      readRegistryValue('TrialStartedAt', app),
      readRegistryValue('TrialLastSeenAt', app)
    ]);
    publicKeys = loadedKeys;
    bundledToken = loadedBundled;
    cachedBundledVerification = undefined;
    machineCode = loadedMachine;
    try {
      state = storedRaw ? JSON.parse(storedRaw) : null;
    } catch {
      state = null;
    }
    if (!state || typeof state !== 'object') {
      const startedAt = new Date().toISOString();
      state = {
        schemaVersion: 1,
        installId: crypto.randomUUID(),
        startedAt,
        expiresAt: new Date(Date.parse(startedAt) + TRIAL_DAYS * 86400000).toISOString(),
        lastSeenAt: startedAt
      };
    }
    const storedStart = Date.parse(state.startedAt || '');
    const registryStart = Date.parse(registryStartedAt || '');
    if (Number.isFinite(registryStart) && (!Number.isFinite(storedStart) || registryStart < storedStart)) {
      state.startedAt = new Date(registryStart).toISOString();
      state.expiresAt = new Date(registryStart + TRIAL_DAYS * 86400000).toISOString();
    }
    const storedLast = Date.parse(state.lastSeenAt || '');
    const registryLast = Date.parse(registryLastSeenAt || '');
    if (Number.isFinite(registryLast) && (!Number.isFinite(storedLast) || registryLast > storedLast)) {
      state.lastSeenAt = new Date(registryLast).toISOString();
    }
    invalidateStatusCache();
    // Write membership.json now; mirror HKCU registry asynchronously so startup never stalls on reg.exe.
    await persist({ syncRegistry: false });
    return status();
  }

  async function readTokenWithMeta() {
    try {
      const stat = await fs.stat(licensePath);
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      if (cachedLicenseSig && cachedLicenseSig.stamp === stamp) {
        return { token: cachedLicenseSig.token, changed: false };
      }
      const token = (await fs.readFile(licensePath, 'utf8')).trim();
      cachedLicenseSig = { stamp, token };
      return { token, changed: true };
    } catch {
      const changed = Boolean(cachedLicenseSig && cachedLicenseSig.token);
      cachedLicenseSig = { stamp: 'missing', token: '' };
      return { token: '', changed };
    }
  }

  async function status() {
    if (!state) await init();
    const nowMs = Date.now();
    const { token, changed } = await readTokenWithMeta();
    const lastSeenAtMs = Date.parse(state.lastSeenAt || '');
    const clockValid = !Number.isFinite(lastSeenAtMs) || nowMs >= lastSeenAtMs;
    const cacheValid = !changed && cachedStatus && clockValid && (nowMs - cachedStatusAt) < 5000
      && (!cachedStatus.expiresAt || nowMs < Date.parse(cachedStatus.expiresAt))
      && (!cachedStatus.leaseExpiresAt || nowMs < Date.parse(cachedStatus.leaseExpiresAt));
    if (cacheValid) {
      if (!Number.isFinite(lastSeenAtMs) || nowMs > lastSeenAtMs) {
        state.lastSeenAt = new Date(nowMs).toISOString();
        if (nowMs - lastPersistedAt >= 60000) void persist({ syncRegistry: false });
      }
      return { ...cachedStatus };
    }
    let result = resolveMembership({ trial: state, token, publicKey: publicKeys, machineCode, now: nowMs });
    if (cachedBundledVerification === undefined) {
      cachedBundledVerification = bundledToken ? verifyLicenseToken(bundledToken, publicKeys, machineCode, nowMs) : null;
    }
    const bundledVerification = cachedBundledVerification;
    if (bundledVerification?.valid && bundledVerification.plan.id === 'lifetime' && bundledVerification.payload.machineCode === '*') {
      if (!result.active || !result.permanent) {
        result = {
          ...resolveMembership({ trial: state, token: bundledToken, publicKey: publicKeys, machineCode, now: nowMs }),
          source: 'bundled-license',
          priceLabel: '随安装包附带 · 永久'
        };
      }
      result.bundledEdition = true;
    }
    // Check signed DT2 account lease when available (if no permanent/active DT1 overrides it).
    let activeLease = null;
    if (typeof getAccountLease === 'function') {
      try {
        const lease = await getAccountLease(nowMs);
        if (lease?.valid) {
          activeLease = lease;
          if (!result.active || result.plan === 'free') {
            result = {
              ...result,
              plan: lease.plan.id,
              planLabel: lease.plan.label,
              active: true,
              canEdit: true,
              canUseBuiltinTemplates: Boolean(lease.entitlements?.capabilities?.builtinTemplates),
              permanent: !lease.planExpiresAt,
              expiresAt: lease.planExpiresAt,
              remainingDays: lease.planRemainingDays,
              source: 'account-lease',
              memberName: lease.accountLabel || '在线账号会员',
              leaseExpiresAt: lease.leaseExpiresAt,
              leaseRemainingDays: lease.leaseRemainingDays,
              graceWarning: Boolean(lease.graceWarning),
              reason: ''
            };
          }
        }
      } catch { /* Offline or unreadable lease falls back cleanly to local DT1/trial state */ }
    }
    const entitlements = activeLease?.entitlements || resolveEntitlements({
      plan: result.plan,
      active: Boolean(result.active && result.canEdit),
      customFlags: { builtinTemplates: Boolean(result.canUseBuiltinTemplates) }
    });
    if (!Number.isFinite(lastSeenAtMs) || nowMs > lastSeenAtMs) {
      state.lastSeenAt = new Date(nowMs).toISOString();
      if (nowMs - lastPersistedAt >= 60000) await persist({ syncRegistry: false });
      else if (persistPending) await persistPending;
    }
    const builtinTemplatesAvailable = listBuiltinTemplates().length > 0;
    const output = {
      ...result,
      entitlements,
      builtinTemplatesAvailable,
      canUseBuiltinTemplates: result.canUseBuiltinTemplates && builtinTemplatesAvailable,
      plans: PLANS,
      version: app.getVersion?.() || require('../package.json').version
    };
    cachedStatus = output;
    cachedStatusAt = nowMs;
    return { ...output };
  }

  async function activateToken(token) {
    const compact = extractLicenseToken(token);
    if (!compact) throw new Error('没有检测到有效的激活码。');
    const verification = verifyLicenseToken(compact, publicKeys, machineCode);
    if (!verification.valid) throw new Error(verification.reason || '授权无法激活。');
    await writeFileAtomically(licensePath, compact, 'utf8');
    invalidateStatusCache();
    return status();
  }

  async function importLicense() {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      title: '导入导演台剧场授权文件',
      filters: [{ name: '导演台剧场授权', extensions: ['dtlicense', 'txt'] }],
      properties: ['openFile']
    });
    if (result.canceled || !result.filePaths?.[0]) return null;
    return activateToken(await fs.readFile(result.filePaths[0], 'utf8'));
  }

  async function readVerifiedLocalSigningKey() {
    const keyPath = defaultLocalSigningKeyPath();
    if (!fsSync.existsSync(keyPath)) return null;
    try {
      const privateKey = crypto.createPrivateKey(await fs.readFile(keyPath));
      const v013PublicPem = await fs.readFile(path.join(__dirname, 'licensing', 'director-theater-public-v013.pem'), 'utf8');
      const v013PublicKey = crypto.createPublicKey(v013PublicPem);
      if (!crypto.createPublicKey(privateKey).equals(v013PublicKey)) return null;
      return { privateKey, publicKey: v013PublicKey };
    } catch {
      return null;
    }
  }

  async function localAdminStatus() {
    if (!state) await init();
    const verified = await readVerifiedLocalSigningKey();
    return {
      available: Boolean(verified),
      machineCode
    };
  }

  async function adminIssueLicense(input = {}) {
    if (!state) await init();
    const verified = await readVerifiedLocalSigningKey();
    if (!verified) throw new Error('本机未检测到配套的管理员签发私钥，无法在当前电脑签发授权。');
    const planId = String(input.plan || 'lifetime').trim().toLowerCase();
    const plan = PLANS[planId];
    if (!plan || planId === 'free') throw new Error('请选择有效的会员计划（Plus / Pro / 永久 / 开发者 / 管理员）。');
    const rawMachine = String(input.machineCode || machineCode || '').trim();
    const normalizedMachine = rawMachine === '*' ? '*' : normalizeMachineCode(rawMachine);
    if (normalizedMachine !== '*' && !/^DT-(?:[0-9A-F]{6}-){3}[0-9A-F]{6}$/.test(normalizedMachine)) {
      throw new Error('电脑识别码格式不正确，请粘贴完整的 DT-XXXXXX-XXXXXX-XXXXXX-XXXXXX。');
    }
    const memberName = String(input.memberName || '导演台剧场会员').trim() || '导演台剧场会员';
    const issuedAt = new Date().toISOString();
    const startsAt = issuedAt;
    const months = Math.max(1, Math.min(120, Math.trunc(Number(input.months) || 1)));
    const years = Math.max(1, Math.min(20, Math.trunc(Number(input.years) || 1)));
    const expiresAt = plan.permanent ? null : planId === 'pro' ? addCalendarYears(startsAt, years) : addCalendarMonths(startsAt, months);
    const payload = {
      product: 'director-theater',
      version: 1,
      licenseId: crypto.randomUUID(),
      plan: planId,
      memberName,
      machineCode: normalizedMachine,
      issuedAt,
      startsAt,
      expiresAt,
      note: String(input.note || '').trim(),
      issuer: '导演台剧场管理员'
    };
    const token = signLicensePayload(payload, verified.privateKey);
    const check = verifyLicenseToken(token, verified.publicKey, normalizedMachine === '*' ? machineCode : normalizedMachine, Date.parse(startsAt) + 1);
    if (!check.valid) throw new Error(`授权自检失败：${check.reason}`);
    const machineTag = normalizedMachine === '*' ? 'ALL' : normalizedMachine.replace(/[^A-Z0-9-]/g, '');
    const suggestedFileName = `${planId}-${machineTag}-${payload.licenseId.slice(0, 8)}.dtlicense`;
    return {
      token,
      payload,
      planLabel: plan.label,
      suggestedFileName
    };
  }

  async function adminSelfActivate(plan = 'admin') {
    const issued = await adminIssueLicense({
      plan: PLANS[plan] && plan !== 'free' ? plan : 'admin',
      machineCode,
      memberName: '本机管理员'
    });
    const nextStatus = await activateToken(issued.token);
    return { status: nextStatus, issued };
  }

  async function adminSaveLicenseFile({ token, suggestedFileName = 'director-theater.dtlicense' } = {}) {
    const compact = extractLicenseToken(token);
    if (!compact) throw new Error('没有可导出的授权内容。');
    const result = await dialog.showSaveDialog(getMainWindow(), {
      title: '导出导演台剧场授权文件',
      defaultPath: suggestedFileName,
      filters: [{ name: '导演台剧场授权', extensions: ['dtlicense'] }]
    });
    if (result.canceled || !result.filePath) return null;
    await fs.writeFile(result.filePath, compact, 'utf8');
    return { filePath: result.filePath, fileName: path.basename(result.filePath) };
  }

  async function removeLicense() {
    if (fsSync.existsSync(licensePath)) await fs.unlink(licensePath);
    invalidateStatusCache();
    return status();
  }

  async function assertCanEdit() {
    const current = await status();
    if (!current.canEdit) {
      const error = new Error(`${current.reason || '会员已到期。'} 当前只能阅读，请续费或导入有效授权。`);
      error.code = 'MEMBERSHIP_EXPIRED';
      throw error;
    }
    return current;
  }

  async function assertCanUseBuiltinTemplates() {
    const current = await assertCanEdit();
    if (!current.builtinTemplatesAvailable) throw new Error('当前版本请使用自行导入的要求文件。');
    if (!current.canUseBuiltinTemplates) {
      const error = new Error('内置提示词仅向 Plus、Pro、永久会员、开发者和管理员开放。免费会员可以使用自己导入的要求文件。');
      error.code = 'MEMBERSHIP_TEMPLATE_REQUIRED';
      throw error;
    }
    return current;
  }

  return {
    init, status, activateToken, importLicense, removeLicense,
    localAdminStatus, adminIssueLicense, adminSelfActivate, adminSaveLicenseFile,
    assertCanEdit, assertCanUseBuiltinTemplates,
    invalidateCache: invalidateStatusCache,
    publicKeys: () => [...publicKeys],
    machineCode: () => machineCode
  };
}

module.exports = { createMachineCode, createMembershipService, extractLicenseToken };
