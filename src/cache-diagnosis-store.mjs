import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { acquireLock } from './filter-config.mjs';
import { CACHE_EVIDENCE_PRIORITY } from './cache-evidence.mjs';

const CATEGORIES = new Set(['prefix-change', 'upstream-candidate', 'insufficient', 'no-regression']);
const PROBLEM_CATEGORIES = new Set(['prefix-change', 'upstream-candidate', 'insufficient']);
const PREFIXES = new Set(['changed', 'append-only', 'unchanged', 'unknown']);
const OBSERVATIONS = new Set(['full-request', 'trace-output-only', 'partial-request', 'unknown']);
const SWITCHES = new Set(['sessionDate', 'topicTitle', 'availableAgents', 'documentIndex']);
const safeInteger = (value) => Number.isSafeInteger(value) && value >= 0;
const MAX_HISTORY_BYTES = 256 * 1024;
const HISTORY_FIELDS = ['id', 'createdAt', 'category', 'prefix', 'observation', 'protocol', 'cachedDelta', 'routeChanged', 'path', 'offset', 'differenceKind', 'suggestedSwitch', 'simulatedPrefix'].sort();
const HISTORY_FIELDS_WITH_REFS = [...HISTORY_FIELDS, 'referenceChanges'].sort();

export function safeCacheDiagnosisSummary(value, { preserveIdentity = false } = {}) {
  if (!value || !CATEGORIES.has(value.category) || !PREFIXES.has(value.prefix) || !OBSERVATIONS.has(value.observation)) return null;
  const allowedPath = typeof value.path === 'string' && /^\/(?:messages|input|contents|system|instructions|systemInstruction|system_instruction|tools)(?:\/(?:[0-9]+|content|text|parts|role|type|name|function|description|parameters|function_call|function_call_output))*$/.test(value.path)
    ? value.path.slice(0, 180) : null;
  return Object.freeze({
    id: preserveIdentity && typeof value.id === 'string' && /^[a-f0-9-]{36}$/.test(value.id) ? value.id : randomUUID(),
    createdAt: preserveIdentity && typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt))
      ? value.createdAt : new Date().toISOString(),
    category: value.category,
    prefix: value.prefix,
    observation: value.observation,
    protocol: ['chat', 'responses', 'anthropic', 'gemini'].includes(value.protocol) ? value.protocol : 'unknown',
    cachedDelta: Number.isSafeInteger(value.cachedDelta) ? value.cachedDelta : null,
    routeChanged: value.routeChanged === true,
    path: allowedPath,
    offset: safeInteger(value.offset) ? value.offset : null,
    differenceKind: value.differenceKind === 'text' || value.differenceKind === 'structure' ? value.differenceKind : null,
    suggestedSwitch: SWITCHES.has(value.suggestedSwitch) ? value.suggestedSwitch : null,
    simulatedPrefix: PREFIXES.has(value.simulatedPrefix) ? value.simulatedPrefix : 'unknown',
    referenceChanges: Array.isArray(value.referenceChanges)
      ? [...new Set(value.referenceChanges.filter((name) => name === 'agentDocuments' || name === 'planTodo'))]
      : [],
  });
}

export class CacheDiagnosisStore {
  constructor({ dataDir, maxRecords = 100 } = {}) {
    if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 500) throw new TypeError('Invalid diagnosis history limit.');
    this.path = dataDir ? join(dataDir, 'cache-diagnoses.json') : null;
    this.maxRecords = maxRecords;
    this.records = [];
    this.writeQueue = Promise.resolve();
  }

  async #withLock(callback) {
    const directory = dirname(this.path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700).catch(() => {});
    const release = await acquireLock(`${this.path}.diagnosis.lock`);
    try {
      return await callback();
    } finally { await release(); }
  }

  async #readLatest() {
    try {
      const info = await stat(this.path);
      if (info.size > MAX_HISTORY_BYTES) throw new Error('history-too-large');
      const parsed = JSON.parse(await readFile(this.path, 'utf8'));
      if (!Array.isArray(parsed)) throw new Error('invalid-history');
      if (parsed.some((record) => {
        if (!record || !/^[a-f0-9-]{36}$/.test(record.id) || !Number.isFinite(Date.parse(record.createdAt))) return true;
        const fields = Object.keys(record).sort();
        if (JSON.stringify(fields) !== JSON.stringify(HISTORY_FIELDS) && JSON.stringify(fields) !== JSON.stringify(HISTORY_FIELDS_WITH_REFS)) return true;
        return safeCacheDiagnosisSummary(record, { preserveIdentity: true }) === null;
      })) throw new Error('invalid-history');
      return this.#retain(parsed.map((record) => safeCacheDiagnosisSummary(record, { preserveIdentity: true })));
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  async list() {
    if (!this.path) return this.#sort(this.records);
    return this.#withLock(async () => {
      this.records = await this.#readLatest();
      return this.#sort(this.records);
    });
  }

  #sort(records) {
    return records.map((record) => ({ ...record })).sort((a, b) => CACHE_EVIDENCE_PRIORITY[a.category] - CACHE_EVIDENCE_PRIORITY[b.category]
      || (a.category === 'prefix-change' ? Number(b.cachedDelta < 0) - Number(a.cachedDelta < 0) : 0)
      || b.createdAt.localeCompare(a.createdAt));
  }

  #retain(records) {
    const categoryLimit = Math.min(50, this.maxRecords);
    const newest = (items) => items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, categoryLimit);
    const problems = newest(records.filter((record) => PROBLEM_CATEGORIES.has(record.category)));
    const normal = newest(records.filter((record) => record.category === 'no-regression'));
    return [...problems, ...normal].slice(0, this.maxRecords);
  }

  async add(value) {
    const record = safeCacheDiagnosisSummary(value);
    if (!record) throw new TypeError('Invalid diagnosis summary.');
    this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
      if (!this.path) {
        this.records = this.#retain([record, ...this.records.filter((item) => item.id !== record.id)]);
        return;
      }
      await this.#withLock(async () => {
        const latest = await this.#readLatest();
        const next = this.#retain([record, ...latest.filter((item) => item.id !== record.id)]);
        await this.#persist(next);
        this.records = next;
      });
    });
    await this.writeQueue;
    return { ...record };
  }

  async #persist(records) {
    if (!this.path) return;
    const directory = dirname(this.path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700).catch(() => {});
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      const contents = `${JSON.stringify(records)}\n`;
      if (Buffer.byteLength(contents, 'utf8') > MAX_HISTORY_BYTES) throw new Error('history-too-large');
      await writeFile(temporary, contents, { mode: 0o600, flag: 'wx' });
      await rename(temporary, this.path);
      await chmod(this.path, 0o600).catch(() => {});
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }
}
