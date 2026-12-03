import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(import.meta.dirname, '..', 'src', 'components');
const sources = readdirSync(dir)
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => ({ f, text: readFileSync(join(dir, f), 'utf8') }));

describe('SN-030 narrator-only UI', () => {
  it('has no function or RPG components', () => {
    for (const f of ['ToolsPanel.tsx', 'RpgSchemaEditor.tsx', 'ToolResultCards.tsx']) {
      expect(existsSync(join(dir, f))).toBe(false);
    }
  });

  it('exposes no function, tool-calling or RPG copy', () => {
    const banned = /tool calling|function call|RPG mechanics|no functions|Cast & sheets|ToolsPanel|RpgSchemaEditor|ToolResultCards|Supports function/i;
    for (const { f, text } of sources) expect(text, f).not.toMatch(banned);
  });

  it('does not offer obsolete prompt fields or automatic packaging', () => {
    const prompts = sources.find((s) => s.f === 'PromptsPanel.tsx')!.text;
    expect(prompts).not.toMatch(/functionsFirst|finalRound|'rpg'/);
    const memory = sources.find((s) => s.f === 'MemoryPanel.tsx')!.text;
    expect(memory).not.toMatch(/Package automatically|setMemory\(\{ auto/);
    expect(memory).toMatch(/Package now/);
  });
});
