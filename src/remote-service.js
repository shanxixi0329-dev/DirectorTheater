'use strict';
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { createSharedProject, fail } = require('./remote-projects');

const token = () => randomBytes(32).toString('hex');
const minute = 60000;
const staticFiles = new Set(['remote.html','remote-client.js','remote.css','design-tokens.css','styles.css',
  'review.css','review-ui.js','review-capture.js','keyboard-shortcuts.js','confirm-dialog.js','episode-slots.js']);
const mime = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png',
  '.mp4':'video/mp4','.m4v':'video/mp4','.mov':'video/quicktime','.webm':'video/webm','.mkv':'video/x-matroska',
  '.avi':'video/x-msvideo','.ts':'video/mp2t','.m2ts':'video/mp2t','.mts':'video/mp2t'};
function json(res, data, status = 200) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
}
async function body(req, max = 65536) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415,'请求格式不正确。');
  const chunks = [];
  let n = 0;
  for await (const chunk of req) {
    if ((n += chunk.length) > max) fail(413,'请求过大。');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400,'请求无效。');
  return data;
}
async function streamFile(req, res, file) {
  const handle = await fs.open(file,'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) fail(404,'没有文件。');
    const size = stat.size;
    let start = 0, end = size - 1;
    const range = req.headers.range;
    res.setHeader('Accept-Ranges','bytes');
    res.setHeader('Content-Type', mime[path.extname(file).toLowerCase()] || 'application/octet-stream');
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match?.[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      } else if (match?.[2]) start = Math.max(0, size - Number(match[2]));
      else start = size;
      if (start > end || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
        res.writeHead(416,{'Content-Range':'bytes */'+size}); res.end(); return;
      }
      res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size);
    }
    res.writeHead(range ? 206 : 200,{'Content-Length':end-start+1});
    if (req.method === 'HEAD' || !size) return res.end();
    await pipeline(handle.createReadStream({start,end}),res);
  } finally { await handle.close(); }
}
function publicAddress(value) {
  if (!value) return '';
  let parsed;
  try { parsed = new URL(value); } catch { throw Error('请填写完整的 HTTPS 地址。'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash)
    throw Error('映射地址仅支持 HTTPS 域名和端口，不能包含路径或账号。');
  return parsed.origin;
}

function createRemoteService(options) {
  const now = options.now || Date.now;
  let live, changing = false;
  const audit = (action, session, project, status) => {
    const line = JSON.stringify({at:new Date(now()).toISOString(), action, session:session?.label, project:project?.id, status});
    return fs.appendFile(options.logFile, line+'\n','utf8').catch(() => { if (live) live.logError = true; });
  };
  const status = () => ({running:!!live,port:live?.port || 17890,address:live?.address || '',
    projects:live ? [...live.projects.values()].map(p=>p.info().title) : [],
    sessions:live?.sessions.size || 0, connected:live?.streams.size || 0, logError:!!live?.logError,
    codeExpires:live?.codeExpires || 0, edit:!!live?.edit, ai:!!live?.ai});
  function pair() {
    if (!live) throw Error('服务尚未开启。');
    live.code = randomBytes(9).toString('hex');
    live.codeExpires = now()+5*minute;
    live.failures = 0;
    void audit('pair');
    return {...status(),code:live.code};
  }
  function remove(s,session) {
    s.sessions.delete(session.key);
    for (const [res,owner] of s.streams) if (owner===session) { res.end(); s.streams.delete(res); }
    for (const res of session.media) res.destroy();
    for (const [key,ticket] of s.tickets) if (ticket.owner===session) s.tickets.delete(key);
    session.job?.abort();
  }
  function expired(session) {
    return now() >= session.until || now()-session.seen >= 30*minute;
  }
  function refresh(s) {
    for (const session of s.sessions.values()) if (expired(session)) remove(s,session);
    for (const [key,ticket] of s.tickets) if (now()>=ticket.until) s.tickets.delete(key);
    for (const res of s.streams.keys()) res.write(': alive\n\n');
  }
  function notify(projectPath, type, value) {
    if (!live) return;
    const p = [...live.projects.values()].find(item => item.project.projectPath === projectPath);
    if (!p) return;
    for (const [res,session] of live.streams) {
      if (!expired(session)) res.write('data: '+JSON.stringify({id:p.id,type,value})+'\n\n');
    }
  }
  async function dispatch(s,req,res) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const origin = s.origins.get(req.headers.host);
    const post = req.method === 'POST';
    if (!origin || (post && req.headers.origin !== origin) || (req.headers.origin && req.headers.origin !== origin)
      || req.headers['sec-fetch-site'] === 'cross-site' && post) fail(403,'来源未获授权。');
    if (!post && req.method !== 'GET' && req.method !== 'HEAD') fail(405,'方法无效。');
    const route = req.url.split('?')[0];
    if (route==='/favicon.ico') {res.writeHead(204);return res.end();}
    const file = route === '/' ? 'remote.html' : route.slice(1);
    if (!post && staticFiles.has(file)) {
      const target = path.join(__dirname,file === 'episode-slots.js' ? '' : 'renderer',file);
      const data = await fs.readFile(target);
      res.writeHead(200,{'Content-Type':mime[path.extname(file)]});
      return res.end(data);
    }
    const secure = origin.startsWith('https:');
    const cookieName = (secure?'__Host-':'') + 'dtRemote'+s.port;
    const cookie = (key,age) => cookieName+'='+key+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+age+(secure?'; Secure':'');
    if (post && route === '/login') {
      const data = await body(req,1024);
      if (live !== s || s.failures>=8) fail(429,'请在主机重新生成配对码。');
      const got = Buffer.from(String(data.code||'').trim().toLowerCase());
      const expected = Buffer.from(s.code || '');
      if (!s.code || now()>=s.codeExpires || got.length !== expected.length || !timingSafeEqual(got,expected)) {
        s.failures++; void audit('login-denied'); fail(401,'配对码不正确或已过期。');
      }
      s.code = ''; s.codeExpires = 0;
      const session = {key:token(),label:token().slice(0,10),origin,seen:now(),until:now()+8*60*minute,media:new Set()};
      s.sessions.set(session.key,session);
      res.setHeader('Set-Cookie',cookie(session.key,28800));
      void audit('login',session);
      return json(res,{ok:true});
    }
    // Some native media stacks fetch ranges outside the browser cookie jar.
    // These grants are single-file, short-lived and revoked with their session.
    if (!post && /^\/clip\/[a-f0-9]{64}$/.test(route)) {
      const ticket=s.tickets.get(route.slice(6));
      if (!ticket || now()>=ticket.until || ticket.owner.origin!==origin || expired(ticket.owner)) fail(401,'视频授权已过期。');
      const target=await ticket.project.media('video',ticket.videoId);
      if (live!==s || !s.sessions.has(ticket.owner.key)) fail(401,'会话已结束。');
      ticket.owner.media.add(res);
      res.on('close',()=>ticket.owner.media.delete(res));
      void audit('video',ticket.owner,ticket.project);
      return streamFile(req,res,target);
    }
    const key = (req.headers.cookie || '').split(/;\s*/).find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1);
    const session = s.sessions.get(key);
    if (!session || expired(session) || session.origin!==origin || live!==s) {
      if (session && expired(session)) remove(s,session);
      if (!post && route==='/session' && !key) return json(res,{paired:false});
      fail(401,'请重新配对。');
    }
    const active = () => {
      if (s!==live || !s.sessions.has(key) || expired(session)) fail(401,'会话已结束。');
    };
    if (!['/events','/ticket','/session'].includes(route)) session.seen=now();
    if (!post && route==='/events') {
      if (s.streams.size>=32 ) fail(429,'连接数已满。');
      res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no'});
      res.write('retry: 2500\n\ndata: {"type":"connected"}\n\n');
      s.streams.set(res,session);
      res.on('close',()=>s.streams.delete(res));
      return;
    }
    const reply = data => {
      // Filter even accidental echoes in free text, stored notes and provider results.
      const clean = JSON.stringify(data, (_key,value)=>{
        if (typeof value === 'string') for (const secret of s.secrets) value=value.replaceAll(secret,'[已隐藏]');
        return value;
      });
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
      res.end(clean);
    };
    if (!post && route==='/session') return reply({projects:[...s.projects.values()].map(p=>p.info()),edit:s.edit,ai:s.ai});
    const match = /^\/media\/([a-f\d-]+)\/(video|image)\/([\w-]+)$/.exec(route);
    if (!post && match) {
      const p = s.projects.get(match[1]);
      if (!p) fail(403,'项目未共享。');
      const target = await p.media(match[2],match[3]);
      active();
      session.media.add(res);
      res.on('close',()=>session.media.delete(res));
      void audit(match[2],session,p);
      return streamFile(req,res,target);
    }
    if (!post || !['/logout','/load','/act','/files','/document','/shots','/frames','/ticket','/ask','/cancel'].includes(route)) fail(404,'没有此操作。');
    const data = await body(req,route==='/act'?25*1024*1024:65536);
    active();
    if (route==='/logout') {
      remove(s,session); res.setHeader('Set-Cookie',cookie('',0));
      void audit('logout',session); return json(res,{ok:true});
    }
    const p = s.projects.get(data.id);
    if (!p) fail(403,'项目未共享。');
    const action = route==='/act' && ['note','status','assign','delete','resolve'].includes(data.input?.action) ? data.input.action : route.slice(1);
    let result;
    try {
      switch(route) {
        case '/ticket': {
          const {videoId}=data;
          await p.media('video',videoId);
          active();
          if (data.ticket) {
            const grant=s.tickets.get(data.ticket);
            if (!grant || grant.owner!==session || grant.project!==p || grant.videoId!==videoId || now()>=grant.until)
              fail(403,'请重新打开视频。');
            grant.until=now()+2*minute;
            result={ok:true};
          } else {
            for (const [k,grant] of s.tickets) if (grant.owner===session && grant.until<=now()) s.tickets.delete(k);
            if (s.tickets.size>=512) fail(429,'请稍后再试。');
            const ticket=token();
            s.tickets.set(ticket,{project:p,videoId,owner:session,until:now()+2*minute});
            result={ticket};
          }
          break;
        }
        case '/files': result=await p.list(); break;
        case '/document': result=await p.document(data.file); break;
        case '/load': result=await p.load(); break;
        case '/shots': result=await p.shots(data.episode); break;
        case '/frames': result=await p.frames(data.videoId,data.seconds); break;
        case '/act':
          if (!s.edit) fail(403,'当前会话只有查看权限。');
          result=await p.act(data.input); break;
        case '/cancel': session.job?.abort(); result={ok:true}; break;
        case '/ask': {
          if (!s.ai) fail(403,'主机未开放 AI。');
          const prompt=typeof data.prompt==='string'?data.prompt.trim():'';
          if (!prompt || prompt.length>16000) fail(400,'请输入 1 至 16000 字。');
          if (session.job || s.jobs>=2 || now()-(session.lastAsk||0)<3000) fail(429,'请稍后再试。');
          const controller = session.job = new AbortController();
          session.lastAsk = now(); s.jobs++;
          const abort = () => controller.abort();
          res.once('close',abort);
          try {
            await options.assertEdit(); active();
            notify(p.project.projectPath,'ai','正在生成');
            result = {text:await options.ask(p.project,prompt,controller.signal)};
          } finally {
            res.off('close',abort); s.jobs--; session.job = null;
            if (s===live) notify(p.project.projectPath,'ai','生成已结束');
          }
          break;
        }
      }
      active();
      void audit(action,session,p,200);
      reply(result);
    } catch (err) {
      void audit(action,session,p,err.remoteStatus||500); throw err;
    }
  }
  async function start(config) {
    if (changing || live) throw Error('服务已开启或正在切换。');
    changing=true;
    try {
      const port = Number(config.port ?? 17890);
      if (!Number.isInteger(port) || port<1024 || port>65535) throw Error('端口范围为 1024 至 65535。');
      const external = publicAddress(config.address);
      const address = external || 'http://127.0.0.1:'+port;
      const origins = new Map([[new URL(address).host,address]]);
      const projects = new Map(), secrets = new Set();
      if (!Array.isArray(config.projects) || !config.projects.length) throw Error('请至少选择一个项目。');
      for (const selection of config.projects) {
        const project = structuredClone(options.resolveProject(selection.path));
        const keys = options.secrets ? await options.secrets(project) : [project.aiRunner?.apiKey];
        for (const value of keys) if (typeof value === 'string' && value) secrets.add(value);
        if (project.aiRunner && keys[0]) project.aiRunner.apiKey=keys[0];
        const p = createSharedProject({...options,project});
        const folder = await p.prepare();
        if (folder !== selection.folder) throw Error('视频目录已发生变化，请重新确认共享范围。');
        projects.set(p.id,p);
      }
      const s = {projects,secrets,port,address,origins,tickets:new Map(),streams:new Map(),sessions:new Map(),jobs:0,
        edit:config.edit===true,ai:config.ai===true};
      const server = s.server = http.createServer({requestTimeout:60000,headersTimeout:10000},(req,res)=>{
        dispatch(s,req,res).catch(err=>{
          if (res.headersSent || res.destroyed) return res.destroy();
          json(res,{error:err.remoteStatus?err.message:'主机无法完成操作，请检查文件、授权或 AI 配置。'},err.remoteStatus||500);
        });
      });
      await new Promise((resolve,reject)=>{
        server.once('error',reject);
        server.listen(port,'127.0.0.1',()=>{server.off('error',reject);resolve();});
      });
      live=s;
      server.on('error',()=>{ if (s===live) void stop(); });
      s.timer=setInterval(()=>refresh(s),15000);
      s.timer.unref();
      await audit('start');
      return pair();
    } finally { changing=false; }
  }
  async function stop() {
    if (!live) return status();
    const s=live;
    live=null;
    clearInterval(s.timer);
    for (const session of s.sessions.values()) remove(s,session);
    const closed = new Promise(resolve=>s.server.close(resolve));
    s.server.closeAllConnections();
    await closed;
    await audit('stop');
    return status();
  }
  return {start,stop,status,pair,notify};
}
module.exports = {createRemoteService};
