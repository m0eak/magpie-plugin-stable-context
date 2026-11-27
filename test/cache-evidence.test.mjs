import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCachePair, classifyCacheEvidence, firstTextDifference } from '../src/cache-evidence.mjs';

test('classifies a full same-topic appended request using absolute cache reads', () => {
  const previous = { protocol: 'chat', body: { messages: [{ role: 'system', content: 'history' }] }, topicId: 'topic-1', sessionId: 'session-1', cacheRead: 226300 };
  const current = { protocol: 'chat', body: { messages: [{ role: 'system', content: 'history' }, { role: 'user', content: 'new turn' }] }, topicId: 'topic-1', sessionId: 'session-1', cacheRead: 97300 };
  const result = analyzeCachePair(previous, current);
  assert.equal(result.evidence.prefix, 'append-only');
  assert.equal(result.evidence.category, 'upstream-candidate');
  assert.equal(result.evidence.cachedDelta, -129000);
  assert.equal(result.observation, 'full-request');
});

test('rejects known topic and session conflicts and keeps trace scope conservative', () => {
  const base = { protocol: 'chat', body: { messages: [{ role: 'system', content: 'x' }] }, topicId: 'a', sessionId: 's', cacheRead: 0 };
  assert.equal(analyzeCachePair(base, { ...base, topicId: 'b' }).evidence.category, 'insufficient');
  const trace = (output) => ({ protocol: 'chat', trace: true, body: { messages: [{ role: 'system', content: output }] }, topicId: 'a', sessionId: 's', cacheRead: 20 });
  assert.equal(analyzeCachePair(trace('same'), trace('same')).evidence.category, 'insufficient');
  assert.equal(analyzeCachePair(base, { ...base, sessionId: 'other' }).compatible, false);
});

test('locates text changes and differentiates structural fields', () => {
  const left = { protocol: 'chat', body: { messages: [{ role: 'system', content: '<agent_documents_index>old</agent_documents_index>' }] } };
  const right = { protocol: 'chat', body: { messages: [{ role: 'system', content: '<agent_documents_index>new</agent_documents_index>' }] } };
  const changed = analyzeCachePair(left, right);
  assert.equal(changed.firstDifference.path, '/messages/0/content');
  assert.equal(changed.firstDifference.kind, 'text');
  assert.equal(changed.firstDifference.offset, firstTextDifference(left.body.messages[0].content, right.body.messages[0].content));
  const role = analyzeCachePair(left, { ...right, body: { messages: [{ role: 'developer', content: left.body.messages[0].content }] } });
  assert.equal(role.firstDifference.kind, 'structure');
});

test('preserves explicit cache zero and rejects missing or malformed wrappers', () => {
  assert.equal(classifyCacheEvidence({ prefix: 'unchanged', previousCached: 0, currentCached: 0 }).category, 'no-regression');
  assert.equal(analyzeCachePair({ protocol: 'chat', body: { messages: [] } }, { protocol: 'chat', body: { messages: [] } }).evidence.category, 'insufficient');
  assert.equal(analyzeCachePair({ protocol: 'unknown', body: {} }, { protocol: 'unknown', body: {} }).compatible, false);
});

test('treats edits to existing prompt text as changed, including suffix additions', () => {
  const before = { protocol: 'responses', body: { instructions: 'stable prefix' } };
  const after = { protocol: 'responses', body: { instructions: 'stable prefix plus tail' } };
  const result = analyzeCachePair(before, after);
  assert.equal(result.prefix, 'changed');
  assert.equal(result.firstDifference.offset, 'stable prefix'.length);
});

