'use strict';

window.createUpdateUI = ({ api, escapeHTML, showToast }) => {
  let state = {};
  const notice = document.createElement('aside');
  notice.className = 'release-panel release-notice';
  notice.setAttribute('aria-label', '导演台剧场软件更新');
  notice.hidden = true;
  document.body.append(notice);

  const button = (action, title, primary = false) =>
    `<button type="button" class="button${primary ? '' : ' secondary'}" data-update="${action}">${title}</button>`;
  const mb = bytes => (bytes / 1048576).toFixed(1) + ' MB';

  function content(popup) {
    const { current, latest, phase, received, size, checked, automatic, error, canInstall } = state;
    if (!current) return '<p>正在读取版本信息…</p>';
    const title = {
      idle: '软件更新', checking: state.checkSource === 'manifest' ? '正在读取备用版本清单…' : '正在检查更新…', current: '已是最新版本',
      available: '发现新版本 V' + latest, downloading: '正在下载 V' + latest,
      verifying: '正在校验安装包…', ready: 'V' + latest + ' 安装包已就绪',
      scheduled: '将在退出后打开安装向导', error: '检查更新失败'
    }[phase];
    const buttons = [];
    if (['idle', 'current', 'error'].includes(phase)) buttons.push(button('check', '检查更新', true));
    if (phase === 'available') buttons.push(button('download', '自动更新', true));
    if (phase === 'downloading') buttons.push(button('cancel', '取消下载'));
    if (phase === 'ready' && canInstall) buttons.push(button('schedule', '退出时安装', true));
    if (phase === 'scheduled') buttons.push(button('unschedule', '取消安装'));
    if (['ready', 'scheduled'].includes(phase)) buttons.push(button('reveal', '查看安装包', !canInstall));
    if (!['downloading', 'verifying', 'scheduled'].includes(phase)) buttons.push(button('manual', '手动更新'));
    if (popup) buttons.push(button('dismiss', phase === 'available' ? '稍后' : '收起'));
    else buttons.push(button('notes', '本次更新内容'));

    let detail = '';
    if (['available', 'downloading', 'ready'].includes(phase)) {
      detail = canInstall
        ? (phase === 'ready' ? 'SHA-256 校验通过。可在关闭全部窗口后安装。' : '自动下载并校验安装包，安装时间由你决定。')
        : '当前为专用版或免安装版。仅下载并校验公开版，请勿覆盖原目录。';
    }
    if (phase === 'scheduled') detail = '保存工作并正常关闭所有窗口，即可开始安装。';
    const progress = phase === 'downloading' ? `<div class="release-progress">
      <progress aria-label="下载进度" ${size ? `value="${received}" max="${size}"` : ''}></progress>
      <span>${mb(received)}${size ? ' / ' + mb(size) : ''}</span></div>` : '';
    return `<div class="release-meta">导演台剧场 · V${escapeHTML(current)} <span>GitHub Releases</span></div>
      <h3 role="status">${escapeHTML(title)}</h3>
      ${detail ? `<p>${detail}</p>` : ''}${progress}
      ${error ? `<p role="alert">${escapeHTML(error)}</p>` : ''}
      <div class="release-actions">${buttons.join('')}</div>
      ${popup ? '' : `<div class="release-options">
        <label><input type="checkbox" data-update="automatic" ${automatic ? 'checked' : ''}> 自动检查更新</label>
        <p>启动后及每 6 小时检查一次，发现新版时提醒你。</p>
        ${checked ? `<p>上次成功检查 · ${new Date(checked).toLocaleString('zh-CN')}</p>` : ''}
      </div>`}`;
  }

  function refresh(next) {
    state = next;
    const panel = document.querySelector('.release-settings');
    if (panel) notice.hidden = true;
    const root = panel || (!notice.hidden && notice);
    if (!root) return;
    const focused = root.contains(document.activeElement) && document.activeElement.dataset.update;
    root.innerHTML = content(root === notice);
    if (focused) root.querySelector(`[data-update="${focused}"]`)?.focus({ preventScroll: true });
  }

  async function run(action) {
    try {
      const result = await api.updateCommand(action);
      if (action === 'status' && !state.current) refresh(result);
    } catch {
      refresh(state);
      showToast('更新操作未完成，请重试。');
    }
  }

  async function showNotes(startup = false) {
    try {
      const notes = await api.updateCommand(startup ? 'startup-notes' : 'notes');
      if (!notes || document.querySelector('dialog.release-notes[open]')) return;
      const items = list => list.map(({ title, detail }) => `
        <li><strong>${escapeHTML(title)}</strong><p>${escapeHTML(detail)}</p></li>`).join('');
      const dialog = document.createElement('dialog');
      dialog.className = 'release-panel release-notes';
      dialog.setAttribute('aria-labelledby', 'release-notes-title');
      dialog.innerHTML = `
        <header>
          <div class="release-meta">导演台剧场 · V${escapeHTML(notes.version)}
            ${notes.date ? `<time>${escapeHTML(notes.date)}</time>` : ''}
          </div>
          <h2 id="release-notes-title">${startup ? '更新完成' : '本次更新内容'}</h2>
        </header>
        <div class="release-notes-body">
          <ul>${items(notes.changes)}</ul>
          ${notes.recent?.length ? `<h3>近期改动</h3><ul>${items(notes.recent)}</ul>` : ''}
        </div>
        <footer>
          <span>可在「帮助 → 本次更新内容」回看</span>
          <button type="button" class="button" autofocus>知道了</button>
        </footer>`;
      dialog.querySelector('button').addEventListener('click', () => dialog.close());
      dialog.addEventListener('keydown', event => event.stopPropagation());
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (startup) void api.updateCommand('notes-read').catch(() => showToast('未能保存已读状态，下次启动会再次提醒。'));
      }, { once: true });
      document.body.append(dialog);
      dialog.showModal();
    } catch {
      showToast('暂时无法显示更新内容，请稍后从「帮助」中查看。');
    }
  }

  document.addEventListener('click', event => {
    const control = event.target.closest('.release-panel [data-update]');
    if (!control) return;
    const action = control.dataset.update;
    if (action === 'dismiss') notice.hidden = true;
    else if (action === 'notes') void showNotes();
    else if (action === 'automatic') void run(control.checked ? 'enable' : 'disable');
    else void run(action);
  });
  api.onUpdateState(refresh);
  api.onUpdateShow(action => {
    if (action === 'notes') return void showNotes();
    notice.hidden = false;
    refresh(state);
    if (action) void run('check');
  });
  void run('status');
  return {
    showStartupNotes: () => showNotes(true),
    settings() {
      notice.hidden = true;
      return `<section class="release-panel release-settings">${content(false)}</section>`;
    }
  };
};
