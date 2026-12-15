'use strict';
const F = require('./workflow-files');
const slots = require('./episode-slots');
const {byId} = require('./automation-plan');

// Only embed current production documents and public library fields. No
// absolute paths, raw project configuration, hidden drafts or account data.
async function makeDelivery(project, episodes, reg, records) {
  const e=F.escapeHTML, label=n=>slots.label(project,n);
  const appearances=row=>(row.episodes||[]).map(label).join('、');
  const kinds=['outline','script','shotlist','storyboard'];
  const missing=[], reviews=[];
  const chapters=episodes.map(({number,ctx})=>{
    const ep=label(number);
    const absent=kinds.filter(k=>k!=='outline' && !ctx[k].trim()).map(k=>byId[k].label);
    if(absent.length)missing.push(`第${ep}集缺${absent.join('、')}`);
    const checked=records[`${number}:check`];
    const check=checked?.blocked?'检查发现问题':checked?.status==='done'?'有检查记录':'未检查';
    if(checked?.blocked)reviews.push(`第${ep}集`);
    const docs=kinds.filter(k=>ctx[k].trim()).map(k=>`<details ${k==='script'?'open':''}><summary>${byId[k].label}</summary><pre>${e(ctx[k])}</pre></details>`).join('');
    return `<article id="ep-${number}"><h2>第 ${ep} 集</h2><p>${check}${absent.length?' · 缺'+absent.join('、'):''}</p>${docs}</article>`;
  }).join('');
  const warnings=[];
  for (const kind of ['relationships','assets']) {
    const coverage=reg.coverage?.[kind];
    if (!(kind==='assets'?reg.assets:reg.nodes).length)warnings.push(`尚未汇总${byId[kind].label}`);
    else if(!coverage)warnings.push(`${byId[kind].label}来自旧版，请核对适用集数`);
    else {
      const stale=episodes.filter(({number,ctx})=>coverage[number]!==F.hash(ctx.script)).map(({number})=>label(number));
      if(stale.length)warnings.push(`${byId[kind].label}需要更新，第 ${stale.join('、')} 集剧本已变更或尚未纳入`);
    }
  }
  const summary=`共 ${episodes.length} 集，${missing.length} 集缺文稿，${reviews.length} 集有待处理的检查记录。${warnings.length?`有 ${warnings.length} 项全剧资料待核对。`:''}`;
  const people=reg.nodes.map(n=>`<li><b>${e(n.name)}</b>　${e(n.role)}　${e(n.group)}　· 第 ${appearances(n)} 集</li>`).join('');
  const edges=reg.edges.map(r=>`<li>${e(r.from)} → ${e(r.to)}　${e(r.label)}${r.certainty==='confirmed'?'':'（待核实）'}　· 第 ${appearances(r)} 集</li>`).join('');
  const assets=reg.assets.map(a=>`<details><summary>${e(a.id)}　${e(a.name)}　· 第 ${appearances(a)} 集</summary>${a.variants.map(v=>`<h3>${e(v.name)} · 第 ${appearances(v)} 集</h3><pre>${e(v.prompt)}</pre>`).join('')}</details>`).join('');
  const title=e(project.title||'制作交付');
  const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>${title} · 制作交付</title><style>
:root{color-scheme:dark}body{background:#111315;color:#e6e8eb;max-width:1100px;margin:auto;padding:26px;font:16px/1.7 "Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
nav{display:flex;flex-wrap:wrap;gap:8px}a{color:#ecc575;background:#252728;padding:3px 12px;text-decoration:none;border-radius:5px}
article,section{border-top:1px solid #414446;margin-top:26px}p{color:#b1b5b7}summary{cursor:pointer;color:#e8c584;padding:8px 0}
pre{white-space:pre-wrap;font:inherit;background:#191c1f;padding:16px}h2,h3{margin-bottom:4px}h3{font-size:16px}
</style><main id="top"><h1>${title}</h1><p>${summary} 检查记录以最近一次执行为准，修改文稿后请重新核对。</p>
<nav><a href="#people">人物关系（${reg.nodes.length} 人）</a><a href="#assets">资产（${reg.assets.length} 项）</a>${episodes.map(({number})=>`<a href="#ep-${number}">第${label(number)}集</a>`).join('')}</nav>
${missing.length?`<p>${missing.join('　')}</p>`:''}${reviews.length?`<p>待核对　${reviews.join('、')}</p>`:''}
${warnings.map(text=>`<p>${e(text)}</p>`).join('')}
${chapters}<section id="people"><h2>人物关系</h2>${people?`<ul>${people}${edges}</ul>`:'尚无人物关系数据'}</section>
<section id="assets"><h2>资产与图片提示词</h2>${assets||'尚无资产数据'}</section><a href="#top">返回选集</a></main></html>`;
  return {summary,html};
}
module.exports={makeDelivery};