test('only appending complete new turns is append-only', () => {
  const chat = (content) => ({ protocol: 'chat', body: { messages: [{ role: 'user', content }] }, cacheRead: 100 });
  const changedMessage = analyzeCachePair(chat('stable'), chat('stable changed'));
  assert.equal(changedMessage.prefix, 'changed');
  assert.equal(changedMessage.evidence.category, 'prefix-change');
  const anthropic = (system) => ({ protocol: 'anthropic', body: { system, messages: [{ role: 'user', content: 'question' }] }, cacheRead: 100 });
  assert.equal(analyzeCachePair(anthropic('stable'), anthropic('stable changed')).prefix, 'changed');
  const tools = (name) => ({ protocol: 'anthropic', body: { system: 'stable', tools: [{ name }], messages: [{ role: 'user', content: 'question' }] }, cacheRead: 100 });
  assert.equal(analyzeCachePair(tools('foo'), tools('foobar')).prefix, 'changed');
  const historyEdit = analyzeCachePair(
    { protocol: 'chat', body: { messages: [{ role: 'user', content: 'old turn' }, { role: 'assistant', content: 'old answer' }] } },
    { protocol: 'chat', body: { messages: [{ role: 'user', content: 'old turn changed' }, { role: 'assistant', content: 'old answer' }, { role: 'user', content: 'new turn' }] } },
  );
  assert.equal(historyEdit.prefix, 'changed');
  const appended = analyzeCachePair(chat('stable'), { protocol: 'chat', body: { messages: [{ role: 'user', content: 'stable' }, { role: 'assistant', content: 'new turn' }] } });
  assert.equal(appended.prefix, 'append-only');
});

test('accepts raw Responses input strings and Gemini system_instruction and cache fields', () => {
  const responses = analyzeCachePair({ protocol: 'responses', body: { input: 'a prompt' } }, { protocol: 'responses', body: { input: 'a prompt' } });
  assert.equal(responses.compatible, true);
  assert.equal(responses.prefix, 'unchanged');
  const gemini = analyzeCachePair(
    { protocol: 'gemini', body: { system_instruction: { parts: [{ text: 'prompt' }] } }, usageMetadata: { cachedContentTokenCount: 24 } },
    { protocol: 'gemini', body: { system_instruction: { parts: [{ text: 'prompt' }] } }, usageMetadata: { cachedContentTokenCount: 8 } },
  );
  assert.equal(gemini.evidence.cachedDelta, -16);
  assert.equal(gemini.evidence.category, 'upstream-candidate');
  const deepseek = analyzeCachePair(
    { protocol: 'chat', body: { messages: [{ role: 'user', content: 'same' }] }, usage: { prompt_cache_hit_tokens: 40 } },
    { protocol: 'chat', body: { messages: [{ role: 'user', content: 'same' }] }, usage: { prompt_cache_hit_tokens: 10 } },
  );
  assert.equal(deepseek.evidence.cachedDelta, -30);
  assert.equal(analyzeCachePair({ protocol: 'chat', body: { messages: [{ role: 'user', content: 'same' }] } }, { protocol: 'chat', body: { messages: [{ role: 'user', content: 'same' }] } }).evidence.category, 'insufficient');
});

test('referenced, partial, and trace context cannot support an upstream candidate', () => {
  const base = { protocol: 'responses', body: { input: [{ role: 'user', content: 'same' }], previous_response_id: 'resp_123' }, cacheRead: 100 };
  const linked = analyzeCachePair(base, { ...base, cacheRead: 1 });
  assert.equal(linked.observation, 'partial-request');
  assert.equal(linked.evidence.category, 'insufficient');
  const cached = { protocol: 'gemini', body: { contents: [{ parts: [{ text: 'same' }] }], cachedContent: 'cachedContents/abc' }, cacheRead: 100 };
  assert.equal(analyzeCachePair(cached, { ...cached, cacheRead: 1 }).evidence.category, 'insufficient');
});

test('compares protocol prompt prefixes independently of object key order and appends', () => {
  const guide = '<lobehub_platform_guides>\n# Identity & Current Context (pre-resolved — DO NOT look up)\n| Agent ID | agt_abcdef123456 |\n| Agent Name | Example |\n| Agent Title | Example |\n| Agent Description | Example |\n| Topic ID | tpc_abcdef123456 |\n# Available Modules\n| `lh agent` | enabled |\n</lobehub_platform_guides>';
  const environment = '<agent_documents_index>User-created docs, when present, are listed below — use readDocument(id) for full content.\n- Original report · 2 KB</agent_documents_index>';
  const first = {
    protocol: 'chat', topicId: 'tpc_abcdef123456', sessionId: 'manual-session', cacheRead: 226300,
    body: {
      model: 'provider/model-a', tools: [{ type: 'function', function: { name: 'readDocument' } }],
      messages: [
        { role: 'system', content: guide },
        { role: 'user', content: `<environment>${environment}</environment>` },
        { role: 'assistant', content: 'Earlier answer' },
      ], temperature: 0.2, stream: true,
    },
  };
  const appended = {
    protocol: 'chat', topicId: 'tpc_abcdef123456', sessionId: 'manual-session', cacheRead: 97300,
    body: {
      stream: true, temperature: 0.2, messages: [...first.body.messages, { role: 'user', content: 'Follow-up' }],
      model: 'provider/model-a', tools: first.body.tools,
    },
  };
  const result = analyzeCachePair(first, appended);
  assert.equal(result.prefix, 'append-only');
  assert.equal(result.evidence.category, 'upstream-candidate');
  assert.equal(result.evidence.cachedDelta, -129000);
  assert.equal(result.firstDifference, null);
  const changedTool = analyzeCachePair(first, { ...appended, body: { ...appended.body, tools: [{ type: 'function', function: { name: 'searchDocuments' } }], messages: first.body.messages } });
  assert.equal(changedTool.prefix, 'changed');
  assert.equal(changedTool.firstDifference.path, '/tools/0/function/name');
});

