import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('offline diagnosis is reachable from the service page and its asset allowlist', async () => {
  const [html, app, service, pageModule] = await Promise.all([
    readFile(new URL('../page/service.html', import.meta.url), 'utf8'),
    readFile(new URL('../page/app.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../src/service-api.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../page/cache-diagnosis.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(html, /id="diagnosisPrevious"/);
  assert.match(html, /id="diagnosisCurrent"/);
  assert.match(html, /diagnosisPreviousFile/);
  assert.match(html, /diagnosisPreviousCache/);
  assert.match(html, /diagnosisCurrentCache/);
  assert.match(html, /<label for="diagnosisPreviousFile">/);
  assert.match(html, /<label for="diagnosisPreviousCache">/);
  assert.match(html, /<label for="diagnosisCurrentFile">/);
  assert.match(html, /<label for="diagnosisCurrentCache">/);
  assert.match(app, /initializeCacheDiagnosis/);
  assert.match(service, /'\/cache-diagnosis\.mjs'/);
  assert.match(service, /url\.pathname === '\/api\/cache-diagnosis'/);
  assert.match(pageModule, /\/api\/cache-diagnosis/);
  assert.match(pageModule, /UTF-16/);
});
