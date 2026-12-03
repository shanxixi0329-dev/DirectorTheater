'use strict';

window.createProjectScreeningUI = function ({ api, project, view, escape, canEdit, toast }) {
  let scope;
  let visible = false;
  let refreshTimer;
  let renderedPath;
  const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

  function current() {
    const path = project()?.projectPath;
    if (!scope || scope.path !== path) scope = { path, data: null, sourceId: '', busy: false, error: '', request: 0 };
    return scope;
  }

  function body(s) {
    if (!s.data) return `<p class="hint" role="status">${escape(s.error || '正在读取项目初审记录…')}</p>`;
    const { sources, runs, installed, activeId, windowReady } = s.data;
    const editable = canEdit();
    const sourceOptions = sources.map(item => `<option value="${escape(item.id)}" ${item.id === s.sourceId ? 'selected' : ''}>${escape(item.name)}${item.imported ? ' · 初审来稿' : ''}</option>`).join('');
    const history = runs.map(run => `<li class="screening-run">
      <div><strong>${escape(run.name)}</strong><span class="hint">${escape(date.format(new Date(run.createdAt)))} · ${run.hasReport ? '已生成报告' : activeId === run.id ? (windowReady ? '小程序已打开' : '小程序正在打开') : '未生成报告'}</span></div>
      <div class="form-actions">${run.hasReport ? `<button class="button secondary small" data-action="screening-report" data-run="${run.id}">查看初审报告</button>` : ''}
        ${run.hasAdaptation ? `<button class="button secondary small" data-action="screening-adaptation" data-run="${run.id}">分季规划</button>` : ''}
        <button class="button quiet small" data-action="screening-folder" data-run="${run.id}">本轮文件</button></div>
    </li>`).join('');
    return `<section class="screening-section" aria-labelledby="screening-source-title">
      <div class="screening-heading"><h2 id="screening-source-title">待审来稿</h2></div>
      <div class="screening-source-row">
        <select id="screening-source" aria-labelledby="screening-source-title" ${!sources.length || !editable || s.busy ? 'disabled' : ''}>
          <option value="">${sources.length ? '选择待审文件' : '请导入 TXT、Markdown 或 Word 来稿'}</option>${sourceOptions}
        </select>
        <button class="button secondary" data-action="screening-import" ${!editable || s.busy ? 'disabled' : ''}>导入来稿</button>
        <button class="button" data-action="screening-start" ${!editable || !installed || !s.sourceId || s.busy || activeId ? 'disabled' : ''}>${s.busy === 'start' ? '正在打开…' : '打开初审小程序'}</button>
      </div>
      <p class="hint screening-message" role="status">${escape(s.error || (!installed ? '本机尚未安装短剧二审组件。' : activeId && !windowReady ? '正在打开本项目的初审小程序…' : '在小程序中选择模型并开始审查，报告会随项目保存。'))}</p>
    </section>
    <section class="screening-section" aria-labelledby="screening-history-title">
      <div class="screening-heading"><h2 id="screening-history-title">初审记录</h2><button class="button quiet small" data-action="screening-refresh">刷新</button></div>
      ${history ? `<ul class="screening-history">${history}</ul>` : '<p class="hint">这个项目还没有初审记录。</p>'}
    </section>`;
  }

  function paint(s) {
    if (scope !== s || view() !== 'project-screening' || s.path !== project()?.projectPath) return;
    const content = document.getElementById('project-screening-content');
    if (!content) return;
    const focusedSource = document.activeElement?.id === 'screening-source';
    content.innerHTML = body(s);
    if (focusedSource) document.getElementById('screening-source')?.focus({ preventScroll: true });
  }

  async function load(s = current(), showError = true) {
    if (!s.path || view() !== 'project-screening') return;
    const ticket = ++s.request;
    try {
      const data = await api.projectScreeningLoad(s.path);
      if (ticket !== s.request || scope !== s) return;
      const previous = s.data;
      s.data = data;
      if (!data.sources.some(item => item.id === s.sourceId)) {
        const last = data.runs[0]?.sourceId;
        s.sourceId = data.sources.find(item => item.id === last)?.id || (data.sources.length === 1 ? data.sources[0].id : '');
      }
      if (JSON.stringify(previous) !== JSON.stringify(data)) paint(s);
      if (data.activeId && !refreshTimer && visible) refreshTimer = setInterval(() => void load(current(), false), 2500);
      if (!data.activeId && refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    } catch (error) {
      if (showError && scope === s && ticket === s.request) { s.error = error.message; paint(s); }
    }
  }

  function renderPage() {
    return `<section class="page screening-page">
      <header class="screening-header"><h1>项目初审</h1><p class="hint">${escape(project().title)} · 来稿红线、改编适配与分季规划</p></header>
      <div id="project-screening-content">${body(current())}</div>
    </section>`;
  }

  function afterRender() {
    const next = view() === 'project-screening' && Boolean(project());
    if (!next && refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    if (next && (!visible || current().path !== renderedPath)) { renderedPath = current().path; void load(); }
    visible = next;
  }

  async function action(name, button) {
    const s = current();
    if (!s.path || view() !== 'project-screening') return;
    const type = name.slice('screening-'.length);
    if (type === 'refresh') {
      s.error = '';
      paint(s);
      return load(s);
    }
    if (button.dataset.run) return api.projectScreeningOpen(s.path, button.dataset.run, type);
    if (!canEdit() || s.busy) return;
    s.busy = type;
    s.error = '';
    paint(s);
    try {
      if (type === 'import') {
        const id = await api.projectScreeningImport(s.path);
        if (id) s.sourceId = id;
      } else if (type === 'start') {
        await api.projectScreeningStart(s.path, s.sourceId);
        if (project()?.projectPath === s.path && view() === 'project-screening') toast('正在启动本项目的初审小程序。');
      }
      if (project()?.projectPath === s.path) await load(s);
    } catch (error) {
      s.error = error.message;
    } finally {
      s.busy = false;
      paint(s);
    }
  }

  function change(target) {
    const s = current();
    s.sourceId = target.value;
    s.error = '';
    const start = document.querySelector('[data-action="screening-start"]');
    if (start) start.disabled = !canEdit() || !s.sourceId || !s.data?.installed || s.busy || Boolean(s.data.activeId);
  }

  window.addEventListener('focus', () => { if (visible) void load(); });
  api.onWorkspaceChanged(event => {
    if (visible && event.type === 'project-screening' && event.projectPath === project()?.projectPath) void load();
  });
  return { renderPage, afterRender, action, change };
};
