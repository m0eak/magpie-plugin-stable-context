const CATEGORY = {
  'prefix-change': ['前缀变化', 'Prefix changed'],
  'upstream-candidate': ['疑似上游因素', 'Upstream candidate'],
  insufficient: ['证据不足', 'Insufficient evidence'],
  'no-regression': ['未见绝对命中下降', 'No absolute cache-read decrease'],
};
const PREFIX = {
  changed: ['已变化', 'Changed'], 'append-only': ['仅末尾追加', 'Tail append only'],
  unchanged: ['一致', 'Unchanged'], unknown: ['未知', 'Unknown'],
};
const OBSERVATION = {
  'full-request': ['完整请求', 'Full request'], 'trace-output-only': ['Trace 局部输出', 'Trace output only'],
  'partial-request': ['部分请求', 'Partial request'], unknown: ['未知范围', 'Unknown scope'],
};
const REFERENCE = {
  agentDocuments: ['文档清单引用变化', 'Document list reference changed'],
  planTodo: ['待办引用变化', 'Todo reference changed'],
};
const SWITCH = {
  sessionDate: ['移除日期行', 'Remove date lines'], topicTitle: ['移除话题标题', 'Remove topic title'],
  availableAgents: ['固定助手列表', 'Stabilize agent list'], documentIndex: ['固定文档索引', 'Stabilize document index'],
};

