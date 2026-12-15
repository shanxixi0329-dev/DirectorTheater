'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const net = require('node:net');
const { createRemoteService } = require('../src/remote-service');
const { createReviewService } = require('../src/review-service');

async function fixture(t, overrides={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dt-remote-'));
  const logFile=path.join(root,'events.jsonl'),folder=path.join(root,'video');
  const secret='fixture-private-value';
  const project={projectPath:root, title:'测试', episodes:[{number:1}], aiRunner:{apiKey:secret}};
  const review=createReviewService();
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder,'EP01.mp4'),'0123456789');
  await fs.mkdir(path.join(root,'03 剧本'));
  await fs.writeFile(path.join(root,'03 剧本','第1集.txt'),'第一集 '+secret);
  const initial=await review.act(project,{action:'scan',folder});
  let now=Date.now();
  const host=createRemoteService({logFile,now:()=>now,review,reviewAction:review.act,
    resolveProject:()=>project,readText:file=>fs.readFile(file,'utf8'),
    changed:p=>host.notify(p,'review'),assertEdit:async()=>{},
    ask:async(p,text)=>text+' '+p.aiRunner.apiKey});
  t.after(async()=>{await host.stop();await fs.rm(root,{recursive:true,force:true,maxRetries:5});});
  const probe=net.createServer();
  await new Promise(r=>probe.listen(0,'127.0.0.1',r));
  const port=probe.address().port;
  await new Promise(r=>probe.close(r));
  const config={port,projects:[{path:root,folder}],edit:true,ai:true,...overrides};
  const {code,address}=await host.start(config);
  const call=(route,data,cookie='',headers={})=>fetch(address+route,{method:data?'POST':'GET',
    headers:{'Content-Type':'application/json',Origin:address,Cookie:cookie,...headers},
    ...(data?{body:JSON.stringify(data)}:{})});
  async function login(value=code) {
    const r=await call('/login',{code:value});
    assert.equal(r.status,200);
    const cookie=r.headers.get('set-cookie');
    assert.match(cookie,/HttpOnly; SameSite=Strict/);
    return cookie.split(';')[0];
  }
  const cookie=await login();
  const session=await (await call('/session',null,cookie)).json();
  const id=session.projects[0].id;
  const api=(route,data={},c=cookie)=>call('/'+route,{id,...data},c);
  return {host,config,project,initial,review,root,logFile,secret,code,call,cookie,session,id,api,login,advance:ms=>now+=ms};
}

test('配对一次有效，限制来源、过期、注销、启停及端口复用',async t=>{
  const f=await fixture(t);
  assert.deepEqual(await (await f.call('/session')).json(),{paired:false});
  assert.equal((await f.call('/login',{code:f.code})).status,401);
  assert.equal((await f.call('/act',{},f.cookie,{Origin:'https://example.invalid'})).status,403);
  assert.equal((await f.api('load',{id:'unshared'})).status,403);
  assert.equal((await f.api('logout')).status,200);
  assert.equal((await f.api('load')).status,401);
  const code=f.host.pair().code;
  f.advance(301000);
  assert.equal((await f.call('/login',{code})).status,401);
  const next=await f.login(f.host.pair().code);
  f.advance(31*60000);
  assert.equal((await f.api('load',{},next)).status,401);
  await f.host.stop();
  assert.equal(f.host.status().running,false);
  await assert.rejects(f.host.start({...f.config,address:'http://example.invalid'}));
  await assert.rejects(f.host.start({...f.config,port:65536}));
  await f.host.start(f.config);
  assert.equal((await f.api('load')).status,401);
});

test('只读访问不能写入或调用 AI，文件与视频按项目授权并支持范围请求',async t=>{
  const f=await fixture(t,{edit:false,ai:false});
  assert.equal((await f.api('act',{input:{action:'scan'}})).status,403);
  assert.equal((await f.api('ask',{prompt:'test'})).status,403);
  const db=await (await f.api('load')).json();
  assert.equal(db.videos[0].path,undefined);
  const url=db.videos[0].url;
  assert.equal((await f.call(url)).status,401);
  for(const [range,expected] of [['bytes=2-5','2345'],['bytes=-3','789'],['bytes=8-','89']]){
    const response=await f.call(url,null,f.cookie,{Range:range});
    assert.equal(response.status,206);
    assert.equal(await response.text(),expected);
  }
  assert.equal((await f.call(url,null,f.cookie,{Range:'bytes=20-'})).status,416);
  const {ticket}=await (await f.api('ticket',{videoId:db.videos[0].id})).json();
  assert.equal(await (await f.call('/clip/'+ticket)).text(),'0123456789');
  f.advance(121000);
  assert.equal((await f.call('/clip/'+ticket)).status,401);
  const files=await (await f.api('files')).json();
  assert.equal(files.length,1);
  assert.equal((await f.api('document',{file:files[0].id})).status,200);
  assert.equal((await f.api('document',{file:f.logFile})).status,403);
  assert.equal((await f.review.read(f.project)).updatedAt,f.initial.updatedAt);
});

test('AI 回显、文件内容、项目视图和日志不包含测试密钥',async t=>{
  const f=await fixture(t);
  const files=await (await f.api('files')).json();
  const answer=await (await f.api('ask',{prompt:'测试提问'})).json();
  assert.match(answer.text,/测试提问/);
  const text=await (await f.api('document',{file:files[0].id})).text();
  assert.ok(text.includes('第一集'));
  const log=await fs.readFile(f.logFile,'utf8');
  assert.ok(!log.includes('测试提问') && !log.includes(f.code) && !log.includes(f.cookie));
  for(const output of [text,JSON.stringify(f.session),JSON.stringify(answer),log]) {
    assert.ok(!output.includes(f.secret));
    assert.ok(!output.includes('apiKey'));
  }
});

test('双会话与桌面共同写入，SSE 通知、过期版本保护和重试均有效',async t=>{
  const f=await fixture(t);
  const second=await f.login(f.host.pair().code);
  const videoId=f.initial.videos[0].id;
  const stream=await f.call('/events',null,second);
  const reader=stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value),/connected/);
  const note={action:'note',text:'网页',videoId,operationId:'op1',seconds:1};
  const [first]=await Promise.all([f.api('act',{input:note}),
    f.review.act(f.project,{action:'note',text:'桌面',videoId,seconds:2})]);
  assert.equal(first.status,200);
  assert.match(new TextDecoder().decode((await reader.read()).value),/review/);
  await reader.cancel();
  await f.api('act',{input:note});
  const db=await (await f.api('load')).json();
  assert.equal(db.notes.length,2);
  const original=db.notes[0];
  const change={action:'resolve',id:original.id,updatedAt:original.updatedAt,resolved:true};
  const results=await Promise.all([f.api('act',{input:change}),f.api('act',{input:change},second)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const stale={action:'status',videoId,status:'pending',expectedRevision:db.updatedAt};
  assert.equal((await f.api('act',{input:stale})).status,409);
  assert.equal((await f.api('act',{input:{action:'scan',folder:f.root}})).status,403);
});
