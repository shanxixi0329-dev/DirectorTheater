'use strict';

const conclusions = { PASS: '通过', REVISE: '需整改', BLOCK: '拦截' };
const quadrants = new Set(['抢', '重改', '走量', '弃']);
const dimensions = {
  track_fit: '题材适配', hook: '开篇钩子', payoff_density: '爽点密度',
  conflict_externalization: '冲突外化', archetype: '人物辨识度', cliffhanger: '续看悬念',
  event_density: '事件密度', chapter_hook: '章末钩子', performability: '可拍性'
};
const sectionNames = new Map(Object.entries({
  起改章: 'opening', 开篇切口: 'opening', 核心钩子: 'hook', 最大钩子: 'hook',
  主要看点: 'hook', 最大风险: 'risk', 主要风险: 'risk', 优势: 'strength',
  核心优势: 'strength', 劣势: 'weakness', 主要短板: 'weakness',
  需人工加工点: 'work', 主线: 'story', 主cp: 'couple', 判断依据: 'reason'
}));
const sectionPattern = new RegExp(
  '(^|[。；;\\n])\\s*(' + [...sectionNames.keys()].join('|') + ')\\s*[：:=＝]\\s*', 'giu'
);
const severityOrder = new Map([['high', 3], ['medium', 2], ['mid', 2], ['low', 1]]);

