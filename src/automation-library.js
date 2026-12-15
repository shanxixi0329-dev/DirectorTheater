'use strict';
const path = require('node:path');
const F = require('./workflow-files');
const { buildQueueFromAssetsRegistry } = require('./codex-queue-service');

// A series is assembled in memory from verified episode evidence. Keep the
// other library intact, even when a different run has unfinished evidence.
function createLibrary(previous, stage) {
  const graph = stage === 'relationships';
  const reg = {...previous, nodes:graph?[]:previous.nodes, edges:graph?[]:previous.edges, assets:graph?previous.assets:[]};
  const nameMap=new Map(); const serial={character:0,scene:0,prop:0};
  for(const a of previous.assets) serial[a.type]=Math.max(serial[a.type],Number(a.id.slice(1))||0);
  let nodeSerial=Math.max(0,...previous.nodes.map(n=>Number(n.id.slice(1))||0));
  function add(ep, data) {
    if(stage==='relationships') {
      for(const n of data.nodes) {
        let node=reg.nodes.find(x=>x.name===n.name);
        if(!node){node={...n,id:previous.nodes.find(x=>x.name===n.name)?.id||`R${String(++nodeSerial).padStart(3,'0')}`,episodes:[],evidenceList:[]};reg.nodes.push(node);}
        node.episodes.push(ep);node.evidenceList.push({episode:ep,quote:n.evidence});nameMap.set(n.name,node.id);
      }
      for(const e of data.edges) {const a=nameMap.get(e.from),b=nameMap.get(e.to);if(!a||!b)throw Error('人物关系端点丢失。');
        const key=F.hash([a,b,e.label,e.certainty].join('|'));let edge=reg.edges.find(x=>x.id===key);
        if(!edge){edge={...e,id:key,a,b,scope:['all',/血缘|婚姻/.test(e.category)?'family':'story','core'],direction:/父亲|母亲|父母|祖父|祖母|上级|下级|君臣/.test(e.label)?'forward':'none',episodes:[],evidenceList:[]};reg.edges.push(edge);}
        edge.episodes.push(ep);edge.evidenceList.push({episode:ep,quote:e.evidence});}
    } else {
      for(const a of data.assets) {
        let asset=reg.assets.find(x=>x.type===a.type&&x.name===a.name);
        const conflict=reg.assets.find(x=>x.type===a.type&&x.name!==a.name&&[a.name,...(a.aliases||[])].some(n=>[x.name,...x.aliases].includes(n)));
        if(conflict)throw Error(`场景或资产别名冲突：${a.name} / ${conflict.name}。请先修改分集数据后重试。`);
        if(!asset){asset={id:previous.assets.find(x=>x.type===a.type&&x.name===a.name)?.id||`${{character:'C',scene:'S',prop:'P'}[a.type]}${String(++serial[a.type]).padStart(3,'0')}`,type:a.type,typeLabel:{character:'角色',scene:'场景',prop:'道具'}[a.type],name:a.name,aliases:[],firstEpisode:ep,episodes:[],variants:[],evidenceList:[]};reg.assets.push(asset);}
        asset.episodes.push(ep);asset.aliases=[...new Set([...asset.aliases,...(a.aliases||[])])];asset.aliasFacts=asset.aliasFacts||[];
        for(const name of a.aliases||[])if(!asset.aliasFacts.some(f=>f.name===name&&f.episode===ep))asset.aliasFacts.push({name,episode:ep});
        asset.evidenceList.push({episode:ep,quote:a.evidence});
        // Wording changes alone do not create a second image for the same look.
        // The per-episode JSON still retains the original prompt and evidence.
        for(const v of a.variants) {
          let variant=asset.variants.find(x=>x.name.trim()===v.name.trim());
          if(!variant){variant={...v,episodes:[]};asset.variants.push(variant);}
          if(!variant.episodes.includes(ep))variant.episodes.push(ep);
          variant.applicability=`第 ${variant.episodes.join('、')} 集`;
        }
        asset.occurrenceText=`第 ${asset.episodes.join('、')} 集`;asset.sourceFile=asset.typeLabel+'资产提示词.txt';}
    }
  }
  return { reg, add };
}

