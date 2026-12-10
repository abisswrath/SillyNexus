import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { continueLast, retryLast, selectSwipe } from '../src/core/actions.ts';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, SN039_MECHANICS_RECORD, SN039_MECHANICS_TOOLS, SN040_MECHANICS_TOOLS, SN051_CHARACTERS, SN051_MECHANICS, SN051_MECHANICS_TOOLS, SN052_MECHANICS_TOOLS } from '../src/core/defaults.ts';
import { createSheet, defaultMechanics } from '../src/core/mechanics/index.ts';
import { runTurn, type RunResult, type Transport } from '../src/core/runTurn.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { ChatBody, Mechanics, Story, ToolCall } from '../src/core/types.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'fixture/quay', provider: undefined, reasoning: undefined };
function quay(marks = 6, stock = 2): Story {
  const s = createSampleStory(false);
  let m = defaultMechanics();
  Object.assign(m.settings, { enabled: true, functions: true, currency: 'Marks' });
  const withSheet = (v: Mechanics | string) => { if (typeof v === 'string') throw Error(v); return v; };
  m = withSheet(createSheet(m, { name: 'Wren', kind: 'protagonist', stats: [{ name: 'Marks', value: marks }], items: [{ name: 'Ferry pin', qty: 1 }] }, s.cast));
  m = withSheet(createSheet(m, { name: 'Captain Odalys', aliases: ['Odalys'], kind: 'npc', stats: [{ name: 'Marks', value: 8 }], items: [{ name: 'Wick oil', qty: stock }] }));
  return { ...s, mechanics: m };
}
const buy = { op: 'buy', sheet: 'Wren', from: 'Odalys', name: 'Wick oil', price: 5 };
const mirror = { op: 'sell', sheet: 'Captain Odalys', to: 'Wren', name: 'Wick oil', price: 5 };
const sell = { op: 'sell', sheet: 'Wren', to: 'Captain Odalys', name: 'Ferry pin', price: 4 };
const buyInput = 'I buy the Wick oil from Captain Odalys for five Marks.';
const sellInput = 'I unpin my badge. I sell the Ferry pin to Captain Odalys for the usual four Marks; I ask about the lighthouse.';
function call(name: string, args: object, id: string): ToolCall {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}
const edit = (ops: object[], id = 'edit', extra: object = {}) => call('edit_sheets', { ops, ...extra }, id);
const read = () => call('read_sheet', { sheet: 'Odalys' }, 'check');
function script(...replies: Array<string | ToolCall[]>) {
  const bodies: ChatBody[] = [];
  const transport: Transport = async body => {
    bodies.push(body);
    const r = replies.shift();
    if (r === undefined) throw Error('Unexpected extra request.');
    return { ok: true, content: typeof r === 'string' ? r : '', model: settings.model, requestId: null,
      usage: { cost: 0.001 }, providerExtras: {}, request: { url: 'fixture:', body: JSON.stringify(body) },
      finishReason: typeof r === 'string' ? 'stop' : 'tool_calls', ...(typeof r !== 'string' ? { toolCalls: r } : {}) };
  };
  return { transport, bodies };
}
function ok(r: RunResult) { if (!r.ok) throw Error(r.aborted ? 'Unexpected cancel.' : r.message); return r; }
function reopen(s: Story) {
  const saved = hydrateStory(JSON.parse(JSON.stringify(s))); if (!saved) throw Error('Failed to reopen.'); return saved;
}
const balance = (s: Story) => s.mechanics!.sheets.map(c => c.stats.find(x => x.name === 'Marks')?.value);
const qty = (s: Story, name: string) => s.mechanics!.sheets.map(c => c.items.find(i => i.name === name)?.qty ?? 0);

