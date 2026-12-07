'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const vm = require('node:vm');
const core = require('../src/ai-core');
const { createApiService } = require('../src/api-integration');

const model = 'auto/test-sol';
const marker = '<<<AIGC_FINAL_DONE>>>';
const messages = [{ role: 'user', content: '请生成短稿' }];
const sample = '# 第1集\n\n1-1 日 内 店铺\n人物：甲、乙\n\n△甲推开门，抬头看向乙。\n甲：早上好。\n乙：你来得正好。\n\n【本集完】';

async function fixture(t, onChat, { catalog = [{ id: model, supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }] }], rows = [] } = {}) {
  const calls = [];
  let catalogReads = 0;
  const server = http.createServer(async (req, res) => {
    const endpoint = new URL(req.url, 'http://localhost').pathname;
    if (endpoint === '/v1/models') {
      catalogReads += 1;
      if (!catalog) { res.writeHead(503).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: catalog }));
      return;
    }
    if (endpoint === '/v1/magpie/usage/requests') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ rows }));
      return;
    }
    assert.equal(endpoint, '/v1/chat/completions');
    let input = '';
    for await (const chunk of req) input += chunk;
    const body = JSON.parse(input);
    calls.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'x-magpie-model': 'codex/test-sol' });
    await onChat(res, body, calls.length);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { const closed = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await closed; });
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  return { config: core.normalizeRunnerConfig({ aiRunner: { provider: 'magpie', baseUrl, model } }), calls,
    catalogReads: () => catalogReads };
}

function chunk(res, id, delta, finish = null, usage = null) {
  const choices = delta ? [{ index: 0, delta, finish_reason: finish }] : [];
  res.write(`data: ${JSON.stringify({ id, model, choices, usage })}\r\n\r\n`);
}

test('Magpie tool/read medium, final high, late usage, and a report joined to the exact response', async t => {
  const responses = [
    { response_id: 'reading', req: model, status: 200, effort: 'medium', provider: 'codex', served: 'test-sol', route_id: 10 },
    { response_id: 'final', req: 'other-model', status: 200, effort: 'low' },
    { response_id: 'final', req: model, status: 200, effort: 'high', provider: 'codex', served: 'test-sol', route_id: 11 }
  ];
  const { config, calls, catalogReads } = await fixture(t, async (res, body) => {
    if (body.tools) {
      const tool = { index: 0, id: 'check-1', type: 'function', function: { name: 'finish_reading', arguments: '{"summary":"已核对"}' } };
      chunk(res, 'reading', { content: '普通核对文字', tool_calls: [tool] }, 'tool_calls',
        { total_tokens: 20, completion_tokens_details: { reasoning_tokens: 3 } });
    } else {
      chunk(res, 'final', { reasoning_summary: '接口摘要', content: `${sample}\n<<<AIGC_` });
      chunk(res, 'final', { content: 'FINAL_DONE>>>禁止显示的尾文' }, null,
        { total_tokens: 40, completion_tokens_details: { reasoning_tokens: 5, accepted_prediction_tokens: 2 } });
      await delay(35);
      chunk(res, 'final', { reasoning_summary: '禁止显示的尾部摘要', content: '同样忽略' }, 'length');
      chunk(res, 'final', null, null, { total_tokens: 41, completion_tokens_details: { reasoning_tokens: 7 } });
    }
    res.end('data: [DONE]\r\n\r\n');
  }, { rows: responses });
  const events = [], deltas = [];
  const result = await core.runToolAgent({ ...core.scriptCompletionOptions(config, 'script'), config, messages,
    tools: [{ type: 'function', function: { name: 'finish_reading', parameters: { type: 'object' } } }],
    executeTool: async () => ({ content: 'done' }), finishToolName: 'finish_reading', finalInstruction: '交付成稿',
    onEvent: e => events.push(e), onDelta: (text, meta) => deltas.push({ text, ...meta }) });
  assert.deepEqual(calls.map(b => b.reasoning_effort), ['medium', 'high']);
  assert.ok(calls.every(b => b.stream_options.include_usage && !Object.hasOwn(b, 'thinking')));
  assert.equal(catalogReads(), 1);
  assert.equal(result.content, sample);
  assert.equal(result.finishReason, 'completed_marker');
  assert.equal(result.reasoning, '接口摘要');
  assert.equal(result.usage.completion_tokens_details.reasoning_tokens, 10);
  assert.equal(result.usage.completion_tokens_details.accepted_prediction_tokens, 2);
  assert.equal(result.usage.total_tokens, 61);
  assert.equal(deltas.find(d => d.agentStage === 'reading').sourceType, 'content');
  assert.ok(deltas.every(d => !d.text.includes('禁止')));
  assert.equal(events.filter(e => e.type === 'completion-marker').length, 1);
  const reports = events.filter(e => e.type === 'thinking-result');
  assert.deepEqual(reports.map(r => [r.requestStage, r.actualEffortSource, r.actualEffort, r.reasoningTokens]),
    [['reading', 'magpie-log', 'medium', 3], ['final', 'magpie-log', 'high', 7]]);
  assert.equal(reports[1].responseId, 'final');
  assert.equal(reports[1].report.routeId, 11);
});