async function publishLibrary(project, stage, reg) {
  const outputs = new Map();
  const safe=v=>JSON.stringify(v).replace(/</g,'\\u003c');
  const put = (file, content) => outputs.set(F.inside(project, file), content);
  if (stage === 'relationships') {
    if (!reg.nodes.length) throw Error('没有提取到人物，保留原关系网。');
    let graph=await F.read(path.join(__dirname,'workflow-templates/relationships.html'));
    const nodes=reg.nodes.map((n,i)=>({...n,role:String(n.role||'身份待确认'),group:String(n.group||'未分组'),status:String(n.status||''),x:150+(i%6)*205,y:130+Math.floor(i/6)*170,evidence:n.evidenceList.map(e=>`第${e.episode}集：${e.quote}`).join('\n')}));
    const edges=reg.edges.map(e=>({...e,evidence:e.evidenceList.map(x=>`第${x.episode}集：${x.quote}`).join('\n')}));
    const levels=new Map(nodes.map(n=>[n.id,0]));
    for(let i=0;i<nodes.length;i++){let changed=false;for(const edge of edges.filter(e=>e.category==='血缘'&&e.direction==='forward')){const next=Math.min(nodes.length,levels.get(edge.a)+1);if(levels.get(edge.b)<next){levels.set(edge.b,next);changed=true;}}if(!changed)break;}
    const rows=new Map();for(const node of nodes){const level=levels.get(node.id);const col=rows.get(level)||0;node.x=180+(col%6)*320;node.y=130+level*200+Math.floor(col/6)*200;rows.set(level,col+1);}
    graph=graph.replace(/const NODES=\[[\s\S]*?\];/,()=>`const NODES=${safe(nodes)};`).replace(/const EDGES=\[[\s\S]*?\];/,()=>`const EDGES=${safe(edges)};`)
      .replace(/const GROUP_COLORS=\{[^;]*\};/,()=>`const GROUP_COLORS=${safe(Object.fromEntries([...new Set(nodes.map(n=>n.group || '未分组'))].map((name,i)=>[name,['#f3c969','#a08cff','#62c3ff','#ef8ecb','#8c9bad'][i%5]])))};`)
      .replace('示例作品 · 人物关系网',()=>F.escapeHTML(project.title)+' · 人物关系网').replace('人物关系可视化 · 参考模板',()=>'人物关系网')
      .replace('参考模板｜请替换 NODES 与 EDGES 数据、作品名和范围边界',()=>'证据来自各集剧本').replace('示例数据仅用于演示交互，不代表任何具体作品事实',()=>'点击人物或关系查看剧本证据')
      .replace('未具名角色、流言和潜在关系应在这里集中说明，不要写成确定事实。',()=>edges.filter(e=>e.certainty!=='confirmed').map(e=>F.escapeHTML(`${reg.nodes.find(n=>n.id===e.a)?.name} — ${e.label} — ${reg.nodes.find(n=>n.id===e.b)?.name}：${e.note || e.evidence}`)).join('<br>')||'当前没有待确认关系。');
    put('06 资产/人物关系网.html',graph);
    put('06 资产/人物关系数据.json',JSON.stringify({nodes:reg.nodes,edges:reg.edges},null,2));
  } else {
    if (!reg.assets.length) throw Error('没有提取到资产，保留原资产库。');
    const count=Math.max(1,...reg.assets.flatMap(a=>a.episodes));
    const payload={title:project.title,episodeCount:count,generatedAt:new Date().toISOString(),sources:['character','scene','prop'].map(type=>({type,label:{character:'角色',scene:'场景',prop:'道具'}[type],file:{character:'角色',scene:'场景',prop:'道具'}[type]+'资产提示词.txt',notes:['来源：已处理集数；状态适用集数须结合证据使用'],assetCount:reg.assets.filter(a=>a.type===type).length,promptCount:reg.assets.filter(a=>a.type===type).reduce((n,a)=>n+a.variants.length,0)})),assets:reg.assets};
    let html=await F.read(path.join(__dirname,'workflow-templates/assets.html'));
    html=html.replace('__ASSET_DATA__',()=>safe(payload)).replaceAll('__DISPLAY_TITLE__',()=>F.escapeHTML(project.title)+'资产库').replaceAll('__PAGE_TITLE__',()=>'资产与图片提示词').replaceAll('__EPISODE_RANGE__',()=>`第 ${Math.min(...reg.assets.map(a=>a.firstEpisode))}—${count} 集`);
    put('06 资产/资产与图片提示词.html',html);
    for(const type of ['character','scene','prop']) {
      const assets=reg.assets.filter(a=>a.type===type),label={character:'角色',scene:'场景',prop:'道具'}[type];
      put(`06 资产/${label}资产提示词.txt`,assets.map(a=>`${a.name}（首次出现：第${a.firstEpisode}集｜出现：${a.occurrenceText}）\n编号：${a.id}\n别名：${a.aliases.join('、')}\n来源：${a.evidenceList.map(e=>`第${e.episode}集：${e.quote}`).join('；')}\n${a.variants.map(v=>`${v.name}（适用：${v.applicability}）\n提示词：${v.prompt}\n`).join('\n')}`).join('\n\n'));
    }
    const queue = buildQueueFromAssetsRegistry(imageRegistry(reg), {projectTitle:project.title||''});
    put('.ai-director/资产出图队列.json',JSON.stringify(queue,null,2));
  }
  put('.ai-director/制作资产库.json',JSON.stringify(reg,null,2));
  for (const [file, content] of outputs) await F.publish(project, file, content);
  return [...outputs.keys()][0];
}

// Image queues use integer episode numbers. Keep the exact half-episode
// evidence in the registry and only combine 上/下 for the image engine.
function imageRegistry(reg) {
  const bases = list => [...new Set(list.map(Math.floor))];
  return {...reg, assets:reg.assets.map(a => ({...a, episodes:bases(a.episodes),
    variants:a.variants.map(v=>({...v, episodes:bases(v.episodes)}))}))};
}
module.exports = {createLibrary, publishLibrary, imageRegistry};
