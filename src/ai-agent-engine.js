'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

/**
 * Unified AI capability tiers & task-complexity router for DirectorTheater.
 * Maps high-level workflow tiers to actual model capability parameters,
 * tool-use budgets, context depth, and self-verification policies.
 */
const AI_TIERS = Object.freeze({
  fast: Object.freeze({
    id: 'fast',
    label: '快速模式',
    description: '简单问答、轻量润色与快速连接测试，低延迟低消耗。',
    readingEffort: 'low',
    finalEffort: 'low',
    enableTools: false,
    maxRepairPasses: 0,
    maxContextChars: 120000,
    maxAttempts: 2
  }),
  standard: Object.freeze({
    id: 'standard',
    label: '标准模式',
    description: '常规大纲、资产提取、质量检查与日常改稿，兼顾速度与准确度。',
    readingEffort: 'medium',
    finalEffort: 'medium',
    enableTools: false,
    maxRepairPasses: 1,
    maxContextChars: 360000,
    maxAttempts: 3
  }),
  deep: Object.freeze({
    id: 'deep',
    label: '深度模式',
    description: '剧本改编、原文对照、分镜与视频提示词生成，启用项目上下文核对与本地自检修复。',
    readingEffort: 'medium',
    finalEffort: 'high',
    enableTools: true,
    maxReadingTurns: 3,
    maxToolCalls: 8,
    maxRepairPasses: 1,
    maxContextChars: 700000,
    maxAttempts: 3
  }),
  agent: Object.freeze({
    id: 'agent',
    label: 'Agent 模式',
    description: '复杂长篇任务、跨集连贯性排查与深度改稿，主动检索多文件、调用本地校验工具并多轮修正。',
    readingEffort: 'high',
    finalEffort: 'high',
    enableTools: true,
    maxReadingTurns: 6,
    maxToolCalls: 20,
    maxRepairPasses: 2,
    maxContextChars: 900000,
    maxAttempts: 3
  })
});

function normalizeTier(value, fallback = 'deep') {
  const key = String(value || '').trim().toLowerCase();
  return Object.hasOwn(AI_TIERS, key) ? key : fallback;
}

function getTierPolicy(tier, fallback = 'deep') {
  return AI_TIERS[normalizeTier(tier, fallback)];
}

/**
 * Classify user intent & task complexity so simple questions stay fast
 * while deep analysis / continuity / adaptation tasks automatically escalate.
 */
function classifyTaskIntent({ task = '', question = '', hasDocuments = false, explicitTier = '' } = {}) {
  if (explicitTier && Object.hasOwn(AI_TIERS, String(explicitTier).toLowerCase())) {
    const policy = AI_TIERS[String(explicitTier).toLowerCase()];
    return { tier: policy.id, policy, reason: '用户指定档位' };
  }
  const normalizedTask = String(task || '').toLowerCase();
  if (normalizedTask === 'test') return { tier: 'fast', policy: AI_TIERS.fast, reason: '连接测试' };
  if (['script', 'shotlist', 'storyboard', 'pair'].includes(normalizedTask)) {
    return { tier: 'deep', policy: AI_TIERS.deep, reason: '核心剧集生产任务' };
  }
  if (['outline', 'relationships', 'assets', 'director-propose', 'quality-check'].includes(normalizedTask)) {
    return { tier: 'standard', policy: AI_TIERS.standard, reason: '结构化生产与审查任务' };
  }
  if (['quality-propose'].includes(normalizedTask)) {
    return { tier: 'deep', policy: AI_TIERS.deep, reason: '全稿优化任务' };
  }
  const q = String(question || '').trim();
  const deepKeywords = /(连贯|逻辑|漏洞|伏笔|遗漏|对照|原文|人设|动机|冲突|全剧|前集|后集|衔接|改编|重写|精修|爆款|节奏|时长|分镜|提示词|排查|审查|一致性)/;
  const multiFileKeywords = /(跨集|前面几集|全季|所有集|哪几集|全文检索|全局|前后集|人物关系)/;
  if (multiFileKeywords.test(q) || (hasDocuments && q.length > 120 && deepKeywords.test(q))) {
    return { tier: 'agent', policy: AI_TIERS.agent, reason: '复杂跨集或深度分析意图' };
  }
  if (hasDocuments || deepKeywords.test(q)) {
    return { tier: 'deep', policy: AI_TIERS.deep, reason: '涉及剧情/资料分析意图' };
  }
  return { tier: 'fast', policy: AI_TIERS.fast, reason: '轻量问答意图' };
}

/**
 * Format structured Chinese short-drama context as readable Markdown sections
 * instead of minified JSON.stringify() (saves ~25-35% tokens & preserves prose/tables).
 */