function text(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function short(value, limit = 85) {
  const line = text(value).replace(/[。；;、，,]+$/u, '');
  if (line.length <= limit) return line;
  const sample = line.slice(0, limit);
  const end = Math.max(...['。', '；', '，', '、'].map(mark => sample.lastIndexOf(mark)));
  return (end >= limit * .55 ? sample.slice(0, end) : sample) + '…';
}

function sectionsOf(note) {
  const matches = [...note.matchAll(sectionPattern)];
  const fields = {};
  matches.forEach((match, index) => {
    const key = sectionNames.get(match[2].toLowerCase());
    if (!fields[key]) fields[key] = text(note.slice(match.index + match[0].length, matches[index + 1]?.index));
  });
  return fields;
}

function decisionFor(verdict, quadrant, needsHuman, parseFailed) {
  if (parseFailed || !verdict) return ['待判定', '暂缓立项', '原报告缺少可用判定，请人工核对原文。'];
  if (verdict === 'BLOCK') return ['当前版本不宜做', '不推荐立项', '原报告触发红线拦截，优先按红线证据复核。'];
  if (quadrant === '弃') return ['改编价值偏低', '不推荐立项', '原报告判为「弃」，当前改编投入优先级较低。'];
  if (verdict === 'REVISE') return [quadrant ? '有条件可做' : '整改后可评估', '整改后再决定',
    quadrant ? '红线需整改，原报告分档为「' + quadrant + '」，整改后再复核分集成立度。' : '红线需整改，改编价值待人工复核。'];
  if (needsHuman || !quadrant) return ['待人工复核', '复核后再决定', '合规项已通过，原报告仍需要人工核定改编价值。'];
  if (quadrant === '抢') return ['具备改编条件', '优先推荐', '合规项已通过，原报告将该稿列为优先候选。'];
  if (quadrant === '重改') return ['重改后可评估', '改稿后再评', '合规项已通过，原报告认为需要较多改编加工。'];
  return ['具备改编条件', '可作备选', '合规项已通过，原报告将该稿列为「走量」候选。'];
}

function chapterNumber(value) {
  const match = text(value).match(/^(?:第\s*(\d+)\s*章|章\s*(\d+))/u);
  return Number(match?.[1] || match?.[2]) || null;
}

function decisionCard(row, raw) {
  const model = raw?.adapt || {};
  const parseFailed = row?.parse_failed === true;
  const verdict = text(row?.verdict).toUpperCase();
  const confirmed = !parseFailed && Object.hasOwn(conclusions, verdict) ? verdict : '';
  const quadrant = !parseFailed && quadrants.has(row?.quadrant) ? row.quadrant : '';
  const needsHuman = row?.needs_human_review === true;
  const [feasibility, recommendation, basis] = decisionFor(confirmed, quadrant, needsHuman, parseFailed);
  const sourceNote = text(row?.note) ? row.note : model.adaptation_note;
  const note = text(sourceNote);
  const fields = sectionsOf(typeof sourceNote === 'string' ? sourceNote.trim() : '');
  const flags = Array.isArray(row?.flags) ? row.flags.map(text).filter(Boolean) : [];
  const evidence = Array.isArray(row?.evidence) ? row.evidence.map(text).filter(Boolean) : [];
  const revisions = Array.isArray(row?.to_revise) ? row.to_revise.map(text).filter(Boolean) : [];
  const hits = Array.isArray(row?.hits) ? row.hits.filter(hit => text(hit?.category)) : [];
  const topHit = hits.slice().sort((a, b) => (severityOrder.get(b.severity) || 0) - (severityOrder.get(a.severity) || 0))[0];
  const checks = new Map();
  for (const item of Array.isArray(model.chapter_checks) ? model.chapter_checks : []) {
    const chapter = Number(item?.ch ?? item?.chapter);
    if (Number.isInteger(chapter) && chapter > 0 && typeof item.hook === 'boolean') checks.set(chapter, item);
  }
  const rated = [...Object.entries(row?.potential || {}), ...Object.entries(row?.feasibility || {})]
    .filter(([key, value]) => Object.hasOwn(dimensions, key) && typeof value === 'number' && Number.isFinite(value))
    .sort((a, b) => b[1] - a[1]);
  const total = Number(text(model.coverage_note).match(/全(?:本|文|书)(?:共)?\s*(\d+)\s*章/u)?.[1]) || null;
  const coverage = checks.size ? (total >= checks.size ? '抽查 ' + checks.size + '/' + total + ' 章' : '有 ' + checks.size + ' 章核对结果')
    : total ? '原文共 ' + total + ' 章，抽查数量未返回' : '';
  const hookCandidates = evidence.filter(line => {
    const chapter = chapterNumber(line);
    if (!chapter) return false;
    return checks.size ? checks.get(chapter)?.hook === true : /危机悬置|末(?:反转|揭发)|反转钩|强钩/u.test(line) &&
      !/无钩|低钩|强钩能力|弱钩|需补/u.test(line);
  });
  const opening = fields.opening || fields.hook;
  const seen = new Set([chapterNumber(opening)]);
  const hooks = opening ? [short(opening, 60)] : [];
  for (const item of hookCandidates) {
    const chapter = chapterNumber(item);
    if (seen.has(chapter)) continue;
    seen.add(chapter);
    hooks.push(short(item.split('。', 1)[0].replace(/^章(\d+)/u, '第$1章'), 52));
    if (hooks.length >= 2) break;
  }
  for (const [chapter, check] of checks) {
    if (hooks.length >= 2) break;
    const ending = short(check.end, 36);
    if (check.hook && ending && !seen.has(chapter)) hooks.push('第' + chapter + '章章末「' + ending + '」');
  }
  const risk = fields.risk?.split(/[；;]/u)[0].replace(/（[^（）]+）/gu, '') ||
    (topHit ? topHit.category + (topHit.evidence ? '，' + topHit.evidence : '') : revisions[0] || flags[0]);
  const scores = rated.filter(([, score]) => score >= 4).slice(0, 2)
    .map(([key, score]) => dimensions[key] + ' ' + score.toFixed(1));
  const couple = fields.couple || note.match(/主\s*CP\s*(?:为|[:：])\s*([^；。]+)/iu)?.[1];
  const strengths = fields.strength || (couple ? '主CP ' + short(couple, 62) : null) ||
    (fields.hook && fields.hook !== opening ? fields.hook : scores.join('、'));
  const hooksCount = [...checks.values()].filter(item => item.hook).length;
  const weakness = fields.weakness || (checks.size && hooksCount < checks.size
    ? '抽查的 ' + checks.size + ' 章中，有 ' + hooksCount + ' 章被判有强章末钩' : '') ||
    (fields.work ? fields.work.split(/[；;①]/u).find(Boolean) : '') ||
    rated.slice(-1).filter(([, score]) => score < 3).map(([key, score]) => dimensions[key] + ' ' + score.toFixed(1)).join('');

  return {
    title: short(row?.title || row?.stem, 250),
    verdict: confirmed, quadrant, redline: confirmed ? conclusions[confirmed] : '',
    potential: !parseFailed && Number.isFinite(row?.pot_avg) ? row.pot_avg : null,
    feasibilityScore: !parseFailed && Number.isFinite(row?.feas_avg) ? row.feas_avg : null,
    needsHuman, feasibility, recommendation, basis: fields.reason ? basis + ' ' + short(fields.reason, 58) + '。' : basis, coverage,
    risk: short(risk, 100),
    hooks: hooks.join('。'),
    strengths: short(strengths),
    weakness: short(weakness),
    evidence: [...hits.map(hit => text(hit.category) + (text(hit.evidence) ? ' · ' + text(hit.evidence) : '')), ...evidence],
    revisions, flags, note: note || text(row?.推荐理由)
  };
}

module.exports = { decisionCard };
