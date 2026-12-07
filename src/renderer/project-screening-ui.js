'use strict';

window.createProjectScreeningUI = function ({ api, projects, activeProject, escape, canEdit, onCreateProject }) {
  const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  const stages = { running: '初审中', stopping: '正在停止', completed: '已完成', failed: '初审失败', cancelled: '已停止',
    interrupted: '处理中断', unreported: '未生成报告' };
  const presets = [
    ['Magpie 本机网关', 'http://127.0.0.1:3425/v1'], ['赞奇', 'https://www.zqknow.cn/v1'],
    ['阿里云百炼', 'https://dashscope.aliyuncs.com/compatible-mode/v1'], ['火山方舟', 'https://ark.cn-beijing.volces.com/api/v3']
  ];
  const draft = { baseUrl: '', model: '', apiKey: '', adapt: true, source: null, sheet: null };
  let root, open = false, tab = 'new', busy = '', error = '', notice = '', data, scope = '', selected = '', archiveProject = '';
  let ruleText = '', reportFrame = null, details, timer, ticket = 0, detailTicket = 0;
  let modelNames = [], manualModel = false, historyScroll = 0, polling = false;
  let optionsLoaded = false, rulesLoaded = false, refreshPending = false, reportTicket = 0;
  const writable = () => canEdit() && !busy;
  const status = run => stages[run?.stage] || '未知状态';
  const optionsHtml = (items, selectedValue) => items.map(item => `<option value="${escape(item.projectPath)}" ${item.projectPath === selectedValue ? 'selected' : ''}>${escape(item.title)}</option>`).join('');
  const recentProjects = () => projects().filter(item => item.projectPath && !item.unavailable);

  function startProblem() {
    if (!data?.installed) return data ? '关联组件后可开始初审。' : '正在读取配置…';
    if (!canEdit()) return '当前仅可查看已有初审记录。';
    if (data.activeId) return '已有初审在运行，可切到对应记录查看或停止。';
    if (!draft.source) return '请先选择待审来稿。';
    if (!draft.baseUrl.trim() || !draft.model.trim()) return '请填写接口地址和模型。';
    return '';
  }

  function modelControl() {
    const disabled = writable() ? '' : 'disabled';
    if (!modelNames.length) return `<input id="screening-model" value="${escape(draft.model)}" aria-label="模型名" spellcheck="false" autocomplete="off" ${disabled}>`;
    const current = manualModel ? '__manual__' : draft.model;
    return `<select id="screening-model-choice" aria-label="已获取的模型" ${disabled}>
      <option value="" disabled ${current ? '' : 'selected'}>选择模型</option>
      ${modelNames.map(model => `<option value="${escape(model)}" ${!manualModel && model === current ? 'selected' : ''}>${escape(model)}</option>`).join('')}
      <option value="__manual__" data-manual ${manualModel ? 'selected' : ''}>手动填写模型</option>
    </select>
    ${manualModel ? `<input id="screening-model" value="${escape(draft.model)}" aria-label="手动填写模型名" spellcheck="false" autocomplete="off" ${disabled}>` : ''}`;
  }

  function newForm() {
    if (!data) return '<p class="hint" role="status">正在读取初审配置…</p>';
    const component = data.component;
    if (!data.installed) return `<section class="screening-block">
      <h3>安装初审组件</h3>
      <p class="hint">${component?.missingDirectory ? '原组件文件夹已移走或无法读取。' : '公开安装包提供初审记录入口。新建初审需要额外的 Windows 组件。'}</p>
      <div class="screening-actions"><button class="button" data-action="screening-link-component" ${busy ? 'disabled' : ''}>选择组件文件夹…</button></div>
      <details><summary>如何准备组件</summary><p class="hint">从已有配套安装目录或组件提供方取得初审组件。解压后选择直接包含 <code>screening-engine.exe</code> 的文件夹。</p></details>
    </section>`;
    return `<div class="screening-form">
      <section class="screening-block" aria-labelledby="screening-intake-title">
        <h3 id="screening-intake-title">待审来稿</h3>
        <div class="screening-manuscript">
          <strong>${escape(draft.source?.name || '选择一部小说或一组候选')}</strong>
          <span>${draft.source ? escape(draft.source.count + ' 份来稿') : '支持 TXT、Markdown 和 Word'}</span>
          <div class="screening-actions">
            <button class="button secondary small" data-action="screening-file" ${!writable() ? 'disabled' : ''}>选择文件</button>
            <button class="button quiet small" data-action="screening-directory" ${!writable() ? 'disabled' : ''}>选择文件夹</button>
          </div>
        </div>
        <div class="screening-extra">
          <label class="screening-check"><input id="screening-adapt" type="checkbox" ${draft.adapt ? 'checked' : ''} ${!writable() ? 'disabled' : ''}> 生成改编分季规划</label>
          <div class="screening-sheet"><div><strong>红果数据表</strong><span>${escape(draft.sheet?.name || '选填 XLSX')}</span></div><div class="screening-actions">
            <button class="button quiet small" data-action="screening-sheet" ${!writable() ? 'disabled' : ''}>${draft.sheet ? '更换表格' : '添加表格'}</button>
            ${draft.sheet ? `<button class="button quiet small" data-action="screening-remove-sheet" ${!writable() ? 'disabled' : ''}>移除</button>` : ''}
          </div></div>
        </div>
      </section>
      <section class="screening-block screening-model" aria-labelledby="screening-model-title">
        <div class="screening-model-head"><h3 id="screening-model-title">模型接口</h3>${activeProject?.()?.aiRunner?.baseUrl ? `<button class="button quiet small" data-action="screening-sync-ai" ${!writable() ? 'disabled' : ''}>同步当前项目配置</button>` : ''}</div>
        <div class="field"><label for="screening-endpoint">接口地址</label><input id="screening-endpoint" list="screening-presets" value="${escape(draft.baseUrl)}" spellcheck="false" autocomplete="off" ${!writable() ? 'disabled' : ''}>
          <datalist id="screening-presets">${presets.map(([label, value]) => `<option value="${value}">${label}</option>`).join('')}</datalist></div>
        <div class="field"><label id="screening-model-label" for="${modelNames.length ? 'screening-model-choice' : 'screening-model'}">模型</label><div class="screening-model-row">
          <div id="screening-model-control">${modelControl()}</div>
          <button class="button quiet small" data-action="screening-models" ${!writable() ? 'disabled' : ''}>${busy === 'models' ? '正在读取' : '获取模型'}</button>
        </div></div>
        <div class="field"><label for="screening-key">API Key</label><div class="ui-password-wrap"><input id="screening-key" type="password" value="${escape(draft.apiKey)}" autocomplete="off" placeholder="${data?.options?.hasSavedApiKey ? '已保存本机加密 Key（留空沿用）' : '本机 Magpie 网关可留空'}" ${!writable() ? 'disabled' : ''}>${window.DirectorUIMotion?.passwordEyeButtonHtml?.() || ''}</div></div>
      </section>
      <details class="screening-block"><summary>初审组件 · ${component?.source === 'linked' ? '已关联' : '随本机安装'}</summary>
        <p class="hint">${escape(component?.directory || '')}</p>
        <div class="screening-actions">
          <button class="button quiet small" data-action="screening-link-component" ${busy || data.activeId ? 'disabled' : ''}>更换组件文件夹…</button>
          ${component?.source === 'linked' ? `<button class="button quiet small" data-action="screening-unlink-component" ${busy || data.activeId ? 'disabled' : ''}>取消关联</button>` : ''}
        </div>
      </details>
    </div>`;
  }

  function decisionSummary(row, showTitle) {
    const metrics = [
      row.verdict ? '红线' + row.redline + ' · ' + row.verdict : '',
      row.quadrant ? '改编分档 ' + row.quadrant : '',
      row.potential === null ? '' : '潜力 ' + row.potential.toFixed(1),
      row.feasibilityScore === null ? '' : '单章成立 ' + row.feasibilityScore.toFixed(1),
      row.needsHuman ? '需人工复核' : ''
    ].filter(Boolean);
    const line = (label, value) => `<div><dt>${label}</dt><dd>${escape(value || '原报告未明确给出')}</dd></div>`;
    const evidence = row.evidence.length || row.revisions.length || row.flags.length || row.note;
    return `<li class="screening-result">
      ${showTitle ? `<h4>${escape(row.title)}</h4>` : ''}
      <dl class="screening-decision">${line('能不能做', row.feasibility)}${line('是否推荐', row.recommendation)}</dl>
      ${metrics.length ? `<ul class="screening-result-metrics" aria-label="初审评分">${metrics.map(metric => `<li>${escape(metric)}</li>`).join('')}</ul>` : ''}
      <dl class="screening-facts">
        ${line('最大风险', row.risk)}
        ${line('最勾人', row.hooks)}
        ${line('优势', row.strengths)}
        ${line('劣势', row.weakness)}
        ${line('判断依据', row.basis + (row.coverage ? ' 初审' + row.coverage + '。' : ''))}
      </dl>
      ${evidence ? `<details class="screening-evidence"><summary>原报告依据与整改意见</summary>
        ${row.note ? `<p>${escape(row.note)}</p>` : ''}
        <ul>${[...row.flags, ...row.evidence, ...row.revisions].map(item => `<li>${escape(item)}</li>`).join('')}</ul>
      </details>` : ''}
    </li>`;
  }

  function history() {
    const entries = data?.runs || [];
    return `<div class="screening-history">
      <aside aria-label="初审记录列表" class="screening-history-list">
        <div class="field"><label for="screening-history-scope">查看记录</label><select id="screening-history-scope">
          <option value="">本机初审</option>${optionsHtml(recentProjects(), scope)}</select></div>
        ${entries.length ? `<ul>${entries.map(run => `<li><button class="screening-run ${run.id === selected ? 'selected' : ''}" data-action="screening-run" data-id="${run.id}" ${run.id === selected ? 'aria-current="true"' : ''}><strong>${escape(run.name)}</strong><span>${escape(date.format(new Date(run.createdAt)))} · ${status(run)}</span></button></li>`).join('')}</ul>`
          : `<p class="hint">${data ? '这里还没有初审记录。' : '正在读取记录…'}</p>`}
      </aside>
      <section class="screening-detail" id="screening-detail" aria-label="本轮初审">${detailBody()}</section>
    </div>`;
  }

  function detailBody() {
    if (!details) return '<p class="hint">选择一轮初审查看进度和结果。</p>';
    const running = ['running', 'stopping'].includes(details.stage);
    const results = details.results || [];
    const title = results.length === 1 && results[0].title ? results[0].title : details.name;
    const projectsList = recentProjects();
    return `<div class="screening-detail-heading"><div><h3 title="${escape(details.name)}">${escape(title)}</h3><p class="hint">${status(details)} · ${details.count} 份来稿${details.model ? ' · ' + escape(details.model) : ''}</p></div>
      ${running ? '<button class="button danger small" data-action="screening-cancel" ' + (details.stage === 'stopping' || busy === 'cancel' ? 'disabled' : '') + '>停止初审</button>' : ''}</div>
      ${details.error ? `<p class="screening-error" role="status">${escape(details.error)}</p>` : ''}
      <div class="screening-actions screening-report-actions">
        ${details.hasReport ? '<button class="button secondary small" data-action="screening-report" data-target="report">总报告</button>' : ''}
        ${details.hasAdaptation ? `<button class="button secondary small" data-action="screening-report" data-target="${escape(details.adaptationIndex ? 'adaptation' : details.plans[0])}">分季规划</button>` : ''}
        <button class="button quiet small" data-action="screening-folder">打开文件夹</button>
      </div>
      ${results.length ? `<ul class="screening-results">${results.map(row => decisionSummary(row, results.length > 1)).join('')}</ul>`
        : details.hasReport && !running ? '<p class="hint">本轮缺少简报数据，可打开总报告查看。</p>' : ''}
      ${!scope && details.stage === 'completed' ? `<div class="screening-file-actions"><h4>项目归档</h4>
        ${details.linkedProjects.length ? `<p class="hint">已归档到 ${escape(details.linkedProjects.map(item => item.title).join('、'))}</p>` : ''}
        <div class="screening-actions">${projectsList.length ? `<select id="screening-archive-project" aria-label="选择归档项目"><option value="">选择已有项目</option>${optionsHtml(projectsList, archiveProject)}</select>
          <button class="button secondary small" data-action="screening-archive" ${!archiveProject || !writable() ? 'disabled' : ''}>归档到项目</button>` : ''}
          ${details.count === 1 ? `<button class="button quiet small" data-action="screening-create" ${!writable() ? 'disabled' : ''}>用此稿建项</button>` : ''}</div></div>` : ''}
      ${running || details.log ? `<details class="screening-progress" ${running ? 'open' : ''}><summary>处理日志</summary><pre id="screening-log">${escape(details.log || '正在准备来稿并启动初审…')}</pre></details>` : ''}`;
  }

  function rules() {
    if (!rulesLoaded) return busy ? '<p class="hint" role="status">正在读取红线规则…</p>' : '';
    return `<section class="screening-rules"><div class="field"><label for="screening-redlines">合规红线</label>
      <textarea id="screening-redlines" spellcheck="false" ${!writable() ? 'disabled' : ''}>${escape(ruleText)}</textarea>
      <p class="hint">每行一条，以「类别｜判定说明」填写。留空时使用引擎默认规则。</p>
    </div></section>`;
  }

  function message() {
    return error || (tab === 'new' && data?.activeId ? startProblem() : notice || (tab === 'new' ? startProblem() : ''));
  }

  function reportReader() {
    const total = reportFrame.target === 'report';
    const title = total ? '初审总报告' : '分季规划';
    return `<header class="screening-reader-bar">
      <div><h2 id="screening-title">${title}</h2><p class="hint">${escape(details.name)}</p></div>
      <div class="screening-actions">
        ${!total && details.hasReport ? '<button class="button quiet small" data-action="screening-report" data-target="report">总报告</button>' : ''}
        ${total && details.hasAdaptation ? `<button class="button quiet small" data-action="screening-report" data-target="${escape(details.adaptationIndex ? 'adaptation' : details.plans[0])}">分季规划</button>` : ''}
        ${!total && details.plans.length ? `<select id="screening-plan" aria-label="分季规划作品">
          ${details.adaptationIndex ? `<option value="adaptation" ${reportFrame.target === 'adaptation' ? 'selected' : ''}>全部作品</option>` : ''}
          ${details.plans.map(plan => `<option value="${escape(plan)}" ${plan === reportFrame.target ? 'selected' : ''}>${escape(plan.slice(6, -5))}</option>`).join('')}
        </select>` : ''}
        <button class="button secondary small modal-close screening-return" data-action="screening-close-report">返回记录</button>
      </div>
      ${error ? `<p class="screening-error" role="status">${escape(error)}</p>` : ''}
    </header>
    <iframe class="screening-report-frame" src="${escape(reportFrame.url)}" sandbox="allow-scripts" title="${title}" referrerpolicy="no-referrer"></iframe>`;
  }

  function screen() {
    if (reportFrame) return reportReader();
    const tabs = [['new', '新审查'], ['history', '初审记录'], ['rules', '红线规则']];
    return `<header class="screening-header"><div><h2 id="screening-title">项目初审</h2>${tab === 'new' ? '<p>先审来稿，再决定是否入项。</p>' : ''}</div>
      <button class="modal-close" data-action="screening-close" aria-label="关闭项目初审">×</button></header>
      <nav class="screening-tabs" aria-label="项目初审功能">
        ${tabs.map(([id, label]) => `<button class="screening-tab" data-action="screening-tab" data-tab="${id}" aria-pressed="${tab === id}" ${busy ? 'disabled' : ''}>${label}</button>`).join('')}
        ${data?.activeId && !(tab === 'history' && selected === data.activeId && !scope) ? `<button class="button quiet small screening-running" data-action="screening-current" ${busy ? 'disabled' : ''}>查看运行中的初审</button>` : ''}
      </nav>
      <div class="screening-body">${tab === 'new' ? newForm() : tab === 'history' ? history() : rules()}</div>
      <footer class="screening-footer">
        <span class="${error ? 'screening-error' : 'hint'}" id="screening-feedback" role="status">${escape(message())}</span>
        ${tab === 'new' ? `<button class="button" data-action="screening-start" ${!writable() || startProblem() ? 'disabled' : ''}>${busy === 'start' ? '正在准备' : '开始初审'}</button>` : ''}
        ${tab === 'rules' ? `<button class="button" data-action="screening-save-rules" ${!writable() || !rulesLoaded ? 'disabled' : ''}>保存规则</button>` : ''}
      </footer>`;
  }

  function render(container) {
    root = container;
    if (!root.querySelector('.screening-center')) paint();
  }

  function paint(scrollTop) {
    if (!open || !root) return;
    const focus = document.activeElement;
    const focusId = focus?.closest('.screening-center') ? focus.id : '';
    const focusedAction = focus?.closest('.screening-center') ? focus.dataset?.action : '';
    const caret = focusId ? [focus.selectionStart, focus.selectionEnd] : [];
    const top = scrollTop ?? root.querySelector('.screening-body')?.scrollTop ?? 0;
    const variant = reportFrame ? ' screening-reading' : '';
    root.innerHTML = `<div class="modal-overlay screening-overlay${variant}"><article class="modal screening-center" aria-labelledby="screening-title">${screen()}</article></div>`;
    const body = root.querySelector('.screening-body');
    if (body) body.scrollTop = top;
    if (focusId || focusedAction) queueMicrotask(() => {
      const node = focusId ? document.getElementById(focusId) : root.querySelector('button[data-action="' + CSS.escape(focusedAction) + '"][aria-pressed="true"]');
      if (!node?.disabled) node?.focus({ preventScroll: true });
      if (Number.isInteger(caret[0])) node?.setSelectionRange?.(...caret);
    });
  }

  function clearTimer() { if (timer) { clearInterval(timer); timer = null; } }

  async function loadRecord(id = selected) {
    if (!id) return;
    const call = ++detailTicket;
    const updated = await api.projectScreeningDetails(id, scope);
    if (!open || tab !== 'history' || call !== detailTicket || id !== selected) return;
    const previous = details;
    details = updated;
    if (reportFrame) return;
    if (previous?.id === updated.id && JSON.stringify({ ...previous, log: '' }) === JSON.stringify({ ...updated, log: '' })) {
      const log = root?.querySelector('#screening-log');
      if (log && log.textContent !== updated.log && updated.log) {
        const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
        log.textContent = updated.log;
        if (atBottom) log.scrollTop = log.scrollHeight;
      }
      return;
    }
    paint();
  }

  async function refresh() {
    const call = ++ticket;
    const value = await api.projectScreeningLoad(scope);
    if (!open || call !== ticket) return;
    const previous = data;
    data = value;
    if (!optionsLoaded) {
      Object.assign(draft, value.options);
      optionsLoaded = true;
    }
    if (tab === 'history' && !value.runs.some(run => run.id === selected)) {
      selected = value.runs[0]?.id || '';
      details = null;
      reportFrame = null;
      archiveProject = '';
    }
    if (!reportFrame && JSON.stringify(value) !== JSON.stringify(previous)) paint();
    if (tab === 'history' && selected) await loadRecord();
    if (data.activeId && !timer) {
      timer = setInterval(() => {
        if (open && !busy && !polling && tab === 'history' && !scope && selected === data?.activeId) {
          polling = true;
          void loadRecord().then(() => {
            if (details && !['running', 'stopping'].includes(details.stage)) return refresh();
          }).catch(() => {}).finally(() => { polling = false; });
        }
      }, 1000);
    } else if (!data.activeId) clearTimer();
  }

  function setTab(next) {
    detailTicket += 1;
    reportTicket += 1;
    tab = next;
    notice = error = '';
    reportFrame = null;
    paint();
  }

  async function show(container) {
    if (open) return;
    open = true;
    root = container;
    error = '';
    paint();
    try {
      await refresh();
      if (open && tab === 'rules') await loadRules();
    } catch (failure) { error = failure.message; paint(); }
  }

  function close() {
    open = false;
    clearTimer();
    ticket += 1;
    detailTicket += 1;
    reportTicket += 1;
    reportFrame = null;
    rulesLoaded = false;
    notice = '';
    if (draft.apiKey) modelNames = [];
    draft.apiKey = '';
    if (root?.querySelector('.screening-center')) root.innerHTML = '';
  }

  function input(target) {
    const fields = { 'screening-endpoint': 'baseUrl', 'screening-model': 'model', 'screening-key': 'apiKey', 'screening-adapt': 'adapt' };
    const field = fields[target.id];
    if (field) {
      const value = target.type === 'checkbox' ? target.checked : target.value;
      if (value === draft[field]) return;
      draft[field] = value;
      if (modelNames.length && (field === 'baseUrl' || field === 'apiKey')) {
        modelNames = [];
        root.querySelector('#screening-model-control').innerHTML = modelControl();
        root.querySelector('#screening-model-label').htmlFor = 'screening-model';
      }
      if (['baseUrl', 'model', 'apiKey'].includes(field)) {
        notice = error = '';
        const feedback = root.querySelector('#screening-feedback');
        if (feedback) {
          feedback.textContent = message();
          feedback.className = 'hint';
        }
      }
      const start = root?.querySelector('[data-action="screening-start"]');
      if (start) start.disabled = !writable() || Boolean(startProblem());
    } else if (target.id === 'screening-redlines') ruleText = target.value;
  }

  async function change(target) {
    input(target);
    if (target.id === 'screening-model-choice') {
      manualModel = target.selectedOptions[0]?.hasAttribute('data-manual') === true;
      if (!manualModel) draft.model = target.value;
      notice = error = '';
      paint();
      if (manualModel) root.querySelector('#screening-model')?.focus();
    } else if (target.id === 'screening-history-scope') {
      detailTicket += 1;
      reportTicket += 1;
      error = notice = archiveProject = '';
      scope = target.value;
      selected = '';
      data = details = reportFrame = null;
      paint();
      try { await refresh(); } catch (failure) { error = failure.message; paint(); }
    } else if (target.id === 'screening-archive-project') {
      archiveProject = target.value;
      const button = root.querySelector('[data-action="screening-archive"]');
      if (button) button.disabled = !archiveProject || !writable();
    } else if (target.id === 'screening-plan') await showReport(target.value);
  }

  async function showReport(target) {
    const call = ++reportTicket;
    try {
      const report = await api.projectScreeningReport(selected, scope, target);
      if (!open || tab !== 'history' || call !== reportTicket) return;
      if (!reportFrame) historyScroll = root.querySelector('.screening-body')?.scrollTop || 0;
      error = notice = '';
      reportFrame = { ...report, target };
      paint();
      root.querySelector('[data-action="screening-close-report"]')?.focus({ preventScroll: true });
    } catch (failure) {
      if (call === reportTicket) { error = failure.message; paint(); }
    }
  }

  function closeReport() {
    reportTicket += 1;
    error = '';
    reportFrame = null;
    paint(historyScroll);
    root.querySelector('[data-action="screening-report"]')?.focus({ preventScroll: true });
  }

  async function loadRules() {
    if (rulesLoaded) return;
    const rules = await api.projectScreeningRules();
    if (!open) return;
    ruleText = rules.map(rule => rule.name + (rule.note ? '｜' + rule.note : '')).join('\n');
    rulesLoaded = true;
    paint();
  }

  async function runAction(key, fn) {
    if (busy) return;
    busy = key;
    error = notice = '';
    paint();
    try { await fn(); }
    catch (failure) {
      error = String(failure?.message || failure).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
    }
    finally {
      busy = '';
      paint();
      if (refreshPending) {
        refreshPending = false;
        if (open && tab !== 'rules') void refresh().catch(() => {});
      }
    }
  }

  async function action(name, button) {
    const key = name.slice('screening-'.length);
    if (key === 'close') return close();
    if (!open || busy) return;
    if (key === 'tab') {
      setTab(button.dataset.tab);
      if (tab === 'rules') return runAction(key, loadRules);
      if (tab === 'history') return runAction(key, refresh);
      return;
    }
    if (key === 'current') {
      selected = data?.activeId || '';
      scope = '';
      details = null;
      setTab('history');
      return runAction(key, refresh);
    }
    if (key === 'run') {
      reportTicket += 1;
      selected = button.dataset.id;
      details = reportFrame = null;
      archiveProject = '';
      return runAction(key, () => loadRecord());
    }
    if (key === 'report') return showReport(button.dataset.target);
    if (key === 'close-report') return closeReport();
    if (key === 'folder') return runAction(key, () => api.projectScreeningFolder(selected, scope));
    if (key === 'cancel') return runAction(key, async () => { await api.projectScreeningCancel(selected); await refresh(); });
    if (key === 'link-component' || key === 'unlink-component') return runAction(key, async () => {
      const result = await api.projectScreeningLinkComponent(key === 'unlink-component');
      if (!result) return;
      rulesLoaded = false;
      notice = key === 'unlink-component' ? '已取消本机组件关联。' : '已关联初审组件。';
      await refresh();
    });
    if (!canEdit()) return;
    if (key === 'remove-sheet') { draft.sheet = null; paint(); return; }
    if (key === 'sync-ai') {
      const runner = activeProject?.()?.aiRunner;
      if (!runner?.baseUrl) { error = '当前项目尚未配置 AI 接口。'; paint(); return; }
      draft.baseUrl = String(runner.baseUrl || '').trim();
      if (runner.model) draft.model = String(runner.model).trim();
      if (runner.apiKey) draft.apiKey = String(runner.apiKey).trim();
      modelNames = [];
      manualModel = false;
      notice = `已同步当前项目接口配置（${draft.model || draft.baseUrl}）。`;
      error = '';
      paint();
      return;
    }
    return runAction(key, async () => {
      if (['file', 'directory', 'sheet'].includes(key)) {
        const choice = await api.projectScreeningChoose(key, activeProject()?.id);
        if (choice) draft[key === 'sheet' ? 'sheet' : 'source'] = choice;
      } else if (key === 'models') {
        modelNames = await api.projectScreeningModels({ baseUrl: draft.baseUrl, apiKey: draft.apiKey });
        manualModel = Boolean(draft.model) && !modelNames.includes(draft.model);
        notice = modelNames.length ? '已读取 ' + modelNames.length + ' 个模型。' : '接口没有返回模型列表，可直接填写模型名。';
      } else if (key === 'start') {
        if (startProblem()) throw new Error(startProblem());
        selected = await api.projectScreeningStart({ baseUrl: draft.baseUrl, model: draft.model, apiKey: draft.apiKey,
          adapt: draft.adapt, sourceId: draft.source?.id, sheetId: draft.sheet?.id });
        scope = '';
        details = null;
        setTab('history');
        await refresh();
      } else if (key === 'save-rules') {
        const value = ruleText.split(/\r?\n/).map(line => {
          const [name, ...note] = line.split(/[｜|]/);
          return { name, note: note.join('｜') };
        });
        await api.projectScreeningSaveRules(value);
        notice = '红线规则已保存。';
      } else if (key === 'archive') {
        await api.projectScreeningArchive(selected, archiveProject);
        await loadRecord();
        notice = '初审报告已随项目归档。';
      } else if (key === 'create') {
        const id = selected;
        const seed = await api.projectScreeningSeed(selected);
        if (!open) return;
        close();
        onCreateProject(seed, id);
      }
    });
  }

  window.addEventListener('message', event => {
    const frame = root?.querySelector('.screening-report-frame');
    if (!frame || event.source !== frame.contentWindow || event.data?.type !== 'director-screening-preview') return;
    if (event.data.action === 'back') closeReport();
    else if (event.data.action === 'loaded') {
      const plan = root.querySelector('#screening-plan');
      const selectedFile = event.data.file === 'adapt_index.html' ? 'adaptation' : event.data.file;
      if (plan && Array.from(plan.options).some(option => option.value === selectedFile)) plan.value = selectedFile;
    }
  });

  api.onWorkspaceChanged(event => {
    if (!open || event.type !== 'project-screening' || tab === 'rules') return;
    if (busy) refreshPending = true;
    else void refresh().catch(() => {});
  });
  return { show, close, render, action, input, change, isOpen: () => open };
};
