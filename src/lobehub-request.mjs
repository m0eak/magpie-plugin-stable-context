import { protectedMarkdownLines } from './matcher.mjs';

const KNOWN_OTHER_CLIENTS = new Set([
  'aider',
  'claude-code',
  'claude-desktop',
  'codex',
  'continue',
  'cursor',
  'gemini-cli',
  'goose',
  'opencode',
  'pi',
  'zed',
]);
const GUIDE_OPEN = '<lobehub_platform_guides>';
const GUIDE_CLOSE = '</lobehub_platform_guides>';

function textOf(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map((part) => typeof part?.text === 'string' ? part.text : '').join('\n');
}

function trustedPromptTexts(body) {
  if (!body || typeof body !== 'object') return [];
  const texts = [];
  const add = (value) => {
    const text = textOf(value);
    if (text) texts.push(text);
  };

  add(body.system);
  add(body.instructions);
  for (const instruction of [body.systemInstruction, body.system_instruction]) {
    if (typeof instruction === 'string') add(instruction);
    else if (instruction && typeof instruction === 'object') add(instruction.parts);
  }
  for (const key of ['messages', 'input', 'contents']) {
    if (!Array.isArray(body[key])) continue;
    for (const message of body[key]) {
      if (!message || typeof message !== 'object') continue;
      const role = String(message.role ?? '').toLowerCase();
      if (role === 'system' || role === 'developer') {
        add(message.content ?? message.parts);
      }
    }
  }
  return texts;
}

export function hasLobeHubPlatformGuides(body) {
  return trustedPromptTexts(body).some((text) => {
    const opening = [...text.matchAll(/<lobehub_platform_guides>/g)];
    if (opening.length !== 1) return false;
    const start = opening[0].index;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    if (protectedMarkdownLines(text).has(lineStart)) return false;
    const closing = text.indexOf(GUIDE_CLOSE, start + GUIDE_OPEN.length);
    if (closing === -1 || text.indexOf(GUIDE_OPEN, start + GUIDE_OPEN.length) !== -1) return false;
    const content = text.slice(start + GUIDE_OPEN.length, closing);
    if (content.includes(GUIDE_CLOSE)) return false;
    const lines = content.split(/\r?\n/).map((line) => line.trim());
    const row = (label) => lines.findIndex((line) => line.startsWith(`| ${label} |`));
    const identity = lines.indexOf('# Identity & Current Context (pre-resolved — DO NOT look up)');
    const agentId = row('Agent ID');
    const agentName = row('Agent Name');
    const agentTitle = row('Agent Title');
    const agentDescription = row('Agent Description');
    const topicId = row('Topic ID');
    const modules = lines.indexOf('# Available Modules');
    if (!(identity >= 0 && agentId > identity && agentName > agentId && agentTitle > agentName &&
      agentDescription > agentTitle && topicId > agentDescription && modules > topicId)) return false;
    if (!/^\| Agent ID \| `?agt_[A-Za-z0-9_-]{6,}`? \|$/.test(lines[agentId])) return false;
    if (!/^\| Topic ID \| `?tpc_[A-Za-z0-9_-]{6,}`? \|$/.test(lines[topicId])) return false;
    if (!/^\| Agent Name \| .+\|$/.test(lines[agentName])) return false;
    if (!/^\| Agent Title \| .+\|$/.test(lines[agentTitle])) return false;
    if (!/^\| Agent Description \| .+\|$/.test(lines[agentDescription])) return false;
    return lines.slice(modules + 1).some((line) => /^\| `lh agent` \|/.test(line));
  });
}

export function isLobeHubRequest(body, ctx) {
  const agent = typeof ctx?.agent === 'string' ? ctx.agent.trim().toLowerCase() : '';
  if (KNOWN_OTHER_CLIENTS.has(agent)) return false;
  return hasLobeHubPlatformGuides(body);
}
