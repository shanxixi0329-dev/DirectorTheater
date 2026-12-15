'use strict';
window.bindRemoteSettings = async function(host,projects,current,api,toast) {
  const control = api.remoteControl;
  const get = selector => host.querySelector(selector);
  host.innerHTML = `<section class="card"><div class="card-title"><h2>远程访问</h2><strong id="remote-state" role="status">读取中…</strong></div>
    <p class="hint">服务跟随本机导演台退出。仅共享你选中的项目正文、审片记录、截图和对应视频目录。</p>
    <fieldset id="remote-config" style="border:0;padding:0;min-width:0" disabled>
      <div class="form-grid">
        <label class="field">本机端口<input type="number" min="1024" max="65535" id="remote-port" value="17890"></label>
        <label class="field">HTTPS 映射地址（可选）<input id="remote-address" placeholder="https://studio.example.com"></label>
      </div>
      <p class="hint">默认仅监听 127.0.0.1。跨机使用加密端口转发，或填写已配置的同机 HTTPS 反向代理地址，代理需保留 Host。修改设置前请先停止服务。</p>
      <h3>共享项目</h3><div id="remote-projects" style="max-height:210px;overflow:auto"></div>
      <div class="form-actions"><label><input id="remote-edit" type="checkbox"> 允许保存意见、截图和修改审核状态</label>
      <label><input id="remote-ai" type="checkbox"> 允许使用主机 AI（可能产生费用）</label></div>
    </fieldset>
    <div id="remote-live" hidden>
      <p id="remote-scope"></p>
      <label class="field">访问地址<input id="remote-url" readonly></label>
      <div class="form-actions"><button class="button secondary" id="remote-copy">复制地址</button>
      <button class="button secondary" id="remote-pair">生成新配对码</button></div>
      <p class="hint">配对码 5 分钟内单次有效，每台设备需单独生成。空闲 30 分钟或使用满 8 小时后需重新配对。</p>
      <strong id="remote-code" style="letter-spacing:.12em;user-select:text"></strong>
    </div>
    <div class="form-actions"><button class="button" id="remote-toggle" disabled>启动服务</button></div>
    <p class="hint">停止服务会断开所有连接。操作日志保存在本机数据目录的 remote-access.jsonl。</p>
    <p id="remote-error" role="alert"></p></section>`;
  const selected = new Map();
  const config = get('#remote-config'), toggle = get('#remote-toggle');
  let running = false, busy = false, generation = 0, codeExpires = 0;
  function updateButton() {
    toggle.disabled = busy || (!running && (!selected.size || [...selected.values()].some(v=>v.folder===null)));
  }
  for (const project of projects.filter(p=>p.projectPath)) {
    const row = document.createElement('div'), label = document.createElement('label');
    const box = document.createElement('input'), detail = document.createElement('p');
    box.type='checkbox'; box.checked=project.projectPath===current?.projectPath;
    label.append(box,' '+project.title);
    label.title=project.projectPath;
    detail.className='hint'; detail.style.overflowWrap='anywhere';
    row.append(label,detail); get('#remote-projects').append(row);
    async function choose() {
      const path = project.projectPath;
      selected.delete(path); detail.textContent='';
      if (!box.checked) return updateButton();
      const selection = {path,folder:null};
      selected.set(path,selection); updateButton();
      detail.textContent='正在读取共享目录…';
      try {
        const folder = await control('folder',path);
        if (selected.get(path)!==selection) return;
        selection.folder=folder;
        detail.textContent=path+' · '+(folder || '尚未在主机选择审片视频');
      } catch {
        if (selected.get(path)!==selection) return;
        selected.delete(path); box.checked=false;
        detail.textContent='项目暂时不可读，请检查连接。';
      }
      updateButton();
    }
    box.onchange=choose;
    if (box.checked) void choose();
  }
  function paint(s) {
    running=s.running;
    config.disabled=running || busy;
    get('#remote-live').hidden=!running;
    get('#remote-state').textContent=running ? '运行中 · '+s.sessions+' 个会话 · '+s.connected+' 个页面在线' : '已停止';
    toggle.textContent=running?'停止服务并断开连接':'启动服务';
    toggle.classList.toggle('danger',running);
    if (running) {
      get('#remote-port').value=s.port;
      get('#remote-scope').textContent=s.projects.join('、')+' · '+(s.edit?'允许审片编辑':'只读')+(s.ai?' · 已开放 AI':'');
      get('#remote-url').value=s.address;
    }
    if (s.code) { get('#remote-code').textContent=s.code; codeExpires=s.codeExpires; }
    if (!running || !s.codeExpires || s.codeExpires!==codeExpires || Date.now()>=codeExpires) get('#remote-code').textContent='';
    if (s.logError) get('#remote-error').textContent='日志写入失败，请检查磁盘。';
    updateButton();
  }
  async function run(command,payload) {
    if (busy) return;
    const request=++generation;
    if (command!=='status') { busy=true; toggle.disabled=true; get('#remote-error').textContent=''; }
    try {
      const result=await control(command,payload);
      if (request===generation && host.isConnected) paint(result);
    } catch(e) { get('#remote-error').textContent=e.message; }
    finally {
      if (request===generation) { busy=false; config.disabled=running; updateButton(); }
    }
  }
  toggle.onclick=()=>running?run('stop'):run('start',{port:Number(get('#remote-port').value),
    address:get('#remote-address').value.trim(),projects:[...selected.values()],
    edit:get('#remote-edit').checked,ai:get('#remote-ai').checked});
  get('#remote-copy').onclick=()=>api.productionCopy(get('#remote-url').value).then(()=>toast('已复制访问地址。')).catch(e=>toast(e.message));
  get('#remote-pair').onclick=()=>run('pair');
  await run('status');
  const timer=setInterval(()=>host.isConnected?run('status'):clearInterval(timer),2500);
};
