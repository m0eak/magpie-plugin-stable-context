import test from 'node:test';
import assert from 'node:assert/strict';
import { isLobeHubRequest } from '../src/lobehub-request.mjs';
import { filterRequest } from '../src/protocols.mjs';
import { createRequestHook } from '../src/request.hooks.mjs';
import { COMPLETE_AGENT_MANAGEMENT_CONTEXT } from './fixtures/agent-management-context.mjs';

import { LOBEHUB_PLATFORM_GUIDE as guide } from './fixtures/lobehub-platform.mjs';
const index = (suffix = 'one') => `<agent_documents_index>\nUser-created docs, when present, are listed below — use readDocument(id) for full content.\nWeb-crawled docs are available but omitted here — call listDocuments(sourceType='web') to discover them.\n\nTITLE ID SIZE UPDATED\n${suffix} doc-1 100 2026-01-01\n</agent_documents_index>`;
const body = (protocol, text) => protocol === 'chat' ? { messages: [{ role: 'system', content: guide }, { role: 'user', content: text }] }
  : protocol === 'responses' ? { instructions: guide, input: [{ role: 'user', content: text }] }
  : protocol === 'anthropic' ? { system: guide, messages: [{ role: 'user', content: text }] }
  : { systemInstruction: { parts: [{ text: guide }] }, contents: [{ role: 'user', parts: [{ text }] }] };
const options = { documentIndex: true, lobeHubRequest: true, sessionDate: false, topicTitle: false, availableAgents: false };

test('document index replacement is stable, independent, and idempotent across four protocols', () => {
  for (const protocol of ['chat', 'responses', 'anthropic', 'gemini']) {
    const a = filterRequest(body(protocol, index('title-A 10k 2026-01-01')), protocol, options);
    const b = filterRequest(body(protocol, index('title-B 11k 2026-02-01')), protocol, options);
    assert.equal(a.agentDocumentsReplacedBlocks, 1, protocol);
    assert.equal(b.agentDocumentsReplacedBlocks, 1, protocol);
    assert.deepEqual(a.body, b.body, protocol);
    assert.equal(a.agentDocumentsMatchedRequests, 1, protocol);
    assert.deepEqual(Object.keys(a.body), Object.keys(b.body), protocol);
    const roleSeq = (value) => value.messages?.map((m) => m.role) ?? value.input?.map((m) => m.role ?? m.type) ?? value.contents?.map((m) => m.role);
    assert.deepEqual(roleSeq(a.body), roleSeq(b.body), protocol);
    assert.equal(filterRequest(a.body, protocol, options).agentDocumentsReplacedBlocks, 0, protocol);
  }
});

test('document index switch is independent and safely skips non-environment content', () => {
  const original = index();
  const off = filterRequest(body('chat', original), 'chat', { ...options, documentIndex: false });
  assert.equal(off.body.messages[1].content, original);
  for (const text of [
    `prefix ${original}`,
    `<wrapper>${original}</wrapper>`,
    `> ${original.replaceAll('\n', '\n> ')}`,
    `\`\`\`xml\n${original}\n\`\`\``,
    '<unknown>content</unknown>\n' + original,
    original + '\n' + original,
  ]) {
    const result = filterRequest(body('chat', text), 'chat', options);
    assert.equal(result.agentDocumentsReplacedBlocks, 0);
    assert.equal(result.body.messages[1].content, text);
  }
  const historical = { messages: [{ role: 'system', content: guide }, { role: 'user', content: 'prior' }, { role: 'user', content: original }] };
  assert.equal(filterRequest(historical, 'chat', options).agentDocumentsReplacedBlocks, 0);
});

test('source gate recognizes trusted guides after Topic Title removal and rejects untrusted lookalikes', () => {
  assert.equal(isLobeHubRequest({ messages: [{ role: 'system', content: guide.replace('| Topic Title | hello |\n', '') }] }, {}), true);
  assert.equal(isLobeHubRequest({ messages: [{ role: 'user', content: guide }] }, {}), false);
  assert.equal(isLobeHubRequest({ messages: [{ role: 'system', content: `\`\`\`xml\n${guide}\n\`\`\`` }] }, {}), false);
  assert.equal(isLobeHubRequest({ messages: [{ role: 'system', content: guide }] }, { agent: 'codex' }), false);
  assert.equal(isLobeHubRequest({ messages: [{ role: 'system', content: 'ordinary' }] }, {}), false);
});

test('source recognition covers each protocol envelope including text-part system prompts', () => {
  const fixtures = [
    { messages: [{ role: 'system', content: guide }] },
    { instructions: guide, input: [] },
    { system: guide, messages: [] },
    { systemInstruction: { parts: [{ text: guide }] }, contents: [] },
  ];
  for (const fixture of fixtures) assert.equal(isLobeHubRequest(fixture, {}), true);
  assert.equal(isLobeHubRequest({ messages: [{ role: 'user', content: guide }] }, { agent: 'custom-client' }), false);
});