test('separates route and other request controls, but reports them as non-comparable changes', () => {
  const original = { protocol: 'chat', body: { messages: [{ role: 'system', content: 'same' }], model: 'model-a', temperature: 0.2, stream: false }, cacheRead: 80 };
  const changed = { ...original, body: { stream: true, temperature: 0.9, model: 'model-b', messages: [{ role: 'system', content: 'same' }] }, cacheRead: 10 };
  const result = analyzeCachePair(original, changed);
  assert.equal(result.prefix, 'unchanged');
  assert.equal(result.evidence.category, 'insufficient');
  assert.equal(result.metadataChanged.includes('model'), true);
  assert.equal(result.metadataChanged.includes('temperature'), true);
  assert.equal(result.metadataChanged.includes('stream'), true);
});

test('rejects empty, ref-only, and protocol-incompatible request bodies', () => {
  for (const sample of [{}, { protocol: 'chat', body: { messages: [{ role: 'system', content: { fileRef: 'x' } }] } }, { protocol: 'chat', body: { contents: [] } }]) {
    assert.equal(analyzeCachePair(sample, sample).evidence.category, 'insufficient');
  }
});

test('locates trace output changes but never uses partial trace equality as full evidence', () => {
  const sample = (content) => ({ protocol: 'chat', trace: true, contextEngine: { output: [{ role: 'system', content }] }, cacheRead: 100 });
  const result = analyzeCachePair(sample('older block'), sample('newer block'));
  assert.equal(result.observation, 'trace-output-only');
  assert.equal(result.prefix, 'unknown');
  assert.equal(result.evidence.category, 'insufficient');
  assert.equal(result.firstDifference.path, '/messages/0/content');
  assert.equal(result.firstDifference.offset, 0);
});

test('trace input reference changes emit fixed clues without changing evidence scope', () => {
  const trace = (inputRefs, output = [{ role: 'system', content: 'same visible trace' }]) => ({
    protocol: 'chat', trace: true, contextEngine: { output, inputRefs }, cacheRead: 100,
  });
  const result = analyzeCachePair(
    trace({ agentDocuments: 'private-ref-a', planTodo: 'same-todo' }),
    trace({ agentDocuments: 'private-ref-b', planTodo: 'same-todo' }, [
      { role: 'system', content: 'same visible trace' }, { role: 'assistant', content: 'new visible trace turn' },
    ]),
  );
  assert.equal(result.observation, 'trace-output-only');
  assert.equal(result.prefix, 'unknown');
  assert.equal(result.evidence.category, 'insufficient');
  assert.deepEqual(result.referenceChanges, ['agentDocuments']);
  assert.equal(JSON.stringify(result).includes('private-ref-'), false);

  const refsOnly = (id) => ({ trace: true, contextEngine: { inputRefs: { agentDocuments: id } }, cacheRead: 100 });
  const refsOnlyResult = analyzeCachePair(refsOnly('ref-a'), refsOnly('ref-b'));
  assert.equal(refsOnlyResult.observation, 'trace-output-only');
  assert.equal(refsOnlyResult.evidence.category, 'insufficient');
  assert.deepEqual(refsOnlyResult.referenceChanges, ['agentDocuments']);
  const oneMissing = analyzeCachePair(refsOnly('ref-a'), { trace: true, contextEngine: { inputRefs: {} }, cacheRead: 1 });
  assert.deepEqual(oneMissing.referenceChanges, []);
});
