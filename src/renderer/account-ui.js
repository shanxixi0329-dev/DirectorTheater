'use strict';

window.createAccountUI = function ({ api, escape, onUpdated, showToast }) {
  const ui = {
    view: 'login',         // 'login' | 'register' | 'reset'
    loginMethod: 'password', // 'password' | 'code'
    status: null,
    health: null,
    purchaseGuide: null,
    captcha: { id: '', imageDataUrl: '' },
    devices: [],
    maxDevices: 0,
    devicesLoaded: false,
    busy: '',
    notice: '',
    error: '',
    cooldownLeft: 0,
    cooldownTimer: null,
    awaitingBrowserAuth: false,
    showPwd: false,
    showConfirmPwd: false,
    draft: {
      serverBaseUrl: '',
      email: '',
      password: '',
      confirmPassword: '',
      code: '',
      captchaCode: '',
      displayName: '',
      acceptedTerms: false,
      grantCode: '',
      redeemCode: '',
      currentPassword: '',
      newPassword: ''
    }
  };

  let boundModalRoot = null;

  function evaluatePasswordStrength(pwd) {
    const val = String(pwd || '');
    if (!val) return { level: 'none', text: '至少 8 位，需同时包含字母和数字' };
    let score = 0;
    if (val.length >= 8) score += 1;
    if (/[A-Za-z]/.test(val) && /\d/.test(val)) score += 1;
    if (val.length >= 12 || /[^A-Za-z0-9]/.test(val)) score += 1;
    if (score <= 1) return { level: 'weak', text: '密码较弱：至少 8 位且同时包含字母和数字' };
    if (score === 2) return { level: 'medium', text: '强度中等：可添加符号或更长字符提升安全性' };
    return { level: 'strong', text: '密码强度高' };
  }

  function updateStrengthDom(root, pwd) {
    const box = root?.querySelector('#account-pwd-strength');
    if (!box) return;
    const info = evaluatePasswordStrength(pwd);
    box.className = `account-pwd-strength ${info.level}`;
    const txt = box.querySelector('small');
    if (txt) txt.textContent = info.text;
  }

  function bindLiveHandlers(root) {
    if (!root || root === boundModalRoot) return;
    boundModalRoot = root;
    root.addEventListener('input', ev => {
      const target = ev.target;
      if (!target || !target.id || !target.id.startsWith('account-')) return;
      if (target.id === 'account-password') {
        ui.draft.password = target.value;
        updateStrengthDom(root, target.value);
      } else if (target.id === 'account-confirm-password') {
        ui.draft.confirmPassword = target.value;
      } else if (target.id === 'account-email') {
        ui.draft.email = target.value.trim();
      } else if (target.id === 'account-code') {
        ui.draft.code = target.value.trim();
      } else if (target.id === 'account-captcha-code') {
        ui.draft.captchaCode = target.value.trim();
      } else if (target.id === 'account-display-name') {
        ui.draft.displayName = target.value.trim();
      } else if (target.id === 'account-redeem-code') {
        ui.draft.redeemCode = target.value.trim();
      } else if (target.id === 'account-grant-code') {
        ui.draft.grantCode = target.value.trim();
      } else if (target.id === 'account-server-url') {
        ui.draft.serverBaseUrl = target.value.trim();
      } else if (target.id === 'account-current-password') {
        ui.draft.currentPassword = target.value;
      } else if (target.id === 'account-new-password') {
        ui.draft.newPassword = target.value;
      }
    });
    root.addEventListener('change', ev => {
      if (ev.target?.id === 'account-accept-terms') {
        ui.draft.acceptedTerms = Boolean(ev.target.checked);
      }
    });
    root.addEventListener('keydown', ev => {
      if (ev.key !== 'Enter') return;
      const target = ev.target;
      if (!target || !target.id || !target.id.startsWith('account-')) return;
      if (target.id === 'account-server-url') {
        ev.preventDefault();
        root.querySelector('[data-action="account-save-server"]')?.click();
      } else if (target.id === 'account-redeem-code') {
        ev.preventDefault();
        root.querySelector('[data-action="account-redeem"]')?.click();
      } else if (target.id === 'account-grant-code') {
        ev.preventDefault();
        root.querySelector('[data-action="account-complete-grant"]')?.click();
      } else if (['account-email', 'account-code', 'account-password', 'account-confirm-password', 'account-display-name'].includes(target.id)) {
        ev.preventDefault();
        const submitBtn = root.querySelector('.account-submit-btn');
        if (submitBtn && !submitBtn.disabled) submitBtn.click();
      }
    });
  }

  function syncInputsFromDom(root) {
    if (!root) return;
    bindLiveHandlers(root);
    const read = id => root.querySelector(`#${id}`)?.value;
    const s = read('account-server-url'); if (s !== undefined) ui.draft.serverBaseUrl = s.trim();
    const e = read('account-email'); if (e !== undefined) ui.draft.email = e.trim();
    const p = read('account-password'); if (p !== undefined) ui.draft.password = p;
    const cp = read('account-confirm-password'); if (cp !== undefined) ui.draft.confirmPassword = cp;
    const c = read('account-code'); if (c !== undefined) ui.draft.code = c.trim();
    const cap = read('account-captcha-code'); if (cap !== undefined) ui.draft.captchaCode = cap.trim();
    const n = read('account-display-name'); if (n !== undefined) ui.draft.displayName = n.trim();
    const g = read('account-grant-code'); if (g !== undefined) ui.draft.grantCode = g.trim();
    const r = read('account-redeem-code'); if (r !== undefined) ui.draft.redeemCode = r.trim();
    const curp = read('account-current-password'); if (curp !== undefined) ui.draft.currentPassword = curp;
    const newp = read('account-new-password'); if (newp !== undefined) ui.draft.newPassword = newp;
    const termsEl = root.querySelector('#account-accept-terms');
    if (termsEl) ui.draft.acceptedTerms = Boolean(termsEl.checked);
  }

  function startCooldown(seconds = 60) {
    ui.cooldownLeft = Math.max(1, Number(seconds) || 60);
    if (ui.cooldownTimer) clearInterval(ui.cooldownTimer);
    ui.cooldownTimer = setInterval(() => {
      ui.cooldownLeft -= 1;
      const btn = document.querySelector('#account-send-code-btn');
      if (ui.cooldownLeft <= 0) {
        clearInterval(ui.cooldownTimer);
        ui.cooldownTimer = null;
        ui.cooldownLeft = 0;
        if (btn) {
          btn.disabled = Boolean(ui.busy);
          btn.textContent = '重新获取';
        }
      } else if (btn) {
        btn.disabled = true;
        btn.textContent = `${ui.cooldownLeft}s 后重发`;
      }
    }, 1000);
  }

  function needsCodeInput() {
    return ui.view === 'register' || ui.view === 'reset' || (ui.view === 'login' && ui.loginMethod === 'code');
  }

  async function loadCaptcha({ silent = true } = {}) {
    if (!api?.accountCaptcha || !ui.status?.configured) return;
    if (ui.health && ui.health.online === false) return;
    if (ui.health && ui.health.requireCaptcha === false) return;
    try {
      const res = await api.accountCaptcha();
      ui.captcha = { id: res.captchaId || '', imageDataUrl: res.imageDataUrl || '' };
      ui.draft.captchaCode = '';
    } catch (err) {
      ui.captcha = { id: '', imageDataUrl: '' };
      if (!silent) ui.error = err?.message || '图形验证码加载失败，请确认账号服务已启动。';
    }
  }

  async function refresh({ loadDevices = true } = {}) {
    if (!api?.accountStatus) return null;
    ui.status = await api.accountStatus();
    if (!ui.draft.serverBaseUrl && ui.status?.serverBaseUrl) {
      ui.draft.serverBaseUrl = ui.status.serverBaseUrl;
    }
    if (ui.status?.configured && api.accountHealth) {
      ui.health = await api.accountHealth().catch(() => ({ configured: true, online: false }));
    } else {
      ui.health = null;
    }
    if (ui.status?.configured && api.accountPurchaseGuide) {
      ui.purchaseGuide = await api.accountPurchaseGuide().catch(() => null);
    } else {
      ui.purchaseGuide = null;
    }
    if (ui.status?.configured && !ui.status?.authenticated && needsCodeInput() && !ui.captcha.imageDataUrl) {
      await loadCaptcha({ silent: true });
    }
    if (loadDevices && ui.status?.authenticated && api.accountDevices) {
      try {
        const res = await api.accountDevices();
        ui.devices = Array.isArray(res?.devices) ? res.devices : [];
        ui.maxDevices = Number(res?.maxDevices) || 0;
        ui.devicesLoaded = true;
      } catch {
        ui.devices = [];
        ui.devicesLoaded = false;
      }
    } else if (!ui.status?.authenticated) {
      ui.devices = [];
      ui.maxDevices = 0;
      ui.devicesLoaded = false;
    }
    return ui.status;
  }

  function formatDate(iso) {
    if (!iso) return '永久';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
  }

  function leaseDescription(status) {
    const lease = status.lease;
    if (lease?.valid) {
      const planEnd = lease.planExpiresAt ? `会员到期 ${formatDate(lease.planExpiresAt)}` : '永久会员';
      const sync = status.leaseSync?.message ? ` · ${status.leaseSync.message}` : '';
      return `${lease.planLabel || lease.plan} · ${planEnd} · 本机离线授权至 ${formatDate(lease.leaseExpiresAt)}${sync}`;
    }
    return lease?.reason || status.leaseSync?.message || (status.leaseSync?.state === 'synced'
      ? '当前为免费档。开通会员后，离线授权会自动同步到这台电脑。'
      : '这台电脑暂无离线授权。已在官网兑换的会员会在联网后同步。');
  }

  function applyLeaseUpdate(status) {
    const wasAuthenticated = ui.status?.authenticated;
    ui.status = status;
    if (status.authenticated) {
      const summary = boundModalRoot?.querySelector('#account-lease-summary');
      if (summary) summary.textContent = leaseDescription(status);
    } else if (status.leaseSync?.state === 'signed-out') {
      ui.error = status.leaseSync.message;
      ui.devices = [];
      ui.devicesLoaded = false;
    }
    return wasAuthenticated !== status.authenticated;
  }

  function renderAdvancedServerDrawer(st, disabled) {
    const serverVal = escape(ui.draft.serverBaseUrl || st.serverBaseUrl || '');
    const sourceBadge = st.configured
      ? (st.serverSource === 'bundled' ? '官方内置服务' : escape(st.serverBaseUrl))
      : '未连接（纯本地离线）';
    return `
      <details class="account-advanced-drawer">
        <summary>
          <span>高级设置：账号服务连接与离线切换</span>
          <span class="badge ${st.configured ? 'pass' : ''}">${sourceBadge}</span>
        </summary>
        <div class="account-advanced-body">
          <div class="account-server-row">
            <input id="account-server-url" type="url" value="${serverVal}" placeholder="例如 https://auth.your-domain.com 或 http://127.0.0.1:8787" spellcheck="false" autocomplete="off" ${disabled} />
            <button type="button" class="button small" data-action="account-save-server" ${disabled}>保存地址</button>
            <button type="button" class="button secondary small" data-action="account-fill-local" ${disabled}>连本机开发服</button>
            ${st.configured ? `<button type="button" class="button quiet small" data-action="account-clear-server" ${disabled}>切回纯离线</button>` : ''}
          </div>
          <p class="hint">正式发布版会预置官网账号服务地址，普通用户无需填写；本栏仅用于本地联调或私有化部署切换。</p>
        </div>
      </details>
    `;
  }

  function render() {
    setTimeout(() => {
      const modalRoot = document.getElementById('modal-root');
      if (modalRoot) bindLiveHandlers(modalRoot);
    }, 0);

    const st = ui.status || { configured: false, mode: 'local-offline', authenticated: false, serverBaseUrl: '', deviceId: '' };
    const disabled = ui.busy ? 'disabled' : '';
    const health = ui.health;

    const feedback = [
      ui.error ? `<p class="membership-note danger">${escape(ui.error)}</p>` : '',
      ui.notice ? `<p class="membership-note account-note-ok">${escape(ui.notice)}</p>` : ''
    ].join('');

    if (!st.configured) {
      return `<div class="account-panel">
        ${feedback}
        <section class="account-auth-card account-welcome-offline">
          <div class="account-brand-head">
            <span class="account-brand-mark">DT</span>
            <div>
              <strong>导演台剧场 · 统一云端账号</strong>
              <small>当前处于纯本地离线模式，所有项目与创作文件完全保留在本机。</small>
            </div>
          </div>
          <p class="account-desc">连接官网账号服务后，即可使用真实邮箱验证码注册/登录、官网一键回跳授权、兑换码开通会员与跨电脑设备管理。</p>
          <div class="account-offline-actions">
            <button type="button" class="button" data-action="account-fill-local" ${disabled}>连接本机官网账号服务（联调）</button>
          </div>
        </section>
        ${renderAdvancedServerDrawer(st, disabled)}
      </div>`;
    }

    if (!st.authenticated) {
      const view = ui.view;
      const showCode = needsCodeInput();
      const requireCaptcha = health ? health.requireCaptcha !== false : true;
      const showPassword = view === 'register' || view === 'reset' || (view === 'login' && ui.loginMethod === 'password');
      const showConfirm = view === 'register' || view === 'reset';
      const submitAction = view === 'register' ? 'account-register' : view === 'reset' ? 'account-reset-password' : 'account-login';
      const submitLabel = view === 'register' ? '创建账号并登录' : view === 'reset' ? '确认重置密码' : '登录账号';
      const pwdLabel = view === 'register' ? '设置登录密码' : view === 'reset' ? '设置新密码' : '登录密码';
      const strength = evaluatePasswordStrength(ui.draft.password);

      const serverWarn = health && health.online === false
        ? `<p class="membership-note danger">暂未连接到账号服务（${escape(st.serverBaseUrl)}）。请确认服务端已启动，或在下方「高级设置」检查服务地址。</p>`
        : (health && health.online && !health.mailConfigured
          ? `<p class="membership-note">当前账号服务处于<strong>本机测试发信模式</strong>（尚未配置邮箱 SMTP / Resend 密钥），验证码会输出到服务端控制台；正式上线配置真实发信邮箱后将直发用户收件箱。</p>`
          : '');

      const sendBtnDisabled = ui.busy || ui.cooldownLeft > 0 ? 'disabled' : '';
      const sendBtnText = ui.busy === 'send-code'
        ? '发送中…'
        : ui.cooldownLeft > 0
          ? `${ui.cooldownLeft}s 后重发`
          : '获取验证码';

      return `<div class="account-panel">
        ${serverWarn}
        ${feedback}

        <section class="account-auth-card">
          <div class="account-brand-head">
            <span class="account-brand-mark">DT</span>
            <div>
              <strong>${view === 'register' ? '注册导演台剧场账号' : view === 'reset' ? '通过邮箱重置密码' : '登录导演台剧场账号'}</strong>
              <small>同一邮箱账号互通官网个人中心与 Windows 桌面客户端</small>
            </div>
          </div>

          ${view === 'reset' ? `
            <div class="account-subbar">
              <span>通过注册邮箱接收 6 位验证码安全重设密码</span>
              <button type="button" class="account-link-btn" data-action="account-auth-mode" data-mode="login">← 返回登录</button>
            </div>
          ` : `
            <div class="account-primary-tabs" role="tablist">
              <button type="button" class="account-primary-tab ${view === 'login' ? 'active' : ''}" data-action="account-auth-mode" data-mode="login" role="tab" aria-selected="${view === 'login'}">账号登录</button>
              <button type="button" class="account-primary-tab ${view === 'register' ? 'active' : ''}" data-action="account-auth-mode" data-mode="register" role="tab" aria-selected="${view === 'register'}">邮箱注册</button>
            </div>
          `}

          ${view === 'login' ? `
            <div class="account-subbar">
              <div class="account-method-pills">
                <button type="button" class="account-link-btn ${ui.loginMethod === 'password' ? 'is-active' : 'is-muted'}" data-action="account-login-method" data-method="password">密码登录</button>
                <span class="account-dot">·</span>
                <button type="button" class="account-link-btn ${ui.loginMethod === 'code' ? 'is-active' : 'is-muted'}" data-action="account-login-method" data-method="code">邮箱验证码登录</button>
              </div>
              <button type="button" class="account-link-btn is-muted" data-action="account-auth-mode" data-mode="reset">忘记密码？</button>
            </div>
          ` : ''}

          <div class="field">
            <label for="account-email">邮箱地址</label>
            <input id="account-email" type="email" value="${escape(ui.draft.email)}" placeholder="name@example.com" autocomplete="email" ${disabled} />
          </div>

          ${showCode && requireCaptcha ? `
            <div class="field">
              <label for="account-captcha-code">图形防刷验证码 <span class="account-field-tip">点击图片可刷新</span></label>
              <div class="account-inline-row">
                <input id="account-captcha-code" type="text" maxlength="6" value="${escape(ui.draft.captchaCode)}" placeholder="输入右侧 4 位字符" autocomplete="off" ${disabled} />
                <button type="button" class="account-captcha-btn" data-action="account-refresh-captcha" title="点击刷新图形验证码" ${disabled}>
                  ${ui.captcha.imageDataUrl
                    ? `<img src="${ui.captcha.imageDataUrl}" alt="图形验证码" />`
                    : '<span>加载验证码</span>'}
                </button>
              </div>
            </div>
          ` : ''}

          ${showCode ? `
            <div class="field">
              <label for="account-code">6 位邮箱验证码</label>
              <div class="account-inline-row">
                <input id="account-code" type="text" inputmode="numeric" maxlength="6" value="${escape(ui.draft.code)}" placeholder="输入邮箱收到的 6 位数字" autocomplete="one-time-code" ${disabled} />
                <button type="button" id="account-send-code-btn" class="button secondary small" data-action="account-send-code" ${sendBtnDisabled}>${sendBtnText}</button>
              </div>
            </div>
          ` : ''}

          ${showPassword ? `
            <div class="field">
              <label for="account-password">${pwdLabel}</label>
              <div class="account-pwd-wrap">
                <input id="account-password" type="${ui.showPwd ? 'text' : 'password'}" value="${escape(ui.draft.password)}" placeholder="${view === 'login' ? '请输入密码' : '至少 8 位，需同时包含字母和数字'}" autocomplete="${view === 'login' ? 'current-password' : 'new-password'}" ${disabled} />
                <button type="button" class="account-pwd-eye" data-action="account-toggle-pwd" data-target="main">${ui.showPwd ? '隐藏' : '显示'}</button>
              </div>
              ${showConfirm ? `
                <div id="account-pwd-strength" class="account-pwd-strength ${strength.level}">
                  <div class="account-strength-bars"><span></span><span></span><span></span></div>
                  <small>${escape(strength.text)}</small>
                </div>
              ` : ''}
            </div>
          ` : ''}

          ${showConfirm ? `
            <div class="field">
              <label for="account-confirm-password">确认密码</label>
              <div class="account-pwd-wrap">
                <input id="account-confirm-password" type="${ui.showConfirmPwd ? 'text' : 'password'}" value="${escape(ui.draft.confirmPassword)}" placeholder="请再次输入相同密码" autocomplete="new-password" ${disabled} />
                <button type="button" class="account-pwd-eye" data-action="account-toggle-pwd" data-target="confirm">${ui.showConfirmPwd ? '隐藏' : '显示'}</button>
              </div>
            </div>
          ` : ''}

          ${view === 'register' ? `
            <div class="field">
              <label for="account-display-name">称呼 / 工作室名（可选）</label>
              <input id="account-display-name" type="text" maxlength="40" value="${escape(ui.draft.displayName)}" placeholder="如：导演名字或团队名" ${disabled} />
            </div>
            <label class="account-terms-row">
              <input id="account-accept-terms" type="checkbox" ${ui.draft.acceptedTerms ? 'checked' : ''} ${disabled} />
              <span>我已阅读并同意 <button type="button" class="account-link-btn" data-action="account-open-portal" data-page="terms">《用户协议》</button> 与 <button type="button" class="account-link-btn" data-action="account-open-portal" data-page="privacy">《隐私政策》</button></span>
            </label>
          ` : ''}

          <div class="account-submit-row">
            <button type="button" class="button account-submit-btn" data-action="${submitAction}" ${disabled}>
              ${ui.busy === 'auth' ? '处理中…' : submitLabel}
            </button>
          </div>

          <div class="account-divider"><span>或通过官方网站统一认证</span></div>

          <div class="account-portal-handoff">
            <button type="button" class="button secondary" data-action="account-browser-auth" data-mode="${view === 'register' ? 'register' : 'login'}" ${disabled}>
              ${ui.busy === 'browser-auth' ? '正在打开官网…' : (view === 'register' ? '在官网浏览器中注册并一键回跳登录' : '在官网浏览器中登录并一键回跳')}
            </button>
            <small>与官网个人中心无缝互通，完成后自动唤醒客户端并同步会员权益。</small>
          </div>

          ${ui.awaitingBrowserAuth || st.pendingBrowserAuth ? `
            <div class="account-manual-grant">
              <label for="account-grant-code">若浏览器未自动回跳，可粘贴官网给出的一次性授权码：</label>
              <div class="account-inline-row">
                <input id="account-grant-code" type="text" value="${escape(ui.draft.grantCode)}" placeholder="粘贴 DTG-xxxx 一次性授权码" spellcheck="false" autocomplete="off" ${disabled} />
                <button type="button" class="button small" data-action="account-complete-grant" ${disabled}>完成登录</button>
              </div>
            </div>
          ` : ''}
        </section>

        ${renderAdvancedServerDrawer(st, disabled)}
      </div>`;
    }

    const initial = String(st.displayName || st.accountLabel || 'D').trim().slice(0, 1).toUpperCase();

    const deviceRows = ui.devices.length
      ? ui.devices.map(dev => `<div class="account-device-row">
          <div>
            <strong>${escape(dev.deviceName || dev.deviceId)} ${dev.current ? '<span class="badge pass">本机</span>' : ''}</strong>
            <small><code>${escape(dev.deviceId)}</code> · 最近活跃 ${formatDate(dev.lastSeenAt)}</small>
          </div>
          <button type="button" class="button quiet small" data-action="account-unbind-device" data-device-id="${escape(dev.deviceId)}" ${disabled}>${dev.current ? '解绑并退出' : '解绑'}</button>
        </div>`).join('')
      : '<p class="hint">暂无桌面设备记录，点击「刷新列表」同步最新状态。</p>';

    return `<div class="account-panel">
      ${feedback}
      <section class="account-lease-card">
        <div class="account-lease-head">
          <div class="account-user-id">
            <span class="account-avatar">${escape(initial)}</span>
            <div>
              <strong>${escape(st.displayName || st.accountLabel || st.accountId)}</strong>
              <small>${escape(st.accountLabel || '')}</small>
              <small id="account-lease-summary" aria-live="polite">${escape(leaseDescription(st))}</small>
            </div>
          </div>
          <div class="account-lease-actions">
            <button type="button" class="button secondary small" data-action="account-open-portal" data-page="account" ${disabled}>官网个人中心</button>
            <button type="button" class="button secondary small" data-action="account-refresh-lease" ${disabled}>${ui.busy === 'refresh' ? '刷新中…' : '刷新租约'}</button>
            <button type="button" class="button quiet small" data-action="account-logout" ${disabled}>退出登录</button>
          </div>
        </div>
      </section>

      <section class="account-redeem-card">
        <label for="account-redeem-code">兑换码开通 / 续费会员</label>
        <div class="account-inline-row">
          <input id="account-redeem-code" type="text" value="${escape(ui.draft.redeemCode)}" placeholder="例如 DT-PRO-XXXX-XXXX-XXXX" spellcheck="false" autocomplete="off" ${disabled} />
          <button type="button" class="button small" data-action="account-redeem" ${disabled}>${ui.busy === 'redeem' ? '核销中…' : '立即兑换'}</button>
        </div>
        <div class="account-purchase-guide">
          <div class="account-purchase-head">
            <strong>还没有兑换码？</strong>
            <div class="account-purchase-actions">
              <button type="button" class="button secondary small" data-action="account-open-purchase" ${disabled}>${escape(ui.purchaseGuide?.purchaseLabel || '获取兑换码 / 购买会员')}</button>
              ${ui.purchaseGuide?.contactWechat ? `<button type="button" class="button quiet small" data-action="account-copy-contact" ${disabled}>复制客服：${escape(ui.purchaseGuide.contactWechat)}</button>` : ''}
            </div>
          </div>
          <small>${escape(ui.purchaseGuide?.contactNote || 'Plus ¥7/月（2台设备）· Pro ¥50/年（3台设备）· 永久会员 ¥99（5台设备）。获取兑换码后直接输入即可秒开通。')}</small>
        </div>
      </section>

      <section class="account-devices-card">
        <div class="account-devices-head">
          <strong>已绑定桌面设备（${ui.devices.length}${ui.maxDevices ? ` / ${ui.maxDevices}` : ''}）</strong>
          <button type="button" class="button quiet small" data-action="account-refresh-devices" ${disabled}>刷新列表</button>
        </div>
        <div class="account-device-list">${deviceRows}</div>
      </section>

      <details class="account-advanced-drawer">
        <summary><span>账号安全：修改登录密码</span></summary>
        <div class="account-advanced-body">
          <div class="account-pwd-change-grid">
            <div class="field">
              <label for="account-current-password">当前密码</label>
              <input id="account-current-password" type="password" value="${escape(ui.draft.currentPassword)}" autocomplete="current-password" ${disabled} />
            </div>
            <div class="field">
              <label for="account-new-password">新密码（至少 8 位，含字母与数字）</label>
              <input id="account-new-password" type="password" value="${escape(ui.draft.newPassword)}" autocomplete="new-password" ${disabled} />
            </div>
          </div>
          <div class="form-actions" style="margin-top:8px">
            <button type="button" class="button small" data-action="account-change-password" ${disabled}>确认修改密码</button>
          </div>
        </div>
      </details>

      ${renderAdvancedServerDrawer(st, disabled)}
    </div>`;
  }

  async function handleAction(action, button, modalRoot) {
    syncInputsFromDom(modalRoot);
    ui.error = '';
    ui.notice = '';
    try {
      if (action === 'account-auth-mode') {
        const nextMode = button.dataset.mode || 'login';
        ui.view = ['login', 'register', 'reset'].includes(nextMode) ? nextMode : 'login';
        if (needsCodeInput() && !ui.captcha.imageDataUrl) {
          await loadCaptcha({ silent: true });
        }
        await onUpdated(false);
        return true;
      }
      if (action === 'account-login-method') {
        ui.loginMethod = button.dataset.method === 'code' ? 'code' : 'password';
        if (needsCodeInput() && !ui.captcha.imageDataUrl) {
          await loadCaptcha({ silent: true });
        }
        await onUpdated(false);
        return true;
      }
      if (action === 'account-toggle-pwd') {
        if (button.dataset.target === 'confirm') ui.showConfirmPwd = !ui.showConfirmPwd;
        else ui.showPwd = !ui.showPwd;
        await onUpdated(false);
        return true;
      }
      if (action === 'account-refresh-captcha') {
        await loadCaptcha({ silent: false });
        await onUpdated(false);
        return true;
      }
      if (action === 'account-fill-local') {
        ui.busy = 'server';
        await onUpdated(false);
        ui.draft.serverBaseUrl = 'http://127.0.0.1:8787';
        ui.status = await api.accountConfigureServer('http://127.0.0.1:8787');
        ui.notice = '已连接本机官网账号服务（http://127.0.0.1:8787）。';
        await refresh({ loadDevices: true });
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-save-server') {
        ui.busy = 'server';
        await onUpdated(false);
        ui.status = await api.accountConfigureServer(ui.draft.serverBaseUrl);
        ui.captcha = { id: '', imageDataUrl: '' };
        ui.notice = ui.status.configured ? `已连接账号服务：${ui.status.serverBaseUrl}` : '已切换为纯本地离线模式。';
        await refresh({ loadDevices: true });
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-clear-server') {
        ui.busy = 'server';
        await onUpdated(false);
        ui.draft.serverBaseUrl = '';
        ui.status = await api.accountConfigureServer('');
        ui.devices = [];
        ui.health = null;
        ui.captcha = { id: '', imageDataUrl: '' };
        ui.notice = '已切回纯本地离线模式。';
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-send-code') {
        if (!ui.draft.email) throw new Error('请先输入邮箱地址。');
        const requireCaptcha = ui.health ? ui.health.requireCaptcha !== false : true;
        if (requireCaptcha && !ui.draft.captchaCode) {
          throw new Error('请先输入图形验证码，再获取邮箱验证码。');
        }
        ui.busy = 'send-code';
        await onUpdated(false);
        const purpose = ui.view === 'register' ? 'register' : ui.view === 'reset' ? 'reset' : 'login';
        try {
          const res = await api.accountSendCode({
            email: ui.draft.email,
            purpose,
            captchaId: ui.captcha.id,
            captchaCode: ui.draft.captchaCode
          });
          startCooldown(res.cooldownSeconds || ui.health?.emailCooldownSeconds || 60);
          ui.notice = res.devCode
            ? `${res.message}（本机联调验证码：${res.devCode}）`
            : res.message;
          await loadCaptcha({ silent: true });
          await onUpdated(false);
          showToast(res.message);
        } catch (err) {
          await loadCaptcha({ silent: true });
          throw err;
        }
        return true;
      }
      if (action === 'account-register') {
        if (!ui.draft.email) throw new Error('请输入邮箱地址。');
        if (!ui.draft.code) throw new Error('请输入 6 位邮箱验证码。');
        if (!ui.draft.password || ui.draft.password.length < 8) throw new Error('请设置至少 8 位且包含字母与数字的密码。');
        if (ui.draft.password !== ui.draft.confirmPassword) throw new Error('两次输入的密码不一致，请核对。');
        if (!ui.draft.acceptedTerms) throw new Error('请先勾选同意《用户协议》与《隐私政策》。');
        ui.busy = 'auth';
        await onUpdated(false);
        ui.status = await api.accountRegister({
          email: ui.draft.email,
          code: ui.draft.code,
          password: ui.draft.password,
          displayName: ui.draft.displayName,
          acceptedTerms: true
        });
        ui.draft.password = '';
        ui.draft.confirmPassword = '';
        ui.draft.code = '';
        await refresh({ loadDevices: true });
        ui.notice = '账号注册并登录成功！';
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-login') {
        if (!ui.draft.email) throw new Error('请输入邮箱地址。');
        const method = ui.loginMethod === 'code' ? 'code' : 'password';
        if (method === 'code' && !ui.draft.code) throw new Error('请输入 6 位邮箱验证码。');
        if (method === 'password' && !ui.draft.password) throw new Error('请输入登录密码。');
        ui.busy = 'auth';
        await onUpdated(false);
        ui.status = await api.accountLogin({
          identifier: ui.draft.email,
          credential: method === 'code' ? ui.draft.code : ui.draft.password,
          method
        });
        ui.draft.password = '';
        ui.draft.code = '';
        await refresh({ loadDevices: true });
        ui.notice = '账号登录成功！';
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-reset-password') {
        if (!ui.draft.email) throw new Error('请输入邮箱地址。');
        if (!ui.draft.code) throw new Error('请输入 6 位邮箱验证码。');
        if (ui.draft.password !== ui.draft.confirmPassword) throw new Error('两次输入的新密码不一致，请核对。');
        ui.busy = 'auth';
        await onUpdated(false);
        const res = await api.accountResetPassword({
          email: ui.draft.email,
          code: ui.draft.code,
          newPassword: ui.draft.password
        });
        ui.draft.password = '';
        ui.draft.confirmPassword = '';
        ui.draft.code = '';
        ui.view = 'login';
        ui.loginMethod = 'password';
        ui.status = res.status;
        ui.notice = res.message || '密码已重置，请使用新密码登录。';
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-browser-auth') {
        ui.busy = 'browser-auth';
        await onUpdated(false);
        await api.accountBrowserAuth({ mode: button.dataset.mode || 'login' });
        ui.awaitingBrowserAuth = true;
        ui.notice = '已在默认浏览器打开官网登录页，完成认证后将自动返回导演台剧场。';
        await onUpdated(false);
        showToast('请在浏览器中完成官网登录授权');
        return true;
      }
      if (action === 'account-complete-grant') {
        if (!ui.draft.grantCode) throw new Error('请粘贴官网提供的一次性授权码。');
        ui.busy = 'auth';
        await onUpdated(false);
        ui.status = await api.accountCompleteGrant({ grantCode: ui.draft.grantCode });
        ui.draft.grantCode = '';
        ui.awaitingBrowserAuth = false;
        await refresh({ loadDevices: true });
        ui.notice = '已通过官网授权码完成登录！';
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-open-portal') {
        await api.accountOpenPortal({ page: button.dataset.page || 'account' });
        return true;
      }
      if (action === 'account-open-purchase') {
        await api.accountOpenPurchase?.();
        return true;
      }
      if (action === 'account-copy-contact') {
        const contact = ui.purchaseGuide?.contactWechat || '';
        if (contact) {
          await api.productionCopy?.(contact);
          ui.notice = `已复制客服联系方式：${contact}`;
          await onUpdated(false);
          showToast(ui.notice);
        }
        return true;
      }
      if (action === 'account-change-password') {
        if (!ui.draft.currentPassword || !ui.draft.newPassword) throw new Error('请输入当前密码与新密码。');
        ui.busy = 'auth';
        await onUpdated(false);
        const res = await api.accountChangePassword({
          currentPassword: ui.draft.currentPassword,
          newPassword: ui.draft.newPassword,
          revokeOtherSessions: true
        });
        ui.draft.currentPassword = '';
        ui.draft.newPassword = '';
        ui.notice = res.message || '密码修改成功。';
        await onUpdated(false);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-redeem') {
        ui.busy = 'redeem';
        await onUpdated(false);
        const res = await api.accountRedeem(ui.draft.redeemCode);
        ui.draft.redeemCode = '';
        ui.status = res.status;
        await refresh({ loadDevices: true });
        ui.notice = res.message || '兑换成功！';
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-refresh-lease') {
        ui.busy = 'refresh';
        await onUpdated(false);
        ui.status = await api.accountRefreshLease();
        await refresh({ loadDevices: true });
        ui.notice = ui.status.leaseSync?.state === 'synced' ? '会员状态已同步。' : '';
        ui.error = ui.status.leaseSync?.message || '';
        await onUpdated(true);
        if (ui.notice || ui.error) showToast(ui.notice || ui.error);
        return true;
      }
      if (action === 'account-refresh-devices') {
        ui.busy = 'devices';
        await onUpdated(false);
        await refresh({ loadDevices: true });
        await onUpdated(false);
        return true;
      }
      if (action === 'account-unbind-device') {
        const deviceId = button.dataset.deviceId || '';
        ui.busy = 'devices';
        await onUpdated(false);
        const res = await api.accountUnbindDevice(deviceId);
        ui.status = res.status;
        await refresh({ loadDevices: true });
        ui.notice = `已解绑设备 ${deviceId}。`;
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-logout') {
        ui.busy = 'auth';
        await onUpdated(false);
        ui.status = await api.accountLogout();
        ui.devices = [];
        ui.notice = '已安全退出账号登录。';
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      return false;
    } catch (err) {
      ui.error = err?.message || String(err);
      await onUpdated(false);
      showToast(ui.error);
      return true;
    } finally {
      ui.busy = '';
      await onUpdated(false);
    }
  }

  return { refresh, render, handleAction, bindLiveHandlers, applyLeaseUpdate, state: ui };
};
