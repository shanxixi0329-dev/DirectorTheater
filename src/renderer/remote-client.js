'use strict';
(() => {
  const $ = selector => document.querySelector(selector);
  let project, grants, events, view='review', pageVersion=0, messageTimer, offline=false;
  const messages = new Map();
  function toast(text) {
    const box=$('#message');
    box.textContent=text; box.hidden=false;
    clearTimeout(messageTimer); messageTimer=setTimeout(()=>{box.hidden=true;},5000);
  }
  function lock() {
    events?.close();
    review.beforeRender(); review.releasePlayer();
    $('#desk').hidden=true; $('#gate').hidden=false;
    $('#page').replaceChildren(); document.querySelector('.review-image-overlay')?.remove();
    $('#projects').replaceChildren(); $('#code').focus();
  }
  async function request(route,data) {
    const response = await fetch('/'+route,data===undefined?{}:{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    if (response.status===401 && route!=='login') lock();
    const result=await response.json();
    if (response.status===409 && route==='act') void review.refreshRemote().catch(()=>{});
    if (!response.ok) throw Error(result.error||'主机请求失败。');
    return result;
  }
  const api = {
    reviewLoad:p=>request('load',{id:p.projectPath}),
    reviewAct:(p,input)=>request('act',{id:p.projectPath,input}),
    reviewFrames:(p,videoId,seconds)=>request('frames',{id:p.projectPath,videoId,seconds}),
    reviewShots:p=>request('shots',{id:p.projectPath,episode:p.currentEpisode})
  };
  const review=window.createReviewUI({
    project:()=>project,view:()=>view,api,render,toast,canEdit:()=>grants.edit,
    label:key=>window.episodeSlots.label(project,key),
    onEpisodeChange:key=>{project.currentEpisode=key;return true;}
  });
  function mediaFallback() {
    const video=$('#review-video');
    if (!video) return;
    const id=project.id, videoId=video.dataset.videoId;
    video.addEventListener('error',async()=>{
      if (!video.isConnected || video.dataset.originalUrl) return;
      try {
        const {ticket}=await request('ticket',{id,videoId});
        if (!video.isConnected) return;
        video.dataset.originalUrl=video.getAttribute('src');
        $('#review-play-error').hidden=true;
        video.src='/clip/'+ticket;
        const timer=setInterval(()=>{
          if (!video.isConnected || video.error) return clearInterval(timer);
          if (!video.paused || !document.hidden) void request('ticket',{id,videoId,ticket}).catch(()=>clearInterval(timer));
        },60000);
      } catch(e){toast(e.message);}
    },{once:true});
  }
  function render() {
    if (!project || $('#desk').hidden) return;
    const version=++pageVersion;
    review.beforeRender(); review.releasePlayer();
    for (const button of document.querySelectorAll('nav [data-view]'))
      button.setAttribute('aria-current',String(button.dataset.view===view));
    const page=$('#page');
    page.replaceChildren();
    if (view==='projects') return overview(page,version);
    if (view==='files') return void files(page,version).catch(e=>toast(e.message));
    if (view==='ai') return assistant(page);
    page.innerHTML=view==='review'?review.renderReview():review.renderNotes();
    const error=$('#review-play-error');
    if (error) error.textContent='视频不可访问或浏览器不支持此编码，请检查主机共享范围或在主机播放。';
    review.afterRender(); mediaFallback(); review.restoreNavigation();
  }
  function overview(page,version) {
    const list=document.createElement('section');
    list.className='project-overview';
    page.append(list);
    const rows=grants.projects.map(p=>{
      const block=document.createElement('article');
      block.className='card';
      block.innerHTML='<h2></h2><p class="hint">正在统计…</p><div class="form-actions"><button class="button">进入审片</button><button class="button secondary">查看意见</button><button class="button quiet">项目文件</button></div>';
      block.querySelector('h2').textContent=p.title;
      const buttons=block.querySelectorAll('button');
      buttons.forEach((button,i)=>button.onclick=()=>{
        $('#projects').value=p.id;
        view=['review','review-notes','files'][i];
        select();
      });
      list.append(block);
      return {p,detail:block.querySelector('p')};
    });
    async function summarize() {
      while(rows.length && version===pageVersion) {
        const {p,detail}=rows.shift();
        try {
          const db=await api.reviewLoad(p);
          const videos=db.videos.filter(v=>!v.missing);
          const approved=videos.filter(v=>v.status==='passed' && !v.openCount).length;
          const open=videos.reduce((n,v)=>n+v.openCount,0);
          detail.textContent=p.episodes.length+' 集 · '+approved+' / '+videos.length+' 视频通过 · '+open+' 条意见待解决';
        } catch(e) { detail.textContent=e.message; }
      }
    }
    void summarize();void summarize();
  }
  async function files(page,version) {
    const id=project.id;
    page.innerHTML='<div class="reader"><aside class="card">正在加载项目文件…</aside><article class="card"><h2>选择文件</h2><pre></pre></article></div>';
    const list=await request('files',{id});
    if (version!==pageVersion) return;
    const aside=$('.reader aside'), body=$('.reader pre'), title=$('.reader h2');
    aside.textContent=list.length?'':'暂无可读正文';
    let folder,selection;
    for (const f of list) {
      if (folder!==f.folder) {
        folder=f.folder;
        const h=document.createElement('h3');h.textContent=folder;aside.append(h);
      }
      const button=document.createElement('button');
      button.className='button quiet'; button.textContent=f.name;
      button.onclick=async()=>{
        selection=f.id;
        aside.querySelector('[aria-current=true]')?.removeAttribute('aria-current');
        button.setAttribute('aria-current','true');
        title.textContent=f.name; body.textContent='读取中…';
        try {
          const result=await request('document',{id,file:f.id});
          if (selection===f.id) body.textContent=result.content;
        } catch(e) { if (selection===f.id) body.textContent=e.message; }
      };
      aside.append(button);
    }
  }
  function assistant(page) {
    const id=project.id;
    if (!messages.has(id)) messages.set(id,{prompt:'',answer:'',busy:false});
    const m=messages.get(id);
    page.innerHTML='<article class="card ask"><h2>AI 助手</h2><p class="hint">使用所选项目在主机配置的模型。只发送下方输入的文字，不自动读取或写入项目文件。</p><textarea aria-label="问题" maxlength="16000"></textarea><div class="form-actions"><button class="button" id="send">发送</button><button class="button quiet" id="cancel">停止</button></div><pre></pre></article>';
    const field=$('.ask textarea');
    field.value=m.prompt; field.oninput=()=>{m.prompt=field.value;};
    function show() {
      if (view!=='ai' || project.id!==id || !$('.ask')) return;
      $('#send').disabled=m.busy; $('#cancel').disabled=!m.busy;
      $('.ask pre').textContent=m.busy?'正在生成…':m.answer;
    }
    $('#send').onclick=async()=>{
      m.busy=true; show();
      try {m.answer=(await request('ask',{id,prompt:m.prompt})).text;}
      catch(e){m.answer=e.message;}
      finally{m.busy=false;show();}
    };
    $('#cancel').onclick=()=>request('cancel',{id}).catch(e=>toast(e.message));
    show();
  }
  function sync() {
    events?.close();
    events=new EventSource('/events');
    events.onerror=()=>{
      $('#connected').textContent='正在重连…';offline=true;
      void request('session').then(s=>{if (!s.projects) lock();}).catch(()=>{});
    };
    events.onmessage=({data})=>{
      const event=JSON.parse(data);
      if (event.type==='connected') {
        $('#connected').textContent='已连接';
        if (offline && view.startsWith('review')) void review.refreshRemote().catch(e=>toast(e.message));
        offline=false;
      }
      if (view==='projects' && event.type==='review') return render();
      if (!project || event.id!==project.id) return;
      if (event.type==='review') void review.refreshRemote().catch(e=>toast(e.message));
      if (event.type==='project') $('#progress').textContent='主机项目有更新，可刷新文件列表';
      if (event.type==='ai') $('#progress').textContent='AI · '+event.value;
      if (event.type==='task') {
        const {phase,current,total}=event.value;
        $('#progress').textContent='主机任务 · '+({start:'开始',saved:'已保存','batch-end':'批次完成',complete:'已完成',
          applied:'已应用',error:'失败',cancelled:'已取消',progress:'执行中'}[phase]||'执行中')+(total?' '+current+'/'+total:'');
      }
    };
  }
  function select() {
    review.beforeRender();
    project=grants.projects.find(p=>p.id===$('#projects').value);
    $('#progress').textContent='';
    render();
    if (project.visited && view.startsWith('review')) void review.refreshRemote().catch(e=>toast(e.message));
    project.visited=true;
  }
  async function connect() {
    grants=await request('session');
    if (!grants.projects) return lock();
    for (const p of grants.projects) p.projectPath=p.id;
    $('#projects').replaceChildren(...grants.projects.map(p=>new Option(p.title,p.id)));
    $('#desk').classList.toggle('readonly',!grants.edit);
    $('#access').textContent=grants.edit?'可保存审片意见与审核状态':'只读访问';
    $('nav [data-view=ai]').hidden=!grants.ai;
    $('#desk').hidden=false; $('#gate').hidden=true;
    view='review';select();sync();
  }
  $('#login').onsubmit=async event=>{
    event.preventDefault();
    try {
      await request('login',{code:$('#code').value});
      $('#code').value=''; $('#message').hidden=true;
      await connect();
    } catch(e){toast(e.message);}
  };
  $('#projects').onchange=select;
  $('#refresh').onclick=()=>['files','projects'].includes(view)?render():review.refreshRemote().then(()=>toast('已刷新审片记录。')).catch(e=>toast(e.message));
  $('#logout').onclick=async()=>{
    if (review.hasDrafts() && !await window.directorConfirm('退出会丢失未保存的意见，继续退出？')) return;
    try { events?.close(); await request('logout',{}); lock(); location.reload();} catch(e){toast(e.message);}
  };
  document.addEventListener('click',async event=>{
    const b=event.target.closest('[data-action],[data-view]');
    if (!b || !project || b.disabled) return;
    if (b.dataset.view) {
      const refresh = !view.startsWith('review') && b.dataset.view.startsWith('review');
      view=b.dataset.view;render();
      if (refresh) void review.refreshRemote().catch(e=>toast(e.message));
      return;
    }
    if (!b.dataset.action?.startsWith('review-')) return;
    try {await review.action(b.dataset.action.slice(7),b);}
    catch(e){toast(e.message);}
  });
  window.addEventListener('beforeunload',event=>{
    if (review.hasDrafts() && !$('#desk').hidden) {event.preventDefault();event.returnValue='';}
  });
  void connect().catch(()=>lock());
})();