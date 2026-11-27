export function firstTextDifference(previous, current) {
  const end = Math.min(previous.length, current.length);
  let offset = 0;
  while (offset < end && previous.charCodeAt(offset) === current.charCodeAt(offset)) offset += 1;
  return offset === end && previous.length === current.length ? null : offset;
}

const validCount = (value) => Number.isSafeInteger(value) && value >= 0;

export function classifyCacheEvidence({
  prefix,
  previousCached,
  currentCached,
  comparable = true,
  routeChanged = false,
}) {
  const cachedDelta = validCount(previousCached) && validCount(currentCached)
    ? currentCached - previousCached
    : null;
  let category = 'insufficient';
  if (comparable && prefix === 'changed') {
    category = 'prefix-change';
  } else if (comparable && (prefix === 'unchanged' || prefix === 'append-only')) {
    if (cachedDelta !== null && cachedDelta < 0) category = 'upstream-candidate';
    else if (cachedDelta !== null) category = 'no-regression';
  }
  return { category, prefix, cachedDelta, routeChanged };
}

export const CACHE_EVIDENCE_PRIORITY = Object.freeze({
  'prefix-change': 0,
  'upstream-candidate': 1,
  insufficient: 2,
  'no-regression': 3,
});

const PROTOCOLS = new Set(['chat', 'responses', 'anthropic', 'gemini']);
const MAX_SAMPLE_CHARS = 2 * 1024 * 1024;
const MAX_DEPTH = 32;
const MAX_NODES = 50_000;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const OTHER_CLIENTS = new Set(['aider', 'claude-code', 'claude-desktop', 'codex', 'continue', 'cursor', 'gemini-cli', 'goose', 'opencode', 'pi', 'zed']);
const TRACE_REFERENCE_NAMES = new Set(['agentDocuments', 'planTodo']);

function checkBounds(value) {
  let nodes = 0;
  const visit = (node, depth) => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) throw new TypeError('sample-too-complex');
    if (Array.isArray(node)) for (const child of node) visit(child, depth + 1);
    else if (isRecord(node)) for (const child of Object.values(node)) visit(child, depth + 1);
  };
  visit(value, 0);
}

function inferProtocol(body) {
  const candidates = [];
  if (Array.isArray(body?.messages) && body?.system === undefined && (body?.anthropic_version || body?.max_tokens === undefined)) candidates.push(body?.anthropic_version ? 'anthropic' : 'chat');
  if (typeof body?.instructions === 'string' || Array.isArray(body?.input) || typeof body?.input === 'string' && body.input.length > 0) candidates.push('responses');
  if (body?.system !== undefined) candidates.push('anthropic');
  if (body?.contents !== undefined || body?.systemInstruction !== undefined || body?.system_instruction !== undefined) candidates.push('gemini');
  return candidates.length === 1 ? candidates[0] : null;
}

