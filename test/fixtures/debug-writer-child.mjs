import { DebugWriter } from '../../src/debug-writer.mjs';

const [directory, runId] = process.argv.slice(2);
const writer = new DebugWriter({ directory, runId, limits: { lockWaitMs: 2000 } });
writer.setEnabled(true);
writer.emit({ kind: 'request', protocol: 'chat', outcome: 'unchanged', edits: [] });
await writer.flush();
if (writer.status().writtenRequests !== 1) process.exitCode = 1;
console.log(JSON.stringify({ writtenRequests: writer.status().writtenRequests }));
await writer.close();
