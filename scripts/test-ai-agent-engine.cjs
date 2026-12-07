'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const aiCore = require('../src/ai-core');
const agentEngine = require('../src/ai-agent-engine');
const { createReadOnlyProjectAgent } = require('../src/project-agent');
const { createApiService } = require('../src/api-integration');
const F = require('../src/workflow-files');

test('ai-core enforces maxAttempts and does not hang infinitely on persistent 500/429', async () => {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits += 1;
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'upstream down' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
    const cfg = aiCore.normalizeRunnerConfig({
      aiRunner: { provider: 'magpie', baseUrl, model: 'auto/test-model', maxAttempts: 2 }
    });
    await assert.rejects(
      () => aiCore.chatCompletion(cfg, [{ role: 'user', content: 'hi' }], { maxAttempts: 2 }),
      /500/
    );
    assert.equal(hits, 2);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('ai-core Conversation enforces maxContextChars budget by dropping oldest turns', () => {
  const conv = new aiCore.Conversation({ system: 'SYS', cap: 10, maxContextChars: 22000 });
  conv.push('U1_' + '甲'.repeat(8000), 'A1_' + '乙'.repeat(8000));
  conv.push('U2_' + '丙'.repeat(4000), 'A2_' + '丁'.repeat(4000));
  const msgs = conv.messages('NEXT_' + '戊'.repeat(4000));
  assert.ok(conv.dropped >= 1, 'Expected oldest turn to be evicted under budget');
  assert.ok(!msgs.some(m => m.content.startsWith('U1_')), 'Oldest turn should be evicted');
  assert.ok(msgs.some(m => m.content.startsWith('U2_')), 'Recent turn should be retained');
});

test('ai-core allows Magpie auto/* and group/* virtual routers without false flash/pro mismatch', async () => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'resp-1',
        model: 'deepseek-v4-pro',
        choices: [{ index: 0, message: { role: 'assistant', content: '连通' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }
      }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
    const cfg = aiCore.normalizeRunnerConfig({
      aiRunner: { provider: 'magpie', baseUrl, model: 'auto/deepseek-v4.1-flash' }
    });
    const res = await aiCore.chatCompletion(cfg, [{ role: 'user', content: 'ping' }]);
    assert.equal(res.content, '连通');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('runToolAgent accepts direct deliverable on turn 1 without forced double generation', async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls += 1;
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = {
        id: 'direct-1',
        model: 'codex/gpt-6.2-astra',
        choices: [{
          index: 0,
          delta: {
            content: '第1集\n\n**1-1 旧书店 [内][夜]**\n\n△雨夜。\n\n**沈砚**：来了。\n\n<<<AIGC_FINAL_DONE>>>'
          },
          finish_reason: 'stop'
        }],
        usage: { prompt_tokens: 50, completion_tokens: 40, total_tokens: 90 }
      };
      res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
    const cfg = aiCore.normalizeRunnerConfig({
      aiRunner: { provider: 'magpie', baseUrl, model: 'codex/gpt-6.2-astra' }
    });
    const res = await aiCore.runToolAgent({
      config: cfg,
      messages: [{ role: 'user', content: '写第1集' }],
      tools: [{ type: 'function', function: { name: 'finish_reading', parameters: { type: 'object', properties: {} } } }],
      executeTool: async () => ({ content: 'ok' }),
      finishToolName: 'finish_reading',
      finalInstruction: 'write final',
      stopMarker: '<<<AIGC_FINAL_DONE>>>',
      acceptDirectDeliverable: true
    });
    assert.equal(calls, 1, 'Should not trigger a second forced generation');
    assert.equal(res.agent.directDeliverable, true);
    assert.ok(res.content.includes('**1-1 旧书店 [内][夜]**'));
    assert.ok(!res.content.includes('<<<AIGC_FINAL_DONE>>>'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('project-agent exposes Codex-parity search, slice, assets, and local verify_draft tools', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-agent-tools-'));
  try {
    await fs.mkdir(path.join(tmp, '00 小说原文'), { recursive: true });
    await fs.mkdir(path.join(tmp, '06 资产'), { recursive: true });
    await fs.mkdir(path.join(tmp, '07 AI规则与记忆'), { recursive: true });
    await fs.writeFile(path.join(tmp, '00 小说原文', '第1章.txt'), '第1行\n林晚舟拿着铜钥匙推开门。\n第3行\n', 'utf8');
    await fs.writeFile(path.join(tmp, '06 资产', '角色资产提示词.txt'), '角色：林晚舟（黑长直，深色风衣）\n', 'utf8');
    await fs.writeFile(path.join(tmp, '07 AI规则与记忆', '红线禁忌.txt'), '禁止出现真实城市名。\n', 'utf8');

    const project = { projectPath: tmp, title: '测试项目', currentEpisode: 1, episodes: [{ number: 1 }] };
    const agent = createReadOnlyProjectAgent({
      project, episodeNumber: 1, kind: 'script',
      readTextDocument: f => fs.readFile(f, 'utf8')
    });

    const searchRes = await agent.executeTool({ name: 'search_project_text', args: { query: '铜钥匙' } });
    assert.ok(searchRes.content.includes('00 小说原文/第1章.txt:2'));

    const sliceRes = await agent.executeTool({ name: 'read_file_slice', args: { path: '00 小说原文/第1章.txt', start_line: 2, end_line: 2 } });
    assert.ok(sliceRes.content.includes('2: 林晚舟拿着铜钥匙推开门。'));

    const assetRes = await agent.executeTool({ name: 'get_episode_assets', args: { episode: 1 } });
    assert.ok(assetRes.content.includes('林晚舟'));

    const verifyOk = await agent.executeTool({
      name: 'verify_draft',
      args: { kind: 'script', content: '第1集\n\n**1-1 旧书店 [内][夜]**\n\n△林晚舟推开门。\n\n**林晚舟**：你来了。' }
    });
    assert.equal(verifyOk.meta.ok, true);

    const ctx = await agent.prepareContext({});
    assert.ok(ctx.content.includes('林晚舟'), '06 资产 should be injected into prepared context');
    assert.ok(ctx.content.includes('禁止出现真实城市名'), 'Named rule/memory files in 07 should be injected');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('api-integration preserves all enabled ruleDocuments in a category & workflow-files parseJSON tolerates prose wrapper', async () => {
  const parsed = F.parseJSON('好的，这是结果：\n{"issues":[{"title":"测试"}]}\n以上。');
  assert.deepEqual(parsed, { issues: [{ title: '测试' }] });

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-multi-rules-'));
  try {
    await fs.mkdir(path.join(tmp, '00 小说原文'), { recursive: true });
    await fs.writeFile(path.join(tmp, '00 小说原文', '第1集.txt'), '原文内容。', 'utf8');
    const r1 = path.join(tmp, 'rule1.txt');
    const r2 = path.join(tmp, 'rule2.txt');
    await fs.writeFile(r1, '规则一：180秒上限', 'utf8');
    await fs.writeFile(r2, '规则二：禁用分层构图', 'utf8');
    const svc = createApiService({
      readTextDocument: f => fs.readFile(f, 'utf8'),
      archiveReply: async () => ({}),
      onEvent: () => {}
    });
    const prev = await svc.preview({
      projectPath: tmp, title: '多规则测试', currentEpisode: 1, episodes: [{ number: 1 }],
      ruleDocuments: [
        { category: 'script', name: 'rule1.txt', path: r1, enabled: true },
        { category: 'script', name: 'rule2.txt', path: r2, enabled: true }
      ]
    }, 'script', 1);
    assert.ok(prev.system.includes('规则一：180秒上限'));
    assert.ok(prev.system.includes('规则二：禁用分层构图'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ai-agent-engine classifies intent tiers, formats markdown context, and records telemetry', async () => {
  assert.equal(agentEngine.classifyTaskIntent({ question: '怎么保存文件？' }).tier, 'fast');
  assert.equal(agentEngine.classifyTaskIntent({ question: '帮我检查这集剧本和原文的逻辑漏洞' }).tier, 'deep');
  assert.equal(agentEngine.classifyTaskIntent({ question: '帮我跨集排查全季人物关系和前后集衔接伏笔' }).tier, 'agent');

  const md = agentEngine.formatMarkdownContext([
    { title: '原文', content: '正文A' },
    { title: '空节', content: '' },
    { title: '大纲', content: '大纲B' }
  ]);
  assert.ok(md.includes('### 原文\n正文A'));
  assert.ok(!md.includes('空节'));

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-usage-'));
  try {
    await agentEngine.recordAiUsage({ projectPath: tmp, currentEpisode: 2 }, {
      task: 'script', tier: 'deep', provider: 'magpie', requestedModel: 'auto/gpt-6.2-astra',
      servedModel: 'codex/gpt-6.2-astra', requestedEffort: 'high', actualEffort: 'high',
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, completion_tokens_details: { reasoning_tokens: 20 } },
      ms: 1200
    });
    const summary = await agentEngine.readAiUsageSummary({ projectPath: tmp });
    assert.equal(summary.count, 1);
    assert.equal(summary.totalTokens, 150);
    assert.equal(summary.reasoningTokens, 20);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