function guideIdentity(body) {
  const found = new Set();
  const visit = (value) => {
    if (typeof value === 'string') {
      for (const match of value.matchAll(/\| Topic ID \| `?(tpc_[A-Za-z0-9_-]{6,})`? \|/g)) found.add(match[1]);
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (isRecord(value)) Object.values(value).forEach(visit);
  };
  visit(body);
  return found.size === 1 ? [...found][0] : found.size ? '__conflict__' : null;
}

function cacheValue(sample, wrapper) {
  const usage = wrapper.usage ?? wrapper.usageMetadata ?? wrapper.body?.usageMetadata ?? wrapper.metadata?.usage ?? wrapper.metadata?.usageMetadata;
  const value = sample.cacheRead ?? wrapper.cache_read ?? usage?.cacheRead ?? usage?.cache_read
    ?? usage?.cachedTokens ?? usage?.cached_tokens ?? usage?.cache_read_input_tokens
    ?? usage?.prompt_cache_hit_tokens ?? usage?.cachedContentTokenCount
    ?? usage?.prompt_tokens_details?.cached_tokens ?? usage?.input_tokens_details?.cached_tokens
    ?? wrapper.metadata?.cacheRead ?? wrapper.metadata?.cache_read;
  return value === undefined ? null : value;
}

export function normalizeCacheSample(input) {
  let sample = input;
  if (typeof sample === 'string') {
    if (new TextEncoder().encode(sample).byteLength > MAX_SAMPLE_CHARS) throw new TypeError('sample-too-large');
    try { sample = JSON.parse(sample); } catch { throw new TypeError('invalid-json'); }
  }
  if (!isRecord(sample)) throw new TypeError('sample-object-required');
  checkBounds(sample);
  if (Buffer.byteLength(JSON.stringify(sample), 'utf8') > MAX_SAMPLE_CHARS) throw new TypeError('sample-too-large');
  const wrapper = sample;
  let protocol = wrapper.protocol;
  let body = wrapper.body;
  let trace = wrapper.trace === true || wrapper.observation === 'trace';
  let truncated = wrapper.truncated === true || wrapper.partial === true;
  const hasTraceInputRefs = isRecord(wrapper.contextEngine) && isRecord(wrapper.contextEngine.inputRefs);
  if (isRecord(wrapper.contextEngine) && (Array.isArray(wrapper.contextEngine.output) || hasTraceInputRefs)) trace = true;
  const traceInputRefs = isRecord(wrapper.contextEngine) && isRecord(wrapper.contextEngine.inputRefs)
    ? Object.fromEntries([...TRACE_REFERENCE_NAMES].filter((name) => typeof wrapper.contextEngine.inputRefs[name] === 'string' && wrapper.contextEngine.inputRefs[name].length > 0)
      .map((name) => [name, wrapper.contextEngine.inputRefs[name]]))
    : {};
  if (body === undefined && isRecord(wrapper.contextEngine)
    && (Array.isArray(wrapper.contextEngine.output) || hasTraceInputRefs)) {
    body = Array.isArray(wrapper.contextEngine.output) ? { messages: wrapper.contextEngine.output } : {};
    protocol = protocol || 'chat';
    trace = true;
  }
  if (body === undefined) {
    body = sample;
    protocol = protocol || inferProtocol(body);
  }
  if (!protocol) protocol = inferProtocol(body);
  if (!PROTOCOLS.has(protocol) || !isRecord(body)) throw new TypeError('unsupported-or-ambiguous-protocol');
  if (body === sample && !inferProtocol(body)) throw new TypeError('unsupported-or-ambiguous-protocol');
  if (!validRequestBody(protocol, body) && !(trace && body && Object.keys(body).length === 0 && hasTraceInputRefs)) throw new TypeError('incomplete-or-invalid-request');
  const metadata = { ...wrapper, ...(isRecord(wrapper.metadata) ? wrapper.metadata : {}) };
  const explicitTopic = [metadata.topicId, metadata.topic_id, metadata.topicID].filter((value) => typeof value === 'string' && value);
  const guideTopic = guideIdentity(body);
  const topics = new Set([...explicitTopic, ...(guideTopic && guideTopic !== '__conflict__' ? [guideTopic] : [])]);
  const topicConflict = guideTopic === '__conflict__' || topics.size > 1;
  return {
    protocol, body, trace, truncated, topicConflict, traceInputRefs,
    topicId: topics.size === 1 ? [...topics][0] : null,
    sessionId: [metadata.sessionId, metadata.session_id, metadata.conversationId, metadata.conversation_id].find((value) => typeof value === 'string' && value) ?? null,
    client: [metadata.client, metadata.agent, metadata.clientName].find((value) => typeof value === 'string' && value) ?? null,
    route: [metadata.route, metadata.model, metadata.provider].filter((value) => typeof value === 'string').join('/'),
    cacheRead: cacheValue(sample, wrapper),
  };
}

function validRequestBody(protocol, body) {
  const textIn = (value) => {
    if (typeof value === 'string') return value.length > 0;
    if (Array.isArray(value)) return value.some((part) => isRecord(part) && typeof part.text === 'string' && part.text.length > 0);
    return false;
  };
  if (protocol === 'chat' || protocol === 'anthropic') {
    if (!Array.isArray(body.messages) || !body.messages.length || body.messages.some((message) => !isRecord(message) || typeof message.role !== 'string')) return false;
    return body.messages.some((message) => textIn(message.content)) || textIn(body.system);
  }
  if (protocol === 'responses') {
    if (typeof body.input === 'string') return body.input.length > 0 || textIn(body.instructions);
    if (Array.isArray(body.input)) return body.input.length > 0 && (textIn(body.instructions) || body.input.some((item) => isRecord(item) && textIn(item.content ?? item.text)));
    return textIn(body.instructions);
  }
  if (protocol === 'gemini') {
    const contents = Array.isArray(body.contents) && body.contents.some((item) => isRecord(item) && Array.isArray(item.parts) && item.parts.some((part) => isRecord(part) && typeof part.text === 'string' && part.text.length > 0));
    const instruction = body.systemInstruction ?? body.system_instruction;
    const system = isRecord(instruction) && Array.isArray(instruction.parts) && instruction.parts.some((part) => isRecord(part) && typeof part.text === 'string' && part.text.length > 0);
    return contents || system;
  }
  return false;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}
function equal(a, b) { return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)); }
const pointer = (path, key) => `${path}/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`;

