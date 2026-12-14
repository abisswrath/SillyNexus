import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { createApp } from '../server/app.ts';
import { makeLabTransport, runLab } from '../scripts/lab.ts';
import { applyPlayerSheetEdit, continueLast, deleteFrom, retryFrom, retryLast, selectSwipe, setCastPresence, swipeUnavailableReason } from '../src/core/actions.ts';
import { freezeChapters, packageBlocks, planBlocks } from '../src/core/chapters.ts';
import { defaultMemory, DEFAULT_SETTINGS, FULL_STORYTELLER_PROMPT, RESERVED_TURNS, SN035_REMINDER, SN046_CONTROL, SN051_CHARACTERS, V070_SYSTEM } from '../src/core/defaults.ts';
import { OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { authoredOpening } from '../src/core/factory.ts';
import { createSheet, defaultMechanics, renderRecord, rollDice, setStatus } from '../src/core/mechanics/index.ts';
import { hasOpeningChoice, openingTurn } from '../src/core/openings.ts';
import { buildRequest, firstDiff, prefixHash } from '../src/core/prompts.ts';
import { providerChoice } from '../src/core/providers.ts';
import { runTurn, undoLast, type RunProgress, type RunResult, type Transport, type TransportResult } from '../src/core/runTurn.ts';
import { applySpend, ledgerTotal } from '../src/core/spend.ts';
import { hasModelRounds } from '../src/core/stats.ts';
import { hydrateStory } from '../src/core/storage.ts';
import type { ChatBody, DiceResult, GenerateOk, Mechanics, Settings, Story, ToolCall } from '../src/core/types.ts';

const settings: Settings = { ...DEFAULT_SETTINGS, baseUrl: OPENROUTER_BASE_URL, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };
function value<T>(x: T | string): T { if (typeof x === 'string') throw Error(x); return x; }
function campaign(): Story & { mechanics: Mechanics } {
  const story = createSampleStory(false), m = defaultMechanics();
  Object.assign(m.settings, { enabled: true, functions: true, rules: 'A pearl pays one toll.' });
  return { ...story, mechanics: value(createSheet(m, { name: 'Keeper', kind: 'protagonist', stats: [{ name: 'Gold', value: 5 }] }, story.cast)) };
}
const gold = (s: Story) => s.mechanics!.sheets[0]!.stats[0]!.value;
const bodyOf = (s: Story, input = 'At the wharf.', config = settings) => {
  const b = buildRequest(s, config, input); if (!b.ok) throw Error(b.reason); return b.body;
};
const call = (name: string, args: unknown, id = 'a'): ToolCall => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const debit = (id = 'a', ordinal = 1) => call('edit_sheets', { ops: [{ op: 'add_stat', sheet: 'Keeper', name: 'Gold', amount: -1 }], ...(ordinal > 1 ? { actionOrdinal: ordinal } : {}) }, id);
const accounting = { usage: { prompt_tokens: 30, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 2 }, cost: 0.125 },
  providerExtras: { x_openrouter: { currency: 'USD', costSource: 'usage.cost' } } };
const reply = (content = 'The gate opens.', patch: Partial<GenerateOk> = {}): GenerateOk => ({
  ...accounting, ok: true, content, finishReason: 'stop', model: settings.model, requestId: null,
  request: { url: 'mock:', body: '' }, ...patch,
});
const calling = (...toolCalls: ToolCall[]) => reply('', { toolCalls, finishReason: 'tool_calls' });
function script(...replies: (TransportResult | Error)[]) {
  const bodies: ChatBody[] = [];
  const transport: Transport = async (b, _, delta) => {
    bodies.push(b);
    const r = replies.shift();
    if (!r) throw Error('Unexpected request');
    if (r instanceof Error) throw r;
    if ('ok' in r && r.ok) {
      delta?.({ reasoning: r.reasoning ?? undefined, content: r.content });
      return { ...r, request: { url: 'mock:', body: JSON.stringify(b) } };
    }
    return r;
  };
  return { bodies, transport };
}
function committed(r: RunResult) {
  if (!r.ok) throw Error(r.aborted ? 'Unexpected cancellation' : `${r.message}: ${r.detail ?? ''}`);
  return r;
}
function reopen(s: Story) {
  const copy = hydrateStory(JSON.parse(JSON.stringify(s)));
  if (!copy) throw Error('Invalid saved fixture'); return copy;
}

