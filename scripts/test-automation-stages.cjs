'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createAutomationService} = require('../src/automation-service');
const F = require('../src/workflow-files');

const shot = '| 镜号 | 时长 | 景别 | 摄法 | 拍摄角度 | 构图 | 画面内容 | 台词 | 音效 | 入镜角色 | 场景 | 时间地点 |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n| 1 | 6秒 | 中景 | 固定 | 平视 | 中心 | 小禾走进茶馆 | 我来了。 | 门响 | 小禾 | 茶馆 | 日内 |';
const prompt = '第1组（镜头1-1，总时长6秒）\n参考素材：@小禾\n镜头1：6秒 | 小禾进门。';
const script = n => `${n}-1 茶馆 [内][日]\n△ 小禾走进茶馆，放下第${n}封信。\n小禾：我来了。`;
const graph = {nodes:[{name:'小禾',role:'茶客',evidence:'小禾'}], edges:[]};
const assets = {assets:[{type:'scene',name:'茶馆',aliases:['茶楼'],evidence:'茶馆',variants:[{name:'日间',prompt:'空景，木制柜台与窗边方桌，无人，日间自然光。'}]}]};

async function fixture(t, keys=[1,2]) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dt-stages-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project={projectPath:root,title:'茶馆 <测试>',episodes:keys.map(number=>({number})),
    currentEpisode:keys[0],aiRunner:{provider:'custom',baseUrl:'http://127.0.0.1:9000/v1',model:'mock',apiKey:'never-include-me'}};
  const file=name=>F.inside(project,name);
  const write=(name,content)=>F.write(file(name),content);
  const read=name=>F.read(file(name));
  const calls=[],checks=[],images=[];
  const response=(kind,n)=>({content:{script:script(n),shotlist:shot,storyboard:prompt,outline:'茶馆来信。',
    relationships:JSON.stringify(graph),assets:JSON.stringify(assets)}[kind]});
  function service(extra={}) {
    return createAutomationService({
      readDocument:f=>fs.readFile(f,'utf8'),readTemplate:async kind=>'要求-'+kind,
      completeEpisode:async (p,req)=>{
        calls.push([req.kind,req.episodeNumber,req.messages[1].content]);
        return response(req.kind,req.episodeNumber);
      },
      complete:async (_,messages)=>{
        const u=messages[1].content;
        const n=Number(u.match(/当前集数：第(\d+)/)[1]);
        const kind=u.includes('当前步骤：人物关系网')?'relationships':u.includes('当前步骤：分集大纲')?'outline':'assets';
        calls.push([kind,n,u]);return response(kind,n);
      },
      runAssetImages:async(p,req)=>{images.push(req);return {total:1,staged:1};},
      quality:{check:async(p,r)=>{checks.push([p.currentEpisode,r.kind]);return {blocked:false};},cancel(){}},
      ...extra
    });
  }
  return {project,file,write,read,calls,checks,images,service};
}
async function successful(flow,project,stage,extra={}) {
  const job=await flow.run(project,{stage,start:1,end:2,...extra});
  assert.equal(job.status,'done',job.message);
  return job;
}

test('legacy multi-selection stops after each phase, re-reads edits and never emits a later deliverable',async t=>{
  const {project,calls,service,write,read}=await fixture(t);
  for(const n of [1,2])await write(`00 小说原文/${n}集.txt`,`第${n}章　茶馆的第${n}封信。`);
  const input={start:1,end:2,stages:['storyboard','script','shotlist']};
  const svc=service();
  const run=()=>svc.run(project,input);
  const first=await run();
  assert.equal(first.status,'awaiting-review',first.message);
  assert.equal(first.nextStage,'shotlist');
  assert.equal(first.completed,2);
  assert.deepEqual(calls.map(c=>c.slice(0,2)),[['script',1],['script',2]]);
  assert.match(calls[1][2],/第1集剧本/);
  assert.doesNotMatch(calls[0][2],/第2封信/);
  assert.equal(await read('04 分镜/1集.md'),'');
  await write('03 剧本/1集.txt',script(1)+'\n△ 人工修正的动作。');
  assert.equal((await run()).status,'awaiting-review');
  assert.match(calls[2][2],/人工修正的动作/);
  assert.equal(await read('05 seedance提示词/1集.txt'),'');
  assert.equal((await run()).status,'done');
  assert.deepEqual(calls.map(c=>c[0]),['script','script','shotlist','shotlist','storyboard','storyboard']);
  assert.match(calls[4][2],/镜号/);
  assert.doesNotMatch(await read('.ai-director/自动制作.json'),/never-include-me/);
  await successful(svc,project,'script');
  assert.match(await read('03 剧本/1集.txt'),/人工修正/);
});