function deepDifference(previous, current, path) {
  if (equal(previous, current)) return null;
  if (typeof previous === 'string' && typeof current === 'string') {
    const leaf = path.slice(path.lastIndexOf('/') + 1);
    return ['content', 'text', 'instructions', 'system'].includes(leaf)
      ? { path, kind: 'text', offset: firstTextDifference(previous, current) }
      : { path, kind: 'structure', offset: null };
  }
  if (Array.isArray(previous) && Array.isArray(current)) {
    const shared = Math.min(previous.length, current.length);
    for (let i = 0; i < shared; i += 1) {
      const difference = deepDifference(previous[i], current[i], pointer(path, i));
      if (difference) return difference;
    }
    if (previous.length !== current.length) return { path: pointer(path, shared), kind: 'structure', offset: null };
    return null;
  }
  if (isRecord(previous) && isRecord(current)) {
    const keys = [...new Set([...Object.keys(previous), ...Object.keys(current)])].sort();
    for (const key of keys) {
      if (!(key in previous) || !(key in current)) return { path: pointer(path, key), kind: 'structure', offset: null };
      const difference = deepDifference(previous[key], current[key], pointer(path, key));
      if (difference) return difference;
    }
    return null;
  }
  return { path, kind: 'structure', offset: null };
}

function compareSequence(previous, current, path) {
  const shared = Math.min(previous.length, current.length);
  for (let i = 0; i < shared; i += 1) {
    const difference = deepDifference(previous[i], current[i], pointer(path, i));
    if (difference) return { prefix: 'changed', firstDifference: difference };
  }
  if (previous.length !== current.length) return previous.length < current.length
    ? { prefix: 'append-only', firstDifference: null }
    : { prefix: 'changed', firstDifference: { path: pointer(path, current.length), kind: 'structure', offset: null } };
  return { prefix: 'unchanged', firstDifference: null };
}

function promptComponents(protocol, body) {
  if (protocol === 'chat') return { tools: body.tools ?? [], messages: body.messages };
  if (protocol === 'anthropic') return { system: body.system ?? [], tools: body.tools ?? [], messages: body.messages };
  if (protocol === 'responses') return { instructions: body.instructions ?? '', tools: body.tools ?? [], input: body.input ?? [] };
  return { systemInstruction: body.systemInstruction ?? body.system_instruction ?? {}, tools: body.tools ?? [], contents: body.contents ?? [] };
}

function hasReferencedContext(protocol, body) {
  if (body.previous_response_id || body.cachedContent || body.cached_content) return true;
  const containers = protocol === 'chat' || protocol === 'anthropic' ? body.messages
    : protocol === 'responses' ? (Array.isArray(body.input) ? body.input : []) : body.contents;
  if (!Array.isArray(containers)) return false;
  return containers.some((item) => {
    if (!isRecord(item)) return false;
    const content = item.content ?? item.parts;
    const parts = Array.isArray(content) ? content : [content];
    const hasReference = parts.some((part) => isRecord(part) && Object.keys(part).some((key) => /ref|file_id|uri/i.test(key)));
    const hasText = parts.some((part) => typeof part === 'string' && part.length > 0
      || isRecord(part) && typeof (part.text ?? part.input_text) === 'string' && (part.text ?? part.input_text).length > 0);
    return hasReference && !hasText;
  });
}

