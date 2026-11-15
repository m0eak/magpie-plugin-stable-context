import test from 'node:test';
import assert from 'node:assert/strict';
import { readFilterSettings, saveFilterSettings, setServiceToken } from '../src/stats-ui.mjs';

setServiceToken('synthetic-token');
test('settings UI normalizes two, three, and four key responses and saves the document switch', async () => {
  for (const [settings, expected] of [
    [{ sessionDate: true, topicTitle: false }, { sessionDate: true, topicTitle: false, availableAgents: false, documentIndex: false }],
    [{ sessionDate: true, topicTitle: false, availableAgents: true }, { sessionDate: true, topicTitle: false, availableAgents: true, documentIndex: false }],
    [{ sessionDate: false, topicTitle: true, availableAgents: true, documentIndex: true }, { sessionDate: false, topicTitle: true, availableAgents: true, documentIndex: true }],
  ]) {
    const result = await readFilterSettings({ fetcher: async () => Response.json({ settings }) });
    assert.deepEqual({ ...result }, expected);
  }
  let body;
  const saved = await saveFilterSettings({ documentIndex: true }, { fetcher: async (_url, init) => {
    body = JSON.parse(init.body);
    return Response.json({ settings: { sessionDate: true, topicTitle: true, availableAgents: false, documentIndex: true } });
  } });
  assert.deepEqual(body, { documentIndex: true });
  assert.equal(saved.documentIndex, true);
  await assert.rejects(readFilterSettings({ fetcher: async () => Response.json({ settings: { sessionDate: true, topicTitle: 'yes' } }) }));
});
