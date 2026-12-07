'use strict';

window.createAccountUI = function ({ api, escape, onUpdated, showToast }) {
  const ui = {
    authMode: 'password', // 'password' | 'code' | 'register'
    status: null,
    devices: [],
    maxDevices: 0,
    devicesLoaded: false,
    busy: '',
    notice: '',
    error: '',
    draft: {
      serverBaseUrl: '',
      email: '',
      password: '',
      code: '',
      displayName: '',
      redeemCode: ''
    }
  };

  function syncInputsFromDom(root) {
    if (!root) return;
    const read = id => root.querySelector(`#${id}`)?.value;
    const s = read('account-server-url'); if (s !== undefined) ui.draft.serverBaseUrl = s.trim();
    const e = read('account-email'); if (e !== undefined) ui.draft.email = e.trim();
    const p = read('account-password'); if (p !== undefined) ui.draft.password = p;
    const c = read('account-code'); if (c !== undefined) ui.draft.code = c.trim();
    const n = read('account-display-name'); if (n !== undefined) ui.draft.displayName = n.trim();
    const r = read('account-redeem-code'); if (r !== undefined) ui.draft.redeemCode = r.trim();
  }

  async function refresh({ loadDevices = true } = {}) {
    if (!api?.accountStatus) return null;
    ui.status = await api.accountStatus();
    if (!ui.draft.serverBaseUrl && ui.status?.serverBaseUrl) {
      ui.draft.serverBaseUrl = ui.status.serverBaseUrl;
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

  function render() {
    const st = ui.status || { configured: false, mode: 'local-offline', authenticated: false, serverBaseUrl: '', deviceId: '' };
    const disabled = ui.busy ? 'disabled' : '';
    const serverVal = escape(ui.draft.serverBaseUrl || st.serverBaseUrl || '');

    const feedback = [
      ui.error ? `<p class="membership-note danger">${escape(ui.error)}</p>` : '',
      ui.notice ? `<p class="membership-note">${escape(ui.notice)}</p>` : ''
    ].join('');

    const serverConfigBlock = `
      <details class="account-server-box" ${!st.configured ? 'open' : ''}>
        <summary>
          <span>服务端连接</span>
          <span class="badge ${st.configured ? 'pass' : ''}">${st.configured ? escape(st.serverBaseUrl) : '纯本地离线模式'}</span>
        </summary>
        <div class="account-server-row">
          <input id="account-server-url" type="url" value="${serverVal}" placeholder="例如 http://127.0.0.1:8787 或 https://auth.example.com" spellcheck="false" autocomplete="off" ${disabled} />
          <button type="button" class="button small" data-action="account-save-server" ${disabled}>保存地址</button>
          ${!st.configured ? `<button type="button" class="button secondary small" data-action="account-fill-local" ${disabled}>一键连本机运营台</button>` : ''}
          ${st.configured ? `<button type="button" class="button quiet small" data-action="account-clear-server" ${disabled}>切回离线</button>` : ''}
        </div>
        <p class="hint">${st.serverSource === 'bundled' ? '当前已自动接入发行版预置账号服务；' : ''}配置已部署的账号服务地址后即可使用邮箱登录、兑换码激活与多设备管理；未配置时仅保持纯本地离线模式，绝不提供模拟假登录。</p>
      </details>
    `;

    if (!st.configured) {
      return `<div class="account-panel">
        ${serverConfigBlock}
        ${feedback}
        <div class="account-offline-card">
          <strong>当前为纯本地离线模式</strong>
          <p>你的项目文件、本地授权与 AI 配置均保存在本机。如需接入云端账号登录、兑换码开通或跨设备管理，请在上方填入正式账号服务地址。</p>
        </div>
      </div>`;
    }

    if (!st.authenticated) {
      const mode = ui.authMode;
      const modeTabs = `
        <div class="account-mode-tabs" role="tablist">
          <button type="button" class="account-mode-tab ${mode === 'password' ? 'active' : ''}" data-action="account-auth-mode" data-mode="password">密码登录</button>
          <button type="button" class="account-mode-tab ${mode === 'code' ? 'active' : ''}" data-action="account-auth-mode" data-mode="code">验证码登录</button>
          <button type="button" class="account-mode-tab ${mode === 'register' ? 'active' : ''}" data-action="account-auth-mode" data-mode="register">邮箱注册</button>
          <button type="button" class="account-mode-tab ${mode === 'reset' ? 'active' : ''}" data-action="account-auth-mode" data-mode="reset">忘记密码</button>
        </div>
      `;
      const showCode = mode === 'code' || mode === 'register' || mode === 'reset';
      const showPassword = mode === 'password' || mode === 'register' || mode === 'reset';
      const submitAction = mode === 'register' ? 'account-register' : mode === 'reset' ? 'account-reset-password' : 'account-login';
      const submitLabel = mode === 'register' ? '注册并登录' : mode === 'reset' ? '重置密码' : '登录账号';
      const pwdLabel = mode === 'register' ? '设置密码（至少 8 位）' : mode === 'reset' ? '设置新密码（至少 8 位）' : '登录密码';
      return `<div class="account-panel">
        ${serverConfigBlock}
        ${feedback}
        <section class="account-auth-card">
          ${modeTabs}
          <div class="field">
            <label for="account-email">邮箱地址</label>
            <input id="account-email" type="email" value="${escape(ui.draft.email)}" placeholder="name@example.com" autocomplete="email" ${disabled} />
          </div>
          ${showCode ? `<div class="field">
            <label for="account-code">6 位邮箱验证码</label>
            <div class="account-inline-row">
              <input id="account-code" type="text" inputmode="numeric" maxlength="6" value="${escape(ui.draft.code)}" placeholder="输入 6 位验证码" autocomplete="one-time-code" ${disabled} />
              <button type="button" class="button secondary small" data-action="account-send-code" ${disabled}>${ui.busy === 'send-code' ? '发送中…' : '获取验证码'}</button>
            </div>
          </div>` : ''}
          ${showPassword ? `<div class="field">
            <label for="account-password">${pwdLabel}</label>
            <input id="account-password" type="password" value="${escape(ui.draft.password)}" placeholder="${mode === 'password' ? '请输入密码' : '至少 8 位字符'}" autocomplete="${mode === 'password' ? 'current-password' : 'new-password'}" ${disabled} />
          </div>` : ''}
          ${mode === 'register' ? `<div class="field">
            <label for="account-display-name">称呼（可选）</label>
            <input id="account-display-name" type="text" value="${escape(ui.draft.displayName)}" placeholder="如：导演名字或工作室名" ${disabled} />
          </div>` : ''}
          <div class="form-actions">
            <button type="button" class="button" data-action="${submitAction}" ${disabled}>
              ${ui.busy === 'auth' ? '处理中…' : submitLabel}
            </button>
          </div>
        </section>
      </div>`;
    }

    const lease = st.lease;
    const leaseSummary = lease?.valid
      ? `DT2 在线租约有效（${escape(lease.planLabel || lease.plan)}）· 离线宽限剩余 ${lease.leaseRemainingDays} 天${lease.planExpiresAt ? ` · 会员到期 ${formatDate(lease.planExpiresAt)}` : ' · 永久会员'}`
      : '当前账号为免费档位，输入兑换码即可立即开通会员并签发离线宽限租约。';

    const deviceRows = ui.devices.length
      ? ui.devices.map(dev => `<div class="account-device-row">
          <div>
            <strong>${escape(dev.deviceName || dev.deviceId)} ${dev.current ? '<span class="badge pass">本机</span>' : ''}</strong>
            <small><code>${escape(dev.deviceId)}</code> · 最近活跃 ${formatDate(dev.lastSeenAt)}</small>
          </div>
          <button type="button" class="button quiet small" data-action="account-unbind-device" data-device-id="${escape(dev.deviceId)}" ${disabled}>${dev.current ? '解绑并退出' : '解绑'}</button>
        </div>`).join('')
      : '<p class="hint">暂无设备记录，点击「刷新设备」同步最新状态。</p>';

    return `<div class="account-panel">
      ${serverConfigBlock}
      ${feedback}
      <section class="account-lease-card">
        <div class="account-lease-head">
          <div>
            <strong>${escape(st.accountLabel || st.accountId)}</strong>
            <small>${leaseSummary}</small>
          </div>
          <div class="account-lease-actions">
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
      </section>

      <section class="account-devices-card">
        <div class="account-devices-head">
          <strong>已绑定设备（${ui.devices.length}${ui.maxDevices ? ` / ${ui.maxDevices}` : ''}）</strong>
          <button type="button" class="button quiet small" data-action="account-refresh-devices" ${disabled}>刷新列表</button>
        </div>
        <div class="account-device-list">${deviceRows}</div>
      </section>
    </div>`;
  }

  async function handleAction(action, button, modalRoot) {
    syncInputsFromDom(modalRoot);
    ui.error = '';
    ui.notice = '';
    try {
      if (action === 'account-auth-mode') {
        ui.authMode = button.dataset.mode || 'password';
        await onUpdated(false);
        return true;
      }
      if (action === 'account-fill-local') {
        ui.busy = 'server';
        await onUpdated(false);
        ui.draft.serverBaseUrl = 'http://127.0.0.1:8787';
        ui.status = await api.accountConfigureServer('http://127.0.0.1:8787');
        ui.notice = '已连接本机导演台运营台（http://127.0.0.1:8787）。';
        await refresh({ loadDevices: true });
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-save-server') {
        ui.busy = 'server';
        await onUpdated(false);
        ui.status = await api.accountConfigureServer(ui.draft.serverBaseUrl);
        ui.notice = ui.status.configured ? `已连接服务端：${ui.status.serverBaseUrl}` : '已切换为纯本地离线模式。';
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
        ui.notice = '已切回纯本地离线模式。';
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-send-code') {
        ui.busy = 'send-code';
        await onUpdated(false);
        const purpose = ui.authMode === 'register' ? 'register' : ui.authMode === 'reset' ? 'reset' : 'login';
        const res = await api.accountSendCode({ email: ui.draft.email, purpose });
        ui.notice = res.devCode ? `${res.message}（本机开发验证码：${res.devCode}）` : res.message;
        if (res.devCode) ui.draft.code = res.devCode;
        await onUpdated(false);
        showToast(res.message);
        return true;
      }
      if (action === 'account-register') {
        ui.busy = 'auth';
        await onUpdated(false);
        ui.status = await api.accountRegister({
          email: ui.draft.email,
          code: ui.draft.code,
          password: ui.draft.password,
          displayName: ui.draft.displayName
        });
        ui.draft.password = '';
        ui.draft.code = '';
        await refresh({ loadDevices: true });
        ui.notice = '账号注册并登录成功！';
        await onUpdated(true);
        showToast(ui.notice);
        return true;
      }
      if (action === 'account-login') {
        ui.busy = 'auth';
        await onUpdated(false);
        const method = ui.authMode === 'code' ? 'code' : 'password';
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
        ui.busy = 'auth';
        await onUpdated(false);
        const res = await api.accountResetPassword({
          email: ui.draft.email,
          code: ui.draft.code,
          newPassword: ui.draft.password
        });
        ui.draft.password = '';
        ui.draft.code = '';
        ui.authMode = 'password';
        ui.status = res.status;
        ui.notice = res.message || '密码已重置，请使用新密码登录。';
        await onUpdated(true);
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
        ui.notice = '在线租约已刷新。';
        await onUpdated(true);
        showToast(ui.notice);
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

  return { refresh, render, handleAction, state: ui };
};