test('Unavailable or undeclared model capabilities leave reasoning_effort out of the request', async t => {
  const cases = [
    { catalog: null, reason: '未能读取网关模型能力' },
    { catalog: [{ id: model, reasoning: true }, { id: 'codex/test-sol', reasoning_levels: ['high'] }], reason: '模型清单未声明可用思考档位' },
    { catalog: [{ id: model, reasoning_levels: ['low', 'medium'] }], reason: '模型清单未声明支持 high' },
    { catalog: [{ id: model, reasoning_levels: ['high'] }], override: 'provider-default', reason: '已选择服务商默认档位' }
  ];
  for (const entry of cases) {
    const { config, calls } = await fixture(t, res => { chunk(res, 'out', { content: '完成' }); res.end('data: [DONE]\n\n'); }, entry);
    const options = core.scriptCompletionOptions(config, 'script', entry.override);
    const events = [];
    await core.chatCompletion(config, messages, { ...options, reasoningEffort: options.finalReasoningEffort,
      onDelta() {}, onEvent: event => events.push(event) });
    assert.equal(Object.hasOwn(calls[0], 'reasoning_effort'), false);
    assert.equal(events.find(e => e.type === 'thinking-request').reason, entry.reason);
    assert.equal(events.find(e => e.type === 'thinking-result').actualEffort, '');
  }
});

test('Automatic mode uses the only advertised effort and manual mode uses the selected effort for both stages', async t => {
  for (const [mode, reasoningLevels] of [['auto', ['ultra']], ['ultra', ['medium', 'high', 'ultra']]]) {
    const { config, calls } = await fixture(t, (res, body) => {
      const tool = { index: 0, id: 'finish', type: 'function', function: { name: 'finish_reading', arguments: '{}' } };
      chunk(res, 'out', body.tools ? { tool_calls: [tool] } : { content: sample }, body.tools ? 'tool_calls' : 'stop');
      res.end('data: [DONE]\n\n');
    }, { catalog: [{ id: model, reasoning_levels: reasoningLevels }] });
    const runner = core.normalizeRunnerConfig({ aiRunner: { ...config, magpieReasoningEffort: mode } });
    await core.runToolAgent({ ...core.scriptCompletionOptions(runner, 'script'), config: runner, messages,
      tools: [{ type: 'function', function: { name: 'finish_reading', parameters: { type: 'object' } } }],
      executeTool: async () => ({ content: 'done' }), finishToolName: 'finish_reading' });
    assert.deepEqual(calls.map(body => body.reasoning_effort), ['ultra', 'ultra']);
  }
});

test('An explicit Magpie effort fails before generation when the model can no longer verify it', async t => {
  for (const catalog of [null, [{ id: model, reasoning_levels: ['high'] }]]) {
    const { config, calls } = await fixture(t, () => assert.fail('No generation request expected'), { catalog });
    const options = core.scriptCompletionOptions({ ...config, magpieReasoningEffort: 'ultra' }, 'script');
    await assert.rejects(core.chatCompletion(config, messages, { ...options, reasoningEffort: options.finalReasoningEffort }),
      /请在接口配置中重新选择思考强度/);
    assert.equal(calls.length, 0);
  }
});

test('SSE end marker freezes text, times out without usage, and remains cancellable', async t => {
  const { config } = await fixture(t, res => { chunk(res, 'tail', { content: `${sample}\n${marker}` }); });
  const completion = core.scriptCompletionOptions(config, 'script');
  const events = [];
  const result = await core.chatCompletion(config, messages, { ...completion, reasoningEffort: 'high', usageTailTimeoutMs: 55,
    onDelta() {}, onEvent: event => events.push(event) });
  assert.equal(result.content, sample);
  assert.equal(result.usage, null);
  assert.equal(events.find(event => event.type === 'thinking-result').reasoningTokens, null);
  const abort = new AbortController();
  await assert.rejects(core.chatCompletion(config, messages, { ...completion, signal: abort.signal, usageTailTimeoutMs: 900,
    onDelta() {}, onEvent(event) { if (event.type === 'completion-marker') abort.abort(); } }), /已取消/);
});

