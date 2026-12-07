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
    enableSelfCheck: false,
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
    enableSelfCheck: true,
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
    enableSelfCheck: true,
    maxRepairPasses: 1,
    maxContextChars: 700000,
    maxAttempts: 3
  }),
  agent: Object.freeze({
    id: 'agent',
    label: 'Agent 模式',
    description: '复杂长篇任务、跨集连贯性排查与深度改稿，主动检索多文件、调用本地校验工具并多轮修正。',
    readingEffort: 'medium',
    finalEffort: 'high',
    enableTools: true,
    enableSelfCheck: true,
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
  const blocks = [];
  let used = 0;
  for (const section of sections) {
    if (!section || !section.title) continue;
    const body = typeof section.content === 'string'
      ? section.content.trim()
      : (section.content != null ? JSON.stringify(section.content, null, 2) : '');
    if (!body) continue;
    const header = `### ${section.title}\n`;
    const budget = Math.max(0, maxChars - used - header.length - 4);
    if (budget <= 100 && !section.required) {
      blocks.push(`${header}（因上下文预算已满已省略，可用只读工具按需查阅）`);
      continue;
    }
    let slice = body;
    if (section.maxChars && slice.length > section.maxChars) {
      slice = `${slice.slice(0, section.maxChars)}\n…（本节已按预算截取，原长 ${body.length} 字）`;
    }
    if (slice.length > budget && budget > 120) {
      slice = `${slice.slice(0, budget)}\n…（已按总预算截取，原长 ${body.length} 字）`;
    }
    const block = `${header}${slice}`;
    blocks.push(block);
    used += block.length + 2;
  }
  return blocks.join('\n\n');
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
    const promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
    const completionTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
    const reasoningTokens = Number(
      usage.completion_tokens_details?.reasoning_tokens
      ?? usage.output_tokens_details?.reasoning_tokens
      ?? usage.reasoning_tokens
      ?? 0
    ) || 0;
    const totalTokens = Number(usage.total_tokens) || (promptTokens + completionTokens);
    const record = {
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
  try {
    const projectPath = project?.projectPath;
    if (!projectPath) return { count: 0, totalTokens: 0, reasoningTokens: 0, recent: [] };
    const raw = await fs.readFile(path.join(path.resolve(projectPath), '.ai-director', 'ai-usage.jsonl'), 'utf8');
    const lines = raw.trim().split(/\r?\n/).filter(Boolean).slice(-limit);
    const rows = [];
    let totalTokens = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let reasoningTokens = 0;
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        rows.push(row);
        totalTokens += Number(row.totalTokens) || 0;
        promptTokens += Number(row.promptTokens) || 0;
        completionTokens += Number(row.completionTokens) || 0;
        reasoningTokens += Number(row.reasoningTokens) || 0;
      } catch { /* ignore malformed line */ }
    }
    return { count: rows.length, totalTokens, promptTokens, completionTokens, reasoningTokens, recent: rows.slice(-30).reverse() };
  } catch {
    return { count: 0, totalTokens: 0, promptTokens: 0, completionTokens: 0, reasoningTokens: 0, recent: [] };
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
