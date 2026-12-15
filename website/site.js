'use strict';

/* Synchronous theme boot (prevents dark/light flash before paint) */
(() => {
  try {
    const saved = localStorage.getItem('dt_site_theme');
    if (saved === 'dark' || saved === 'light') {
      document.documentElement.dataset.theme = saved;
    } else {
      document.documentElement.dataset.theme = 'light';
    }
  } catch {
    document.documentElement.dataset.theme = 'light';
  }
})();

document.addEventListener('DOMContentLoaded', () => {
  // 1. Theme Toggle Button
  const themeBtn = document.getElementById('theme-toggle');
  function syncThemeButton() {
    if (!themeBtn) return;
    const isDark = document.documentElement.dataset.theme === 'dark';
    themeBtn.setAttribute('aria-pressed', String(isDark));
    themeBtn.setAttribute('title', isDark ? '切换至明亮纸感主题' : '切换至深色暗房主题');
    themeBtn.innerHTML = isDark
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  }
  if (themeBtn) {
    syncThemeButton();
    themeBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('dt_site_theme', next); } catch {}
      syncThemeButton();
    });
  }

  const portal = window.DTPortal;
  portal?.hydrateNavAccountButton();
  document.querySelectorAll('[data-portal-page]').forEach(link => {
    const url = portal?.accountPageUrl(link.dataset.portalPage);
    if (!url) return;
    link.href = url;
    if (link.dataset.portalLabel) link.textContent = link.dataset.portalLabel;
  });

  // 3. Generic Segmented Sub-View Controller (supports hash deep-links + keyboard navigation)
  function initTabGroup(containerSelector, buttonSelector, options = {}) {
    const list = document.querySelector(containerSelector);
    if (!list) return null;
    const tabs = Array.from(list.querySelectorAll(buttonSelector));
    if (!tabs.length) return null;
    const panels = tabs.map(t => document.getElementById(t.getAttribute('aria-controls')));

    function activate(index, { historyMode, focus = false } = {}) {
      tabs.forEach((tab, i) => {
        const active = i === index;
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        const panel = panels[i];
        if (!panel) return;
        if (!active && !panel.hidden) panel.querySelectorAll('video').forEach(video => video.pause());
        panel.hidden = !active;
      });
      if (focus) tabs[index].focus();
      if (historyMode && options.syncHash && tabs[index].dataset.hash) {
        const key = tabs[index].dataset.hash;
        const targetHash = '#' + (options.parentHash ? options.parentHash + '/' + key : key);
        if (location.hash !== targetHash) {
          history[historyMode](null, '', targetHash);
          window.dispatchEvent(new Event('dt-tab-route'));
        }
      }
    }

    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => activate(idx, { historyMode: 'pushState' }));
      tab.addEventListener('keydown', ev => {
        const next = {
          ArrowLeft: (idx + tabs.length - 1) % tabs.length,
          ArrowRight: (idx + 1) % tabs.length,
          Home: 0,
          End: tabs.length - 1
        }[ev.key];
        if (next === undefined) return;
        ev.preventDefault();
        activate(next, { historyMode: 'replaceState', focus: true });
      });
    });

    function activateByHash() {
      if (!options.syncHash) return false;
      const [section, step] = location.hash.slice(1).split('/');
      if (options.parentHash && section !== options.parentHash) return false;
      const key = options.parentHash ? step : section;
      if (!key) {
        activate(0);
        return true;
      }
      const found = tabs.findIndex(t => t.dataset.hash === key);
      if (found >= 0) {
        activate(found);
        return true;
      }
      return false;
    }

    if (!activateByHash()) activate(0);
    if (options.syncHash) {
      window.addEventListener('hashchange', activateByHash);
      window.addEventListener('dt-tab-route', activateByHash);
    }

    // Allow in-page jump triggers like [data-switch-view="workflow"]
    if (options.switchAttr) {
      document.querySelectorAll('[' + options.switchAttr + ']').forEach(trigger => {
        trigger.addEventListener('click', ev => {
          const target = trigger.getAttribute(options.switchAttr);
          const found = tabs.findIndex(t => t.dataset.hash === target);
          if (found >= 0) {
            ev.preventDefault();
            activate(found, { historyMode: 'pushState', focus: true });
            window.scrollTo({ top: 0 });
          }
        });
      });
    }
  }

  initTabGroup('[data-view-tabs]', 'button[role="tab"]', { syncHash: true, switchAttr: 'data-switch-view' });
  initTabGroup('[data-step-tabs]', 'button[role="tab"]', { syncHash: true, parentHash: 'workflow' });
  window.addEventListener('pagehide', () => document.querySelector('#view-demo video')?.pause());

  const settings = window.DT_SITE_CONFIG || {};
  const installerLinks = document.querySelectorAll('[data-installer-link]');
  const accountHub = portal?.accountPageUrl('account.html');
  const purchaseStatus = document.getElementById('purchase-status');

  function renderDownload(remote) {
    const candidate = portal?.httpsLink(remote?.downloadUrl);
    const releaseIndex = 'https://github.com/shanxixi0329-dev/DirectorTheater/releases';
    const custom = candidate && candidate !== releaseIndex && candidate !== releaseIndex + '/latest';
    const url = custom ? candidate : settings.downloadUrl;
    if (url) installerLinks.forEach(link => { link.href = url; });
    const version = document.getElementById('dl-version');
    if (version) {
      const size = document.getElementById('dl-size');
      const knownInstaller = !custom || candidate === settings.downloadUrl;
      version.textContent = knownInstaller ? settings.downloadVersion : remote.downloadVersion || '自定义安装包';
      size.hidden = !knownInstaller || !settings.downloadSizeBytes;
      if (!size.hidden) size.textContent = (settings.downloadSizeBytes / (1024 * 1024)).toFixed(1) + ' MiB';
      const hash = (knownInstaller ? settings.downloadSha256 : remote.downloadSha256) || '';
      document.getElementById('dl-sha-box').hidden = !/^[0-9a-f]{64}$/i.test(hash);
      document.getElementById('dl-sha-val').textContent = hash;
      document.getElementById('dl-release-link').href = knownInstaller ? settings.releaseUrl : releaseIndex;
      if (custom && remote.downloadNotes) document.getElementById('dl-notes').textContent = remote.downloadNotes;
    }
    const footer = document.getElementById('footer-sub');
    if (footer && remote?.icpNumber) footer.textContent = 'DIRECTOR THEATER · ' + remote.icpNumber;
  }

  const offlineGuide = purchaseStatus?.textContent;
  function renderPurchase(guide, accountReady) {
    if (!purchaseStatus) return;
    const url = accountReady ? portal.httpsLink(guide?.purchaseUrl || settings.purchaseUrl) : '';
    const contact = guide?.contactWechat || settings.contactWechat || '';
    purchaseStatus.textContent = accountReady
      ? (url || contact ? '获取兑换码后，可在个人中心或桌面端激活。' : '已有兑换码可前往个人中心激活。')
      : offlineGuide;
    const buy = document.getElementById('buy-link');
    buy.hidden = !url;
    if (url) {
      buy.href = url;
      buy.textContent = guide?.purchaseLabel || settings.purchaseLabel;
    }
    const support = document.getElementById('purchase-contact');
    support.hidden = !contact;
    if (contact) document.getElementById('purchase-contact-value').textContent = contact;
    const redeem = document.getElementById('redeem-link');
    redeem.hidden = !accountReady;
    if (accountReady) redeem.href = accountHub;
  }

  renderDownload();
  renderPurchase();
  if (accountHub && installerLinks.length) {
    const accountOrigin = new URL(accountHub).origin;
    const publicSettings = path => fetch(accountOrigin + path, { credentials: 'omit', signal: AbortSignal.timeout(6000) })
      .then(res => res.ok ? res.json() : null).catch(() => null);
    void publicSettings('/v1/public/site-config').then(renderDownload);
    if (purchaseStatus) {
      void publicSettings('/v1/public/purchase-guide').then(guide => renderPurchase(guide, Boolean(guide)));
    }
  }

  // 4. Copy Download Link Button (pricing.html#download)
  const copyBtn = document.getElementById('copy-download');
  const copyStatus = document.getElementById('copy-status');
  const copyField = document.getElementById('copy-fallback');
  const dlLink = document.getElementById('download-link');
  if (copyBtn && copyStatus && copyField && dlLink) {
    copyBtn.hidden = false;
    copyBtn.addEventListener('click', async () => {
      const url = dlLink.href;
      try {
        await navigator.clipboard.writeText(url);
        copyField.hidden = true;
        copyStatus.textContent = '已复制安装包链接，可以发到 Windows 电脑打开。';
      } catch {
        copyField.value = url;
        copyField.hidden = false;
        copyField.focus();
        copyField.select();
        copyStatus.textContent = '请手动复制下方链接。';
      }
    });
  }
  document.getElementById('copy-contact')?.addEventListener('click', async () => {
    const value = document.getElementById('purchase-contact-value');
    const status = document.getElementById('copy-contact-status');
    try {
      await navigator.clipboard.writeText(value.textContent);
      status.textContent = '已复制客服微信';
    } catch {
      status.textContent = '请长按或选中微信号复制';
    }
  });
});
