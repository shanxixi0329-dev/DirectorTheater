'use strict';
const director = require('./director-core');

// Use the same escaped pipes and column boundaries as the single-shot editor.
function shotDialogues(text) {
  const { shots, warnings } = director.parse(text);
  const fail = reason => { throw Error(`分镜台词未完成核对，${reason}`); };
  if (warnings.length) fail(warnings[0]);
  if (!shots.length) fail('无法识别分镜表或镜号。');
  const ids = new Set(), parsedLines = new Set(), tables = new Set();
  const records = shots.map(shot => {
    const label = shot.label;
    const voice = shot.columns.filter(c => /台词|对白/.test(c.name));
    if (voice.length !== 1 || !shot.cells[voice[0].index]) fail(`镜 ${label} 缺少明确的台词列或内容，无对白请标“无”。`);
    if (shot.columns.filter(c => /镜号|镜头编号|镜头号|序号/.test(c.name)).length !== 1) fail(`镜 ${label} 镜号列不明确。`);
    const key = `${shot.table}:${label}`;
    if (ids.has(key)) fail(`镜 ${label} 的镜号重复。`);
    ids.add(key);
    if (!tables.has(shot.table)) {
      parsedLines.add(shot.line - 1);
      parsedLines.add(shot.line - 2);
      tables.add(shot.table);
    }
    parsedLines.add(shot.line);
    const locked = shot.columns.filter(c => c.locked || /发声人|说话人|发声方式/.test(c.name))
      .map(c => [c.name, shot.cells[c.index]]);
    return { key, label, line: shot.line, locked, text: shot.cells[voice[0].index] };
  });
  // The editor can skip malformed sections. Protection must not silently skip an extra row.
  const lines = String(text).split(/\r\n?|\n/);
  lines.forEach((line, index) => {
    if (!parsedLines.has(index + 1) && /^\s*\|.*\|/.test(line)) fail(`第 ${index + 1} 行未能归入分镜表。`);
  });
  return records;
}

function protectShots(before, after) {
  const original = shotDialogues(before), revised = shotDialogues(after);
  for (let i = 0; i < Math.max(original.length, revised.length); i++) {
    const a = original[i], b = revised[i];
    if (a?.key !== b?.key) throw Error(`台词保护已拦截增删镜或调序，原镜号 ${a?.label || '无'}，候选镜号 ${b?.label || '无'}。`);
    if (JSON.stringify(a.locked) !== JSON.stringify(b.locked)) throw Error(`镜 ${a.label} 的台词、发声人或发声方式有变化，已拦截。`);
  }
}

module.exports = { shotDialogues, protectShots };