function compareBodies(protocol, previous, current) {
  const left = promptComponents(protocol, previous);
  const right = promptComponents(protocol, current);
  for (const key of Object.keys(left)) {
    if (!equal(left[key], right[key])) {
      if (Array.isArray(left[key]) && Array.isArray(right[key]) && ['messages', 'input', 'contents'].includes(key)) {
        const result = compareSequence(left[key], right[key], `/${key}`);
        if (result.prefix !== 'unchanged') return result;
      }
      const difference = deepDifference(left[key], right[key], `/${key}`);
      return { prefix: 'changed', firstDifference: difference };
    }
  }
  return { prefix: 'unchanged', firstDifference: null };
}

function metadataChanges(protocol, previous, current) {
  const promptKeys = protocol === 'chat' ? ['messages', 'tools']
    : protocol === 'anthropic' ? ['messages', 'tools', 'system']
      : protocol === 'responses' ? ['input', 'tools', 'instructions']
        : ['contents', 'tools', 'systemInstruction', 'system_instruction'];
  return [...new Set([...Object.keys(previous), ...Object.keys(current)])]
    .filter((key) => !promptKeys.includes(key) && !['cacheRead', 'cache_read', 'cached_tokens', 'usage', 'metadata', 'sessionId', 'session_id', 'topicId', 'topic_id'].includes(key) && !equal(previous[key], current[key]))
    .sort();
}

function topLevelTextDifference(protocol, previous, current) {
  const components = promptComponents(protocol, previous);
  const next = promptComponents(protocol, current);
  for (const key of Object.keys(components)) {
    const difference = deepDifference(components[key], next[key], `/${key}`);
    if (difference?.kind === 'text') return difference;
  }
  return null;
}

export function analyzeCachePair(previousInput, currentInput) {
  try {
    return compareCacheSamples(normalizeCacheSample(previousInput), normalizeCacheSample(currentInput));
  } catch (error) {
    return { compatible: false, reason: error.message, observation: 'unknown', evidence: classifyCacheEvidence({ prefix: 'unknown', comparable: false }), firstDifference: null };
  }
}

export function compareCacheSamples(previous, current) {
  const incompatible = previous.protocol !== current.protocol || previous.topicConflict || current.topicConflict
    || (previous.topicId && current.topicId && previous.topicId !== current.topicId)
    || (previous.sessionId && current.sessionId && previous.sessionId !== current.sessionId);
  const routeChanged = Boolean((previous.route && current.route && previous.route !== current.route)
    || ['model', 'provider', 'route'].some((key) => !equal(previous.body[key], current.body[key])));
  const metadataChanged = incompatible ? [] : metadataChanges(previous.protocol, previous.body, current.body);
  const knownOtherClient = [previous.client, current.client].some((client) => OTHER_CLIENTS.has(client?.trim().toLowerCase()));
  const referenceChanges = incompatible ? [] : [...TRACE_REFERENCE_NAMES].filter((name) => typeof previous.traceInputRefs[name] === 'string'
    && typeof current.traceInputRefs[name] === 'string' && previous.traceInputRefs[name] !== current.traceInputRefs[name]);
  const full = !incompatible && !previous.trace && !current.trace && !previous.truncated && !current.truncated
    && !hasReferencedContext(previous.protocol, previous.body) && !hasReferencedContext(current.protocol, current.body);
  const prompt = !incompatible ? compareBodies(previous.protocol, previous.body, current.body) : { prefix: 'unknown', firstDifference: null };
  const firstDifference = full ? prompt.firstDifference : !incompatible ? topLevelTextDifference(previous.protocol, previous.body, current.body) : null;
  const comparable = full && !knownOtherClient && (metadataChanged.length === 0 || prompt.prefix === 'changed');
  const prefix = comparable ? prompt.prefix : full ? prompt.prefix : 'unknown';
  const evidence = classifyCacheEvidence({ prefix, previousCached: previous.cacheRead, currentCached: current.cacheRead, comparable, routeChanged });
  return {
    compatible: !incompatible,
    reason: incompatible ? 'pair-conflict' : null,
    observation: previous.trace || current.trace ? 'trace-output-only' : previous.truncated || current.truncated
      ? 'partial-request' : full ? 'full-request' : 'partial-request',
    protocol: previous.protocol,
    prefix,
    firstDifference,
    metadataChanged,
    referenceChanges,
    knownOtherClient,
    evidence,
    sample: { previousCached: previous.cacheRead, currentCached: current.cacheRead, routeChanged },
  };
}