test('Preview and batch preserve manual effort; batch repairs invalid drafts within the tier limit', async t => {
  const { config, calls } = await fixture(t, (res, _body, index) => {
    const content = [3, 5].includes(index) ? '【未闭合的场景。' : sample;
    chunk(res, `script-${index}`, { content: `${content}\n${marker}` });
    res.end('data: [DONE]\n\n');
  }, { catalog: [{ id: model, reasoning_levels: ['medium', 'high', 'ultra'] }] });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-effort-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, '00 小说原文');
  await fs.mkdir(source);
  const rule = path.join(root, 'rule.txt');
  await fs.writeFile(rule, '请按本集小说写有戏剧动作和对话的剧本。');
  await fs.writeFile(path.join(source, '第1章.txt'), '第一章 故事');
  await fs.writeFile(path.join(source, '第2章.txt'), '第二章 故事');
  const project = { title: '测试', projectPath: root, currentEpisode: 1, episodes: [{ number: 1 }, { number: 2 }],
    aiRunner: { ...config, smartRead: false, magpieReasoningEffort: 'ultra' }, ruleDocuments: [{ name: '要求', path: rule, category: 'script', enabled: true }],
    validationChecks: { balancedMarkers: true, sceneHeaders: false, dialogueLines: false, tailComplete: false } };
  let published = 0;
  const createService = onEvent => createApiService({ readTextDocument: file => fs.readFile(file, 'utf8'), onEvent,
    archiveReply() { published += 1; return { outputPath: path.join(root, 'unused.txt') }; } });
  const single = await createService(() => {}).previewScript(project, 1);
  assert.equal(single.validation.ok, true, JSON.stringify(single.validation.problems));
  assert.equal(published, 0);
  assert.equal(single.usage, null);
  const events = [];
  const batch = await createService(event => events.push(event)).runBatch(project, { kind: 'script', start: 1, end: 2 });
  assert.deepEqual(calls.map(body => body.reasoning_effort), ['ultra', 'ultra', 'ultra', 'ultra']);
  assert.ok(calls.every(body => body.messages.at(-1).content.includes(marker)));
  assert.ok(events.some(event => event.type === 'repair-done' && event.episodeNumber === 2), JSON.stringify(batch.failure));
  assert.deepEqual(batch.completed, [1, 2]);
  assert.equal(published, 2);
  const fastProject = { ...project, aiRunner: { ...project.aiRunner, aiTier: 'fast' } };
  const fast = await createService(() => {}).runBatch(fastProject, { kind: 'script', start: 2, end: 2, fresh: true });
  assert.equal(fast.failure?.episodeNumber, 2);
  assert.equal(fast.failure?.structural, true);
  assert.equal(calls.length, 5);
  assert.equal(published, 2);
});

test('Renderer shows missing metrics, explicit zero, actual effort, and ordinary text separately', async () => {
  const renderer = await fs.readFile(path.join(__dirname, '../src/renderer/ai-panel.js'), 'utf8');
  const helpers = renderer.slice(renderer.indexOf('function aiEpisodeExecution('), renderer.indexOf('function aiBindLazyText('));
  const sandbox = vm.createContext({ aiEpisodeLabel: n => String(n) });
  vm.runInContext(helpers, sandbox);
  const draft = { currentEpisode: 1 };
  const record = sandbox.aiEpisodeExecution(draft, 1);
  record.readingLength = 12;
  const request = { enabled: true, effort: 'high', stage: 'final', finished: true, reasoningTokens: null, visibleSummary: '' };
  record.requests.push(request);
  let view = sandbox.aiExecutionRecordText(draft);
  assert.match(view, /已请求的思考强度：high/);
  assert.match(view, /推理 token：未返回/);
  assert.match(view, /实际档位未返回/);
  assert.match(view, /接口返回的可见摘要：未返回/);
  assert.match(view, /普通读取核对文字：12 字/);
  assert.doesNotMatch(view, /已生效/);
  Object.assign(request, { actualEffort: 'high', actualEffortSource: 'magpie-log', reasoningTokens: 0,
    visibleSummary: '供应商返回内容', responseId: 'resp-1' });
  view = sandbox.aiExecutionRecordText(draft);
  assert.match(view, /实际档位 high（网关记录，已生效）/);
  assert.match(view, /推理 token：0/);
  assert.match(view, /接口返回的可见摘要：\n供应商返回内容/);
  record.requests.push({ finished: true, reasoningTokens: null });
  assert.match(sandbox.aiExecutionRecordText(draft), /部分返回（1\/2 个请求，合计 0）/);
});