describe('mechanics request boundary', () => {
  it('preserves the original 2c13b67 body for the original prompt text, and keeps mechanics-off identical for the new prose defaults', () => {
    const story = createSampleStory(), config = { ...DEFAULT_SETTINGS, model: 'narrator', provider: undefined, reasoning: undefined };
    const original = { ...story, prompts: { ...story.prompts, system: V070_SYSTEM, narrator: FULL_STORYTELLER_PROMPT, reminder: SN035_REMINDER,
      control: SN046_CONTROL.replace('{{responseLength}}', 'Use a few readable paragraphs, usually three to five, with enough detail to enact the current beat.'),
      characters: SN051_CHARACTERS } };
    const oldBytes = JSON.stringify(bodyOf(original, 'Light the beacon.', config));
    // Protagonist-control wording was updated (explicit full dialogue without summarizing + cache-safe Continue rule).
    expect(createHash('sha256').update(oldBytes).digest('hex')).toBe('369ca7779d1478462c61e8fe65697448e20aa55d6e7052edc5cde723009155f7');
    const disabled = campaign().mechanics;
    disabled.settings.enabled = false;
    for (const s of [original, story]) {
      const expected = JSON.stringify(bodyOf(s, 'Light the beacon.', config));
      for (const variant of [{ ...s, rpg: { ...s.rpg, enabled: true }, tools: { enabled: true } }, { ...s, mechanics: disabled }]) {
        expect(JSON.stringify(bodyOf(variant, 'Light the beacon.', config))).toBe(expected);
      }
    }
  });
  it('puts editable rules before memory; the tail has the budgeted sheets, rolls, then reminder', async () => {
    const s = campaign();
    s.chapters = [{ id: 'ch_clock', fromTurn: 0, toTurn: 0, frozenAt: 1, title: 'Bell', summary: 'MEMORY-17' }];
    s.prompts.mechanics = 'RULES {{rules}}'; s.prompts.mechanicsState = 'SHEETS\n{{sheets}}\n{{others}}\n{{journal}}';
    s.prompts.mechanicsRolls = 'ROLLS {{rolls}}'; s.prompts.reminder = 'CLOSING-17';
    s.mechanics = value(createSheet(s.mechanics, { name: 'Signal crab', kind: 'monster', notes: 'x'.repeat(600) }));
    s.mechanics.settings.contextBudget = 220;
    const roll = value(rollDice({ notation: '2d6', check: 'Lookout' }, s.mechanics.settings, () => 3));
    const b = buildRequest(s, settings, 'LIGHT-17', { playerRolls: [roll] });
    if (!b.ok) throw Error(b.reason);
    const sys = b.body.messages[0]!.content, last = b.body.messages.at(-1)!.content;
    expect(sys.indexOf('RULES A pearl')).toBeLessThan(sys.indexOf('MEMORY-17'));
    expect(sys).not.toContain('Gold 5');
    expect(b.sheets?.text).toContain('Gold 5');
    expect(b.sheets?.text).toContain('Omitted for space');
    expect(b.sheets?.omitted).toBe(1); expect(b.sheets!.chars).toBeLessThanOrEqual(220);
    const positions = ['LIGHT-17', 'SHEETS', 'Keeper (sh_', 'ROLLS Lookout', 'CLOSING-17'].map((m) => last.indexOf(m));
    expect(positions.every((p, i) => p >= 0 && (!i || p > positions[i - 1]!))).toBe(true);
    const changed = structuredClone(s);
    changed.mechanics.sheets[0]!.stats[0]!.value = 4;
    const a = bodyOf(s), c = bodyOf(changed);
    expect(prefixHash(a)).toBe(prefixHash(c)); expect(firstDiff(a, c)).toMatch(/user content/);
    changed.mechanics.settings.descriptions.read_sheet = 'Custom catalogue description.';
    expect(firstDiff(a, bodyOf(changed))).toBe('tools'); expect(prefixHash(bodyOf(changed))).not.toBe(prefixHash(a));
    s.mechanics.settings.functions = false;
    const sheets = committed(await runTurn(s, settings, 'Observe.', script(reply()).transport, { playerRolls: [roll] }));
    expect(sheets.requests[0]!.body.tools).toBeUndefined(); expect(sheets.turn.rounds[0]!.mechanics?.catalogueChars).toBe(0);
    expect(sheets.turn.playerRolls).toEqual([roll]);
  });
  it('keeps pins, auto choice or the Kimi omission, including the final instruction', async () => {
    const s = campaign(); s.prompts.mechanicsFinal = 'FINAL-17. Use prose.';
    for (const model of ['moonshotai/kimi-k3', 'synthetic/narrator']) {
      const cfg = { ...settings, model, provider: providerChoice('acme/fp8', 'Synthetic', model, settings.baseUrl) };
      const seq = script(calling(debit()), calling(debit('b')), calling(debit('c')), reply());
      committed(await runTurn(s, cfg, 'Open.', seq.transport));
      expect(seq.bodies).toHaveLength(4);
      for (const b of seq.bodies) {
        expect(b.provider).toEqual({ only: ['acme/fp8'], allow_fallbacks: false, require_parameters: true });
        expect(b.tool_choice).toBe(model.includes('kimi') ? undefined : 'auto');
        expect(JSON.stringify(b.tools)).toBe(JSON.stringify(seq.bodies[0]!.tools));
        expect(JSON.stringify(b)).not.toMatch(/"(parallel_tool_calls|strict|cache_control|exclude)":/);
      }
      expect(seq.bodies.at(-1)!.messages.at(-1)).toEqual({ role: 'user', content: s.prompts.mechanicsFinal });
    }
  });
  it('replays exact same-round reasoning and ordered tool replies; commits only final prose', async () => {
    const s = campaign(), details = [{ type: 'reasoning.encrypted', data: 'opaque17' }, { type: 'reasoning.text', text: 'signed17' }];
    const one = { ...debit(), index: 8 }, bad = call('unknown_fn', JSON.parse(one.function.arguments), 'u');
    const costless = reply('  The wharf is quiet.  ', { usage: null, providerExtras: {} });
    const seq = script(reply('  draft17  ', { toolCalls: [one, bad], reasoning: 'hidden17', replayReasoning: 'unused17', reasoningDetails: details, finishReason: 'stop' }),
      reply('', { toolCalls: [debit('b')], reasoning: 'display17', replayReasoning: ' plain17\n', finishReason: 'tool_calls' }), costless);
    const progress: RunProgress[] = [];
    const r = committed(await runTurn(s, settings, 'Pay.', seq.transport, { onProgress: (p) => progress.push(p) }));
    expect(r.turn.narration).toBe('The wharf is quiet.'); expect(r.turn.rounds[0]!.narratedWithCalls).toBe(true);
    expect(progress.some((p) => p.content.includes('draft17'))).toBe(true);
    expect(progress.at(-1)!.content).toBe('The wharf is quiet.');
    expect(progress.some((p) => p.reasoning.includes('hidden17'))).toBe(true);
    expect(JSON.stringify(progress)).not.toMatch(/opaque17|signed17|plain17|unused17/);
    expect(JSON.stringify(r.turn)).not.toContain('plain17');
    const [first, second, third] = seq.bodies;
    const tail = first!.messages.length, receipts = r.turn.receipts!;
    expect(second!.messages.slice(0, tail)).toEqual(first!.messages);
    expect(second!.messages.slice(tail)).toEqual([
      { role: 'assistant', content: '  draft17  ', tool_calls: [debit(), bad], reasoning_details: details },
      ...receipts.slice(0, 2).map((v) => ({ role: 'tool', content: v.result, tool_call_id: v.callId })),
    ]);
    expect(third!.messages.at(-2)).toMatchObject({ role: 'assistant', reasoning: ' plain17\n' });
    expect(third!.messages.at(-1)!.content).toContain('duplicate');
    expect(gold(s)).toBe(5); expect(gold(r.story)).toBe(4);
    expect(r.turn.stats).toMatchObject({ rounds: 3, toolCalls: 3, promptTokens: null, reasoningTokens: null, costUsd: null });
    expect(r.turn.usage?.promptTokens).toBeNull(); expect(ledgerTotal(applySpend(r.story, r.requests).spend)).toEqual({ requests: 3, unknown: 1, usd: 0.25 });
    r.requests.forEach((request, i) => {
      const { body, response } = request;
      expect(response.ok && response.request.body).toBe(JSON.stringify(body));
      expect(r.turn.rounds[i]!.mechanics).toEqual({ catalogueChars: JSON.stringify(body.tools).length, sheetsChars: buildSheetsLength(),
        resultsChars: body.messages.reduce((n, m) => n + (m.role === 'tool' ? m.content.length : 0), 0), omittedSheets: 0, calls: [2, 1, 0][i] });
    });
    function buildSheetsLength() { const b = buildRequest(s, settings, 'Pay.'); return b.ok ? b.sheets!.chars : -1; }
    const later = bodyOf(r.story), history = later.messages.slice(1, -1);
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(history[0]!.content).toContain(renderRecord(receipts, [], s.prompts));
    expect(JSON.stringify(history)).not.toMatch(/draft17|hidden17|plain17|opaque17|signed17/);
    expect(later.messages.at(-1)!.content).toContain('Gold 4');
  });
});