test('later missing source preserves completed episodes, resumes after restart and honours explicit source binding',async t=>{
  const {project,calls,service,write,file,read}=await fixture(t);
  await write('00 小说原文/1集.txt','首章原文。');
  const range={stage:'script',start:1,end:2};
  await write('00 小说原文/2集.txt','   ');
  assert.match((await service().preview(project,{...range,coverageOnly:true})).message,/第 2 集缺少原文/);
  for (const stage of ['script','outline'])
    await assert.rejects(service().run(project,{...range,stage}),/第 2 集缺少原文/);
  assert.equal(calls.length,0);
  assert.equal(await service().load(project),null);
  await write('00 小说原文/2集.txt','次章原文。');
  const failed=await service({completeEpisode:async (_,req)=>{
    calls.push([req.kind,req.episodeNumber]);
    await fs.unlink(file('00 小说原文/2集.txt'));
    return {content:script(1)};
  }}).run(project,range);
  assert.equal(failed.status,'failed');
  assert.equal(failed.episode,2);
  assert.equal(failed.completed,1);
  assert.match(await read('03 剧本/1集.txt'),/小禾/);
  await write('00 小说原文/另选章节.txt','选定的原文。');
  project.episodes[1].sourceBinding=file('00 小说原文/另选章节.txt');
  await successful(service(),project,'script');
  assert.deepEqual(calls.map(c=>c[1]),[1,2]);
  assert.match(calls[1][2],/选定的原文/);
  await successful(service(),project,'script');
  assert.equal(calls.length,2);
});

test('whole-series evidence is published once, isolated by category and aggregated into a single image batch and delivery',async t=>{
  const {project,service,calls,images,read,write}=await fixture(t,[2,1]);
  for(const n of [1,2])await write(`03 剧本/${n}集.txt`,script(n));
  const svc=service();
  await successful(svc,project,'relationships',{end:1});
  const previous=await read('06 资产/人物关系网.html');
  assert.match(previous,/小禾/);
  assert.equal(await read('06 资产/资产与图片提示词.html'),'');
  assert.deepEqual(calls.map(c=>c[1]),[1,2]);
  const interrupted=service({complete:async(_,msgs)=>{
    assert.equal(await read('06 资产/人物关系网.html'),previous);
    return {content:JSON.stringify(msgs[1].content.includes('第2集')?{nodes:[{name:'甲',evidence:'无此人'}],edges:[]}:graph)};
  }});
  const partial=await interrupted.run(project,{stage:'relationships',mode:'regenerate'});
  assert.equal(partial.status,'failed');
  assert.equal(await read('06 资产/人物关系网.html'),previous);
  await successful(svc,project,'assets',{start:2});
  assert.equal(await read('06 资产/人物关系网.html'),previous);
  assert.match(await read('06 资产/资产与图片提示词.html'),/茶馆/);
  const reg=await svc.registry(project);
  assert.deepEqual(reg.nodes[0].episodes,[1,2]);assert.deepEqual(reg.assets[0].episodes,[1,2]);
  assert.equal(JSON.parse(await read('.ai-director/资产出图队列.json')).jobs.length,1);
  const count=calls.length;
  await successful(svc,project,'assets');
  assert.equal(calls.length,count);
  await successful(svc,project,'assetImages',{end:1});
  assert.equal(images.length,1);assert.deepEqual(images[0].episodes,[1,2]);
  await write('03 剧本/2集.txt',script(2)+'\n<script>unsafe()</script>');
  const done=await successful(svc,project,'delivery',{end:1});
  assert.equal(done.completed,2);
  const html=await read('交付/制作交付.html');
  assert.match(html,/第2封信/); assert.match(html,/缺分镜、视频提示词/); assert.match(html,/木制柜台/);
  assert.match(html,/人物关系网需要更新，第 2 集/);
  assert.doesNotMatch(html,/<script>|never-include-me/);
  assert.equal(calls.length,count);
});

