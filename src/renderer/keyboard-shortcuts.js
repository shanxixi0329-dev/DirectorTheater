(() => {
  'use strict';

  const storageKey = 'director-keyboard-shortcuts';
  const primary = navigator.platform.startsWith('Mac') ? 'Meta' : 'Ctrl';
  const groups = {
    review: { title: '审片', actions: [
      ['capture', '截图记录', 'Shift+Backquote'],
      ['save', '保存意见', `${primary}+Enter`],
      ['play', '播放 / 暂停', 'Space'],
      ['back', '快退 5 秒', 'ArrowLeft'],
      ['forward', '快进 5 秒', 'ArrowRight'],
      ['volume-up', '调高音量', 'ArrowUp'],
      ['volume-down', '调低音量', 'ArrowDown'],
      ['prev', '上一视频', null],
      ['next', '下一视频', null]
    ] },
    document: { title: '项目与文档', actions: [
      ['save-document', '保存当前文档', `${primary}+S`],
      ['save-all', '保存所有修改', `${primary}+Shift+S`],
      ['find-document', '查找文档内容', `${primary}+F`],
      ['format-bold', '加粗选中文字', `${primary}+B`]
    ] }
  };
  const actions = Object.values(groups).flatMap(group => group.actions);
  const bindingPattern = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:Meta\+)?(?:[^+\s]|Backquote|Plus|Space|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1\d|2[0-4]))$/u;
  const reserved = new Set([
    'F11', 'Alt+F4', 'Alt+Space',
    ...['A', 'C', 'V', 'Shift+V', 'X', 'Z', 'Shift+Z', 'Y', 'W', 'Q', 'R', 'Shift+R', '0', 'Plus', '=', '-', 'Shift+Plus', 'Shift+N', 'Shift+I']
      .map(key => `${primary}+${key}`)
  ]);
  const keyLabels = {
    Backquote: '`', Plus: '+', Space: '空格', Meta: primary === 'Meta' ? 'Cmd' : 'Win',
    ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓'
  };

  function readBindings() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey)) || {};
      return Object.fromEntries(actions.map(([id]) => [id, saved[id]]).filter(([, key]) =>
        key === null || (typeof key === 'string' && bindingPattern.test(key) && !reserved.has(key))));
    } catch {
      return {};
    }
  }

  let bindings = readBindings();
  function get(id, overrides = bindings) {
    if (Object.hasOwn(overrides, id)) return overrides[id];
    const fallback = actions.find(([action]) => action === id)?.[2];
    // Keep existing custom bindings when a new default uses the same key.
    return fallback && Object.values(overrides).includes(fallback) ? null : fallback;
  }
  function label(id) {
    const binding = get(id);
    if (!binding) return '';
    return binding.split('+').map(key => key === 'Backquote' && binding.includes('Shift+')
      ? '~' : (keyLabels[key] || key)).join(' + ');
  }

  function bindingFromEvent(event) {
    if (event.isComposing || event.keyCode === 229 || event.getModifierState('AltGraph')) return '';
    let key = event.key;
    if (event.code === 'Backquote' || key === '~' || key === '`') key = 'Backquote';
    if (key === ' ') key = 'Space';
    if (key === '+') key = 'Plus';
    if (/^[a-z]$/.test(key)) key = key.toUpperCase();
    const binding = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta', key]
      .filter(Boolean).join('+');
    return bindingPattern.test(binding) ? binding : '';
  }

  function actionFor(event, scope) {
    const key = bindingFromEvent(event);
    return key ? groups[scope].actions.find(([id]) => get(id) === key)?.[0] : undefined;
  }

  const worksWhileTyping = event => event.ctrlKey || event.altKey || event.metaKey || /^F\d+$/.test(event.key);

  function renderSettings() {
    return `<section class="shortcut-settings" aria-label="快捷键">
      <div class="shortcut-settings-head">
        <p>点击键位后按下新组合。按 Esc 取消。</p>
        <button type="button" class="button quiet small" data-shortcut-reset>恢复默认</button>
      </div>
      <p class="shortcut-feedback" data-shortcut-status role="status"></p>
      ${Object.values(groups).map(group => `<section class="shortcut-group">
        <h3>${group.title}</h3>
        ${group.actions.map(([id, name]) => `<div class="shortcut-row">
          <span>${name}</span>
          <button type="button" class="shortcut-record" data-shortcut-record="${id}" aria-pressed="false"><kbd class="shortcut-key"></kbd></button>
          <button type="button" class="button quiet small" data-shortcut-clear="${id}" aria-label="清除${name}快捷键">清除</button>
          <p class="shortcut-feedback" data-shortcut-feedback role="status"></p>
        </div>`).join('')}
      </section>`).join('')}
    </section>`;
  }

  function refreshSettings() {
    const pane = document.querySelector('.shortcut-settings');
    if (!pane) return;
    for (const button of pane.querySelectorAll('[data-shortcut-record]')) {
      const id = button.dataset.shortcutRecord;
      const name = actions.find(([action]) => action === id)[1];
      const recording = button.getAttribute('aria-pressed') === 'true';
      const key = label(id);
      const text = recording ? '按下按键…' : key || '未设置';
      button.querySelector('kbd').textContent = text;
      button.setAttribute('aria-label', `${name}快捷键，${text}`);
      button.closest('.shortcut-row').querySelector('[data-shortcut-clear]').disabled = !key;
    }
  }

  function refresh() {
    refreshSettings();
    window.dispatchEvent(new Event('director-shortcuts-changed'));
  }

  function save(next, status, message) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      status.textContent = '快捷键保存失败，请重试。';
      return;
    }
    bindings = next;
    status.textContent = message;
    refresh();
  }

  function stopRecording(button) {
    button.setAttribute('aria-pressed', 'false');
    button.closest('.shortcut-row').querySelector('[data-shortcut-feedback]').textContent = '';
    refreshSettings();
  }

  function bindSettings(root) {
    const pane = root.querySelector('.shortcut-settings');
    refreshSettings();
    pane.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (button?.hasAttribute('data-shortcut-record')) {
        if (button.getAttribute('aria-pressed') === 'true') return stopRecording(button);
        button.closest('.shortcut-row').querySelector('[data-shortcut-feedback]').textContent = '';
        button.setAttribute('aria-pressed', 'true');
        button.focus();
        refreshSettings();
      } else if (button?.hasAttribute('data-shortcut-clear')) {
        save({ ...readBindings(), [button.dataset.shortcutClear]: null }, pane.querySelector('[data-shortcut-status]'), '已清除快捷键。');
        button.closest('.shortcut-row').querySelector('[data-shortcut-record]').focus();
      } else if (button?.hasAttribute('data-shortcut-reset')) {
        save({}, pane.querySelector('[data-shortcut-status]'), '已恢复默认快捷键。');
      }
    });
    pane.addEventListener('focusout', event => {
      if (event.target.matches('[data-shortcut-record][aria-pressed="true"]')) stopRecording(event.target);
    });
  }

  window.addEventListener('keydown', event => {
    const button = event.target.closest?.('[data-shortcut-record][aria-pressed="true"]');
    if (!button || event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return stopRecording(button);
    if (event.repeat) return;
    const key = bindingFromEvent(event);
    if (!key) return;
    const status = button.closest('.shortcut-row').querySelector('[data-shortcut-feedback]');
    if (reserved.has(key)) {
      status.textContent = '这个组合已由应用或系统使用。';
      return;
    }
    const id = button.dataset.shortcutRecord;
    if (groups.document.actions.some(([action]) => action === id) && !worksWhileTyping(event)) {
      status.textContent = `文档快捷键请搭配 Ctrl、Alt、${keyLabels.Meta}，或使用功能键。`;
      return;
    }
    const latest = readBindings();
    const conflict = actions.find(([action]) => action !== id && get(action, latest) === key);
    if (conflict) {
      status.textContent = `已分配给「${conflict[1]}」，请换一个组合。`;
      return;
    }
    if (key === get(id, {})) delete latest[id];
    else latest[id] = key;
    stopRecording(button);
    save(latest, status, '已更新快捷键。');
  }, true);

  window.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return;
    bindings = readBindings();
    refresh();
  });

  window.DirectorShortcuts = { actionFor, label, worksWhileTyping, renderSettings, bindSettings };
})();
