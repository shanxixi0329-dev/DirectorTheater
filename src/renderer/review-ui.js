'use strict';
window.createReviewUI = function ({ project, view, api, canEdit, render, toast, label, onEpisodeChange }) {
  const sessions = new Map();
  const captures = new Map();
  let encoder, nextCapture = 0, encoderTimer;
  function encodeFrame(canvas) {
    if (!window.Worker || !window.OffscreenCanvas || !window.createImageBitmap) return null;
    const fallback = () => canvas.toDataURL('image/png');
    return createImageBitmap(canvas).then(frame=>new Promise((resolve,reject)=>{
      clearTimeout(encoderTimer);
      if (!encoder) {
        encoder = new Worker('review-capture.js');
        encoder.onmessage = ({data:{id,data,error}})=>{
          const item=captures.get(id);
          captures.delete(id);
          if (error) item?.reject(); else item?.resolve(data);
          if (!captures.size) encoderTimer=setTimeout(()=>{encoder?.terminate();encoder=null;},30000);
        };
        encoder.onerror = event=>{
          event.preventDefault();
          for (const item of captures.values()) item.reject();
          captures.clear();
          encoder?.terminate();
          encoder=null;
        };
      }
      const id=++nextCapture;
      encoder.postMessage({id,frame},[frame]);
      captures.set(id,{resolve,reject});
    })).catch(fallback);
  }
  // Avoid cloning asset catalogues, AI settings and document bodies across IPC.
  function reviewVerificationEnabled() {
    try { return JSON.parse(localStorage.getItem('director-workspace-preferences') || '{}').verifyReviewVersions === true; }
    catch { return false; }
  }
  const ref = p => ({
    projectPath:p.projectPath, title:p.title, currentEpisode:p.currentEpisode,
    verifyReviewVersions:reviewVerificationEnabled()
  });
  const context = (p, episode) => window.DirectorEpisodeReadContext?.(p, episode) || { ...ref(p), currentEpisode: episode };
  const revision = s => s.db?.updatedAt || '';
  const shortcuts = window.DirectorShortcuts;
  const pointerControls = new WeakSet();
  const aspectRatios = new Map([
    ['9:16', 9 / 16], ['16:9', 16 / 9], ['1:1', 1],
    ['3:4', 3 / 4], ['4:3', 4 / 3], ['4:5', 4 / 5], ['21:9', 21 / 9]
  ]);
  let activeSession = null, skipRemember = false;
  const draw = () => {
    // Background review loading must not rebuild a document the user is typing
    // in, or reload an embedded HTML/video preview on a different page.
    if (!view || ['review', 'review-notes'].includes(view())) {
      skipRemember = true;
      render();
    } else {
      document.querySelectorAll('.episode-rail [data-action="select-episode"][data-episode]').forEach(button => {
        const html = badge(button.dataset.episode);
        const existing = button.querySelector('.review-dot');
        if ((existing?.outerHTML || '') === html) return;
        existing?.remove();
        if (html) button.insertAdjacentHTML('beforeend', html);
      });
    }
  };
  const e = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function clock(seconds) {
    const ticks = Number.isFinite(Number(seconds)) ? Math.round(Math.max(0, Number(seconds)) * 100) : 0;
    return `${Math.floor(ticks / 6000)}:${((ticks % 6000) / 100).toFixed(2).padStart(5, '0')}`;
  }
  const indexes = new WeakMap();
  function indexOfDb(db) {
    if (!indexes.has(db)) {
      const videos = new Map(db.videos.map(v => [v.id, v])), notes = new Map(), episodes = new Map();
      for (const n of db.notes) {
        if (!notes.has(n.videoId)) notes.set(n.videoId, []);
        notes.get(n.videoId).push(n);
      }
      for (const v of db.videos) {
        if (v.missing || v.episode == null) continue;
        const key = Number(v.episode);
        if (!episodes.has(key)) episodes.set(key, []);
        episodes.get(key).push(v);
      }
      indexes.set(db, {videos, notes, episodes});
    }
    return indexes.get(db);
  }
  const currentVideos = s => s.db.videos.filter(v => !v.missing);
  function reconcileSelection(s, episode) {
    const old = indexOfDb(s.db).videos.get(s.selected);
    if (old && !old.missing) return;
    const list = currentVideos(s);
    s.selected = (list.find(v => v.path && v.path === old?.path) || list.find(v => Number(v.episode) === Number(episode)) || list[0])?.id || '';
    s.draft = s.drafts[s.selected] || {};
  }
  const current = () => {
    const key = project()?.projectPath;
    if (!key) return null;
    if (!sessions.has(key)) sessions.set(key, { db: null, loading: false, selected: '', search: '', filter: 'all', exportScope: 'issues', includeHistory: false, positions: {}, draft: {}, drafts: {}, speed: 1, volume: 1, muted: false, loop: false, fit: 'contain', aspect: 'auto', notePane: 'write', busy: false });
    const session = sessions.get(key); session.projectRef = project(); return session;
  };
  const selected = () => {
    const s = current();
    return s?.db ? indexOfDb(s.db).videos.get(s.selected) : null;
  };
  const episodeOptions = () => {
    const p = project(), keys = new Set((p?.episodes || []).map((ep) => Number(ep.number)));
    // 视频文件名可能已经写了“第17集上/下”，即使项目还没拆集，也保留这个可选归类。
    for (const video of current()?.db?.videos || []) if (video.episode != null && Number.isFinite(Number(video.episode))) keys.add(Number(video.episode));
    return [...keys].sort((a, b) => a - b);
  };
  function remember() {
    if (skipRemember) { skipRemember = false; return; }
    const s = activeSession, video = document.querySelector('#review-video');
    if (!s) return;
    if (video && video.dataset.videoId) {
      s.positions[video.dataset.videoId] = { seconds: video.currentTime || 0, playing: !video.paused && !video.ended };
      s.speed = video.playbackRate; s.volume = video.volume; s.muted = video.muted; s.loop = video.loop;
    }
    const form = document.querySelector('#review-note-text');
    if (form && video?.dataset.videoId === s.selected) s.draft = { ...s.draft, text: form.value, prompt: document.querySelector('#review-note-prompt')?.value || s.draft.prompt || '',
      seconds: document.querySelector('#review-note-time').value, category: document.querySelector('#review-note-category').value, shotId:document.querySelector('#review-note-shot')?.value||'' };
    if (form && video?.dataset.videoId === s.selected) s.drafts[s.selected] = { ...s.draft };
  }
  function releasePlayer() {
    const video = document.querySelector('#review-video');
    if (!video) return;
    // Release the file handle and decoder while the outgoing player is still attached.
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  async function load(force = false) {
    const s = current(), p = project();
    if (!s || s.loading || (s.db && !force)) return;
    s.loading = true;
    try {
      const db = await api.reviewLoad(ref(p));
      if (s.db && (db.updatedAt || '') < revision(s)) return;
      s.db = db;
      reconcileSelection(s, p.currentEpisode);
      if (project()?.projectPath === p.projectPath) draw();
    } catch (err) { s.error = err.message; toast(err.message); }
    finally { s.loading = false; }
  }
  const statusLabel = (v) => v.unverified && !v.missing ? '待核验 · 请刷新' : v.openCount ? `待解决 ${v.openCount}` : v.needsRevision ? '需修改' : ({ pending: '待审', passed: '已通过', issues: '待复核' }[v.status] || '待审');
  function badge(episode) {
    const db = current()?.db;
    if (!db || episode == null) return '';
    const key = Number(episode), episodes = indexOfDb(db).episodes;
    const videos = [...(episodes.get(key) || [])];
    if (Number.isInteger(key) && !project()?.episodes.some(ep => Number(ep.number) === key + 0.5)) {
      videos.push(...(episodes.get(key + 0.5) || []));
    }
    const count = videos.reduce((n, v) => n + (v.openCount || 0), 0), pending = videos.filter(v=>v.status==='issues'&&!v.openCount).length;
    const description=[count?`${count} 条未解决审片意见`:'',pending?`${pending} 个视频待复核`:''].filter(Boolean).join('；');
    return description ? `<i class="review-dot" title="${description}" aria-label="${description}"></i>` : '';
  }
  function notesHTML(notes, all = false) {
    const s = current();
    return notes.length ? notes.map((n) => {
      const v = indexOfDb(s.db).videos.get(n.videoId);
      return `<article class="review-note ${n.resolved ? 'resolved' : 'open'}"><div class="review-note-head"><strong>${v?.episode == null ? '未匹配集数' : `第 ${label(v.episode)} 集`} · ${clock(n.seconds)}</strong><span class="badge ${n.resolved ? 'pass' : 'danger'}">${n.resolved ? '已解决' : '待解决'} · ${e(n.category)}${n.shotLabel?` · 镜头 ${e(n.shotLabel)}`:''}</span></div>${all ? `<p class="hint">${e(v?.relative || v?.name)}${v?.missing ? ' · 历史版本' : ''}</p>` : ''}${n.screenshotUrl ? `<a href="${e(n.screenshotUrl)}" data-review-image="${e(n.screenshotUrl)}" title="点击查看大图"><img loading="lazy" decoding="async" class="review-note-image" src="${e(n.screenshotUrl)}" alt="${e(clock(n.seconds))} 视频截图" /></a>` : ''}<p class="review-note-body">${e(n.text)}</p>${n.prompt ? `<details open><summary>提示词修改意见</summary><p class="review-note-body">${e(n.prompt)}</p></details>` : ''}<div class="form-actions"><button class="button quiet small" data-action="review-jump" ${v?.missing ? 'disabled title="历史版本仅保留记录与截图"' : ''} data-id="${e(n.id)}" data-updated-at="${e(n.updatedAt)}">定位视频</button><button class="button quiet small" data-action="review-edit" ${v?.missing ? 'disabled title="历史版本仅保留记录与截图"' : ''} data-id="${e(n.id)}" data-updated-at="${e(n.updatedAt)}">编辑</button><button class="button secondary small" data-action="review-resolve" data-id="${e(n.id)}" data-updated-at="${e(n.updatedAt)}" data-resolved="${!n.resolved}">${n.resolved ? '重新打开' : '标记已解决'}</button><button class="button quiet small" data-action="review-delete" data-id="${e(n.id)}" data-updated-at="${e(n.updatedAt)}">删除</button></div></article>`;
    }).join('') : '<div class="review-empty">暂无审片意见。播放到问题位置，即可截图并记录。</div>';
  }
  function videoLabel(video) {
    if (video?.episode == null) return '未匹配集数';
    const base = Math.floor(Number(video.episode));
    const part = video.part || video.name?.match(/\d+\s*(?:集|话)?\s*(上|中|下)/)?.[1] || '';
    return `第 ${part ? `${base}${part}` : label(video.episode)} 集`;
  }
  function selectNotePane(s, pane) {
    s.notePane = pane;
    const dock = document.querySelector('.review-secondary-dock');
    if (!dock) return;
    dock.querySelector('.review-note-form').hidden = pane !== 'write';
    dock.querySelector('.review-video-notes').hidden = pane !== 'history';
    dock.querySelectorAll('[data-pane]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.pane === pane));
    });
  }
  function renderReview() {
    const s = current(), db = s?.db, v = selected(), d = s?.draft || {};
    const disabled = canEdit() ? '' : 'disabled';
    if (!db) return `<section class="view review-view"><div class="card">${e(s?.error || '正在读取审片记录…')}</div></section>`;
    const videos = db.videos.filter(item => !item.missing);
    const at = videos.findIndex(item => item.id === v?.id);
    const currentNotes = v ? [...(indexOfDb(db).notes.get(v.id) || [])].sort((a, b) => a.seconds - b.seconds) : [];
    const transport = v ? `<div class="review-transport" aria-label="播放和审核操作">
      <div class="review-controls review-primary-controls">
        <button class="button quiet small" data-action="review-prev" ${at <= 0 ? 'disabled' : ''}>上一视频</button>
        <button class="button secondary small" data-action="review-play" id="review-play">播放</button>
        <button class="button quiet small" data-action="review-back" title="快退 5 秒">−5秒</button>
        <button class="button quiet small" data-action="review-forward" title="快进 5 秒">+5秒</button>
        <button class="button quiet small" data-action="review-next" ${at >= videos.length - 1 ? 'disabled' : ''}>下一视频</button>
        <label>倍速 <select id="review-speed" aria-label="播放倍速">${[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(n => `<option value="${n}" ${s.speed === n ? 'selected' : ''}>${n}×</option>`).join('')}</select></label>
        <button class="button quiet small" data-action="review-fullscreen">全屏</button>
        <details class="review-more" ${s.moreOpen ? 'open' : ''}><summary>更多</summary><div class="review-controls">
          <label>归属集数 <select id="review-episode" ${disabled}><option value="">未匹配</option>${episodeOptions().map(key => `<option value="${key}" ${v.episode != null && Number(v.episode) === key ? 'selected' : ''}>第 ${label(key)} 集</option>`).join('')}</select></label>
          <button class="button quiet small" data-action="review-external">外部播放</button>
          <button class="button quiet small" data-action="review-mute" id="review-mute">${s.muted ? '恢复声音' : '静音'}</button>
          <label>音量 <input id="review-volume" aria-label="音量" type="range" min="0" max="1" step="0.01" value="${s.volume}" /></label>
          <button class="button quiet small" data-action="review-frame-back" title="按原片时间戳前移一帧">前一帧</button>
          <button class="button quiet small" data-action="review-frame" title="按原片时间戳后移一帧">后一帧</button>
          <label><input id="review-loop" type="checkbox" ${s.loop ? 'checked' : ''} /> 循环</label>
          <label>画面 <select id="review-fit"><option value="contain" ${s.fit === 'contain' ? 'selected' : ''}>完整显示</option><option value="cover" ${s.fit === 'cover' ? 'selected' : ''}>填满（等比裁切）</option></select></label>
          <button class="button quiet small" data-action="review-pip">画中画</button>
          <span id="review-volume-shortcuts" class="hint" hidden></span>
        </div></details>
      </div>
      <div class="review-timeline"><span id="review-clock">0:00.00 / 0:00.00</span><input id="review-progress" type="range" min="0" max="1" step="0.01" value="0" aria-label="播放进度" /></div>
      <div class="review-decision">
        <button class="button secondary small" data-action="review-capture" ${disabled}>截图记录 <kbd class="shortcut-key" hidden></kbd></button>
        <button class="button small" data-action="review-pass" ${disabled || (v.unverified ? 'disabled title="请刷新列表，核验当前版本"' : v.openCount ? 'disabled title="先处理未解决意见"' : '')}>审核通过</button>
        <button class="button secondary small" data-action="review-issue" ${disabled}>需修改</button>
        <button class="button quiet small" data-action="review-pending" ${disabled}>设为待审</button>
        <button class="button quiet small" data-action="review-note-focus">记录意见</button>
      </div>
    </div>` : '';
    return `<section class="view review-view">
      ${db.warnings?.length ? `<p class="notice">${e(db.warnings.join('；'))}</p>` : ''}
      <div class="review-layout">
        <aside class="review-playlist card"><div class="card-title"><h3>视频列表</h3><span class="badge" title="项目集数与当前视频数量">${project().episodes.length} 集 · ${videos.length} 视频</span></div>
          <input id="review-video-search" placeholder="查找集数、视频名称" value="${e(s.search)}" aria-label="搜索视频" />
          <div class="review-video-items">${videos.map(item => {
            const match = `${item.name} ${videoLabel(item)}`.toLowerCase().includes(s.search.toLowerCase());
            return `<button class="review-video-item ${item.id === s.selected ? 'current' : ''} ${item.openCount || item.needsRevision ? 'has-issues' : ''}" data-action="review-select" data-video-id="${e(item.id)}" data-review-name="${e(item.name.toLowerCase())}" aria-current="${item.id === s.selected}" ${match ? '' : 'hidden'}>
              <strong>${e(videoLabel(item))}${item.openCount || item.needsRevision || item.status === 'issues' ? '<i class="review-dot" aria-label="有审片意见"></i>' : ''}</strong><span title="${e(item.relative)}">${e(item.relative || item.name)}</span><small>${statusLabel(item)}</small>
            </button>`;
          }).join('') || '<p class="hint">暂无视频，请选择视频文件夹。</p>'}</div>
          <div class="review-playlist-actions" aria-label="审片工具">
            <button class="button secondary small" data-action="review-folder" title="${e(db.folder || '选择视频文件夹')}" ${disabled}>选择文件夹</button>
            <button class="button quiet small" data-action="review-rescan" ${db.folder && canEdit() ? '' : 'disabled'}>刷新</button>
            <button class="button quiet small" data-view="review-notes">审片意见</button>
          </div>
        </aside>
        <article class="card review-player-card">
          ${v ? `<div class="review-current-head"><div><h2 title="${e(v.name)}">${e(videoLabel(v))} · ${e(v.name)}</h2><span class="badge ${v.openCount ? 'danger' : v.status === 'passed' ? 'pass' : ''}">${statusLabel(v)}</span></div><label class="review-aspect">画幅 <select id="review-aspect"><option value="auto">原片比例</option>${Array.from(aspectRatios.keys(), ratio => `<option value="${ratio}" ${s.aspect === ratio ? 'selected' : ''}>${ratio}</option>`).join('')}</select></label></div>
          <div class="review-video-stage" aria-label="视频预览">
            <video id="review-video" tabindex="-1" data-video-id="${e(v.id)}" src="${e(v.url)}" preload="metadata" playsinline style="object-fit:${s.fit}" aria-label="审片视频"></video>
            <button class="button secondary small review-exit-fullscreen" data-action="review-fullscreen">退出全屏</button>
            <div id="review-play-error" hidden>无法解码此视频，可在“更多”中选择“外部播放”。</div>
          </div>${transport}` : '<div class="review-empty"><h2>准备开始审片</h2><p>选择视频文件夹后，在这里播放视频。</p></div>'}
        </article>
        ${v ? `<aside class="review-secondary-dock card"><div class="review-pane-switch" role="group" aria-label="当前视频审片意见">
            <button class="button quiet small" data-pane="write" aria-pressed="${s.notePane === 'write'}">${d.id ? '编辑意见' : '记录意见'}</button>
            <button class="button quiet small" data-pane="history" aria-pressed="${s.notePane === 'history'}">当前意见 <span class="review-note-count">${currentNotes.length}</span></button>
          </div><div class="review-note-form" ${s.notePane === 'write' ? '' : 'hidden'}>
            <div class="review-note-fields">
              <div class="review-controls"><label>时间（秒） <input id="review-note-time" type="number" min="0" step="0.01" value="${e(d.seconds ?? 0)}" ${disabled} /></label><button class="button quiet small" data-action="review-current-time" ${disabled}>取当前时间</button>
                <label>类型 <select id="review-note-category" ${disabled}>${['画面', '剧情', '台词', '声音', '字幕', '提示词', '其他'].map(c => `<option ${d.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
                <label>对应镜头 <select id="review-note-shot" ${disabled}><option value="${e(d.shotId || '')}">${e(d.shotLabel || '不绑定镜头')}</option></select></label>
              </div>${d.screenshot ? `<img class="review-draft-image" src="${e(d.screenshot)}" alt="当前意见截图" />` : ''}
              <div class="field"><label for="review-note-text">问题描述</label><textarea id="review-note-text" rows="3" placeholder="哪里有问题，希望如何调整？" ${disabled}>${e(d.text)}</textarea></div>
            </div>
            <div class="form-actions">
              <button class="button" data-action="review-save" ${s.busy || !canEdit() ? 'disabled' : ''}>${s.busy ? '保存中…' : '保存意见'} <kbd class="shortcut-key" aria-hidden="true" hidden></kbd></button>
              <button class="button quiet" data-action="review-clear" ${disabled}>新建一条</button>
            </div>
          </div><div class="review-video-notes" ${s.notePane === 'history' ? '' : 'hidden'}>${notesHTML(currentNotes)}</div></aside>` : ''}
      </div>
    </section>`;
  }

  function exportCount(s) {
    return s.db.videos.filter(v => ((s.includeHistory && s.exportScope !== 'passed') || !v.missing) && (s.exportScope === 'all' || (s.exportScope === 'passed' ? v.status === 'passed' && !v.openCount : v.openCount || v.status === 'issues'))).length;
  }
  function exportControls(s) {
    return `<div class="card review-export-controls"><label>导出范围 <select id="review-export-scope"><option value="issues" ${s.exportScope === 'issues' ? 'selected' : ''}>待整改（仅问题文件）</option><option value="passed" ${s.exportScope === 'passed' ? 'selected' : ''}>仅已通过</option><option value="all" ${s.exportScope === 'all' ? 'selected' : ''}>全部视频</option></select></label><label><input type="checkbox" id="review-export-history" ${s.includeHistory && s.exportScope !== 'passed' ? 'checked' : ''} ${s.exportScope === 'passed' ? 'disabled' : ''}/> 包含历史版本</label><span class="hint" id="review-export-count">将导出 ${exportCount(s)} 个视频</span><button class="button" data-action="review-export">导出 Excel / 网页</button><p class="hint">“待整改”只包含未解决意见、需修改或待复核的视频；只导出待解决意见。通过和未审文件不会混入。</p></div>`;
  }
  function filteredNotes(s) {
    const { videos } = indexOfDb(s.db), query = s.search.toLowerCase();
    return s.db.notes.filter(n => {
      const v = videos.get(n.videoId);
      if (s.filter === 'history' && !v?.missing) return false;
      if ((s.filter === 'open' && n.resolved) || (s.filter === 'resolved' && !n.resolved)) return false;
      return !query || [v?.name, v?.episode == null ? '' : label(v.episode), n.text, n.prompt].join(' ').toLowerCase().includes(query);
    }).sort((a,b) => (videos.get(a.videoId)?.episode ?? Infinity) - (videos.get(b.videoId)?.episode ?? Infinity) || a.seconds - b.seconds);
  }
  function notePage(s, notes) {
    const limit = s.limit || 50;
    const more = notes.length > limit ? `<button class="button secondary" data-action="review-more-notes">继续加载 · 已显示 ${limit} / ${notes.length} 条</button>` : '';
    return notesHTML(notes.slice(0, limit), true) + more;
  }
  function refreshNoteList(s, reset = false) {
    if (reset) s.limit = 50;
    const list = document.getElementById('review-notes-list');
    if (list) list.innerHTML = notePage(s, filteredNotes(s));
  }
  function renderNotes() {
    const s = current(), db = s?.db;
    if (!db) return `<section class="view"><h1>审片意见</h1><div class="card">${e(s?.error || '正在读取…')}</div></section>`;
    const open = db.notes.filter(n => !n.resolved).length;
    const history = db.notes.filter(n => !n.resolved && indexOfDb(db).videos.get(n.videoId)?.missing).length;
    const notes = filteredNotes(s);
    return `<section class="view review-notes-view"><div class="page-heading"><div><div class="eyebrow">REVIEW NOTES</div><h1>审片意见</h1><p class="hint">${db.notes.length} 条意见 · ${open} 条待解决（其中历史版本 ${history} 条） · ${db.videos.filter((v) => !v.missing && v.status === 'passed' && !v.openCount).length} 个视频通过</p></div><div class="form-actions"><button class="button secondary" data-view="review">返回审片</button><button class="button secondary" data-action="review-open-folder">打开意见文件夹</button></div></div>${exportControls(s)}<div class="card review-note-filters"><input id="review-notes-search" aria-label="搜索审片意见" placeholder="搜索集数、视频、问题或提示词" value="${e(s.search)}"/><select id="review-note-filter"><option value="all" ${s.filter === 'all' ? 'selected' : ''}>全部意见</option><option value="open" ${s.filter === 'open' ? 'selected' : ''}>待解决</option><option value="resolved" ${s.filter === 'resolved' ? 'selected' : ''}>已解决</option><option value="history" ${s.filter === 'history' ? 'selected' : ''}>历史版本</option></select></div><div id="review-notes-list">${notePage(s, notes)}</div>${db.videos.length ? `<details class="card review-status-list"><summary>全部视频审核状态（${db.videos.length}）</summary><table class="review-status-table"><thead><tr><th>集数</th><th>视频</th><th>状态</th><th></th></tr></thead><tbody>${db.videos.map((v) => `<tr><td>${v.episode == null ? '未匹配' : `第${label(v.episode)}集`}${badge(v.episode)}</td><td>${e(v.name)}${v.missing ? ' · 历史版本' : ''}</td><td>${statusLabel(v)}</td><td><button class="button quiet small" data-action="review-open-video" data-video-id="${e(v.id)}" ${v.missing ? 'disabled' : ''}>查看视频</button></td></tr>`).join('')}</tbody></table></details>` : ''}</section>`;
  }
  async function fillShotPicker(s){
    const picker=document.getElementById('review-note-shot'),v=selected(),p=project();
    if(!picker||v?.episode==null||!api.reviewShots||!(p?.episodes||[]).some(ep=>Number(ep.number)===Number(v.episode)))return;
    const videoId=v.id;
    const cacheKey = `${p.projectPath}:${v.episode}:${s.db?.updatedAt || ''}`;
    const renderShots = (shots) => {
      if(picker!==document.getElementById('review-note-shot')||selected()?.id!==videoId)return;
      picker.innerHTML='<option value="">不绑定镜头</option>'+shots.map(shot=>'<option value="'+e(shot.id)+'">'+e(shot.label)+' · '+e(shot.heading||'分镜表')+' · 第'+shot.line+'行</option>').join('');
      if(s.draft.shotId&&!shots.some(shot=>shot.id===s.draft.shotId))picker.innerHTML+='<option value="'+e(s.draft.shotId)+'">旧镜头 '+e(s.draft.shotLabel||'')+'（已变化）</option>';
      picker.value=s.draft.shotId||'';
      picker.disabled=!canEdit();
    };
    if (s._shotCacheKey === cacheKey && Array.isArray(s._shotCache)) {
      renderShots(s._shotCache);
      return;
    }
    picker.disabled=true;
    try {
      const data=await api.reviewShots(context(p,v.episode));
      s._shotCacheKey = cacheKey;
      s._shotCache = Array.isArray(data?.shots) ? data.shots : [];
      renderShots(s._shotCache);
    } finally {
      if(picker===document.getElementById('review-note-shot'))picker.disabled=!canEdit();
    }
  }
  function refreshShortcutHints() {
    const controls = {
      capture: '截图记录', save: '保存意见', play: '播放 / 暂停', back: '快退 5 秒',
      forward: '快进 5 秒', prev: '上一视频', next: '下一视频'
    };
    for (const [id, name] of Object.entries(controls)) {
      const button = document.querySelector(`[data-action="review-${id}"]`);
      if (!button) continue;
      const key = shortcuts.label(id);
      button.title = key ? `${name}（${key}）` : name;
      const hint = button.querySelector('kbd');
      if (hint) {
        hint.textContent = key;
        hint.hidden = !key;
      }
    }
    const volume = document.querySelector('#review-volume-shortcuts');
    if (volume) {
      const up = shortcuts.label('volume-up'), down = shortcuts.label('volume-down');
      volume.textContent = [up && `调高音量 ${up}`, down && `调低音量 ${down}`].filter(Boolean).join(' / ');
      volume.hidden = !volume.textContent;
    }
  }

  window.addEventListener('director-shortcuts-changed', refreshShortcutHints);

  function afterRender() {
    load().catch((err) => toast(err.message));
    const s = current(), video = document.querySelector('#review-video');
    if (!s) return;
    if (video) refreshShortcutHints();
    activeSession = s;
    const projectTools = document.getElementById('review-project-tools');
    if (projectTools) {
      const updates = projectTools.querySelector('#workspace-updates');
      if (updates) projectTools.after(updates);
      projectTools.addEventListener('click', event => {
        if (event.target.closest('[data-action], [data-view]')) projectTools.hidePopover();
      });
    }
    void fillShotPicker(s).catch(err=>toast(err.message));
    if (video) {
      const position = s.positions[s.selected] || { seconds: 0, playing: false };
      video.playbackRate = s.speed; video.volume = s.volume; video.muted = s.muted; video.loop = s.loop;
      const update = () => {
        const progress = document.querySelector('#review-progress'), counter = document.querySelector('#review-clock');
        if (progress) { progress.max = Number.isFinite(video.duration) ? video.duration : Math.max(1, video.currentTime); progress.value = video.currentTime; }
        if (counter) counter.textContent = `${clock(video.currentTime)} / ${clock(video.duration)}`;
        const play = document.getElementById('review-play');
        if (play) { play.textContent = video.paused || video.ended ? '播放' : '暂停'; play.setAttribute('aria-pressed', String(!video.paused)); }
        const mute = document.getElementById('review-mute');
        if (mute) { mute.textContent = video.muted ? '恢复声音' : '静音'; mute.setAttribute('aria-pressed', String(video.muted)); }
      };
      const workspace = video.closest('.review-layout');
      const aspectPicker = workspace.querySelector('#review-aspect');
      const updateFrame = () => {
        const sourceRatio = video.videoHeight ? video.videoWidth / video.videoHeight : 0;
        const ratio = aspectRatios.get(s.aspect) || sourceRatio || 16 / 9;
        workspace.dataset.orientation = ratio < 1 ? 'portrait' : 'landscape';
        workspace.style.setProperty('--review-aspect', String(ratio));
        if (sourceRatio) {
          const preset = Array.from(aspectRatios).find(([, value]) => value === sourceRatio);
          aspectPicker.options[0].textContent = '原片 · ' + (preset?.[0] || `${video.videoWidth}×${video.videoHeight}`);
        }
      };
      aspectPicker.addEventListener('change', () => {
        s.aspect = aspectPicker.value;
        updateFrame();
      });
      updateFrame();
      video.addEventListener('resize', updateFrame);
      video.addEventListener('loadedmetadata', () => {
        updateFrame();
        video.currentTime = Math.min(position.seconds, Math.max(0, video.duration - 0.001)); update();
        if (position.playing) video.play().catch(() => {});
      }, { once: true });
      video.addEventListener('timeupdate', update); video.addEventListener('durationchange', update);
      video.addEventListener('play', update); video.addEventListener('pause', update); video.addEventListener('ended', update);
      video.addEventListener('volumechange', update);
      update();
      video.addEventListener('error', () => { const error = document.querySelector('#review-play-error'); if (error) error.hidden = false; });
      video.addEventListener('volumechange', () => { s.volume = video.volume; s.muted = video.muted; const slider = document.querySelector('#review-volume'); if (slider) slider.value = video.volume; });
      video.addEventListener('ratechange', () => { s.speed = video.playbackRate; const speed = document.querySelector('#review-speed'); if (speed) speed.value = video.playbackRate; });
      // Native video controls can leave focus on the page body after a mouse
      // pause. Keep the next keyboard shortcut anchored to the player so a
      // Space press always controls playback.
      const focusVideo = () => {
        try { video.focus({ preventScroll: true }); } catch { video.focus(); }
      };
      video.addEventListener('pointerdown', focusVideo, { capture: true });
      video.addEventListener('click', focusVideo);
      const playerCard = video.closest('.review-player-card');
      playerCard.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        const target = event.target.closest('label')?.control || event.target;
        const control = target.closest('button,summary,select,input[type="range"],input[type="checkbox"]');
        if (control) pointerControls.add(control);
      });
      playerCard.addEventListener('focusout', event => pointerControls.delete(event.target));
      const bind = (id, event, fn) => document.querySelector(`#${id}`)?.addEventListener(event, fn);
      bind('review-progress', 'input', (ev) => { video.currentTime = Number(ev.target.value); update(); });
      bind('review-speed', 'change', (ev) => { video.playbackRate = Number(ev.target.value); });
      bind('review-volume', 'input', (ev) => { video.volume = Number(ev.target.value); video.muted = false; });
      bind('review-loop', 'change', (ev) => { video.loop = ev.target.checked; });
      bind('review-fit', 'change', (ev) => { s.fit = ev.target.value; video.style.objectFit = s.fit; });
      document.querySelector('.review-more')?.addEventListener('toggle', ev => { s.moreOpen = ev.target.open; });
      bind('review-episode', 'change', async (ev) => {
        try {
          const key = ev.target.value === '' ? null : Number(ev.target.value);
          if (key != null && await onEpisodeChange?.(key) === false) { ev.target.value = String(selected()?.episode ?? ''); return; }
          const db = await api.reviewAct(ref(project()), { action: 'assign', verifyReviewVersions: reviewVerificationEnabled(), expectedRevision: revision(s), videoId: video.dataset.videoId, episode: ev.target.value });
          if (db.updatedAt >= revision(s)) s.db = db;
          if (current() === s) refreshPanels(s);
        }
        catch (err) { ev.target.value = String(selected()?.episode ?? ''); toast(err.message); }
      });
    }
    document.querySelectorAll('.review-pane-switch [data-pane]').forEach(button => {
      button.addEventListener('click', () => selectNotePane(s, button.dataset.pane));
    });
    document.querySelector('#review-video-search')?.addEventListener('input', (ev) => {
      s.search = ev.target.value;
      document.querySelectorAll('[data-review-name]').forEach((el) => { el.hidden = !`${el.dataset.reviewName} ${el.textContent}`.toLowerCase().includes(s.search.toLowerCase()); });
    });
    document.querySelector('#review-note-filter')?.addEventListener('change', (ev) => { s.filter = ev.target.value; refreshNoteList(s, true); });
    const updateExportCount = () => { const count = document.querySelector('#review-export-count'); if(count)count.textContent = `将导出 ${exportCount(s)} 个视频`; };
    document.querySelector('#review-export-scope')?.addEventListener('change', ev => { s.exportScope = ev.target.value;
      const history = document.getElementById('review-export-history');
      history.disabled = s.exportScope === 'passed';
      history.checked = !history.disabled && s.includeHistory;
      updateExportCount(); });
    document.querySelector('#review-export-history')?.addEventListener('change', ev => { s.includeHistory = ev.target.checked; updateExportCount(); });
    document.querySelector('#review-notes-search')?.addEventListener('input', (ev) => {
      s.search = ev.target.value;
      if (!ev.isComposing) refreshNoteList(s, true);
    });
  }
  document.addEventListener('fullscreenchange', () => {
    const video = document.querySelector('#review-video');
    if (video) video.controls = Boolean(document.fullscreenElement);
  });
  function restoreNavigation() {
    const s = current(), item = document.querySelector('.review-video-item.current');
    const list = item?.closest('.review-video-items');
    if (list && item && !item.hidden && s?.centered !== s.selected) {
      const rect = item.getBoundingClientRect(), box = list.getBoundingClientRect();
      list.scrollTop = Math.max(0, list.scrollTop + rect.top - box.top - (list.clientHeight - rect.height) / 2);
      s.centered = s.selected;
    }
    const rail = document.querySelector('.episode-rail button.current'), scroll = rail?.closest('.episode-rail-scroll');
    if (rail && scroll) {
      const rect = rail.getBoundingClientRect(), box = scroll.getBoundingClientRect();
      scroll.scrollLeft = Math.max(0, scroll.scrollLeft + rect.left - box.left - (scroll.clientWidth - rect.width) / 2);
    }
  }
  async function selectVideo(id) {
    const s = current(), p = project(), item = s?.db && indexOfDb(s.db).videos.get(id);
    if (!item || item.missing || s.switching) return false;
    if (s.selected === id) return true;
    s.switching = true;
    try {
      if (item.episode != null && await onEpisodeChange?.(item.episode) === false) return false;
      if (project()?.projectPath !== p.projectPath) return false;
      remember(); s.selected = id; s.draft = s.drafts[id] || {}; draw();
      return true;
    } finally { s.switching = false; }
  }
  document.addEventListener('compositionend',ev=>{if(ev.target.id==='review-notes-search'){const s=current();s.search=ev.target.value;refreshNoteList(s, true);}});
  document.addEventListener('click',ev=>{const link=ev.target.closest('[data-review-image]');if(!link)return;ev.preventDefault();const focus=document.activeElement;const overlay=document.createElement('div');overlay.className='review-image-overlay';overlay.tabIndex=0;overlay.innerHTML='<button aria-label="关闭截图">×</button><img src="'+e(link.dataset.reviewImage)+'" alt="审片截图"/>';const close=()=>{overlay.remove();if(focus?.isConnected)focus.focus({preventScroll:true});};overlay.addEventListener('click',close);overlay.addEventListener('keydown',event=>{if(event.key==='Escape')close();});document.body.append(overlay);overlay.focus();});
  async function action(name, button) {
    const s = current(), p = project(), video = document.querySelector('#review-video');
    if (!s) return;
    remember();
    const save = async (input) => {
      if (s.scanning && input.action === 'scan') return;
      const target = input.videoId || input.id || 'scan';
      const busy = s.writing ||= new Set();
      if (busy.has(target)) return toast('此项正在保存，请稍候。');
      busy.add(target);
      const label = button?.textContent;
      if (button) {
        button.disabled = true;
        button.textContent = input.action === 'scan' ? (reviewVerificationEnabled() ? '核验中…' : '刷新中…') : '保存中…';
      }
      let db;
      try {
        db = await api.reviewAct(ref(p), input.action === 'status'
          ? { ...input, verifyReviewVersions: reviewVerificationEnabled(), expectedRevision: revision(s) }
          : { ...input, verifyReviewVersions: reviewVerificationEnabled() });
      } finally {
        busy.delete(target);
        if (button?.isConnected) { button.disabled = false; button.textContent = label; }
      }
      if (db.updatedAt && db.updatedAt < revision(s)) return;
      remember();
      s.db = db;
      reconcileSelection(s, p.currentEpisode);
      if (s !== current()) return;
      if (input.action === 'scan') draw();
      else refreshPanels(s);
    };
    if (name === 'more-notes') { s.limit = (s.limit || 50) + 50; return refreshNoteList(s); }
    if (name === 'folder' || name === 'rescan') {
      if (s.savePromise) await s.savePromise;
      if (Object.values(s.drafts).some(populated)) return toast('有未保存的审片草稿，请先保存或清空，再刷新视频。');
    }
    if (name === 'pass' && (s.savePromise || populated(s.drafts[s.selected]))) {
      return toast('当前视频有未保存的意见，请先保存或清空。');
    }
    if (name === 'folder') {
      if (s.scanning || s.writing?.has('scan')) return;
      s.scanning = true;
      const original = button?.textContent;
      if (button) {
        button.disabled = true;
        button.textContent = reviewVerificationEnabled() ? '选择并核验中…' : '正在读取文件夹…';
      }
      let result;
      try { result = await api.reviewChooseFolder(ref(p)); }
      finally {
        s.scanning = false;
        if (button?.isConnected) { button.disabled = false; button.textContent = original; }
      }
      if (result) {
        remember();
        s.db = result;
        reconcileSelection(s, p.currentEpisode);
        s.search = '';
        if (current() === s) draw();
      }
    } else if (name === 'rescan') await save({ action: 'scan' });
    else if (name === 'select') await selectVideo(button.dataset.videoId);
    else if (name === 'open-video') {
      const item = indexOfDb(s.db).videos.get(button.dataset.videoId);
      if (!item || item.missing || (item.episode != null && await onEpisodeChange?.(item.episode) === false)) return;
      s.selected = button.dataset.videoId; s.draft = s.drafts[s.selected] || {};
      document.querySelector('[data-view="review"]')?.click();
    }
    else if (name === 'play') { if (video?.paused) await video.play(); else video?.pause(); }
    else if (['frame', 'frame-back'].includes(name) && video) {
      video.pause();
      const at = video.currentTime, direction = name === 'frame' ? 1 : -1;
      const cached = s.frameWindow;
      if (cached?.id !== s.selected || !cached.times.length || at <= cached.times[0] || at >= cached.times.at(-1)) {
        const result = await api.reviewFrames(ref(p), s.selected, at);
        if (!video.isConnected || video.currentTime !== at || !video.paused || s.selected !== video.dataset.videoId) return;
        s.frameWindow = { ...result, id: s.selected };
      }
      const { times, fps } = s.frameWindow;
      const currentFrame = times.findLastIndex(time => time <= at + 0.0001);
      let next = currentFrame < 0 ? undefined : times[currentFrame + direction];
      if (next == null) {
        next = at + direction / (fps || 30);
        toast(`未读到相邻帧时间戳，按 ${Number((fps || 30).toFixed(3))} 帧/秒近似定位。`);
      }
      video.currentTime = Math.max(0, Math.min(video.duration || 0, next));
    } else if (['back', 'forward'].includes(name) && video) {
      video.currentTime = Math.max(0, Math.min(video.duration || 0, video.currentTime + (name === 'back' ? -5 : 5)));
    } else if (['volume-up', 'volume-down'].includes(name) && video) {
      video.volume = Math.max(0, Math.min(1, video.volume + (name === 'volume-up' ? 0.05 : -0.05)));
    } else if (name === 'mute' && video) video.muted = !video.muted;
    else if (name === 'fullscreen' && video) { if (document.fullscreenElement) await document.exitFullscreen(); else await video.closest('.review-video-stage').requestFullscreen(); }
    else if (name === 'pip' && video) { if (!document.pictureInPictureEnabled) return toast('当前环境不支持画中画。'); if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await video.requestPictureInPicture(); }
    else if (name === 'prev' || name === 'next') {
      const list = s.db.videos.filter((v) => !v.missing), i = list.findIndex((v) => v.id === s.selected) + (name === 'next' ? 1 : -1);
      if (i >= 0 && i < list.length) await selectVideo(list[i].id);
    } else if (name === 'external') await api.reviewExternal(ref(p), s.selected);
    else if (name === 'open-folder') await api.reviewOpenFolder(ref(p));
    else if (name === 'note-focus') {
      selectNotePane(s, 'write');
      document.querySelector('#review-note-text')?.focus({ preventScroll: true });
    }
    else if (name === 'capture' && video) {
      if (!canEdit()) return;
      if (video.readyState < 2 || !video.videoWidth) return toast('请等待视频画面加载完成。');
      video.pause(); const canvas = document.createElement('canvas'), scale = Math.min(1, 1920 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      s.positions[s.selected] = { seconds: video.currentTime, playing: false };
      s.notePane = 'write';
      const videoId = s.selected;
      // Capture the frame immediately, let the encoder run while the user types.
      const pending = encodeFrame(canvas);
      s.draft = { ...s.draft, seconds: video.currentTime.toFixed(2), capture: pending,
        screenshot: pending ? '' : canvas.toDataURL('image/png') };
      s.drafts[s.selected] = s.draft;
      updateForm(s);
      document.querySelector('#review-note-text')?.focus();
      if (pending) {
        try {
          const screenshot = await pending;
          if (s.drafts[videoId]?.capture !== pending) return;
          const draft = s.drafts[videoId];
          draft.screenshot = screenshot;
          delete draft.capture;
          if (s.selected === videoId) {
            s.draft = draft;
            if (current()===s && view()==='review') {
              const form=document.querySelector('.review-note-form');
              if (form) previewScreenshot(form,draft);
            }
          }
        } catch (error) {
          if (s.drafts[videoId]?.capture === pending) {
            delete s.drafts[videoId].capture;
            if (s.selected === videoId) delete s.draft.capture;
            throw error;
          }
        }
      }
    } else if (name === 'current-time') { if (video) document.querySelector('#review-note-time').value = video.currentTime.toFixed(2); }
    else if (name === 'clear') {
      if (populated(s.draft) && !await window.directorConfirm('清空未保存的意见，开始新建一条？')) return;
      s.retries?.delete(s.selected);
      s.draft = { newEntry: window.crypto?.randomUUID() }; s.drafts[s.selected] = s.draft; updateForm(s);
    }
    else if (name === 'save') {
      if (s.savePromise || !canEdit()) return;
      if (s.draft.original && !populated(s.draft)) return toast('当前意见没有新修改。');
      const videoId = s.selected;
      const pending = await saveOne(s, videoId);
      if (current() !== s) return;
      if (indexOfDb(s.db).videos.get(videoId)?.missing) return toast('意见已保留在原视频的历史版本中，请对照新片复核。');
      toast(pending ? '已保存提交时的意见，新修改仍保留在草稿中。' : '意见已保存。');
    } else if (['pass', 'pending', 'issue'].includes(name)) await save({ action: 'status', videoId: s.selected, status: { pass: 'passed', pending: 'pending', issue: 'issues' }[name] });
    else if (name === 'resolve') await save({ action: 'resolve', id: button.dataset.id, updatedAt: button.dataset.updatedAt, resolved: button.dataset.resolved === 'true' });
    else if (name === 'delete') { if (await window.directorConfirm('删除这条意见？原截图和历史记录会保留。')) await save({ action: 'delete', id: button.dataset.id, updatedAt: button.dataset.updatedAt }); }
    else if (name === 'edit' || name === 'jump') {
      const note = s.db.notes.find((n) => n.id === button.dataset.id);
      if (!note) return;
      const targetVideo = indexOfDb(s.db).videos.get(note.videoId);
      if (!targetVideo || targetVideo.missing) return toast('历史版本仅保留记录与截图。');
      if (name === 'edit' && s.savePromise) return toast('请等当前意见保存完成后再编辑。');
      if (name === 'edit' && populated(s.drafts[note.videoId])) {
        if (!await window.directorConfirm('这段视频还有未保存的草稿。放弃草稿并打开这条意见？')) return;
      }
      if (targetVideo?.episode != null && await onEpisodeChange?.(targetVideo.episode) === false) return;
      const sameVideo = s.selected === note.videoId && view?.() === 'review' && document.querySelector('#review-video')?.dataset.videoId === note.videoId;
      s.selected = note.videoId;
      s.positions[s.selected] = { seconds: note.seconds, playing: false };
      if (name === 'edit') s.notePane = 'write';
      s.draft = name === 'edit' ? { ...note, original: { ...note, screenshot: '' }, operationId: undefined, screenshot: '' } : (s.drafts[s.selected] || {});
      s.drafts[s.selected] = s.draft;
      skipRemember = true;
      if (view?.() !== 'review') {
        document.querySelector('[data-view="review"]')?.click();
      } else {
        if (sameVideo) { skipRemember = false; updateForm(s); }
        else draw();
        if (sameVideo) {
          const nextVideo = document.querySelector('#review-video');
          if (nextVideo && nextVideo.readyState >= 1) {
            nextVideo.pause();
            nextVideo.currentTime = Math.min(note.seconds, Math.max(0, (nextVideo.duration || note.seconds) - 0.001));
          }
        }
        if (name === 'edit') document.querySelector('#review-note-text')?.focus();
      }
    } else if (name === 'export') {
      if (s.exporting) return;
      if (s.savePromise || Object.values(s.drafts).some(populated)) return toast('还有审片意见未保存，请先保存再导出。');
      s.exporting=true;button.disabled=true;button.textContent='正在导出…';
      try {
        const result = await api.reviewExport(ref(p), { scope:s.exportScope, includeHistory:s.includeHistory });
        const warning = result.warnings?.length ? ` 有 ${result.warnings.length} 条提醒。${result.warnings[0]}` : '';
        const delivery = result.embedded ? '网页可单独交接。' : '请连同截图文件夹一起交接。';
        toast((result.empty ? '这个范围没有可导出的视频。' : `已导出 ${result.videoCount} 个视频、${result.count} 条记录。${result.screenshotSummary}。${delivery}`) + warning);
        if (warning) await refreshRemote();
      } finally { s.exporting=false; if(button.isConnected){button.disabled=false;button.textContent='导出 Excel / 网页';} }
    }
  }
  document.addEventListener('keydown', (ev) => {
    // Intercept review shortcuts before native controls handle them.
    if (ev.defaultPrevented || view() !== 'review' || document.querySelector('.modal-overlay,.review-image-overlay,dialog[open]')) return;
    const video = document.querySelector('#review-video');
    if (!video) return;
    const fromPointerControl = pointerControls.has(ev.target);
    if (fromPointerControl && ev.target.matches('select:open')) return;
    const target = fromPointerControl ? video : ev.target;
    const inField = target.isContentEditable || target.closest?.('input,textarea,select');
    if (target.closest?.('#director-assistant-panel') || (inField && !shortcuts.worksWhileTyping(ev))) return;
    if (target.closest?.('button,summary,[role="button"]') && !ev.ctrlKey && !ev.altKey && !ev.metaKey
      && (ev.key === ' ' || ev.key === 'Enter' || ev.key.startsWith('Arrow'))) return;
    const name = shortcuts.actionFor(ev, 'review');
    if (!name || (inField && name !== 'save')) return;
    const button = document.querySelector(`[data-action="review-${name}"]`);
    if (button?.disabled) return;
    if (name === 'save' && (!canEdit() || current()?.notePane !== 'write' || button?.closest('[hidden]')
      || (!button && !target.matches?.('#review-note-text')))) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.repeat && ['capture', 'save', 'play', 'prev', 'next'].includes(name)) return;
    if (fromPointerControl) video.focus({ preventScroll: true });
    void action(name, button).catch(err => toast(err.message));
  }, true);
  function updateForm(s) {
    if (s !== current() || view() !== 'review') return;
    const form = document.querySelector('.review-note-form');
    if (!form || document.querySelector('#review-video')?.dataset.videoId !== s.selected) return draw();
    selectNotePane(s, s.notePane);
    const d = s.draft;
    const text = form.querySelector('#review-note-text');
    if (text.value !== (d.text || '')) text.value = d.text || '';
    form.querySelector('#review-note-time').value = d.seconds ?? 0;
    form.querySelector('#review-note-category').value = d.category || '画面';
    document.querySelector('.review-pane-switch [data-pane="write"]').textContent = d.id ? '编辑意见' : '记录意见';
    previewScreenshot(form,d);
    form.querySelector('#review-note-shot').value = d.shotId || '';
    if (d.shotId && !form.querySelector('#review-note-shot').value) void fillShotPicker(s).catch(err => toast(err.message));
  }
  function previewScreenshot(form,d) {
    const text = form.querySelector('#review-note-text');
    const img = form.querySelector('.review-draft-image');
    if (!d.screenshot) img?.remove();
    else if (img) img.src = d.screenshot;
    else text.closest('.field').insertAdjacentHTML('beforebegin', `<img class="review-draft-image" src="${e(d.screenshot)}" alt="当前意见截图" />`);
  }

  const populated = d => Boolean(d?.capture || d && (d.original ? !sameDraft(d.original, d)
    : String(d.text || '').trim() || String(d.prompt || '').trim() || d.screenshot));
  const sameDraft = (a, b) => (a?.capture || null) === (b?.capture || null) && ['id', 'updatedAt', 'text', 'prompt', 'category', 'seconds', 'shotId', 'screenshot', 'newEntry']
    .every(field => String(a?.[field] ?? '') === String(b?.[field] ?? ''));
  const hasDrafts = () => {
    remember();
    return [...sessions.values()].some(s => s.savePromise || Object.values(s.drafts).some(populated));
  };
  function indicateSaving(s, busy) {
    s.busy = busy;
    if (current() !== s) return;
    const button = document.querySelector('[data-action="review-save"]');
    if (button) {
      button.disabled = busy || !canEdit();
      button.firstChild.textContent = busy ? '保存中… ' : '保存意见 ';
    }
  }
  function focusAfterNoteSave(s, videoId) {
    const video = document.querySelector('#review-video');
    const origin = document.activeElement;
    if (view() !== 'review' || s !== current() || video?.dataset.videoId !== videoId ||
        !origin?.closest('.review-note-form')) return () => {};
    return () => {
      if (s !== current() || view() !== 'review' || s.selected !== videoId || s.notePane !== 'write' ||
          document.querySelector('.modal-overlay,.review-image-overlay,dialog[open]')) return;
      if (document.activeElement !== origin && document.activeElement !== document.body) return;
      const player = document.querySelector('#review-video');
      if (player?.dataset.videoId === videoId) player.focus({ preventScroll: true });
    };
  }
  async function saveOne(s, videoId) {
    if (s.savePromise) return s.savePromise;
    while (s.drafts[videoId]?.capture) {
      await s.drafts[videoId].capture;
      if (s.savePromise) return s.savePromise;
      remember();
    }
    const draft = s.drafts[videoId];
    if (!draft || (!String(draft.text || '').trim() && !String(draft.prompt || '').trim())) {
      const video = indexOfDb(s.db).videos.get(videoId);
      throw Error(`请为${video?.name || '当前视频'}填写问题描述后再保存。`);
    }
    const {original, capture, ...submitted} = draft;
    s.retries ||= new Map();
    if (!sameDraft(s.retries.get(videoId)?.draft, submitted)) {
      s.retries.set(videoId, { draft: submitted, operationId: window.crypto?.randomUUID() });
    }
    const input = { ...submitted, action: 'note', videoId, operationId: s.retries.get(videoId).operationId };
    const returnToPlayer = focusAfterNoteSave(s, videoId);
    indicateSaving(s, true);
    s.savePromise = api.reviewAct(input.shotId ? context(s.projectRef, indexOfDb(s.db).videos.get(videoId)?.episode) : ref(s.projectRef), input).then(db => {
      s.retries.delete(videoId);
      // Read the live controls before touching the submitted draft, including on a slow network.
      remember();
      const live = s.drafts[videoId];
      const unchanged = sameDraft(live, submitted);
      if (unchanged) s.drafts[videoId] = {};
      else if (populated(live) && live.id === submitted.id && live.updatedAt === submitted.updatedAt && live.newEntry === submitted.newEntry) {
        const saved = db.notes.find(n => n.id === (db.savedNoteId || submitted.id));
        if (saved) s.drafts[videoId] = { ...live, id: saved.id, updatedAt: saved.updatedAt, newEntry: undefined,
          screenshot: live.screenshot === submitted.screenshot ? '' : live.screenshot, original: { ...saved, screenshot: '' } };
      }
      if (s.selected === videoId) s.draft = s.drafts[videoId] || {};
      if (!s.db?.updatedAt || !db.updatedAt || db.updatedAt >= s.db.updatedAt) s.db = db;
      if (current() === s) {
        reconcileSelection(s, s.projectRef.currentEpisode);
        if (s.selected === videoId && unchanged) updateForm(s);
        if (s.selected === videoId && !unchanged && s.draft.id) {
          const writeTab = document.querySelector('.review-pane-switch [data-pane="write"]');
          if (writeTab) writeTab.textContent = '编辑意见';
        }
        refreshPanels(s);
        if (unchanged) returnToPlayer();
      }
      return !unchanged && populated(s.drafts[videoId]);
    });
    try { return await s.savePromise; }
    finally { s.savePromise = null; indicateSaving(s, false); }
  }
  async function saveDrafts() {
    remember();
    for (const s of sessions.values()) {
      if (s.savePromise) await s.savePromise;
      for (const videoId of Object.keys(s.drafts)) {
        if (s.savePromise) await s.savePromise;
        if (populated(s.drafts[videoId])) await saveOne(s, videoId);
      }
    }
  }
  async function refreshRemote() {
    const s = current(), p = project();
    if (!s || !p) return;
    const token = {}; s.remoteRefreshToken = token;
    remember();
    const db = await api.reviewLoad(ref(p));
    if (current() !== s || s.remoteRefreshToken !== token || (Date.parse(db.updatedAt || '') || 0) < (Date.parse(s.db?.updatedAt || '') || 0)) return;
    remember();
    s.db = db;
    reconcileSelection(s, p.currentEpisode);
    refreshPanels(s);
  }
  function refreshPanels(s) {
    if (view() === 'review-notes') {
      const template = document.createElement('template'); template.innerHTML = renderNotes();
      for (const selector of ['#review-notes-list', '#review-export-count']) {
        const target = document.querySelector(selector), next = template.content.querySelector(selector);
        if (target && next) target.innerHTML = next.innerHTML;
      }
      const host = document.querySelector('.review-notes-view .page-heading .hint'), next = template.content.querySelector('.page-heading .hint');
      if (host && next) host.textContent = next.textContent;
      const statuses = document.querySelector('.review-status-list'), latestStatuses = template.content.querySelector('.review-status-list');
      if (statuses && latestStatuses) statuses.innerHTML = latestStatuses.innerHTML;
      else if (latestStatuses) document.querySelector('.review-notes-view')?.append(latestStatuses);
    }
    else if (view() === 'review') {
      const video = document.querySelector('#review-video'), v = selected();
      if (!v || !video || video.dataset.videoId !== v.id || !document.querySelector('.review-layout')
        || (video.dataset.originalUrl || video.getAttribute('src')) !== v.url) return draw();
      // A note or verdict changes a few rows, not the entire player and playlist.
      const rows = document.querySelectorAll('.review-video-item[data-video-id]');
      const videos = currentVideos(s);
      if (rows.length !== videos.length || videos.some((item,i) =>
        rows[i].dataset.videoId !== item.id || rows[i].dataset.reviewName !== item.name.toLowerCase())) return draw();
      rows.forEach((row,i) => {
        const item = videos[i], text = statusLabel(item), status = row.querySelector('small');
        if (status.textContent !== text) status.textContent = text;
        row.classList.toggle('has-issues', Boolean(item.openCount || item.needsRevision));
        const heading = row.querySelector('strong'), title = videoLabel(item);
        const dot = Boolean(item.openCount || item.needsRevision || item.status === 'issues');
        if (heading.textContent !== title || Boolean(heading.querySelector('i')) !== dot) {
          heading.textContent = title;
          if (dot) heading.insertAdjacentHTML('beforeend','<i class="review-dot" aria-label="有审片意见"></i>');
        }
      });
      const notes = [...(indexOfDb(s.db).notes.get(v.id) || [])].sort((a,b)=>a.seconds-b.seconds);
      document.querySelector('.review-note-count').textContent = notes.length;
      document.querySelector('.review-video-notes').innerHTML = notesHTML(notes);
      const title = document.querySelector('.review-current-head h2');
      title.textContent = videoLabel(v) + ' · ' + v.name;
      const picker = document.getElementById('review-episode');
      const key = String(v.episode ?? '');
      if (picker && picker.value !== key) {
        picker.value = key;
        void fillShotPicker(s).catch(err=>toast(err.message));
      }
      const pass = document.querySelector('[data-action="review-pass"]');
      if (pass) {
        pass.disabled = !canEdit() || Boolean(v.openCount || v.unverified);
        pass.title = v.unverified ? '请刷新列表，核验当前版本' : v.openCount ? '先处理未解决意见' : '';
      }
      const status = document.querySelector('.review-current-head .badge');
      if (status && v) { status.textContent = statusLabel(v); status.className = 'badge ' + (v.openCount ? 'danger' : v.status === 'passed' ? 'pass' : ''); }
    }
    document.querySelectorAll('.episode-rail [data-episode]').forEach(button => {
      const previous = button.querySelector('.review-dot'), dot = badge(button.dataset.episode);
      if ((previous?.outerHTML || '') === dot) return;
      previous?.remove();
      if (dot) button.insertAdjacentHTML('beforeend', dot);
    });
  }
  function selectEpisode(key) {
    const s = current(), video = s?.db?.videos.find((v) => !v.missing && v.episode != null && Number(v.episode) === Number(key));
    if (!video || s.selected === video.id) return;
    remember(); s.selected = video.id; s.draft = s.drafts[s.selected] || {}; skipRemember = true;
  }
  return { summary:()=>{const s=current(),p=project();if(!s?.db||!p)return {loaded:false,open:0};const videos=s.db.videos.filter(v=>!v.missing&&v.episode!=null&&Number(v.episode)===Number(p.currentEpisode));return {loaded:true,open:s.db.notes.filter(n=>!n.resolved&&videos.some(v=>v.id===n.videoId)).length,needsRevision:videos.filter(v=>v.status==='issues'&&!v.openCount).length};},renderReview, renderNotes, beforeRender: remember, releasePlayer, afterRender, restoreNavigation, action, badge, load, hasDrafts, saveDrafts, selectEpisode, refreshRemote };
};
