const clean = value => String(value || '').replace(/\*\*/g, '').trim();
const normalized = value => clean(value).replace(/\s/g, '');
const marker = value => /V\.?\s*O\.?/i.test(value) ? 'VO' : /O\.?\s*S\.?/i.test(value) ? 'OS' : 'dialogue';
const { shotDialogues } = require('./shot-dialogue');
function dialogues(text) {
  const result = [];
  const lines = String(text || '').split(/\r?\n/).map(clean);
  const start = lines.findIndex(line => /^(?:#{1,6}\s*)?(?:【?正文剧本】?\s*[：:]?\s*$|\d{1,4}\s*[-—–]\s*\d+\s+\S|第[一二三四五六七八九十百\d]+场[：:\s])/.test(line));
  lines.forEach((value, index) => {
    if (index < start || /^[△#|【]|^(第\d+|场景|场号|音效|字幕|时长|总时长|参考|任务|镜头)/.test(value)) return;
    if (/^(?:对应小说章节|小说章节|预计时长|目标时长|出场人物|主要人物|人物|地点|时间|正文剧本|正文|画面|制作说明)\s*[：:]/.test(value)) return;
    const match = value.match(/^@?\[?([\p{L}\p{N}_·-]{1,16}?)\]?((?:\s*(?:[（(][^）)]*[）)]|V\.?O\.?|O\.?S\.?))*)\s*[：:]\s*(.+)$/iu);
    if (!match) return;
    const prefix = match[3].match(/^(?:[（(][^）)]*[）)]\s*)+/)?.[0] || '';
    const spoken = match[3].slice(prefix.length).replace(/^[“「"]|[”」"]$/g, '');
    if (spoken) result.push({speaker:match[1], mode:marker(match[2]+prefix), text:spoken, line:index+1});
  });
  return result;
}

// Consume the target text in order. The ranges retain the speaker of every fragment,
// including adjacent shots that together cover a single line in the script.
function compareSpoken(source, spoken, where, add) {
  if (!source.length) return;
  let content = '', cursor = 0, part = 0;
  const spans = spoken.map(item => {
    const start = content.length;
    content += normalized(item.text);
    return { ...item, start, end: content.length };
  });
  function extra(end) {
    if (end > cursor) add('额外对白','warning',where,'目标中有未按原顺序匹配的对白。',content.slice(cursor, end));
  }
  for (const line of source) {
    const text = normalized(line.text), at = content.indexOf(text, cursor);
    const loc = `${where} / 剧本第${line.line}行`;
    if (at < 0) {
      add('对白','warning',loc,'未找到按原顺序逐字对应的对白，请核对漏词或改写。',`${line.speaker}：${line.text}`);
      continue;
    }
    extra(at);
    cursor = at + text.length;
    while (part < spans.length && spans[part].end <= at) part++;
    for (let j = part; j < spans.length && spans[j].start < cursor; j++) {
      const span = spans[j], location = span.shot ? `${loc} / 镜${span.shot}` : loc;
      if (span.speaker && span.speaker !== line.speaker) add('发声人','warning',location,'相同台词标在不同发声人名下，请核对。',`剧本为${line.speaker}，目标为${span.speaker}，台词为${span.text}`);
      if (span.mode && span.mode !== line.mode) add('V.O./O.S.','warning',location,'发声方式与剧本标记不一致。',`剧本为${line.mode}，目标为${span.mode}，台词为${span.text}`);
      if (j > part && span.index > spans[j-1].index + 1) add('对白','warning',location,'同一句台词分散在不连续的镜头，请复核衔接。',line.text);
    }
  }
  extra(content.length);
}

function compareShotDialogue(script, shotlist, source = dialogues(script)) {
  const findings = [], spoken = [];
  const add = (category,level,location,detail,evidence) => findings.push({category,level,location,detail,evidence});
  if (!source.length) add('对白','notice','剧本','未识别出可核对的对白，请人工确认。','支持“角色（O.S.）：台词”等独立行。');
  let rows;
  try { rows = shotDialogues(shotlist); }
  catch (err) { add('台词','notice','分镜',err.message,''); return { findings, incomplete: true }; }
  rows.forEach(({label, text}, index) => {
    if (/^(?:无|无(?:台词|对白|对话)|静默|空镜|[-—/]+)[。.]?$/.test(clean(text))) return;
    const segments = text.split(/<br\s*\/?>/i).map(clean).filter(Boolean);
    const people = new Set();
    for (const segment of segments) {
      const [item] = dialogues(segment);
      if (!item) {
        add('台词','notice',`镜${label}`,'无法确定发声人或台词，请人工核对。',segment);
        spoken.push({text:segment,shot:label,index});
      } else {
        people.add(item.speaker);
        spoken.push({...item,shot:label,index});
      }
    }
    if (people.size > 1) add('发声人','warning',`镜${label}`,'同一镜有多位发声人，请核对是否需要拆镜。',text);
  });
  compareSpoken(source, spoken, '分镜台词列', add);
  return { findings, incomplete: findings.some(f => f.level === 'notice') };
}
function tableRows(text) {
  return String(text||'').split(/\r?\n/).map((line,i)=>({line:i+1,cells:line.trim().replace(/^\|/,'').replace(/\|$/,'').split(/(?<!\\)\|/).map(clean),raw:line})).filter(r=>/^\s*\|/.test(r.raw));
}
function timeline(text) {
  const shots=[]; let group=1;
  String(text||'').split(/\r?\n/).forEach((line,i)=>{
    const header=line.match(/第\s*(\d+)\s*组/); if(header) group=Number(header[1]);
    const m=line.match(/镜头\s*([\d-]+)\s*[：:]?\s*[\[【（(]?\s*(\d+(?:\.\d+)?)\s*秒?\s*[-—–~～]\s*(\d+(?:\.\d+)?)\s*秒/);
    if(m) shots.push({group,shot:m[1],start:Number(m[2]),end:Number(m[3]),line:i+1,raw:line});
  }); return shots;
}
function check({script='',shotlist='',prompt='',rules={}}) {
  const findings=[];
  const add=(category,level,location,detail,evidence)=>findings.push({category,level,location,detail,evidence});
  const source=dialogues(script), rows=tableRows(shotlist), shots=timeline(prompt);
  if (!source.length && !shotlist.trim()) add('对白','notice','剧本','未识别出支持格式的对白，请人工核对。','支持“角色（O.S.）：台词”等独立行。');
  const body=rows.filter(r=>r.cells.length===12 && !r.cells.every(c=>/^:?-+:?$/.test(c)) && r.cells[0]!=='镜号');
  if(shotlist.trim()) {
    if(rows.length<3) add('结构','error','分镜','未检测到完整12列表格。',shotlist.slice(0,150));
    rows.forEach(r=>{if(r.cells.length!==12)add('结构','error',`分镜第${r.line}行`,`列数为${r.cells.length}，应为12。`,r.raw);});
    body.forEach(r=>{for(const [column,key] of [[2,'sizes'],[3,'cameras'],[4,'angles'],[5,'compositions']]) {if(Array.isArray(rules[key])&&rules[key].length&&!rules[key].includes(r.cells[column]))add('白名单','error',`镜${r.cells[0]} / 第${r.line}行`,`${r.cells[column]}不在项目白名单中。`,rules[key].join('、'));}});
    findings.push(...compareShotDialogue(script, shotlist, source).findings);
  }
  if(prompt.trim()) {
    const spoken = [];
    for (const match of prompt.matchAll(/[｛{]([^{}｛｝]+)[｝}]/g)) {
      const parts = dialogues(match[1]);
      if (parts.length) spoken.push(...parts);
      else {
        spoken.push({text:match[1]});
        add('发声人','notice','提示词音频','音频段未标明发声人，请结合镜头上下文人工核对。',match[1]);
      }
    }
    if (source.length && !spoken.length) add('对白','notice','提示词','未识别出花括号音频文本，请按本项目音频格式人工核对。','不会用全文提及的台词冒充音频对白。');
    if (spoken.length) compareSpoken(source, spoken, '提示词音频', add);
    if(!shots.length) add('时间轴','notice','提示词','没有识别出支持的镜头时间码；需人工核对。','支持：镜头1：[0秒-5秒]');
    const groups=new Map();shots.forEach(s=>{const list=groups.get(s.group)||[];list.push(s);groups.set(s.group,list);});
    for(const [group,list] of groups) {
      let prior=0;for(const s of list){if(s.start!==prior)add('时间轴','error',`第${group}组 / 镜${s.shot} / 第${s.line}行`,s.start<prior?'时间码重叠。':'时间码有空档或未从0开始。',s.raw);if(s.end<=s.start)add('时间轴','error',`第${group}组 / 镜${s.shot}`,'结束时间必须大于开始时间。',s.raw);prior=s.end;}
      if(Number.isFinite(rules.maxGroupSeconds)&&prior>rules.maxGroupSeconds)add('分组','error',`第${group}组`,`组长${prior}秒超过项目上限${rules.maxGroupSeconds}秒。`,list.at(-1).raw);
      if(Number.isFinite(rules.minGroupSeconds)&&prior<=rules.minGroupSeconds)add('分组','error',`第${group}组`,`组长${prior}秒未大于项目下限${rules.minGroupSeconds}秒。`,list.at(-1).raw);
    }
    for(const s of shots){const spoken=[...s.raw.matchAll(/[｛{]([^{}｛｝]+)[｝}]/g)].map(m=>m[1]).join('');const chars=spoken.replace(/[\s\p{P}\p{S}]/gu,'').length;const speed=Number(rules.speechCharsPerSecond)||4;if(chars/(s.end-s.start)>speed)add('口播','warning',`第${s.group}组 / 镜${s.shot}`,`约${chars}字安排${s.end-s.start}秒，超过参考语速${speed}字/秒；需试听判断。`,spoken);}
  }
  return {at:new Date().toISOString(),counts:{dialogues:source.length,tableRows:body.length,timedShots:shots.length},findings,scope:'结构和文本候选检查；没有执行语义或画面验收。'};
}
module.exports={dialogues,tableRows,timeline,check,compareShotDialogue};
