import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { buildRequest, codexOf } from '../src/core/prompts.ts';
import { runTurn } from '../src/core/runTurn.ts';
import type { Transport } from '../src/core/runTurn.ts';
import { continueLast, retryLast } from '../src/core/actions.ts';
import { hydrateStory, parseSave, parseStory, serializeSave } from '../src/core/storage.ts';
import type { ChatBody, GenerateOk, GenerateResponse, Story, Turn } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'narrator', provider: undefined, reasoning: undefined };
const reply = (content: string, extra: Partial<GenerateOk> = {}): GenerateResponse => ({
  ok: true as const, content, model: 'narrator', usage: null, providerExtras: {}, requestId: null,
  finishReason: 'stop', request: { url: 'https://mock.invalid/chat/completions', body: '' }, ...extra,
});
const toolShaped = reply('The lamp flickers.', { finishReason: 'tool_calls', providerExtras: { tool_calls: [{ id: 'x' }] } });

function legacyStory(): Story {
  const raw = JSON.parse(JSON.stringify(createSampleStory())) as Record<string, unknown>;
  raw.tools = { enabled: true, config: { dice: { mode: 'on' } } };
  raw.memory = { ...(raw.memory as object), auto: true };
  return parseStory(raw)!;
}

describe('one ordinary narration per action', () => {
  it('sends no function machinery for a legacy story with the flags enabled', () => {
    const r = buildRequest(legacyStory(), settings, 'I light the lamp.');
    if (!r.ok) throw new Error(r.reason);
    const b = r.body as unknown as Record<string, unknown>;
    for (const k of ['tools', 'functions', 'tool_choice', 'function_call', 'parallel_tool_calls']) expect(b[k]).toBeUndefined();
    expect(r.body.messages.every((m) => m.role === 'system' || m.role === 'user' || m.role === 'assistant')).toBe(true);
    expect(r.body.messages.some((m) => (m as unknown as Record<string, unknown>).tool_calls)).toBe(false);
  });

  it('makes exactly one request for each action even if the provider answers with a tool call', async () => {
    let calls = 0;
    const bodies: ChatBody[] = [];
    const transport: Transport = async (body) => { calls++; bodies.push(body); return toolShaped; };
    let story = legacyStory();
    const before = story.turns.length;
    const res = await runTurn(story, settings, 'Go on.', transport);
    expect(res.ok).toBe(true);
    expect(calls).toBe(1);
    if (res.ok) story = res.story;
    expect(story.turns.length).toBe(before + 1);
    expect(story.turns.at(-1)!.narration).toBe('The lamp flickers.');
    const c = await continueLast(story, settings, transport);
    expect(c.ok).toBe(true);
    expect(calls).toBe(2);
    const r = await retryLast(c.ok ? c.story : story, settings, transport);
    expect(r.ok).toBe(true);
    expect(calls).toBe(3);
    for (const b of bodies) expect((b as unknown as Record<string, unknown>).tools).toBeUndefined();
  });

  it('turns an empty response into an error without a loop or a new turn', async () => {
    let calls = 0;
    const story = legacyStory();
    const res = await runTurn(story, settings, 'Go on.', async () => { calls++; return reply(''); });
    expect(res.ok).toBe(false);
    expect(calls).toBe(1);
  });
});

describe('summaries stay out of narration turns', () => {
  it('never contact the provider for summaries during generation, Continue or Retry even with memory.auto=true', async () => {
    const story = legacyStory();
    expect(story.memory?.auto).toBe(true);
    const seen: string[] = [];
    const transport: Transport = async (body) => { seen.push(body.messages[0]!.content ?? ''); return reply('Narration.'); };
    const a = await runTurn(story, settings, 'One.', transport);
    const b = a.ok ? await continueLast(a.story, settings, transport) : a;
    if (b.ok) await retryLast(b.story, settings, transport);
    expect(seen).toHaveLength(3);
    expect(seen.every((s) => !/summar/i.test(s.slice(0, 200)))).toBe(true);
  });
});

function longStory(n: number, chapterEnd?: number): Story {
  const s = createSampleStory();
  const base = s.turns[0]!;
  s.turns = Array.from({ length: n }, (_, i): Turn => ({
    ...base, id: `t${i}`, input: `in ${i}`, narration: `narration ${i}`, snapshot: null,
  }));
  if (chapterEnd) s.chapters = [{ id: 'ch1', title: 'Chapter', summary: 'Summary', fromTurn: 0, toTurn: chapterEnd, frozenAt: 1 }];
  return s;
}