function formatMarkdownContext(sections = [], { maxChars = 600000 } = {}) {
  const prepared = sections.filter(section => section?.title).map(section => {
    const body = typeof section.content === 'string'
      ? section.content.trim()
      : (section.content != null ? JSON.stringify(section.content, null, 2) : '');
    return { ...section, body, header: `### ${section.title}\n` };
  }).filter(section => section.body);
  const blocks = new Map();
  let remaining = Math.max(0, Math.floor(Number(maxChars) || 0));
  const required = prepared.filter(section => section.required);
  const optional = prepared.filter(section => !section.required);
  const requiredChars = required.reduce((sum, section) => sum + section.header.length
    + Math.min(section.body.length, section.maxChars || Infinity) + 2, 0);
  let requiredLeft = required.length;
  for (const section of [...required, ...optional]) {
    const blockBudget = section.required && requiredChars > maxChars ? Math.floor(remaining / requiredLeft) : remaining;
    if (section.required) requiredLeft -= 1;
    const limit = Math.min(blockBudget - section.header.length - 2, section.maxChars || Infinity);
    if (limit <= 0) continue;
    const suffix = '\n…（已按上下文预算截取）';
    const body = section.body.length <= limit ? section.body
      : limit > suffix.length ? section.body.slice(0, limit - suffix.length) + suffix : section.body.slice(0, limit);
    blocks.set(section, section.header + body);
    remaining -= section.header.length + body.length + 2;
  }
  return prepared.map(section => blocks.get(section)).filter(Boolean).join('\n\n');
}

function tokenCount(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

/**
 * Append a structured AI usage & cost telemetry entry to `.ai-director/ai-usage.jsonl`
 * (and optional user-level ledger) without ever blocking or failing the main task.
 */
async function recordAiUsage(project, entry = {}) {
  try {
    const projectPath = project?.projectPath;
    if (!projectPath || typeof projectPath !== 'string') return;
    const dir = path.join(path.resolve(projectPath), '.ai-director');
    await fs.mkdir(dir, { recursive: true });
    const usage = entry.usage || {};
    const promptTokens = tokenCount(usage.prompt_tokens ?? usage.input_tokens);
    const completionTokens = tokenCount(usage.completion_tokens ?? usage.output_tokens);
    const reasoningTokens = Object.hasOwn(entry, 'reasoningTokens') ? tokenCount(entry.reasoningTokens) : tokenCount(
      usage.completion_tokens_details?.reasoning_tokens
      ?? usage.output_tokens_details?.reasoning_tokens
      ?? usage.reasoning_tokens);
    const totalTokens = Object.hasOwn(entry, 'totalTokens') ? tokenCount(entry.totalTokens) : tokenCount(usage.total_tokens)
      ?? (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null);
    const record = {
      version: 2,
      at: new Date().toISOString(),
      task: String(entry.task || ''),
      tier: String(entry.tier || ''),
      episode: entry.episode ?? project.currentEpisode ?? null,
      provider: String(entry.provider || ''),
      requestedModel: String(entry.requestedModel || ''),
      servedModel: String(entry.servedModel || ''),
      requestedEffort: String(entry.requestedEffort || ''),
      actualEffort: String(entry.actualEffort || ''),
      promptTokens,
      completionTokens,
      reasoningTokens,
      totalTokens,
      ms: Math.max(0, Math.round(Number(entry.ms) || 0)),
      toolCalls: Number(entry.toolCalls) || 0,
      repaired: Boolean(entry.repaired),
      ok: entry.ok !== false
    };
    await fs.appendFile(path.join(dir, 'ai-usage.jsonl'), `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // Telemetry must never break production generation.
  }
}

async function readAiUsageSummary(project, { limit = 500 } = {}) {
  const empty = { count: 0, totalTokens: null, promptTokens: null, completionTokens: null, reasoningTokens: null,
    totalReported: 0, reasoningReported: 0, recent: [] };
  try {
    const projectPath = project?.projectPath;
    if (!projectPath) return empty;
    const raw = await fs.readFile(path.join(path.resolve(projectPath), '.ai-director', 'ai-usage.jsonl'), 'utf8');
    const lines = raw.trim().split(/\r?\n/).filter(Boolean).slice(-limit);
    const rows = [];
    const summary = { ...empty };
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
        for (const field of ['totalTokens', 'promptTokens', 'completionTokens', 'reasoningTokens']) {
          // Older records conflated absent values with zero.
          row[field] = row.version === 2 ? tokenCount(row[field]) : (tokenCount(row[field]) || null);
          if (row[field] !== null) summary[field] = (summary[field] ?? 0) + row[field];
        }
        if (row.totalTokens !== null) summary.totalReported += 1;
        if (row.reasoningTokens !== null) summary.reasoningReported += 1;
        rows.push(row);
      } catch { /* ignore malformed line */ }
    }
    return { ...summary, count: rows.length, recent: rows.slice(-30).reverse() };
  } catch {
    return empty;
  }
}

module.exports = {
  AI_TIERS,
  normalizeTier,
  getTierPolicy,
  classifyTaskIntent,
  formatMarkdownContext,
  recordAiUsage,
  readAiUsageSummary
};
