import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { createSheet, defaultMechanics, executeCalls, toolCatalogue } from '../src/core/mechanics/index.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { runTurn, type Transport } from '../src/core/runTurn.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { ChatBody, GenerateOk, Mechanics, Settings, Story, ToolCall } from '../src/core/types.ts';

const settings: Settings = { ...DEFAULT_SETTINGS, baseUrl: OPENROUTER_BASE_URL, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };
const call = (a: unknown, id = 'p1'): ToolCall => ({ id, type: 'function', function: { name: 'create_sheet', arguments: JSON.stringify(a) } });
const env = { rng: () => 1 };
function story(functions = true): Story & { mechanics: Mechanics } {
  const s = createSampleStory(false), m = defaultMechanics();
  Object.assign(m.settings, { enabled: true, functions });
  return { ...s, mechanics: m };
}
const run = (s: Story & { mechanics: Mechanics }, c: ToolCall[], cast = s.cast) =>
  executeCalls(s.mechanics, c, { receipts: [], cast, settings: s.mechanics.settings, round: 1, ...env });
const player = (s: Story) => s.cast.find((c) => c.isPlayer)!;
const npc = (s: Story) => s.cast.find((c) => !c.isPlayer)!;
const hero = (s: Story, extra: object = {}) => ({ name: player(s).name, kind: 'protagonist', stats: [{ name: 'HP', value: 7, max: 9 }],
  items: [{ name: 'Lantern' }], abilities: [{ name: 'Steady', text: 'Calm hands' }], ...extra });

