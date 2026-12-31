'use strict';
window.createAutomationUI = function ({project,api,render,toast,save,refresh,canEdit,openLibrary,openAssetBatch,onSettings,reviewDocument}) {
  const cache=new Map(),plan=window.DirectorAutomationPlan;
  const items=[['structure','格式与完整性'],['dialogue','台词与说话人'],['content','原文事实'],['logic','因果与人物动机'],['continuity','前后连续性'],['scenes','场景、时间与道具'],['assets','统一资产名称'],['timing','时长与可拍性']];
  const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function current() {
    const p=project();if(!p)return null;
    const keys=(p.episodes||[]).map(x=>Math.floor(x.number)).filter(n=>n>=1);
    const prior=p.automationOptions||{};
    const stage=Object.hasOwn(plan.byId,prior.stage)?prior.stage:
      prior.stages?.length===1&&Object.hasOwn(plan.byId,prior.stages[0])?prior.stages[0]:'script';
    if(!cache.has(p.projectPath))cache.set(p.projectPath,{episode:Number(p.currentEpisode),draft:{start:keys.length?Math.min(...keys):1,end:Math.max(1,...keys),chaptersPerEpisode:1,firstEpisode:1,skipExisting:true,stopOnProblems:true,imageProvider:'magpie',imageModel:'codex/gpt-image-2',imageConcurrency:2,...prior,stage,stages:[stage]},quality:{items:items.map(x=>x[0]),semantic:true,strictness:'normal',protectDialogue:true,...p.qualityOptions},kind:'script',job:null,preview:null,report:null,candidate:null,busy:false,qualityBusy:false,error:'',loaded:false,loading:false});
    const s=cache.get(p.projectPath);
    if(s.episode!==Number(p.currentEpisode)){s.episode=Number(p.currentEpisode);s.preview=null;s.report=null;s.candidate=null;s.applied=null;s.error='';}
    return s;
  }
  function settingsHTML(s,prefix) {
    return `<div class="flow-check-grid">${items.map(([id,label])=>`<label><input type="checkbox" data-flow-setting="${prefix}.items.${id}" ${s.items?.includes(id)?'checked':''}>${label}</label>`).join('')}</div><div class="flow-grid"><label>检查尺度<select data-flow-setting="${prefix}.strictness">${[['lenient','宽松：关注实质错误'],['normal','标准：错误阻断，提示供参考'],['strict','严格：提示也暂停流程']].map(([id,label])=>`<option value="${id}" ${s.strictness===id?'selected':''}>${label}</option>`).join('')}</select></label><label><input type="checkbox" data-flow-setting="${prefix}.semantic" ${s.semantic?'checked':''}>使用 API 审查内容与逻辑</label><label><input type="checkbox" data-flow-setting="${prefix}.protectDialogue" ${s.protectDialogue?'checked':''}>优化时保护台词和说话人顺序</label></div>`;
  }
  function scopeHTML(s){return `<label class="flow-block">优化范围<select data-flow-setting="quality.optimizationScope">${[['format','只调整格式，保持正文'],['clarity','改善描写与表达'],['continuity','修补场景与前后衔接'],['custom','按我的优化要求']].map(([id,label])=>`<option value="${id}" ${(s.optimizationScope||'clarity')===id?'selected':''}>${label}</option>`).join('')}</select></label>`;}
  function scopeText(d) {
    const series=plan.byId[d.stage].series;
    const numbers=plan.numbers(project(),d,d.stage);
    if(!numbers.length)return '请核对集数范围';
    const label=n=>window.episodeSlots.label(project(),n);
    const span=numbers.length===1?label(numbers[0]):label(numbers[0])+' 至 '+label(numbers.at(-1));
    return `${series?'全剧':'逐集'} · 第 ${span} 集${numbers.length>1?`（共 ${numbers.length} 集）`:''}`;
  }
  function sameScope(s) {
    const j=s.job;
    if(!j || j.stage!==s.draft.stage)return false;
    return !j.numbers || j.numbers.join(',')===plan.numbers(project(),s.draft,s.draft.stage).join(',');
  }
  function statusHTML(s) {
    const job=sameScope(s)?s.job:null;
    const status=(!s.busy && s.coverage && e(s.coverage)) || {running:'正在制作',paused:'已暂停',failed:'需要重试',done:'本步已完成',
      'awaiting-review':'待核对本步成果','needs-review':'等待处理检查问题'}[job?.status]||'准备就绪';
    const step=plan.byId[s.draft.stage],numbers=job?.numbers||[];
    const records=numbers.slice(0,(job?.completed||0)+1).map(n=>[n,job.records?.[`${n}:${step.id}`]])
      .filter(([n,r],i)=>r && (i<job.completed || n===job.episode));
    const done=job?.completed||0;
    const open={relationships:'library-relationships',assets:'library-assets',assetImages:'open-asset-batch',check:'open-reports'}[step.id]||'open-'+step.id;
    const canOpen=job && (job.output || !step.series && done>0 || job.status==='needs-review');
    const review=!!reviewDocument && !s.busy && ['outline','script','shotlist','storyboard'].includes(step.id);
    const reviewButton=(n,caption)=>`<button class="button secondary small" data-action="flow-review-${n}">${caption}</button>`;
    return `<div class="flow-status ${job?.status==='failed'?'error':''}" role="status">
      <div class="flow-count"><strong>${status}</strong>${job?.total?`<b>${done} / ${job.total} ${step.id==='assetImages'?'批':'集'}</b>`:''}</div>
      ${job?.total?`<progress value="${done}" max="${job.total}" aria-label="本步进度"></progress>`:''}
      <p>${e(s.error||job?.message||step.hint)}</p><p id="flow-stream"></p>
      ${review&&done>0?reviewButton(numbers[0],`核对第 ${e(window.episodeSlots.label(project(),numbers[0]))} 集`):''}
      ${canOpen?`<button class="button secondary small" data-action="flow-${open}">${review?'打开文件夹':step.id==='assetImages'?'查看生图批次':'查看'+step.label}</button>`:''}
    </div>${records.length?`<details><summary>逐集记录</summary><div class="flow-records">${records.map(([n,r])=>`<div><span>第 ${e(window.episodeSlots.label(project(),n))} 集</span><b>${e({done:'完成',adopted:'沿用已有稿',running:'进行中',paused:'暂停',failed:'失败','needs-review':'待检查'}[r.status]||r.status)}</b>${review&&['done','adopted'].includes(r.status)?reviewButton(n,'核对'):''}</div>`).join('')}</div></details>`:''}
    ${job?`<details ${job.status==='failed'?'open':''}><summary>执行记录</summary><pre class="flow-log">${(job.logs||[]).map(x=>`${new Date(x.at).toLocaleTimeString()}  ${e(x.message)}`).join('\n')||'尚无记录'}</pre></details>`:''}`;
  }
  function renderPromptSummary() {
    if (typeof window.aiEffectiveRequirement !== 'function') return '';
    const rows = [
      ['大纲', 'outline'],
      ['剧本', 'script'],
      ['分镜', 'storyboard'],
      ['提示词', 'shared']
    ].map(([label, cat]) => {
      const active = window.aiEffectiveRequirement(cat);
      const rules=(project().ruleDocuments||[]).filter(r=>r.category===cat && r.enabled!==false && cat!=='outline');
      const name = rules.length>1 ? rules.map(r=>r.label||r.name).join(' + ') : active.doc ? `${active.doc.label || active.doc.name}${active.doc.customized ? '（已自定义）' : ''}` : '未设置';
      return `<div class="flow-prompt-item"><span>${label}</span><strong title="${e(name)}">${e(name)}</strong></div>`;
    }).join('');
    return `<div class="flow-prompt-summary"><div class="flow-prompt-head"><strong>各步当前提示词</strong><button class="button quiet small" data-view="rules">切换 / 自定义</button></div>${rows}</div>`;
  }
  function renderAutomation() {
    const s=current(),d=s.draft,step=plan.byId[d.stage];
    const source=['outline','script'].includes(step.id);
    const documentStage=source||['shotlist','storyboard'].includes(step.id);
    const group=(series,title,caption)=>`<div class="flow-stage-group">
      <div class="flow-section-head"><h2>${title}</h2><span class="hint">${caption}</span></div>
      ${plan.stages.filter(item=>!!item.series===series).map(item=>`<label class="flow-stage-choice">
        <input type="radio" name="flow-stage" data-flow-stage="${item.id}" ${step.id===item.id?'checked':''}>
        <span><strong>${item.label}</strong><small>${item.hint}</small></span></label>`).join('')}</div>`;
    const action=({check:'开始逐集检查',relationships:'汇总人物关系网',assets:'汇总全剧资产',assetImages:'开始全剧生图',
      delivery:'生成交付 HTML'})[step.id]||'逐集生成'+step.label;
    const disabled=s.busy||!canEdit()?'disabled':'';
    return `<section class="page flow-page flow-production">
      <div class="page-heading"><div><h1>自动制作</h1>
      <p class="lead">一次只做一个步骤，完成后停下，核对成果再选下一步。</p></div>
      <div class="form-actions"><button class="button secondary" data-action="flow-open-asset-batch">批量生图工作台</button>
      <button class="button quiet" data-action="flow-open-outputs">打开项目成果</button></div></div>
      <div class="flow-layout"><div><fieldset class="flow-fieldset" ${s.busy?'disabled':''}>
      <article class="card flow-section flow-stage-groups" role="radiogroup" aria-label="选择本轮唯一制作步骤">
        ${group(false,'逐集制作','按所选范围依次完成')}
        ${group(true,'全剧统筹','覆盖项目全部分集')}
      </article>
      ${!step.series?`<article class="card flow-section">
        <div class="flow-section-head"><h2>制作范围</h2><span class="hint">上下集分开制作</span></div>
        <div class="flow-grid"><label>开始集<input type="number" min="1" max="9999" data-flow-setting="draft.start" value="${e(d.start)}"></label>
        <label>结束集<input type="number" min="1" max="9999" data-flow-setting="draft.end" value="${e(d.end)}"></label></div>
        ${source?`<details class="flow-source-details" ${d.sourcePath?'open':''}>
        <summary>${d.sourcePath?'整本小说拆集':'沿用各集原文 · 选择整本小说拆集'}</summary>
        <div class="flow-source"><input aria-label="整本小说文件" data-flow-setting="draft.sourcePath" value="${e(d.sourcePath)}" placeholder="留空时使用项目各集原文">
        <button class="button secondary" data-action="flow-source">选择原文</button></div>
        <div class="flow-grid"><label>首章对应第几集<input type="number" min="1" data-flow-setting="draft.firstEpisode" value="${e(d.firstEpisode||1)}"></label>
        <label>每集章节数<input type="number" min="1" max="100" data-flow-setting="draft.chaptersPerEpisode" value="${e(d.chaptersPerEpisode)}"></label></div>
        <div class="form-actions flow-inline-actions"><button class="button secondary small" data-action="flow-preview">预览拆集与范围</button>
        <button class="button quiet small" data-action="flow-use-all">使用全部章节</button></div><div id="flow-preview">${previewHTML(s)}</div></details>`:''}
      </article>`:''}
      ${step.id==='check'?`<article class="card flow-section"><div class="flow-section-head"><h2>检查设置</h2><span class="hint">只出报告，保留原稿</span></div>
        ${settingsHTML(s.quality,'quality')}<div class="flow-check-grid"><label><input type="checkbox" data-flow-setting="draft.stopOnProblems" ${d.stopOnProblems?'checked':''}>发现问题时暂停，处理后继续</label></div></article>`:''}
      ${step.id==='assetImages'?`<article class="card flow-section"><h2>全剧生图设置</h2>
        <div class="flow-image-config"><div class="flow-grid"><label>生图通道<select data-flow-setting="draft.imageProvider"><option value="magpie" ${(d.imageProvider||'magpie')==='magpie'?'selected':''}>Magpie 本机网关（推荐）</option><option value="openai-image-api" ${d.imageProvider==='openai-image-api'?'selected':''}>OpenAI 兼容图像 API</option></select></label><label>图像模型<input type="text" data-flow-setting="draft.imageModel" value="${e(d.imageModel||'codex/gpt-image-2')}" placeholder="codex/gpt-image-2"></label><label>并发数<input type="number" min="1" max="8" data-flow-setting="draft.imageConcurrency" value="${d.imageConcurrency||2}"></label></div></div>
        <p class="hint">仅使用已汇总的资产库。相同队列续跑原批次，母板目检通过后再制作关联造型。</p></article>`:''}
      ${documentStage||['assets','relationships'].includes(step.id)?`<article class="card flow-section">
        <label class="flow-block">本轮制作要求<textarea rows="3" data-flow-setting="draft.instruction" placeholder="补充本轮的节奏、风格或限制">${e(d.instruction)}</textarea></label>
        ${step.id==='assets'?`<label class="flow-block">资产图片风格<textarea rows="2" data-flow-setting="draft.assetStyle">${e(d.assetStyle||'影视真人写实，统一年代、摄影、色彩与光线；场景为空景；道具白底。')}</textarea></label>`:''}
        ${documentStage?`<div class="flow-check-grid"><label><input type="checkbox" data-flow-setting="draft.skipExisting" ${d.skipExisting?'checked':''}>沿用已有稿件，补齐缺集</label></div>`:''}
      </article>`:''}
      </fieldset></div>
      <aside class="flow-side card">
        <div class="flow-side-head"><h2>本轮 · ${step.label}</h2>${step.id!=='delivery'?'<button class="button quiet small" data-view="generate">配置通道</button>':''}</div>
        <p id="flow-scope">${e(scopeText(d))}</p>
        <div id="flow-status">${statusHTML(s)}</div>
        <div class="flow-buttons flow-primary-actions">
          ${s.busy?`<button class="button danger" data-action="flow-stop">暂停制作</button>`:`<button class="button" data-action="flow-run" ${disabled}>${sameScope(s)&&['paused','failed','needs-review'].includes(s.job?.status)?'继续本步 · '+step.label:action}</button>
          ${step.id!=='delivery'&&step.id!=='assetImages'?`<button class="button secondary" data-action="flow-regenerate" ${disabled}>重新制作本步</button>`:''}`}
          <button class="button quiet small" data-action="flow-refresh" ${s.busy?'disabled':''}>刷新成果到编辑页</button>
        </div>
        ${!['assetImages','delivery'].includes(step.id)?`<p class="flow-model-meta"><span>当前模型</span><strong title="${e(project().aiRunner?.model)}">${e(project().aiRunner?.model||'未配置 API / Magpie')}</strong></p>`:''}
        ${documentStage?renderPromptSummary():''}
        <div class="flow-side-links-group"><div class="flow-side-links-label">全剧成果与检查</div><div class="flow-buttons flow-side-links">
          <button class="button quiet small" data-action="flow-library-relationships">人物关系网</button>
          <button class="button quiet small" data-action="flow-library-assets">资产与提示词</button>
          <button class="button quiet small" data-action="flow-open-delivery">制作交付</button>
          <button class="button quiet small" data-action="flow-open-reports">检查报告</button>
          <button class="button secondary small" data-view="quality-center">检查与优化</button>
        </div></div>
      </aside></div></section>`;
  }
  function previewHTML(s) {return s.preview?`<p class="hint">识别 ${s.preview.chapterCount} 章，所选范围 ${s.preview.episodes.length} 集${s.preview.preface?'；序言单独保存，不混入第一集':''}。</p><div class="flow-records">${s.preview.episodes.map(x=>`<div><span>第 ${e(x.label||x.number)} 集 · ${e(x.title)}</span><b>${x.characters} 字</b></div>`).join('')}</div>`:'';}
  function reportHTML(s) {
    const r=s.report;if(!r)return '<p class="hint">选择检查范围后开始。没有依据的问题会标为待核对。</p>';
    return `<h3>第 ${e(r.episode)} 集检查结果${r.incomplete?' · 有待补充的检查':''}</h3><p class="hint">${r.coverage.map(e).join('<br>')}</p>${r.issues.map(x=>`<article class="flow-issue ${x.level}"><strong>${e(x.level==='error'?'问题':'提示')} · ${e(x.title)}</strong><p>${e(x.location||'')} ${e(x.origin||'')}</p>${x.quote?`<blockquote>${e(x.quote)}</blockquote>`:''}<p>${e(x.explanation||x.detail||'')}</p><p>建议：${e(x.suggestion||'按定位信息核对正文。')}</p></article>`).join('')||'<p>本次范围内未发现问题。</p>'}<button class="button secondary" data-action="quality-propose" ${s.qualityBusy||!r.path?'disabled':''}>生成优化候选</button><p class="hint">候选经你确认才替换原稿；应用前再次核对原稿是否变化。</p>`;
  }
  function candidateHTML(s) {const c=s.candidate;if(!c)return '';return `<h3>优化候选 · 等待确认</h3><ul>${c.changes.map(x=>`<li>${e(x)}</li>`).join('')}</ul><div class="flow-compare"><div><h4>原稿</h4><pre>${e(c.report.content)}</pre></div><div><h4>候选</h4><pre>${e(c.content)}</pre></div></div><div class="flow-buttons"><button class="button" data-action="quality-apply" ${s.qualityBusy?'disabled':''}>确认应用并重新检查</button><button class="button quiet" data-action="quality-discard">保留原稿，丢弃候选</button></div>`;}
  function renderQuality() {
    const s=current();return `<section class="page flow-page"><div class="page-heading"><div><div class="eyebrow">QUALITY & EDITING</div><h1>检查与优化</h1><p class="lead">选择检查项和尺度，查看证据，再决定如何修改。</p></div><button class="button secondary" data-view="editor">返回编辑</button></div><article class="card"><fieldset class="flow-fieldset" ${s.qualityBusy?'disabled':''}><div class="flow-grid"><label>检查文件<select data-flow-kind>${[['script','本集剧本'],['shotlist','本集分镜'],['storyboard','本集视频提示词']].map(([id,label])=>`<option value="${id}" ${s.kind===id?'selected':''}>${label}</option>`).join('')}</select></label><span>第 ${e(project().currentEpisode)} 集</span></div>${settingsHTML(s.quality,'quality')}${scopeHTML(s.quality)}<label class="flow-block">检查重点 / 优化要求<textarea rows="3" data-flow-setting="quality.instruction" placeholder="例如：只调整场景衔接，保持剧情与台词">${e(s.quality.instruction)}</textarea></label><p class="hint">开始前保存当前编辑内容。本地检查无需调用 API；勾选 API 后可检查内容、逻辑、场景与连续性。未提供的材料会在报告中标明。</p><button class="button" data-action="quality-run" ${!canEdit()?'disabled':''}>检查当前文件</button></fieldset><button class="button danger" data-action="quality-stop" ${s.qualityBusy?'':'disabled'}>停止检查 / 优化</button><span id="quality-message">${e(s.qualityBusy?'正在处理，可随时停止。':s.error)}</span></article><article class="card" id="quality-report">${reportHTML(s)}</article><article class="card" id="quality-candidate" ${s.candidate?'':'hidden'}>${candidateHTML(s)}</article>${s.applied?`<article class="card"><p>优化已应用，原稿已备份。</p><button class="button secondary" data-action="quality-undo">恢复应用前原稿</button><button class="button quiet" data-action="flow-open-reports">打开报告与候选记录</button></article>`:''}</section>`;
  }
  function patchStatus(s=current()) {const el=document.getElementById('flow-status');if(el)el.innerHTML=statusHTML(s);}
  function libraryHTML(s) {
    const files=s.visuals||[],selected=files.find(f=>f.path===s.visualPath)||files[0];
    return `<div class="card-title"><h2>制作资料 · 在程序中查看</h2><button class="button quiet small" data-action="flow-library-refresh">刷新列表</button></div><p class="hint">人物关系网和资产提示词 HTML 均保存在“06 资产”。也支持这个文件夹内已有的 HTML 资料。</p>${files.length?`<div class="flow-grid"><label>选择资料<select data-flow-visual>${files.map(f=>`<option value="${e(f.path)}" ${f.path===selected.path?'selected':''}>${e(f.name)}</option>`).join('')}</select></label><button class="button secondary" data-action="flow-library-fullscreen">放大查看</button></div><iframe class="flow-visual-frame" title="${e(selected.name)}" src="${e(selected.url)}?directorTheme=${e(document.documentElement.dataset.theme)}" sandbox="allow-scripts allow-downloads" allow="clipboard-write"></iframe>`:'<p class="hint">尚未生成 HTML 资料，完成自动制作中的人物关系或资产步骤后即可查看。</p>'}`;
  }
  function renderLibrary() {const s=current();return `<article class="card flow-library" id="flow-library">${libraryHTML(s)}</article>`;}
  async function loadVisuals(force=false) {
    const p=project(),s=current();if(s.visuals&&!force)return;
    s.visuals=await api.automationVisuals(p);
    if(project()?.projectPath===p.projectPath){const element=document.getElementById('flow-library');if(element)element.innerHTML=libraryHTML(s);}
  }
  let timer, request=0;
  function checkSources(s) {
    clearTimeout(timer);
    const token=++request,p=project(),panel=document.getElementById('flow-status');
    if (!panel || !s) return;
    const update=message=>{
      s.coverage=message;
      patchStatus(s);
      for(const button of document.querySelectorAll('[data-action="flow-run"],[data-action="flow-regenerate"]'))
        button.disabled=!!message||s.busy||!canEdit();
    };
    if (s.busy || !['outline','script'].includes(s.draft.stage)) return update('');
    update('正在核对所选集数的原文…');
    timer=setTimeout(async()=>{
      let message;
      try {({message}=await api.automationPreview(p,{...s.draft,coverageOnly:true}));}
      catch(error){message=error.message||'原文核对失败';}
      if(token===request && panel.isConnected && current()===s) update(message);
    },180);
  }
  async function load() {const p=project(),s=current();checkSources(s);if(!p||s.loaded||s.loading)return;s.loading=true;try{const job=await api.automationLoad(p);if(!s.busy)s.job=job;s.loaded=true;if(project()?.projectPath===p.projectPath)patchStatus(s);}catch(err){s.error=err.message;if(project()?.projectPath===p.projectPath)patchStatus(s);}finally{s.loading=false;}}
  function changed(event) {
    const t=event.target,s=current();if(!s)return;
    if(t.dataset.flowSetting) {const [area,key,id]=t.dataset.flowSetting.split('.');if(id){const set=new Set(s[area][key]);t.checked?set.add(id):set.delete(id);s[area][key]=[...set];}else s[area][key]=t.type==='checkbox'?t.checked:t.type==='number'?Number(t.value):t.value;
      project().automationOptions={...s.draft};project().qualityOptions={...s.quality};}
    if(t.dataset.flowSetting && ['draft.start','draft.end','draft.firstEpisode','draft.chaptersPerEpisode','draft.sourcePath'].includes(t.dataset.flowSetting)){
      s.preview=null;
      const preview=document.getElementById('flow-preview');if(preview)preview.innerHTML='';
      const scope=document.getElementById('flow-scope');if(scope)scope.textContent=scopeText(s.draft);
      checkSources(s);
    }
    if(t.dataset.flowStage && t.checked && t.dataset.flowStage!==s.draft.stage){
      const instructions={...s.draft.instructions,[s.draft.stage]:s.draft.instruction||''};
      s.draft.instructions=instructions;
      s.draft.instruction=instructions[t.dataset.flowStage]||'';
      s.draft.stage=t.dataset.flowStage;s.draft.stages=[s.draft.stage];s.error='';
      project().automationOptions={...s.draft};render();
      document.querySelector(`[data-flow-stage="${s.draft.stage}"]`)?.focus({preventScroll:true});
    }
    if(t.matches('[data-flow-kind]')&&event.type==='change'){s.kind=t.value;s.report=null;s.candidate=null;render();}
    if(t.matches('[data-flow-visual]')&&event.type==='change'){s.visualPath=t.value;const element=document.getElementById('flow-library');if(element)element.innerHTML=libraryHTML(s);}
    if(t.dataset.flowSetting || t.dataset.flowStage)onSettings?.();
  }
  document.addEventListener('input',changed);
  document.addEventListener('change',event=>{if(event.target.type==='checkbox'||event.target.tagName==='SELECT')changed(event);});
  async function doCheck(s,p) {
    const previous= p.episodes?.find(ep=>Number(ep.number)===Math.floor(Number(p.currentEpisode))-1)?.script?.content || '';
    s.report=await api.qualityCheck(p,{kind:s.kind,settings:s.quality,previous});s.candidate=null;
  }
  async function action(name) {
    if(!name?.startsWith('flow-')&&!name?.startsWith('quality-'))return false;
    const s=current(),p=project();if(!p)return true;
    try {
      if(name==='flow-source'){const file=await api.automationChooseSource();if(file){s.draft.sourcePath=file;s.preview=null;project().automationOptions={...s.draft};onSettings?.();render();}}
      else if(name==='flow-preview'){s.preview=await api.automationPreview(p,s.draft);const el=document.getElementById('flow-preview');if(el)el.innerHTML=previewHTML(s);}
      else if(name==='flow-use-all'){if(!s.draft.sourcePath)throw Error('请先选择完整小说原文。');const preview=await api.automationPreview(p,s.draft);s.draft.start=s.draft.firstEpisode||1;s.draft.end=s.draft.start+Math.ceil(preview.chapterCount/s.draft.chaptersPerEpisode)-1;s.preview=await api.automationPreview(p,s.draft);p.automationOptions={...s.draft};onSettings?.();render();}
      else if(name.startsWith('flow-review-')){await reviewDocument?.(s.draft.stage,Number(name.slice('flow-review-'.length)));}
      else if(name==='flow-library-refresh'){await loadVisuals(true);}
      else if(name==='flow-library-fullscreen'){const frame=document.querySelector('.flow-visual-frame');await frame?.requestFullscreen();}
      else if(name==='flow-library-relationships'||name==='flow-library-assets'){
        openLibrary(name==='flow-library-relationships'?'relationships':'assets');
      }
      else if(name==='flow-open-asset-batch'){
        if(typeof openAssetBatch==='function')openAssetBatch();
        else openLibrary('assets');
      }
      else if(name==='flow-run'||name==='flow-regenerate') {
        if(s.busy||s.qualityBusy||s.coverage)return true;
        const d=structuredClone(s.draft),step=plan.byId[d.stage];
        if(step.series && p.episodes?.length){
          const numbers=plan.numbers(p,d,d.stage);
          d.start=Math.floor(numbers[0]);d.end=Math.floor(numbers.at(-1));
        }
        if(!plan.numbers(p,d,d.stage).length)throw Error('请填写正确的制作范围。');
        if(name==='flow-regenerate' || !d.skipExisting && ['outline','script','shotlist','storyboard'].includes(d.stage)){
          if(!await window.directorConfirm(`重新制作「${step.label}」？${scopeText(d)}。已有文件会先备份。`))return true;
        }
        if(d.stage==='assetImages'&&!await window.directorConfirm('按全剧资产库启动生图批次？将调用所选图像服务，可能产生费用。'))return true;
        if(s.busy||s.qualityBusy||project()!==p)return true;
        s.busy=true;s.error='';p.automationOptions={...s.draft};
        try{
          await save();
          if(project()?.projectPath!==p.projectPath)return true;
          const snapshot=structuredClone(project());
          render();
          s.job=await api.automationRun(snapshot,{...d,quality:s.quality,mode:name==='flow-regenerate'?'regenerate':'resume'});
          s.visuals=null;
          if(project()?.projectPath===snapshot.projectPath && Object.keys(s.job.bindings||{}).length)await refresh(s.job.bindings);
        }
        finally{s.busy=false;if(project()?.projectPath===p.projectPath)render();}
      } else if(name==='flow-stop'){await api.automationCancel();toast('正在暂停，当前请求已取消；完成的步骤会保留。');}
      else if(name==='flow-refresh'){await save();await refresh(s.job?.bindings);render();}
      else if(name.startsWith('flow-open-'))await api.automationOpen(p,name.slice('flow-open-'.length));
      else if(name==='quality-stop'){await api.qualityCancel();toast('已请求停止。');}
      else if(name==='quality-run'||name==='quality-propose'||name==='quality-apply'||name==='quality-undo') {
        if(s.busy||s.qualityBusy)return true;await save();const snapshot=structuredClone(project());s.qualityBusy=true;s.error='';render();
        try {
          if(name==='quality-run')await doCheck(s,snapshot);
          else if(name==='quality-propose')s.candidate=await api.qualityPropose(snapshot,s.report,s.quality.instruction,s.quality);
          else if(name==='quality-apply'){const applied=await api.qualityApply(snapshot,s.candidate.id);s.applied=applied;s.candidate=null;if(project()?.projectPath===snapshot.projectPath)await refresh();await doCheck(s,structuredClone(project()?.projectPath===snapshot.projectPath?project():snapshot));}
          else {await api.qualityUndo(snapshot,s.applied.id);s.applied=null;s.report=null;if(project()?.projectPath===snapshot.projectPath)await refresh();}
        } finally {s.qualityBusy=false;if(project()?.projectPath===snapshot.projectPath)render();}
      } else if(name==='quality-discard'){s.candidate=null;render();}
    } catch(err){s.error=err.message;toast(err.message);if(project()?.projectPath===p.projectPath)render();}
    return true;
  }
  api.onAutomationEvent(payload=>{
    if(['automation-progress','quality-progress','automation-log','quality-log'].includes(payload.type)){
      if(payload.projectPath!==project()?.projectPath)return;
      if(payload.type==='automation-progress'){const el=document.querySelector('#flow-stream');if(el)el.textContent=`思考 ${payload.progress.reasoningChars} 字 · 正文 ${payload.progress.contentChars} 字`;}
      else if(payload.type==='quality-progress'){const el=document.querySelector('#quality-message');if(el)el.textContent=`正在处理，已收到 ${payload.chars} 字，可随时停止。`;}
      else {const s=current();if(s.job&&payload.type==='automation-log'){const el=document.querySelector('#flow-stream');if(el)el.textContent=payload.message;}else {const el=document.querySelector('#quality-message');if(el)el.textContent=payload.message;}}
      return;
    }
    if(payload.type!=='automation')return;
    const s=cache.get(payload.projectPath);if(!s)return;s.job=payload.job;if(project()?.projectPath===payload.projectPath)patchStatus(s);
  });
  return {summary:()=>{const s=current();return {busy:[...cache.values()].some(x=>x.busy),qualityBusy:[...cache.values()].some(x=>x.qualityBusy),error:s?.error,report:s?.report};},renderAutomation,renderQuality,renderLibrary,loadVisuals,action,load,isBusy:()=>[...cache.values()].some(s=>s.busy||s.qualityBusy)};
};