describe('bounded, atomic narration', () => {
  it('returns a result per call, executes at most four per round and eight per turn, and rolls back unresolved excess calls', async () => {
    const calls = (prefix: string, n: number, offset = 0) => Array.from({ length: n }, (_, i) => debit(prefix + i, offset + i + 1));
    const seq = script(calling(...calls('a', 5)), calling(...calls('b', 6, 4)), reply());
    const s = campaign(); s.mechanics.sheets[0]!.stats[0]!.value = 10;
    const r = await runTurn(s, settings, 'Count.', seq.transport);
    expect(r).toMatchObject({ ok: false, detail: 'unresolved_function' });
    expect(seq.bodies).toHaveLength(2);
    const trail = r.requests.flatMap(q => q.receipts ?? []);
    expect(trail.map(v => v.code ?? 'ok')).toEqual(['ok', 'ok', 'ok', 'ok', 'call_limit', 'ok', 'ok', 'ok', 'ok', 'turn_limit', 'turn_limit']);
    expect(seq.bodies[1]!.messages.filter(m => m.role === 'tool').map(m => m.content)).toEqual(trail.slice(0, 5).map(v => v.result));
    expect(gold(reopen(s))).toBe(10); expect(s.turns).toHaveLength(0);
  });
  it('never sends a fifth request, even with a media picker, and discards calls after the limit', async () => {
    const s = campaign(); s.play!.media.enabled = true;
    const seq = script(calling(debit()), calling(debit('b')), calling(debit('c')), calling(debit('d')));
    const r = await runTurn(s, settings, 'Wait.', seq.transport);
    expect(r).toMatchObject({ ok: false, detail: 'mechanics_limit' });
    expect(r.requests).toHaveLength(4); expect(s.turns).toHaveLength(0); expect(gold(s)).toBe(5);
    const ok = committed(await runTurn(s, settings, 'Wait.', script(calling(debit()), calling(debit('b')), calling(debit('c')), reply()).transport));
    expect(ok.requests).toHaveLength(4); expect(ok.turn.media?.message).toContain('skipped');
  });
  it('preflights the entire incoming batch and all Continues without discarding old receipts', async () => {
    const s = campaign(), tooBig = Array.from({ length: 65 }, (_, i) => debit(String(i), i + 1));
    const overflow = await runTurn(s, settings, 'Count.', script(calling(...tooBig)).transport);
    expect(overflow).toMatchObject({ ok: false, detail: 'receipt_limit' });
    expect(overflow.requests).toHaveLength(1); expect(overflow.requests[0]!.receipts).toBeUndefined(); expect(gold(s)).toBe(5);
    s.mechanics.sheets[0]!.stats[0]!.value = 100;
    const eight = (i: number, count = 8) => script(calling(...tooBig.slice(i, i + 4)), calling(...tooBig.slice(i + 4, i + count)), reply());
    let active = committed(await runTurn(s, settings, 'Count.', eight(0).transport)).story;
    for (let i = 8; i < 56; i += 8) active = committed(await continueLast(reopen(active), settings, eight(i).transport)).story;
    const full = committed(await continueLast(reopen(active), settings, eight(56).transport));
    expect(full.turn.receipts).toHaveLength(64); expect(full.turn.receipts!.every(r => r.ok)).toBe(true);
    const spy = vi.fn<Transport>();
    expect(await continueLast(reopen(full.story), settings, spy)).toMatchObject({ ok: false, message: expect.stringContaining('64'), requests: [] });
    expect(spy).not.toHaveBeenCalled();
    const fresh = committed(await runTurn(reopen(full.story), settings, '', script(calling(debit()), reply()).transport, { advance: true }));
    expect(fresh.turn.kind).toBe('continue'); expect(fresh.turn.receipts?.map(r => r.id)).toEqual(['1']); expect(gold(fresh.story)).toBe(35);
    expect(reopen(fresh.story).turns[0]!.receipts).toHaveLength(64);
    const near = committed(await continueLast(reopen(active), settings, eight(56, 6).transport));
    expect(near.turn.receipts).toHaveLength(62);
    const final = script(reply()); committed(await continueLast(reopen(near.story), settings, final.transport));
    expect(final.bodies[0]!.messages.at(-1)!.content).toBe(s.prompts.mechanicsFinal);
  });
  const badEnds: Array<[string, TransportResult | Error]> = [
    ['length', reply('Partial.', { finishReason: 'length' })], ['content filter', reply('Partial.', { finishReason: 'content_filter' })],
    ['no finish', reply('Partial.', { finishReason: null })], ['blank', reply('  ')], ['missing calls', calling()],
    ['missing id', calling(debit(''))], ['duplicate id', calling(debit(), debit())], ['missing name', calling(call('', {}))],
    ['EOF', { ok: false, error: { code: 'stream_interrupted', message: 'EOF before [DONE].' }, accounting }],
    ['provider error', { ok: false, error: { code: 'upstream_error', message: 'Synthetic rejection.' } }],
    ['network', new Error('Socket closed')], ['cancel after usage', { aborted: true, accounting }], ['cancel before usage', { aborted: true }],
  ];
  it.each(badEnds)('rolls back after %s; accounts for both requests exactly once', async (_, end) => {
    const s = campaign(), before = structuredClone(s), seq = script(calling(debit()), end);
    const r = await runTurn(s, settings, 'Try.', seq.transport);
    expect(r.ok).toBe(false); expect(s).toEqual(before); expect(seq.bodies).toHaveLength(2);
    if (_ === 'length' && !r.ok && !r.aborted) expect(r.message).toMatch(/provider stopped at its output token limit.*length.*no maximum requested.*Reasoning/s);
    const ledger = ledgerTotal(applySpend(s, r.requests, !r.ok && r.aborted && r.inFlight).spend);
    const priced = !(end instanceof Error) && (('ok' in end && end.ok) || 'accounting' in end);
    expect(ledger).toEqual({ requests: 2, usd: priced ? 0.25 : 0.125, unknown: priced ? 0 : 1 });
    expect(r.requests.at(-1)?.mechanics?.resultsChars).toBe(r.requests[0]!.receipts![0]!.result.length);
  });
  it('treats non-JSON arguments as a per-call rejection, not a transport retry', async () => {
    const invalid = { ...debit(), function: { name: 'edit_sheets', arguments: '{not_json' } };
    const r = committed(await runTurn(campaign(), settings, 'Pay.', script(calling(invalid, debit('valid')), reply()).transport));
    expect(r.turn.receipts!.map((v) => v.code ?? 'applied')).toEqual(['invalid_json', 'applied']);
    expect(gold(r.story)).toBe(4); expect(r.requests).toHaveLength(2);
  });
  it('cancels before dispatch or while awaiting optional visuals without committing staged mechanics', async () => {
    const s = campaign(); s.play!.media.enabled = true;
    const ac = new AbortController(); ac.abort();
    const spy = vi.fn<Transport>(); expect(await runTurn(s, settings, 'Pay.', spy, { signal: ac.signal })).toMatchObject({ aborted: true, requests: [] });
    expect(spy).not.toHaveBeenCalled();
    const r = await runTurn(s, settings, 'Pay.', script(calling(debit()), reply(), { aborted: true, accounting }).transport);
    expect(r).toMatchObject({ ok: false, aborted: true, inFlight: false }); expect(gold(s)).toBe(5);
    const ledger = applySpend(s, r.requests).spend!;
    expect(ledger.narration.requests).toBe(2); expect(ledger.media).toEqual({ requests: 1, usd: 0.125, unknown: 0 });
  });
  it('keeps the paid response when Stop races with completion, but not its edits or prose', async () => {
    const s = campaign(), ac = new AbortController();
    const r = await runTurn(s, settings, 'Try.', async () => { ac.abort(); return calling(debit()); }, { signal: ac.signal });
    expect(r).toMatchObject({ ok: false, aborted: true, inFlight: false });
    expect(ledgerTotal(applySpend(s, r.requests).spend)).toEqual({ requests: 1, usd: 0.125, unknown: 0 });
    expect(gold(s)).toBe(5); expect(s.turns).toEqual([]);
  });
});