export function initializeCacheDiagnosis({ token, isChinese = () => false, fetcher = fetch } = {}) {
  const byId = (id) => document.getElementById(id);
  const earlier = byId('diagnosisPrevious');
  const later = byId('diagnosisCurrent');
  const earlierFile = byId('diagnosisPreviousFile');
  const laterFile = byId('diagnosisCurrentFile');
  const earlierCache = byId('diagnosisPreviousCache');
  const laterCache = byId('diagnosisCurrentCache');
  const run = byId('diagnosisRun');
  const status = byId('diagnosisStatus');
  const result = byId('diagnosisResult');
  const history = byId('diagnosisHistory');
  if (!earlier || !later || !run || !status || !result || !history) return null;
  const text = (zh, en) => isChinese() ? zh : en;
  const readSample = async (textarea, fileInput) => {
    const file = fileInput.files?.[0];
    if (file) {
      if (file.size > 2 * 1024 * 1024) throw new Error(text('单份文件不能超过 2 MiB。', 'Each file must be at most 2 MiB.'));
      return file.text();
    }
    if (new TextEncoder().encode(textarea.value).byteLength > 2 * 1024 * 1024) throw new Error(text('单份样本不能超过 2 MiB。', 'Each sample must be at most 2 MiB.'));
    return textarea.value;
  };
  const addLine = (parent, label, value) => {
    const item = document.createElement('li');
    item.textContent = `${label}: ${value}`;
    parent.append(item);
  };
  const showHistory = (records) => {
    history.replaceChildren();
    let lastCategory = null;
    for (const record of records.slice(0, 100)) {
      const category = CATEGORY[record.category]?.[isChinese() ? 0 : 1] ?? record.category;
      if (record.category !== lastCategory) {
        const heading = document.createElement('li');
        const strong = document.createElement('strong');
        strong.textContent = category;
        heading.append(strong);
        history.append(heading);
        lastCategory = record.category;
      }
      const item = document.createElement('li');
      const delta = record.cachedDelta === null ? text('cache read 缺失', 'cache read missing') : `Δ ${record.cachedDelta}`;
      const refs = (record.referenceChanges ?? []).map((name) => REFERENCE[name]?.[isChinese() ? 0 : 1]).filter(Boolean);
      const switchLabel = SWITCH[record.suggestedSwitch]?.[isChinese() ? 0 : 1];
      const location = record.path && `${record.path}${record.offset === null ? '' : `:${record.offset}`}`;
      item.textContent = [record.createdAt, record.protocol, delta, switchLabel, ...refs, location].filter(Boolean).join(' · ');
      history.append(item);
    }
    if (!records.length) history.textContent = text('尚无诊断记录。', 'No diagnosis records yet.');
  };
  const refreshHistory = async () => {
    const response = await fetcher('./api/cache-diagnosis', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    if (!response.ok) throw new Error('history-unavailable');
    showHistory((await response.json()).records ?? []);
  };
  const render = (payload) => {
    result.replaceChildren();
    const record = payload.record;
    const category = CATEGORY[record.category]?.[isChinese() ? 0 : 1] ?? record.category;
    const prefix = PREFIX[record.prefix]?.[isChinese() ? 0 : 1] ?? record.prefix;
    addLine(result, text('判定', 'Finding'), `${category} · ${prefix}`);
    addLine(result, text('采样范围', 'Observed scope'), OBSERVATION[record.observation]?.[isChinese() ? 0 : 1] ?? text('未知范围', 'Unknown scope'));
    const references = (record.referenceChanges ?? []).map((name) => REFERENCE[name]?.[isChinese() ? 0 : 1]).filter(Boolean);
    if (references.length) addLine(result, text('Trace 引用线索', 'Trace reference clues'), references.join('、'));
    addLine(result, text('绝对 cache read 变化', 'Absolute cache-read delta'), record.cachedDelta === null ? text('缺失（未当作 0）', 'missing (not treated as zero)') : String(record.cachedDelta));
    if (record.routeChanged) addLine(result, text('路由', 'Route'), text('两次路由标记不同', 'Route metadata differs'));
    if (payload.metadataChanged?.length) addLine(result, text('非前缀请求字段变化', 'Non-prefix request fields changed'), payload.metadataChanged.join(', '));
    if (record.path) addLine(result, text('首处差异', 'First difference'), `${record.path}${record.offset === null ? '' : ` · UTF-16 ${record.offset}`}${record.differenceKind === 'structure' ? ` · ${text('结构字段', 'structural field')}` : ''}`);
    if (record.suggestedSwitch) addLine(result, text('可检查的过滤开关', 'Filter switch to review'), SWITCH[record.suggestedSwitch]?.[isChinese() ? 0 : 1] ?? record.suggestedSwitch);
    addLine(result, text('按当前设置模拟过滤', 'Simulation with current settings'), payload.simulationAvailable
      ? `${text('处理后前缀', 'Prefix after filtering')}: ${PREFIX[record.simulatedPrefix]?.[isChinese() ? 0 : 1] ?? record.simulatedPrefix}`
      : text('不可用：来源未确认或样本不完整', 'Unavailable: source not confirmed or sample incomplete'));
    if (record.suggestedSwitch && payload.suggestedSimulationPrefix !== 'unknown') {
      const difference = payload.suggestedSimulationDifference;
      addLine(result, text('临时启用建议开关后的模拟', 'Simulation with suggested switch temporarily enabled'), `${PREFIX[payload.suggestedSimulationPrefix]?.[isChinese() ? 0 : 1] ?? payload.suggestedSimulationPrefix}${difference ? ` · ${difference.path}${difference.offset === null ? '' : `:${difference.offset}`}` : ''}`);
    }
    if (payload.simulationAvailable) {
      const difference = payload.simulationDifference;
      addLine(result, text('当前设置下首处剩余差异', 'First remaining difference with current settings'), difference
        ? `${difference.path}${difference.offset === null ? '' : ` · UTF-16 ${difference.offset}`}${difference.kind === 'structure' ? ` · ${text('结构字段', 'structural field')}` : ''}`
        : text('无可见差异', 'No visible difference'));
    }
    if (!payload.compatible) addLine(result, text('无法完整比较', 'Full comparison unavailable'), payload.reason === 'pair-conflict'
      ? text('协议、话题或会话标识冲突；请手动确认配对。', 'Protocol, topic, or session identifiers conflict; verify the manual pairing.')
      : text('样本结构不完整或无法识别。', 'Sample structure is incomplete or unsupported.'));
  };
  run.addEventListener('click', async () => {
    run.disabled = true;
    status.textContent = text('正在比较…', 'Comparing…');
    result.replaceChildren();
    try {
      const prepare = async (textarea, file, cacheInput) => {
        const parsed = JSON.parse(await readSample(textarea, file));
        if (cacheInput.value !== '') {
          const cacheRead = Number(cacheInput.value);
          if (!Number.isSafeInteger(cacheRead) || cacheRead < 0) throw new Error(text('cache read 必须是非负整数。', 'Cache read must be a non-negative integer.'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ...parsed, cacheRead };
          return { body: parsed, cacheRead };
        }
        return parsed;
      };
      const previous = await prepare(earlier, earlierFile, earlierCache);
      const current = await prepare(later, laterFile, laterCache);
      const response = await fetcher('./api/cache-diagnosis', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ previous, current }), cache: 'no-store',
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'diagnosis-failed');
      render(payload);
      await refreshHistory();
      status.textContent = text('诊断摘要已保存；未保存样本正文。', 'Summary saved; sample bodies were not stored.');
    } catch (error) {
      status.textContent = error instanceof SyntaxError || error.message === 'invalid-json'
        ? text('JSON 无法解析。', 'Could not parse JSON.')
        : error.message === 'invalid-sample'
          ? text('样本格式无法识别，请导入完整请求或 LobeHub trace。', 'Import a complete request or a LobeHub trace.')
        : error.message === 'history-unavailable'
          ? text('摘要历史不可用。', 'Summary history is unavailable.')
          : error.message || text('诊断失败，请检查两份输入。', 'Diagnosis failed; check both samples.');
    } finally { run.disabled = false; }
  });
  void refreshHistory().catch(() => { history.textContent = text('摘要历史暂不可用。', 'Summary history is unavailable.'); });
  return { refreshHistory };
}