test('unknown source causes no configuration, statistics, or debug side effects in the hook', async () => {
  const { createRequestHook } = await import('../src/request.hooks.mjs');
  let configReads = 0, statsReads = 0, debugReads = 0;
  const hook = createRequestHook({
    config: () => { configReads++; throw new Error('must not read config'); },
    store: () => { statsReads++; throw new Error('must not read stats'); },
    debugConfig: () => { debugReads++; throw new Error('must not read debug'); },
    debugWriter: () => { throw new Error('must not get writer'); },
  });
  assert.equal(await hook({ messages: [{ role: 'user', content: `<agent_documents_index>${guide}</agent_documents_index>` }] }, { protocol: 'chat' }), undefined);
  assert.deepEqual([configReads, statsReads, debugReads], [0, 0, 0]);
});

test('system type labels on non-system messages cannot authenticate a LobeHub request', async () => {
  const spoofedMessages = [
    { role: 'user', type: 'system', content: guide },
    { role: 'assistant', type: 'system', content: guide },
    { role: 'tool', type: 'system', content: guide },
    { type: 'system', content: guide },
  ];
  let configReads = 0, statsReads = 0, debugReads = 0;
  const hook = createRequestHook({
    config: () => { configReads++; throw new Error('unexpected config read'); },
    store: () => { statsReads++; throw new Error('unexpected stats read'); },
    debugConfig: () => { debugReads++; throw new Error('unexpected debug read'); },
    debugWriter: () => { throw new Error('unexpected debug writer'); },
  });

  for (const spoofed of spoofedMessages) {
    const body = {
      messages: [
        { role: 'system', content: 'Current date: 2026-11-15' },
        spoofed,
      ],
    };
    assert.equal(isLobeHubRequest(body, { protocol: 'chat' }), false);
    assert.equal(await hook(body, { protocol: 'chat' }), undefined);
  }
  assert.deepEqual([configReads, statsReads, debugReads], [0, 0, 0]);
});

test('document index filtering preserves an existing tool call/result pair byte-for-byte', () => {
  const original = body('chat', index());
  original.messages.push(
    { role: 'assistant', content: null, tool_calls: [{ id: 'call-synthetic', type: 'function', function: { name: 'readDocument', arguments: '{"id":"doc-synthetic"}' } }] },
    { role: 'tool', tool_call_id: 'call-synthetic', name: 'readDocument', content: 'document result' },
  );
  const result = filterRequest(original, 'chat', options);
  assert.equal(result.agentDocumentsReplacedBlocks, 1);
  assert.deepEqual(result.body.messages.slice(2), original.messages.slice(2));
});

test('document index replacement composes independently with available-agent replacement', () => {
  const input = (listing) => ({
    messages: [
      { role: 'system', content: guide },
      { role: 'user', content: `<user_memory>stable</user_memory>\n${COMPLETE_AGENT_MANAGEMENT_CONTEXT}\n${index(listing)}` },
      { role: 'assistant', content: 'Done.' },
    ],
  });
  const run = (listing, documentIndex, availableAgents) => filterRequest(
    input(listing),
    'chat',
    { ...options, documentIndex, availableAgents },
  );

  const both = run('dynamic title / size / date', true, true);
  assert.equal(both.agentDocumentsReplacedBlocks, 1);
  assert.equal(both.availableAgentsReplacedBlocks, 1);
  assert.deepEqual(run('different title / size / date', true, true).body, both.body);
  assert.deepEqual(run('reordered dynamic listing', true, true).body, both.body);
  assert.deepEqual(run('new and removed entries', true, true).body, both.body);
  assert.deepEqual(run('dynamic title / size / date', true, true).body, filterRequest(both.body, 'chat', { ...options, documentIndex: true, availableAgents: true }).body);

  const onlyDocuments = run('dynamic title / size / date', true, false);
  assert.equal(onlyDocuments.agentDocumentsReplacedBlocks, 1);
  assert.equal(onlyDocuments.availableAgentsReplacedBlocks, 0);
  assert.match(onlyDocuments.body.messages[1].content, /Alpha - First description/);
  assert.doesNotMatch(onlyDocuments.body.messages[1].content, /dynamic title/);

  const onlyAgents = run('dynamic title / size / date', false, true);
  assert.equal(onlyAgents.agentDocumentsReplacedBlocks, 0);
  assert.equal(onlyAgents.availableAgentsReplacedBlocks, 1);
  assert.match(onlyAgents.body.messages[1].content, /dynamic title/);
  assert.doesNotMatch(onlyAgents.body.messages[1].content, /Alpha - First description/);
});
