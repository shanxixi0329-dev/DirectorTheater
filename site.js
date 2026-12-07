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

  // 2. Hydrate Account Button in Header
  if (window.DTPortal && document.getElementById('nav-auth-btn')) {
    window.DTPortal.hydrateNavAccountButton('#nav-auth-btn');
  }

  // 3. Generic Segmented Sub-View Controller (supports hash deep-links + keyboard navigation)
  function initTabGroup(containerSelector, buttonSelector, options = {}) {
    const list = document.querySelector(containerSelector);
    if (!list) return null;
    const tabs = Array.from(list.querySelectorAll(buttonSelector));
    if (!tabs.length) return null;
    const panels = tabs.map(t => document.getElementById(t.getAttribute('aria-controls')));

    function activate(index, { updateHash = false, focus = false } = {}) {
      const safeIdx = Math.max(0, Math.min(tabs.length - 1, index));
      tabs.forEach((tab, i) => {
        const active = i === safeIdx;
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        if (panels[i]) panels[i].hidden = !active;
      });
      if (focus) tabs[safeIdx].focus();
      if (updateHash && options.syncHash && tabs[safeIdx].dataset.hash) {
        const targetHash = '#' + tabs[safeIdx].dataset.hash;
        if (location.hash !== targetHash) {
          history.replaceState(null, '', targetHash);
        }
      }
    }

    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => activate(idx, { updateHash: true }));
      tab.addEventListener('keydown', ev => {
        const next = {
          ArrowLeft: (idx + tabs.length - 1) % tabs.length,
          ArrowRight: (idx + 1) % tabs.length,
          Home: 0,
          End: tabs.length - 1
        }[ev.key];
        if (next === undefined) return;
        ev.preventDefault();
        activate(next, { updateHash: true, focus: true });
      });
    });

    function activateByHash() {
      if (!options.syncHash) return false;
      const clean = location.hash.replace(/^#/, '').trim();
      if (!clean) return false;
      const found = tabs.findIndex(t => t.dataset.hash === clean);
      if (found >= 0) {
        activate(found, { updateHash: false });
        return true;
      }
      return false;
    }

    if (!activateByHash()) activate(0, { updateHash: false });
    if (options.syncHash) {
      window.addEventListener('hashchange', activateByHash);
    }

    // Allow in-page jump triggers like [data-switch-view="workflow"]
    if (options.switchAttr) {
      document.querySelectorAll('[' + options.switchAttr + ']').forEach(trigger => {
        trigger.addEventListener('click', ev => {
          const target = trigger.getAttribute(options.switchAttr);
          const found = tabs.findIndex(t => t.dataset.hash === target);
          if (found >= 0) {
            ev.preventDefault();
            activate(found, { updateHash: true });
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        });
      });
    }
    return { activate };
  }

  initTabGroup('[data-view-tabs]', 'button[role="tab"]', { syncHash: true, switchAttr: 'data-switch-view' });
  initTabGroup('[data-step-tabs]', 'button[role="tab"]', { syncHash: false });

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
        copyStatus.textContent = '已复制下载页链接，可发送到电脑浏览器打开。';
      } catch {
        copyField.value = url;
        copyField.hidden = false;
        copyField.focus();
        copyField.select();
        copyStatus.textContent = '请手动复制下方链接。';
      }
    });
  }
});