test('split episodes are processed in order from scripts without a novel, and checks stop at issues',async t=>{
  const {project,write,service,calls,read}=await fixture(t,[1,1.5]);
  project.episodes[0].part='上';
  await write('03 剧本/1集.txt',script(1));
  await write('03 剧本/1集下.txt',script(2));
  const svc=service({quality:{check:async()=>({blocked:true})}});
  await successful(svc,project,'shotlist',{end:1});
  assert.deepEqual(calls.map(c=>c[1]),[1,1.5]);
  assert.match(await read('04 分镜/1集下.md'),/茶馆/);
  const checked=await svc.run(project,{stage:'check',start:1,end:1});
  assert.equal(checked.status,'needs-review');assert.equal(checked.episode,1);
  assert.equal(await read('检查报告/制作流程/1.5.json'),'');
});

test('cancel and edits during a request leave the original intact and never start the next episode',async t=>{
  const {project,write,read,service}=await fixture(t);
  await write('00 小说原文/1集.txt','茶馆。');
  await write('03 剧本/1集.txt',script(1));
  await write('00 小说原文/2集.txt','次日。');
  const input={stage:'script',start:1,end:2,mode:'regenerate'};
  const svc=service({completeEpisode:async()=>{svc.cancel();return {content:script(2)};}});
  assert.equal((await svc.run(project,input)).status,'paused');
  assert.equal(await read('03 剧本/1集.txt'),script(1));
  const altered=service({completeEpisode:async()=>{
    await write('03 剧本/1集.txt','同时修改的版本。');return {content:script(3)};
  }});
  const result=await altered.run(project,input);
  assert.equal(result.status,'failed'); assert.match(result.message,/未覆盖/);
  assert.equal(await read('03 剧本/1集.txt'),'同时修改的版本。');
  assert.equal(await read('03 剧本/2集.txt'),'');
});

test('a selected whole book splits only the requested episode and leaves a shared outline intact',async t=>{
  const {project,file,write,read,service,calls}=await fixture(t);
  await write('完整小说.txt','序言\n第1章 春日\n前文。\n第2章 夏日\n当日。\n第3章 秋日\n后文。');
  await write('02 大纲/全剧大纲.txt','全剧结构。');
  project.activeFiles={outline:file('02 大纲/全剧大纲.txt')};
  const svc=service(), opts={start:2,end:2,sourcePath:file('完整小说.txt')};
  await successful(svc,project,'outline',opts);
  assert.equal(await read('02 大纲/全剧大纲.txt'),'全剧结构。');
  assert.match(await read('02 大纲/分集大纲/2集.txt'),/茶馆来信/);
  assert.equal(await read('00 小说原文/制作拆集/1集.txt'),'');
  assert.equal(await read('00 小说原文/制作拆集/3集.txt'),'');
  assert.match(calls[0][2],/当日/);assert.doesNotMatch(calls[0][2],/前文。|后文。/);
});

test('protect the last published graph if an earlier script changes while gathering later evidence',async t=>{
  const {project,write,read,service}=await fixture(t);
  for(const n of [1,2])await write(`03 剧本/${n}集.txt`,script(n));
  await write('06 资产/人物关系网.html','上版关系网');
  const svc=service({complete:async (_,messages)=>{
    if(messages[1].content.includes('当前集数：第2集'))await write('03 剧本/1集.txt','另存的新剧本。');
    return {content:JSON.stringify(graph)};
  }});
  const job=await svc.run(project,{stage:'relationships'});
  assert.equal(job.status,'failed');assert.match(job.message,/剧本已更改/);
  assert.equal(await read('06 资产/人物关系网.html'),'上版关系网');
});