describe('SN-044B create_sheet for the designated protagonist', () => {
  it('advertises the protagonist kind in the single existing tool, and omits tools in Off and Sheets only', () => {
    const s = story(), names = toolCatalogue(s.mechanics.settings).map((t) => t.function.name);
    expect(names.filter((n) => n === 'create_sheet')).toHaveLength(1);
    const kind = (toolCatalogue(s.mechanics.settings)[1]!.function.parameters as { properties: { kind: { enum: string[] } } }).properties.kind;
    expect(kind.enum).toEqual(['companion', 'npc', 'monster', 'creature', 'protagonist']);
    expect(toolCatalogue({ ...s.mechanics.settings, functions: false })).toEqual([]);
    expect(toolCatalogue({ ...s.mechanics.settings, enabled: false })).toEqual([]);
  });
  it('creates one active protagonist sheet linked automatically, with normal data validated', () => {
    const s = story(), r = run(s, [call(hero(s))]), made = r.mechanics.sheets[0]!;
    expect(s.mechanics.sheets).toEqual([]);
    expect(made).toMatchObject({ kind: 'protagonist', status: 'active', castId: player(s).id, createdBy: 'dm', stats: [{ name: 'HP', value: 7, max: 9 }] });
    expect(r.presence).toEqual({ [player(s).id]: true });
    expect(run(s, [call(hero(s, { cast: player(s).id }))]).mechanics.sheets[0]!.castId).toBe(player(s).id);
    expect(run(s, [call(hero(s, { cast: player(s).name }))]).mechanics.sheets[0]!.castId).toBe(player(s).id);
    expect(run(s, [call(hero(s, { stats: [{ name: 'HP', value: 1 }, { name: 'hp', value: 2 }] }))]).receipts[0]!.code).toBe('invalid_arguments');
    expect(run(s, [call(hero(s, { status: 'absent' }))]).receipts[0]!.code).toBe('protected');
  });
  it('refuses wrong cast, NPC-as-player, a second protagonist and duplicates without any effect', () => {
    const s = story(), who = npc(s);
    for (const bad of [hero(s, { cast: who.id }), hero(s, { name: who.name, cast: who.id }), hero(s, { cast: 'Nobody' })]) {
      const r = run(s, [call(bad)]);
      expect(r.receipts[0]).toMatchObject({ ok: false, failureKind: 'request' }); expect(r.mechanics).toBe(s.mechanics);
    }
    expect(run(s, [call({ name: who.name, kind: 'npc', cast: player(s).id })]).receipts[0]!.code).toBe('protected');
    const made = run(s, [call(hero(s))]).mechanics, withSheet = { ...s, mechanics: made };
    for (const dup of [hero(s), hero(s, { name: 'Another hero' }), hero(s, { cast: player(s).id })]) {
      const r = run(withSheet, [call(dup)]);
      expect(r.receipts[0]!.code).toMatch(/protected|name_taken/); expect(r.mechanics).toBe(made);
    }
    const archived = structuredClone(made); archived.sheets[0]!.status = 'archived';
    expect(run({ ...s, mechanics: archived }, [call(hero(s, { name: 'Other' }))]).mechanics).toBe(archived);
  });
  it('gives an actionable request error without a designated protagonist and creates no state', () => {
    const s = story(), cast = s.cast.map((c) => ({ ...c, isPlayer: false })), r = run(s, [call(hero(s))], cast);
    expect(r.receipts[0]!.code).toBe('invalid_request');
    expect(r.receipts[0]!.result).toContain('Protagonist (you)');
    expect(r.mechanics).toBe(s.mechanics);
  });
  it('retries are not applied twice and NPC creation is unchanged', () => {
    const s = story(), a = call(hero(s)), once = run(s, [a]);
    expect(run(s, [a])).toEqual(once);
    const again = executeCalls(once.mechanics, [a], { receipts: once.receipts, cast: s.cast, settings: s.mechanics.settings, round: 2, ...env });
    expect(again.mechanics.sheets).toHaveLength(1);
    const n = run(s, [call({ name: 'Porter', kind: 'npc' })]).mechanics.sheets[0]!;
    expect(n).toMatchObject({ kind: 'npc', castId: null, createdBy: 'dm' });
    const m = createSheet(defaultMechanics(), { name: 'Reed', kind: 'npc' }, s.cast);
    expect(typeof m).toBe('object');
  });
  it('real request → call → tool message → narration → reopen keeps the link and state', async () => {
    const s = story(), bodies: ChatBody[] = [];
    const built = buildRequest(s, settings, 'I look at my hands.');
    if (!built.ok) throw Error(built.reason);
    expect(built.body.tools?.filter(t => t.function.name === 'create_sheet')).toHaveLength(1);
    const reply = (content: string, toolCalls?: ToolCall[]): GenerateOk => ({ ok: true, content, finishReason: toolCalls ? 'tool_calls' : 'stop',
      model: settings.model, requestId: null, usage: null, providerExtras: {}, request: { url: 'mock:', body: '' }, ...(toolCalls ? { toolCalls } : {}) });
    const queue = [reply('', [call(hero(s), 'tc1')]), reply('You study your steady hands.')];
    const transport: Transport = async (b) => { bodies.push(b); return queue.shift()!; };
    const r = await runTurn(s, settings, 'I look at my hands.', transport);
    if (!r.ok) throw Error(r.aborted ? 'Unexpected cancellation' : r.message);
    expect(bodies).toHaveLength(2);
    const tool = bodies[1]!.messages.find((m) => m.role === 'tool');
    expect(tool).toMatchObject({ tool_call_id: 'tc1' });
    expect(tool?.content).toContain('### You (sh_');
    expect(r.turn.narration).toBe('You study your steady hands.');
    const reopened = hydrateStory(JSON.parse(JSON.stringify(r.story)))!;
    expect(reopened.mechanics!.sheets).toHaveLength(1);
    expect(reopened.mechanics!.sheets[0]).toMatchObject({ kind: 'protagonist', castId: player(s).id, status: 'active' });
    expect(reopened.turns[0]!.receipts![0]).toMatchObject({ tool: 'create_sheet', callId: 'tc1' });
    expect(s.mechanics.sheets).toEqual([]);
    const off = story(false), ob = buildRequest(off, settings, 'x');
    if (!ob.ok) throw Error(ob.reason);
    expect(ob.body.tools).toBeUndefined();
    const dis = story(); dis.mechanics.settings.enabled = false;
    const db = buildRequest(dis, settings, 'x');
    if (!db.ok) throw Error(db.reason);
    expect(db.body.tools).toBeUndefined();
  });
});
