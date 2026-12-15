'use strict';

window.DTPortal = (() => {
  function httpsLink(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch {
      return '';
    }
  }

  function accountPortalBase() {
    const configured = httpsLink(window.DT_SITE_CONFIG?.accountPortalUrl);
    return configured ? new URL(configured).origin : '';
  }

  function resolveApiBase() {
    const portal = accountPortalBase();
    if (!['http:', 'https:'].includes(location.protocol) || location.hostname.endsWith('.github.io') || location.origin === 'null') return '';
    if (portal && location.origin !== portal) return '';
    return location.origin;
  }

  function accountPageUrl(page) {
    const base = accountPortalBase() || resolveApiBase();
    return base ? new URL(page, base + '/').href : '';
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtDate(iso) {
    if (!iso) return '永久有效';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
  }

  function daysLeft(iso) {
    if (!iso) return null;
    const ms = Date.parse(iso) - Date.now();
    if (!Number.isFinite(ms)) return null;
    return Math.max(0, Math.ceil(ms / 86400000));
  }

  function evalPassword(pwd) {
    const val = String(pwd || '');
    if (!val) return { level: 'none', ok: false, text: '至少 8 位，需同时包含字母和数字' };
    const hasLen = val.length >= 8;
    const hasMix = /[A-Za-z]/.test(val) && /\d/.test(val);
    let score = 0;
    if (hasLen) score += 1;
    if (hasMix) score += 1;
    if (val.length >= 12 || /[^A-Za-z0-9]/.test(val)) score += 1;
    if (!hasLen || !hasMix) {
      return { level: 'weak', ok: false, text: '密码较弱：请至少 8 位并同时包含字母与数字' };
    }
    if (score === 2) {
      return { level: 'medium', ok: true, text: '强度中等：可添加符号或更长字符进一步加固' };
    }
    return { level: 'strong', ok: true, text: '密码强度高' };
  }

  function getSession() {
    return {
      token: localStorage.getItem('dt_web_access_token') || '',
      refreshToken: localStorage.getItem('dt_web_refresh_token') || '',
      email: localStorage.getItem('dt_web_email') || '',
      displayName: localStorage.getItem('dt_web_name') || ''
    };
  }

  function saveSession(payload) {
    if (payload.accessToken) localStorage.setItem('dt_web_access_token', payload.accessToken);
    if (payload.refreshToken) localStorage.setItem('dt_web_refresh_token', payload.refreshToken);
    if (payload.accountLabel || payload.email) localStorage.setItem('dt_web_email', payload.accountLabel || payload.email);
    if (payload.displayName) localStorage.setItem('dt_web_name', payload.displayName);
  }

  function clearSession() {
    localStorage.removeItem('dt_web_access_token');
    localStorage.removeItem('dt_web_refresh_token');
    localStorage.removeItem('dt_web_email');
    localStorage.removeItem('dt_web_name');
  }

  async function apiFetch(apiBase, path, opts = {}) {
    if (!apiBase) {
      throw new Error('账号服务暂未开放。');
    }
    const { token } = getSession();
    const res = await fetch(apiBase + path, {
      ...opts,
      headers: {
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.auth && token ? { Authorization: 'Bearer ' + token } : {}),
        ...(opts.headers || {})
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data.message || ('请求失败（HTTP ' + res.status + '）')), { status: res.status, data });
    }
    return data;
  }

  function hydrateNavAccountButton(selector = '#nav-auth-btn') {
    const btn = document.querySelector(selector);
    if (!btn) return;
    const signedIn = Boolean(resolveApiBase() && getSession().token);
    const url = accountPageUrl(signedIn ? 'account.html' : 'auth.html');
    if (!url) return;
    btn.href = url;
    btn.textContent = signedIn ? '个人中心' : '账号服务';
  }

  return {
    resolveApiBase,
    accountPageUrl,
    httpsLink,
    esc,
    fmtDate,
    daysLeft,
    evalPassword,
    getSession,
    saveSession,
    clearSession,
    apiFetch,
    hydrateNavAccountButton
  };
})();