describe('version identity, manual edits and free openings', () => {
  it('restores a saved version, dedupes a Continue resend, and accepts an explicit repeat', async () => {
    const s = campaign(), roll = value(rollDice({ notation: 'd6', check: 'Climb' }, s.mechanics.settings, () => 4));
    const first = committed(await runTurn(s, settings, 'Pay.', script(calling(debit()), reply()).transport, { playerRolls: [roll] }));
    const cont = committed(await continueLast(reopen(first.story), settings, script(calling(debit('resend'), debit('again', 2)), reply('The bell rings.')).transport));
    expect(cont.turn.receipts!.map(({ id, code, duplicateOf }) => [id, code, duplicateOf])).toEqual([['1', undefined, undefined], ['2', 'duplicate', '1'], ['3', undefined, undefined]]);
    expect(cont.turn.swipes![0]!.receipts).toEqual(cont.turn.receipts); expect(gold(cont.story)).toBe(3);
    const next = committed(await retryLast(reopen(cont.story), settings, script(calling(debit('fresh')), reply('A different toll.')).transport, 'Use the ferry.'));
    expect(next.turn.receipts!.map((r) => [r.id, r.code])).toEqual([['1', undefined]]); expect(gold(next.story)).toBe(4);
    expect(next.requests[0]!.body.messages.at(-1)!.content).toContain('Use the ferry.');
    expect(next.requests[0]!.body.messages.at(-3)!.content).toContain('Climb:');
    expect(next.requests[0]!.body.messages.at(-1)!.content).toContain('Call again the functions');
    expect(next.turn.playerRolls).toEqual([roll]);
    const switched = selectSwipe(reopen(next.story), 0, 0)!;
    expect(switched.turns[0]!.receipts).toEqual(cont.turn.receipts); expect(gold(switched)).toBe(3);
    expect(gold(undoLast(switched)!)).toBe(5);
    const second = committed(await runTurn(switched, settings, 'Another toll.', script(calling(debit()), reply()).transport));
    expect(gold(second.story)).toBe(2);
    const retriedFrom = committed(await retryFrom(second.story, 0, settings, script(reply('Free passage.')).transport));
    expect(retriedFrom.story.turns).toHaveLength(1); expect(gold(retriedFrom.story)).toBe(5);
    expect(gold(selectSwipe(retriedFrom.story, 0, 0)!)).toBe(3);
    const paid = applySpend(second.story, second.requests), rewound = deleteFrom(paid, 0)!;
    expect(ledgerTotal(rewound.spend)).toEqual(ledgerTotal(paid.spend)); expect(gold(rewound)).toBe(5);
  });

  /** Real CLI, proxy and Lab store; even a misconfigured command cannot reach a live provider. */
  async function openSyntheticLab(seed: Story) {
    const dir = await mkdtemp(join(tmpdir(), 'sn034-lab-'));
    const bodies: ChatBody[] = [], queue: (ToolCall[] | 'eof')[] = [];
    const upstream = createServer(async (req, res) => {
      let raw = ''; for await (const chunk of req) raw += String(chunk);
      const body = JSON.parse(raw) as ChatBody; bodies.push(body);
      const batch = body.tools ? queue.shift() : undefined;
      const calls = Array.isArray(batch) ? batch : [];
      const finish = calls.length ? 'tool_calls' : 'stop';
      const content = calls.length ? 'Working draft.' : !body.stream ? 'The bargain was declined.' : 'The lantern sways.';
      const usage = { prompt_tokens: 40, completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 2 }, cost: 0.25 };
      if (!body.stream) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ model: body.model, choices: [{ message: { content }, finish_reason: finish }], usage }));
        return;
      }
      res.setHeader('content-type', 'text/event-stream');
      const chunk = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
      chunk({ choices: [], usage: { cost: 0.125 } });
      chunk({ model: body.model, choices: [{ index: 0, delta: { content, ...(calls.length ? {
        tool_calls: calls.map((c, index) => ({ index, ...c })), reasoning_details: [{ type: 'reasoning.text', text: 'Synthetic reasoning.' }],
      } : {}) }, finish_reason: finish }] });
      chunk({ choices: [], usage });
      res.end(batch === 'eof' ? '' : 'data: [DONE]\n\n');
    });
    const passphrase = 'synthetic-app-login';
    const app = createApp({ dataDir: dir, passphrase, openRouterApiKey: 'synthetic-inference-key',
      generationTransport: (url, headers, body, signal) => {
        if (url !== `${OPENROUTER_BASE_URL}/chat/completions`) throw Error('Refusing to contact a non-fixture destination.');
        return fetch(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1/chat/completions`, { method: 'POST', headers, body, signal });
      } });
    async function listen(server: Server, port?: string) {
      server.listen(Number(port || 0), '127.0.0.1'); await once(server, 'listening');
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
    onTestFinished(async () => {
      for (const server of [app, upstream]) {
        if (!server.listening) continue;
        server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()));
      }
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    });
    const mock = await listen(upstream, process.env.SN_TEST_PROVIDER_PORT);
    const base = await listen(app, process.env.SN_TEST_PORT);
    const realFetch = globalThis.fetch;
    const guard = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      if (url === `${OPENROUTER_BASE_URL}/chat/completions`) return realFetch(`${mock}/v1/chat/completions`, init);
      if (url.startsWith(`${base}/api/`) || url.startsWith(`${mock}/v1/`)) return realFetch(input, init);
      throw Error('Refusing to contact a non-fixture destination.');
    });
    onTestFinished(() => { guard.mockRestore(); });
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ passphrase }) });
    expect(login.status).toBe(200);
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    const env = { base, passphrase, upstream: OPENROUTER_BASE_URL, out: (_line: string) => {} };
    const headers = { origin: base, cookie, 'content-type': 'application/json' };
    const url = `${base}/api/lab/${seed.id}`;
    async function save(story: Story, version: number | null) {
      const r = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({ story, base: version }) });
      expect(r.status).toBe(200);
    }
    async function load() {
      const r = await fetch(url, { headers }); expect(r.status).toBe(200);
      const j = await r.json() as { story: Story; updatedAt: number; pendingRolls?: DiceResult[] };
      return { ...j, story: reopen(j.story) };
    }
    async function cli(cmd: string, args: string[] = [], code = 0) {
      const lines: string[] = [];
      const rc = await runLab([cmd, seed.id, ...args, '--upstream', OPENROUTER_BASE_URL], { base, passphrase, out: (s) => lines.push(s) });
      const text = lines.join('\n'); expect(rc, text).toBe(code); return text;
    }
    await save(seed, null);
    return { bodies, queue, cli, load, save, transport: (turn: string) => makeLabTransport(env, cookie, seed.id, turn) };
  }

  describe('OpenRouter-mocked HTTP Lab scenarios', () => {
    it('keeps chat tool-free, then confirms creation, transfers, rejected trade, both rolls and archive/reactivation across reopens', async () => {
      const s = campaign(); s.mechanics.settings.enabled = false;
      s.openings = [{ id: 'op_a', title: 'Pier', narration: 'The pier is quiet.' }, { id: 'op_b', title: 'Sea', narration: 'Foam drifts past.' }];
      const lab = await openSyntheticLab(s);
      expect(await lab.cli('opening', ['--pick', '2'])).toBe('Foam drifts past.'); expect(lab.bodies).toEqual([]);
      lab.queue.push([call('create_sheet', { name: 'Mist moth', kind: 'monster', aliases: ['Lampwing'],
        stats: [{ name: 'HP', value: 4, max: 7 }, { name: 'Gold', value: 0 }], items: [{ name: 'Rope', qty: 2 }] }, 'm')]);
      await lab.cli('set', ['--tools', 'on']); await lab.cli('turn', ['Walk to the lamp.']);
      expect(lab.queue).toHaveLength(1); expect(lab.bodies[0]!.tools).toBeUndefined();
      await lab.cli('set', ['--mechanics', 'functions', '--dice', 'dm', '--journal', 'on', '--budget', '6000']);
      await lab.cli('play', ['A new creature appears.']);
      const created = (await lab.load()).story, monster = await lab.cli('sheet', ['Lampwing']);
      expect(monster).toContain('HP 4/7'); expect(created.turns.at(-1)!.receipts![0]!.result).toContain(monster);
      expect(lab.bodies.at(-1)!.messages.at(-1)).toMatchObject({ role: 'tool', content: created.turns.at(-1)!.receipts![0]!.result });
      expect(lab.bodies.at(-1)!.provider).toMatchObject({ require_parameters: true });

      lab.queue.push([call('edit_sheets', { ops: [
        { op: 'add_stat', sheet: 'Lampwing', name: 'HP', amount: -1 }, { op: 'give', sheet: 'Keeper', name: 'Gold', qty: 1, to: 'Lampwing' },
        { op: 'give', sheet: 'Lampwing', name: 'Rope', qty: 1, to: 'Keeper' },
      ] }, 'trade')]);
      await lab.cli('play', ['Help the moth carry a parcel.']);
      const traded = (await lab.load()).story, change = traded.turns.at(-1)!.receipts![0]!;
      expect(change.ok).toBe(true); expect(change.changes).toHaveLength(2); expect(change.result).toContain('Gold 5 -> 4');
      expect(lab.bodies.at(-1)!.messages.at(-1)!.content).toBe(change.result);
      expect(lab.bodies.at(-2)!.messages.at(-1)!.content).toContain(monster);
      const hero = await lab.cli('sheet', ['Keeper']), moth = await lab.cli('sheet', ['Lampwing']);
      expect(hero).toContain('Gold 4'); expect(hero).toContain('Rope x1');
      expect(moth).toContain('HP 3/7'); expect(moth).toContain('Gold 1'); expect(moth).toContain('Rope x1');

      const playerLine = await lab.cli('roll', ['d6', '--check', 'Steering', '--target', '1']);
      const { pendingRolls } = await lab.load(); expect(pendingRolls).toHaveLength(1);
      lab.queue.push([call('edit_sheets', { ops: [{ op: 'buy', sheet: 'Keeper', from: 'Lampwing', name: 'Rope', qty: 1, price: 99 }] }, 'buy'),
        call('roll_dice', { check: 'Gust', notation: '2d6kh1+1', target: 4 }, 'wind')]);
      await lab.cli('play', ['Offer to buy the last coil.']);
      const last = await lab.load(), turn = last.story.turns.at(-1)!;
      expect(last.pendingRolls).toBeUndefined(); expect(turn.playerRolls).toEqual(pendingRolls);
      expect(turn.receipts!.map((v) => v.code ?? 'ok')).toEqual(['insufficient_funds', 'ok']);
      expect(turn.receipts![1]!.rolls![0]!.faces).toHaveLength(2);
      const final = lab.bodies.at(-1)!, tail = lab.bodies.at(-2)!.messages.at(-1)!.content;
      expect(tail).toContain(hero); expect(tail).toContain(moth); expect(tail).toContain(playerLine);
      expect(final.messages.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual(turn.receipts!.map((r) => r.result));
      expect(last.story.mechanics).toEqual(traded.mechanics);
      const transcript = await lab.cli('show');
      for (const r of turn.receipts!) expect(transcript).toContain(r.result);
      expect(transcript).toContain('Player rolls:\n- Steering:'); expect(transcript).toContain('Mechanics accounting:');
      for (const status of ['archived', 'active']) {
        lab.queue.push([call('edit_sheets', { ops: [{ op: 'set_status', sheet: 'Lampwing', status }] }, status)]);
        await lab.cli('play', [`Change presence to ${status}.`]);
        expect((await lab.load()).story.mechanics!.sheets[1]!.status).toBe(status);
        expect(await lab.cli('sheet', ['Lampwing'])).toContain(`monster, ${status}`);
        expect(await lab.cli('sheet')).toContain(status === 'archived' ? 'Archived: Mist moth' : 'HP 3/7');
      }
    }, 30_000);

    it('replaces interim usage on EOF, retains the staged roll and commits nothing until the next player action', async () => {
      const lab = await openSyntheticLab(campaign());
      await lab.cli('roll', ['d6', '--check', 'Signal']);
      const before = await lab.load(); lab.queue.push([debit()], 'eof');
      expect(await lab.cli('play', ['Try to pay.'], 1)).toMatch(/completion marker|incomplete|interrupted/i);
      const failed = await lab.load(); expect(failed.pendingRolls).toEqual(before.pendingRolls);
      expect(failed.story.turns).toEqual(before.story.turns); expect(failed.story.mechanics).toEqual(before.story.mechanics);
      expect(ledgerTotal(failed.story.spend)).toEqual({ usd: 0.5, requests: 2, unknown: 0 }); expect(lab.bodies).toHaveLength(2);
      expect(await lab.cli('show')).toContain('Accounting received before interruption:');
      await lab.cli('play', ['Walk away instead.']);
      const next = await lab.load(); expect(next.pendingRolls).toBeUndefined(); expect(next.story.turns[0]!.playerRolls).toEqual(before.pendingRolls);
      expect(gold(next.story)).toBe(5); expect(ledgerTotal(next.story.spend).usd).toBe(0.75);
    }, 30_000);

    it('restores alternatives through Lab saves and freezes only the chosen version into a chapter', async () => {
      const base = campaign(); base.mechanics = value(createSheet(base.mechanics, { name: 'Bellmaker', kind: 'npc', items: [{ name: 'Bell', qty: 1 }] }));
      const lab = await openSyntheticLab(base); lab.queue.push([debit()]);
      await lab.cli('play', ['Pay a toll.']);
      let saved = await lab.load(); const id = saved.story.turns[0]!.id;
      lab.queue.push([debit('resend'), debit('again', 2)]);
      const cont = committed(await continueLast(saved.story, settings, lab.transport(id)));
      await lab.save(applySpend(cont.story, cont.requests), saved.updatedAt);
      saved = await lab.load(); expect(gold(saved.story)).toBe(3); expect(saved.story.turns[0]!.receipts![1]!.duplicateOf).toBe('1');
      lab.queue.push([call('edit_sheets', { ops: [{ op: 'buy', sheet: 'Keeper', from: 'Bellmaker', name: 'Bell', price: 99 }] }, 'expensive')]);
      const retry = committed(await retryLast(saved.story, settings, lab.transport(id)));
      await lab.save(applySpend(retry.story, retry.requests), saved.updatedAt);
      saved = await lab.load(); expect(gold(saved.story)).toBe(5); expect(saved.story.turns[0]!.receipts![0]!.code).toBe('insufficient_funds');
      const earlier = selectSwipe(saved.story, 0, 0)!; await lab.save(earlier, saved.updatedAt);
      saved = await lab.load(); expect(gold(saved.story)).toBe(3); expect(saved.story.turns[0]!.receipts).toEqual(cont.turn.receipts);
      const alternate = selectSwipe(saved.story, 0, 1)!;
      alternate.memory = { ...defaultMemory(), chapterTurns: 5, model: 'synthetic/clerk' };
      for (let i = 1; i < RESERVED_TURNS + 5; i++) alternate.turns.push(authoredOpening(`The tide turns ${i}.`));
      await lab.save(alternate, saved.updatedAt); saved = await lab.load();
      const r = await packageBlocks(saved.story, planBlocks(saved.story, 5).blocks, settings.baseUrl, { includeUsage: true, generate: lab.transport(id) });
      const text = lab.bodies.at(-1)!.messages[0]!.content;
      expect(text).toContain('Not applied'); expect(text).toMatch(/insufficient[_ ]funds/i); expect(text).not.toContain('Gold 5 -> 4');
      const frozen = freezeChapters(saved.story, r.done); expect(frozen.frozen).toHaveLength(1);
      await lab.save(applySpend(frozen.story, r.requests, false, 'summary'), saved.updatedAt);
      const closed = (await lab.load()).story;
      expect(closed.chapters[0]!.provenance![0]).toEqual({ turnId: id, version: 1, applied: 0, rejected: 1 });
      expect(closed.spend?.summary).toEqual({ usd: 0.25, requests: 1, unknown: 0 }); expect(gold(closed)).toBe(5);
    }, 30_000);
  });
  it('refuses lost state with receipts; an empty authored version restores pre-state and its own presence', async () => {
    const s = campaign(), mate = s.cast.find((c) => !c.isPlayer)!;
    s.openings = [{ id: 'op_a', title: 'First', narration: 'Fog lifts.' }, { id: 'op_b', title: 'Second', narration: 'The pier is empty.', present: [] }];
    const chosen = value(openingTurn(s, 'op_a'));
    expect(hasModelRounds(chosen.turn)).toBe(false); expect(chosen.turn.rounds).toEqual([]);
    const r = committed(await continueLast(chosen.story, settings, script(calling(debit()), reply()).transport));
    expect(r.turn.source).toBe('author'); expect(hasModelRounds(r.turn)).toBe(true);
    expect(r.turn.swipes![0]!.openingId).toBe('op_a');
    r.turn.swipes![1]!.after = null;
    const second = selectSwipe(r.story, 0, 1)!;
    expect(gold(second)).toBe(5); expect(second.cast.find((c) => c.id === mate.id)!.present).toBe(false);
    expect(hasModelRounds(second.turns[0]!)).toBe(false);
    second.turns[0]!.swipes![0]!.after = null;
    expect(swipeUnavailableReason(second, 0, 0)).toBe("This version's state was not kept.");
    expect(selectSwipe(second, 0, 0)).toBeNull();
    const undone = undoLast(second)!; expect(hasOpeningChoice(undone)).toBe(true); expect(undone.cast).toEqual(s.cast);
  });
  it('syncs manual sheet status and cast presence immediately with no turn, spend or receipt', () => {
    const s = campaign(), mate = s.cast.find((c) => !c.isPlayer)!;
    const linked = value(applyPlayerSheetEdit(s, createSheet(s.mechanics, { name: mate.name, kind: 'npc', status: 'absent' }, s.cast)));
    expect(linked.cast.find((c) => c.id === mate.id)!.present).toBe(false);
    const archived = value(applyPlayerSheetEdit(linked, setStatus(linked.mechanics!, mate.name, 'archived')));
    const back = value(setCastPresence(archived, mate.id, true));
    expect(back.mechanics!.sheets.at(-1)!).toMatchObject({ status: 'active', rev: 3 }); expect(back.turns).toHaveLength(0);
    expect(back.spend).toBeUndefined(); expect(bodyOf(back).messages.at(-1)!.content).toContain(`${mate.name} (sh_`);
  });
});