describe('trade request through the saved turn boundary', () => {
  it('only upgrades the exact shipped prompts; custom guidance and old receipt bytes survive reopening', () => {
    const s = quay();
    Object.assign(s.prompts, { mechanicsTools: SN039_MECHANICS_TOOLS, mechanicsRecord: SN039_MECHANICS_RECORD });
    expect(reopen(s).prompts).toMatchObject({ mechanicsTools: DEFAULT_PROMPTS.mechanicsTools, mechanicsRecord: DEFAULT_PROMPTS.mechanicsRecord });
    s.prompts.mechanicsTools += '\nMy own market rule.'; s.prompts.mechanicsRecord = 'Custom: {{applied}} / {{rejected}}';
    expect(reopen(s).prompts.mechanicsTools).toBe(s.prompts.mechanicsTools); expect(reopen(s).prompts.mechanicsRecord).toBe(s.prompts.mechanicsRecord);
    s.prompts.mechanicsTools = SN040_MECHANICS_TOOLS;
    expect(reopen(s).prompts.mechanicsTools).toContain('Use kind protagonist for the designated player');
    s.prompts.mechanicsTools += '\nThe guild needs permission.';
    expect(reopen(s).prompts.mechanicsTools).toBe(s.prompts.mechanicsTools);
  });
  it('upgrades the exact previous mechanics prompts to the recorded-baseline wording and keeps custom text', () => {
    const s = quay();
    Object.assign(s.prompts, { mechanics: SN051_MECHANICS, mechanicsTools: SN051_MECHANICS_TOOLS });
    const up = reopen(s).prompts;
    expect(up).toMatchObject({ mechanics: DEFAULT_PROMPTS.mechanics, mechanicsTools: DEFAULT_PROMPTS.mechanicsTools });
    expect(up.mechanics).not.toContain('source of truth');
    expect(up.mechanicsTools).toContain('apply only that outstanding change once now');
    s.prompts.mechanics = SN051_MECHANICS + '\nHouse rule.'; s.prompts.mechanicsTools = SN051_MECHANICS_TOOLS + '\nHouse rule.';
    expect(reopen(s).prompts).toMatchObject({ mechanics: s.prompts.mechanics, mechanicsTools: s.prompts.mechanicsTools });
    s.prompts.characters = SN051_CHARACTERS;
    expect(reopen(s).prompts.characters).toBe(DEFAULT_PROMPTS.characters);
    s.prompts.characters = SN051_CHARACTERS + ' Mine.';
    expect(reopen(s).prompts.characters).toBe(s.prompts.characters);
  });
  it('sends the recovery guidance in the assembled request for a follow-up turn', async () => {
    const s = quay(), q = script('She nods.');
    ok(await runTurn(s, settings, 'I ask about the lighthouse.', q.transport));
    const sent = JSON.stringify(q.bodies[0]!.messages);
    expect(sent).toContain('apply only that outstanding change once now');
    expect(sent).not.toContain('source of truth');
  });
  it('does not turn a malformed trade followed by a read into an NPC refusal', async () => {
    const s = quay(), q = script([edit([buy, mirror])], [read()], 'The captain refuses to part with her last flask.');
    const r = await runTurn(s, settings, buyInput, q.transport);
    expect(r).toMatchObject({ ok: false, detail: 'unresolved_function', message: expect.stringMatching(/nothing.*saved/i) });
    expect(r.requests).toHaveLength(3);
    expect(r.requests[0]!.receipts![0]).toMatchObject({ failureKind: 'request' });
    expect(q.bodies[1]!.messages.at(-1)?.content).not.toContain('has 1 Marks');
    expect(balance(reopen(s))).toEqual([6, 8]); expect(qty(reopen(s), 'Wick oil')).toEqual([0, 2]);
    expect(reopen(s).turns).toHaveLength(0);
  });
  it('accepts a corrected equivalent bilateral operation, but not a changed price or an unrelated edit', async () => {
    for (const [correction, succeeds] of [[mirror, true], [{ ...buy, price: 1 }, false], [{ op: 'set_notes', sheet: 'Odalys', text: 'Smiling.' }, false]] as const) {
      const s = quay(), q = script([edit([buy, mirror])], [edit([correction], 'corrected')], 'She wraps the small flask.');
      const r = await runTurn(s, settings, buyInput, q.transport);
      expect(r.ok).toBe(succeeds);
      if (r.ok) {
        const saved = reopen(r.story);
        expect(balance(saved)).toEqual([1, 13]); expect(qty(saved, 'Wick oil')).toEqual([1, 1]);
        expect(saved.turns[0]!.receipts).toEqual(r.turn.receipts);
        expect(q.bodies[2]!.messages.at(-1)!.content).toBe(r.turn.receipts![1]!.result);
      } else expect(balance(reopen(s))).toEqual([6, 8]);
    }
  });
  it('discards all provisional changes and retains every billed request on repair exhaustion', async () => {
    const s = quay(), wrong = edit([buy, mirror]), q = script(
      [call('create_sheet', { name: 'Lantern moth', kind: 'creature' }, 'moth'), wrong], [wrong], [wrong]);
    const r = await runTurn(s, settings, buyInput, q.transport);
    expect(r).toMatchObject({ ok: false, detail: 'unresolved_function' });
    expect(r.requests).toHaveLength(3);
    for (const { response } of r.requests) expect(response).toMatchObject({ ok: true, usage: { cost: 0.001 } });
    expect(reopen(s).mechanics!.sheets).toHaveLength(2); expect(reopen(s).turns).toHaveLength(0);
  });
  it('keeps a genuine constraint narratable without consuming or crediting anything', async () => {
    const s = quay(2), q = script([edit([buy])], 'Two marks will not cover five. The flask stays on the shelf.');
    const r = ok(await runTurn(s, settings, buyInput, q.transport)), saved = reopen(r.story);
    expect(saved.turns[0]!.receipts![0]).toMatchObject({ code: 'insufficient_funds', failureKind: 'constraint' });
    expect(q.bodies[1]!.messages.at(-1)!.content).toBe(saved.turns[0]!.receipts![0]!.result);
    expect(balance(saved)).toEqual([2, 8]); expect(qty(saved, 'Wick oil')).toEqual([0, 2]);
  });
  it('does not commit minted stock after decomposed payment or turn its rejection into a gift', async () => {
    const s = quay(), row = { op: 'add_item', sheet: 'Wren', name: 'Storm matches' };
    const manual = [row, { op: 'add_stat', sheet: 'Wren', name: 'Marks', amount: -2 }, { op: 'add_stat', sheet: 'Odalys', name: 'Marks', amount: 2 }];
    const q = script([edit(manual)], [edit([row], 'gift')], 'The captain hands you the matches.');
    const r = await runTurn(s, settings, 'I offer two Marks for Storm matches if available.', q.transport);
    expect(r).toMatchObject({ ok: false, detail: 'unresolved_function' }); expect(r.requests[0]!.receipts![0]!.failureKind).toBe('request');
    expect(balance(reopen(s))).toEqual([6, 8]); expect(qty(reopen(s), 'Storm matches')).toEqual([0, 0]);
  });
  it('rejects a narrated payment without a matching trade, including with unrelated successful calls', async () => {
    for (const calls of [[], [read()], [edit([buy])]]) {
      const s = quay(), q = script(...(calls.length ? [calls] : []), 'You watch her count the coins into your hand, one at a time, her gaze never leaving the clock. She pockets the badge.');
      const r = await runTurn(s, settings, sellInput, q.transport);
      expect(r).toMatchObject({ ok: false, detail: 'unconfirmed_trade' }); expect(q.bodies).toHaveLength(calls.length ? 2 : 1);
      expect(balance(reopen(s))).toEqual([6, 8]); expect(qty(reopen(s), 'Ferry pin')).toEqual([1, 0]);
    }
    const s = quay(), q = script([edit([sell])], 'She counts the coins into your hand.');
    const saved = reopen(ok(await runTurn(s, settings, sellInput, q.transport)).story);
    expect(balance(saved)).toEqual([10, 4]); expect(qty(saved, 'Ferry pin')).toEqual([0, 1]);
  });
  it.each([
    [sellInput, 'She will not count the coins into your hand. She needs them for the ferry.'],
    [sellInput, '"If I paid you now, what would that leave me?" She shakes her head.'],
    [sellInput, '“I paid you once before.” She refuses to open the box.'],
    ['What would the Ferry pin fetch?', 'She counts the coins into your hand to illustrate the old custom.'],
    ['[OOC: I sell the Ferry pin. What does that mean?]', 'It means she paid you.'],
    [sellInput, 'The captain refuses. She closes her strongbox.'],
  ])('does not force player or NPC decisions: %s / %s', async (input, response) => {
    const s = quay(), q = script(response);
    expect(ok(await runTurn(s, settings, input, q.transport)).turn.narration).toBe(response);
    expect(q.bodies).toHaveLength(1);
  });
  it('leaves normal narration free of schemas, repair gates and extra requests', async () => {
    const s = quay(); s.mechanics!.settings.functions = false;
    for (const enabled of [false, true]) {
      s.mechanics!.settings.enabled = enabled;
      const text = 'You watch her count the coins into your hand.', q = script(text);
      const r = ok(await runTurn(s, settings, sellInput, q.transport));
      expect(q.bodies).toHaveLength(1); expect(q.bodies[0]!.tools).toBeUndefined(); expect(reopen(r.story).turns[0]!.narration).toBe(text);
    }
  });
  it('keeps the active identity across Extend; Continue and Retry start from their own boundaries', async () => {
    const s = quay(20, 4), passage = 'She stows the flask.', go = () => script([edit([buy])], passage).transport;
    const a = ok(await runTurn(s, settings, buyInput, go()));
    const extended = ok(await continueLast(reopen(a.story), settings, go()));
    expect(extended.turn.id).toBe(a.turn.id); expect(extended.turn.receipts?.at(-1)?.code).toBe('duplicate');
    expect(balance(extended.story)).toEqual([15, 13]);
    const fresh = ok(await runTurn(reopen(extended.story), settings, '', go(), { advance: true }));
    expect(fresh.turn.kind).toBe('continue'); expect(fresh.turn.id).not.toBe(a.turn.id);
    expect(fresh.turn.receipts?.[0]?.id).toBe('1'); expect(balance(fresh.story)).toEqual([10, 18]); expect(qty(fresh.story, 'Wick oil')).toEqual([2, 2]);
    const retry = ok(await retryLast(reopen(fresh.story), settings, script('She stays at the window.').transport));
    expect(retry.turn.id).toBe(fresh.turn.id); expect(balance(retry.story)).toEqual([15, 13]); expect(qty(retry.story, 'Wick oil')).toEqual([1, 3]);
    const restored = reopen(selectSwipe(reopen(retry.story), 1, 0)!);
    expect(balance(restored)).toEqual([10, 18]); expect(restored.turns[1]!.receipts).toEqual(fresh.turn.receipts);
    expect(balance(reopen(selectSwipe(restored, 1, 1)!))).toEqual([15, 13]);
  });
  it('charges twice for two intentional purchases, not three when the second is redelivered on Extend', async () => {
    const s = quay(20, 4), second = (id: string) => edit([buy], id, { actionOrdinal: 2 });
    const one = ok(await runTurn(s, settings, buyInput, script([edit([buy])], [second('new')], 'She wraps two flasks.').transport));
    const q = script([second('new-provider-id')], 'The queue moves on.');
    const ext = ok(await continueLast(reopen(one.story), settings, q.transport)), saved = reopen(ext.story);
    expect(saved.turns[0]!.receipts!.map(r => r.code ?? 'ok')).toEqual(['ok', 'ok', 'duplicate']);
    expect(saved.turns[0]!.receipts!.at(-1)?.duplicateOf).toBe('2');
    expect(balance(saved)).toEqual([10, 18]); expect(qty(saved, 'Wick oil')).toEqual([2, 2]);
  });
  it('treats archiving the same sheet as a valid repair for not_deletable, but not archiving another sheet or wrong status', async () => {
    const del = edit([{ op: 'delete', sheet: 'Odalys' }], 'del');
    const archiveOk = edit([{ op: 'set_status', sheet: 'Odalys', status: 'archived' }], 'arch');
    const rOk = await runTurn(quay(), settings, 'Odalys departs the harbor for good.', script([del], [archiveOk], 'Her launch vanishes into the fog.').transport);
    expect(rOk.ok).toBe(true);
    if (rOk.ok) expect(reopen(rOk.story).mechanics!.sheets[1]!.status).toBe('archived');

    const wrongStatus = edit([{ op: 'set_status', sheet: 'Odalys', status: 'active' }], 'act');
    const rBad = await runTurn(quay(), settings, 'Odalys departs.', script([del], [wrongStatus], 'She vanishes.').transport);
    expect(rBad).toMatchObject({ ok: false, detail: 'unresolved_function' });
  });
  it('upgrades SN052 mechanicsTools to include per-round and per-turn call limits while keeping custom prompts', () => {
    const s = quay();
    s.prompts.mechanicsTools = SN052_MECHANICS_TOOLS;
    expect(reopen(s).prompts.mechanicsTools).toBe(DEFAULT_PROMPTS.mechanicsTools);
    expect(DEFAULT_PROMPTS.mechanicsTools).toContain('at most 4 function calls per round and 8 per turn');
    s.prompts.mechanicsTools = SN052_MECHANICS_TOOLS + '\nCustom DM note.';
    expect(reopen(s).prompts.mechanicsTools).toBe(s.prompts.mechanicsTools);
  });
});