describe('lossless round trip of old campaigns', () => {
  it.each([1999, 2000, 2001, 2105])('keeps all %i turns through save, import and hydrate', (n) => {
    const s = longStory(n);
    const parsed = parseSave(serializeSave([s]));
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed.stories[0]!.turns).toHaveLength(n);
    expect(parsed.stories[0]!.turns.at(-1)!.narration).toBe(`narration ${n - 1}`);
    const h = hydrateStory(JSON.parse(JSON.stringify(parsed.stories[0])));
    expect(h!.turns).toHaveLength(n);
  });

  it('keeps a chapter ending beyond turn 2000 and the live history after it', () => {
    const s = longStory(2105, 2080);
    const p = parseSave(serializeSave([s]));
    if (!p.ok) throw new Error(p.reason);
    expect(p.stories[0]!.chapters).toHaveLength(1);
    expect(p.stories[0]!.chapters[0]!.toTurn).toBe(2080);
    expect(p.stories[0]!.turns).toHaveLength(2105);
  });

  it('keeps long legacy results, many exchange items, tool calls, rounds and swipes', () => {
    const s = longStory(1);
    const long = 'x'.repeat(25000);
    const turn = s.turns[0] as unknown as Record<string, unknown>;
    turn.toolEvents = Array.from({ length: 70 }, (_, i) => ({ name: 'roll_dice', args: '{}', result: i === 0 ? long : 'ok', ok: true }));
    turn.exchange = [
      { role: 'assistant', content: null, tool_calls: Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, type: 'function', function: { name: 'roll_dice', arguments: long } })) },
      ...Array.from({ length: 70 }, (_, i) => ({ role: 'tool', tool_call_id: `c${i % 40}`, content: long })),
    ];
    turn.rounds = Array.from({ length: 20 }, () => ({ usage: null, toolCalls: 1, finishReason: 'stop', toolChoice: null, reasoning: long, purpose: 'narration', model: 'm' }));
    turn.swipes = Array.from({ length: 25 }, (_, i) => ({ narration: `alt ${i}`, toolEvents: [], exchange: [], rounds: [], usage: null, model: null, createdAt: 1, guidance: '', after: null }));
    const p = parseSave(serializeSave([s]));
    if (!p.ok) throw new Error(p.reason);
    const t = p.stories[0]!.turns[0] as unknown as Record<string, any[]>;
    expect(t.toolEvents).toHaveLength(70);
    expect(t.toolEvents![0]!.result).toHaveLength(25000);
    expect(t.exchange).toHaveLength(71);
    expect(t.exchange![0]!.tool_calls).toHaveLength(40);
    expect(t.exchange![0]!.tool_calls[0].function.arguments).toHaveLength(25000);
    expect(t.rounds).toHaveLength(20);
    expect(t.rounds![0]!.reasoning).toHaveLength(25000);
    expect(t.swipes).toHaveLength(25);
  });

  it('keeps retired settings as inert legacy data that survives a second round trip', () => {
    const p1 = parseSave(serializeSave([legacyStory()]));
    if (!p1.ok) throw new Error(p1.reason);
    const p2 = parseSave(serializeSave(p1.stories));
    if (!p2.ok) throw new Error(p2.reason);
    expect(JSON.stringify(p2.stories[0]!.legacy)).toContain('"dice"');
  });
});

describe('review regressions', () => {
  it('keeps retired authored input inertly through template import and export', async () => {
    const { parseStoryImport } = await import('../src/core/storyImport.ts');
    const { defaultRpg } = await import('../src/core/factory.ts');
    const r = parseStoryImport(JSON.stringify({
      format: 'sillynexus.story', version: 1,
      story: { title: 'Legacy synthetic', premise: 'A synthetic scene', rpg: defaultRpg(true), tools: { enabled: true, marker: 'TOOLS_LEGACY_MARKER' }, prompts: { functionsFirst: 'CUSTOM_LEGACY_MARKER' }, cast: [{ name: 'Iona', isPlayer: true, sheet: { stats: [{ name: 'Coin', base: 27, modifier: 0 }], inventory: [], skills: [], custom: 'SHEET_LEGACY_MARKER' } }] },
    }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.ok).toBe(true);
    const back = parseSave(serializeSave(r.stories));
    if (!back.ok) throw new Error(JSON.stringify(back));
    const json = serializeSave(back.stories);
    for (const m of ['TOOLS_LEGACY_MARKER', 'CUSTOM_LEGACY_MARKER', 'SHEET_LEGACY_MARKER']) expect(json).toContain(m);
    expect(JSON.stringify(buildRequest(r.stories[0]!, settings, 'go'))).not.toContain('LEGACY_MARKER');
  });

  it('removes an unpinned or deleted reference from later requests, also after reload', () => {
    const story = createSampleStory();
    const entry = { id: 'x1', slug: 'vault', title: 'Vault', description: '', content: 'UNIQUE_PIN_MARKER body', category: 'lore', writable: true, origin: 'author', pinned: true, revealed: true } as Story['codex'][number];
    story.codex = [entry];
    delete (story as { codexBase?: unknown }).codexBase;
    const first = buildRequest(story, settings, 'go');
    expect(JSON.stringify(first)).toContain('UNIQUE_PIN_MARKER');
    story.codexBase = codexOf(story.codex);
    expect(JSON.stringify(buildRequest(story, settings, 'go'))).toContain('UNIQUE_PIN_MARKER');
    story.codex = [{ ...entry, pinned: false }];
    const reloaded = parseStory(JSON.parse(JSON.stringify(story)), 2) as Story;
    expect(JSON.stringify(buildRequest(reloaded, settings, 'go'))).not.toContain('UNIQUE_PIN_MARKER');
    reloaded.codex = [];
    expect(JSON.stringify(buildRequest(reloaded, settings, 'go'))).not.toContain('UNIQUE_PIN_MARKER');
  });
});