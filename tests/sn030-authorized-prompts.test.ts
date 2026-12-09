import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, FULL_STORYTELLER_PROMPT, SN030_PREV_STORYTELLER, SN030_PREV_SYSTEM, defaultPlay } from '../src/core/defaults.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { parseStory } from '../src/core/storage.ts';
import { createSampleStory } from './fixtures.ts';

type Sub = { id: string; count: number; from: string; to: string };
const read = (f: string) => readFileSync(new URL(`./reference/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const subs = JSON.parse(read('substitutions.json')) as { storyteller: Sub[]; core: Sub[] };

function apply(source: string, list: Sub[]): string {
  let out = source;
  for (const s of list) {
    expect(out.split(s.from).length - 1, `${s.id} occurrences`).toBe(s.count);
    out = out.split(s.from).join(s.to);
  }
  return out;
}

describe('authorized full presets', () => {
  it.each([
    ['system', 'authorized-storyteller.txt', 'storyteller'],
    ['narrator', 'authorized-core.txt', 'core'],
  ] as const)('%s full preset equals its source after only the enumerated substitutions', (key, file, list) => {
    const expected = apply(read(file), subs[list]);
    const preset = key === 'system' ? DEFAULT_PROMPTS.system : FULL_STORYTELLER_PROMPT;
    expect(preset.replace(/\r\n/g, '\n')).toBe(expected);
  });

  it('keeps no source-only operational markers', () => {
    for (const p of [DEFAULT_PROMPTS.system, FULL_STORYTELLER_PROMPT, DEFAULT_PROMPTS.narrator]) {
      expect(p).not.toMatch(/<instruction>|<mode>|<ooc>|characterName|Prompt Guideline|Prompt Reminder|\*\*Tools\*\*|\btool(s| call)/i);
    }
  });

  const send = (input: string, mutate?: (s: ReturnType<typeof createSampleStory>) => void) => {
    const s = createSampleStory();
    s.prompts = { ...DEFAULT_PROMPTS };
    mutate?.(s);
    const r = buildRequest(s, DEFAULT_SETTINGS, input);
    if (!r.ok) throw new Error(r.reason);
    return r.body;
  };

  it('sends both prompts in the outgoing system message and only text', () => {
    const body = send('I open the window.', (s) => { s.prompts.narrator = FULL_STORYTELLER_PROMPT; });
    const sys = body.messages[0]!.content!;
    expect(sys).toContain(DEFAULT_PROMPTS.system.trim());
    expect(sys).toContain(FULL_STORYTELLER_PROMPT.trim());
    expect(sys).toMatch(/knowledge/i);
    for (const k of ['tools', 'tool_choice', 'functions', 'function_call']) expect(k in body).toBe(false);
    expect(body.messages.every((m) => m.role === 'system' || m.role === 'user' || m.role === 'assistant')).toBe(true);
  });

  it('frames OOC and normal input differently in the real payload', () => {
    const ooc = send('[OOC: skip ahead]').messages.at(-1)!.content!;
    const normal = send('I open the window.').messages.at(-1)!.content!;
    expect(ooc).toContain('[OOC: skip ahead]');
    expect(normal).not.toContain('[OOC:');
  });

  it.each([
    ['directed', /the user decides, you write/],
    ['free', /you also play the protagonist/],
  ] as const)('maps %s protagonist control into the request', (control, re) => {
    const sys = send('Go.', (s) => {
      s.play = { ...defaultPlay(false), protagonistControl: control };
    }).messages[0]!.content!;
    expect(sys).toMatch(re);
  });

  it('migrates untouched previous defaults and keeps custom prompts byte-exact', () => {
    const s = createSampleStory();
    s.prompts.system = SN030_PREV_SYSTEM;
    s.prompts.narrator = SN030_PREV_STORYTELLER;
    const m = parseStory(s)!;
    expect(m.prompts.system).toBe(DEFAULT_PROMPTS.system);
    expect(m.prompts.narrator).toBe(DEFAULT_PROMPTS.narrator);
    const c = createSampleStory();
    c.prompts.system = `${SN030_PREV_SYSTEM}\nmine`;
    c.prompts.narrator = 'Custom  narrator\r\n';
    const k = parseStory(c)!;
    expect(k.prompts.system).toBe(`${SN030_PREV_SYSTEM}\nmine`);
    expect(k.prompts.narrator).toBe('Custom  narrator\r\n');
  });
});
