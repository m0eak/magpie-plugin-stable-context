export const LOBEHUB_PLATFORM_GUIDE = `<lobehub_platform_guides>\n\n# Identity & Current Context (pre-resolved — DO NOT look up)\n\nThe following are platform-provided facts.\n\n| Field | Value |\n|-------|-------|\n| Agent ID | \x60agt_1234567890\x60 |\n| Agent Name | Fixture |\n| Agent Title | Fixture |\n| Agent Description | synthetic |\n| Topic ID | \x60tpc_1234567890\x60 |\n\n# LobeHub Platform CLI\n\n# Available Modules\n\n| Module | Description | Reference |\n|--------|-------------|-----------|\n| \x60lh agent\x60 | Agent management | \x60references/agent\x60 |\n</lobehub_platform_guides>`;

export function withLobeHubGuide(body) {
  const copy = structuredClone(body);
  if (Array.isArray(copy.messages)) {
    const system = copy.messages.find((message) => message.role === 'system' || message.role === 'developer');
    if (system) system.content = Array.isArray(system.content) ? [...system.content, { type: 'text', text: LOBEHUB_PLATFORM_GUIDE }] : `${LOBEHUB_PLATFORM_GUIDE}\n${system.content ?? ''}`;
    else copy.messages.unshift({ role: 'system', content: LOBEHUB_PLATFORM_GUIDE });
  } else if (typeof copy.system === 'string') copy.system = `${LOBEHUB_PLATFORM_GUIDE}\n${copy.system}`;
  else if (typeof copy.instructions === 'string') copy.instructions = `${LOBEHUB_PLATFORM_GUIDE}\n${copy.instructions}`;
  else if (typeof copy.system === 'string') copy.system = `${LOBEHUB_PLATFORM_GUIDE}\n${copy.system}`;
  else {
    const key = copy.systemInstruction ? 'systemInstruction' : copy.system_instruction ? 'system_instruction' : 'systemInstruction';
    const instruction = copy[key];
    if (typeof instruction === 'string') copy[key] = `${instruction}\n${LOBEHUB_PLATFORM_GUIDE}`;
    else if (instruction && Array.isArray(instruction.parts)) copy[key] = { ...instruction, parts: [...instruction.parts, { text: LOBEHUB_PLATFORM_GUIDE }] };
    else copy[key] = { parts: [{ text: LOBEHUB_PLATFORM_GUIDE }] };
  }
  return copy;
}
