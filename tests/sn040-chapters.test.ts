import { describe, expect, it } from 'vitest';
import { buildChapterRequest, freezeChapters, packageBlocks, planBlocks } from '../src/core/chapters.ts';
import { defaultMemory, RESERVED_TURNS } from '../src/core/defaults.ts';
import { OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { createSheet, defaultMechanics, executeCalls } from '../src/core/mechanics/index.ts';
import { buildSystem } from '../src/core/prompts.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { MAX_CHAPTER_EVIDENCE, type GenerateOk, type Story, type ToolCall, type Turn } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const claim = 'The Harbor gate check succeeded.';
const wrongSummary = `The keeper went to the market. ${claim}`;
const privateData = /private-|provider-call-|raw-diagnostic|discarded-alternative|tool_call_id|"ops":/i;
const call = (name: string, args: unknown, id: string): ToolCall => ({
  id: `provider-call-${id}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
});
const book = (content: string): GenerateOk => ({
  ok: true, model: 'synthetic/clerk', content, usage: null, providerExtras: {}, requestId: null,
  finishReason: 'stop', request: { url: 'mock:', body: '' },
});

function harbor() {
  const s = createSampleStory(false);
  s.memory = { ...defaultMemory(), chapterTurns: 5, model: 'synthetic/clerk' };
  s.turns = Array.from({ length: 10 + RESERVED_TURNS }, (_, i): Turn => ({
    id: `t_harbor_${i}`, kind: 'action', source: 'api', createdAt: i, input: 'Wait by the quay.',
    narration: 'The tide is low.', reasoning: 'private-reasoning', model: null, usage: null,
    snapshot: null, rounds: [], exchange: [], toolEvents: [], firstDiff: null, prefixHash: null,
  }));
  let m = defaultMechanics();
  m.settings.enabled = true; m.settings.functions = true;
  for (const draft of [
    { name: 'Keeper', kind: 'protagonist', stats: [{ name: 'Gold', value: 10 }] },
    { name: 'Chandler', kind: 'npc', items: [{ name: 'Oil', qty: 2, notes: 'private-item' }, { name: 'Chart', qty: 1 }] },
    { name: 'Courier', kind: 'npc' },
  ] satisfies Parameters<typeof createSheet>[1][]) {
    const next = createSheet(m, draft, s.cast, { rng: () => 2 });
    if (typeof next === 'string') throw Error(next);
    m = next;
  }
  const act = (index: number, input: string, narration: string, calls: ToolCall[]) => {
    const result = executeCalls(m, calls, { receipts: [], cast: s.cast, settings: m.settings, round: 1, rng: () => 2 });
    Object.assign(s.turns[index]!, { input, narration, receipts: result.receipts });
    m = result.mechanics;
  };
  const buy = (name: string, price: number) => call('edit_sheets', {
    ops: [{ op: 'buy', sheet: 'Keeper', from: 'Chandler', name, price }], reason: 'private-reason',
  }, name);
  act(0, 'Buy oil from the chandler.', 'You pay for a flask.', [buy('Oil', 3), buy('Oil', 3)]);
  act(1, 'Try to buy the chart.', 'The chart is too expensive.', [buy('Chart', 40), call('private-unknown-function', {}, 'typo')]);
  act(2, 'Give the oil to the courier.', 'The courier takes the flask.', [
    call('edit_sheets', { ops: [{ op: 'give', sheet: 'Keeper', to: 'Courier', name: 'Oil', qty: 1 }] }, 'give'),
  ]);
  act(3, 'Try the harbor gate.', `${claim} You swing the gate open.`, [
    call('roll_dice', { check: 'Harbor gate', notation: '2d6', target: 8 }, 'check'),
  ]);
  act(4, 'Look for the moth.', 'A tide moth lands on your wrist.', [
    call('create_sheet', { name: 'Tide moth', kind: 'creature', notes: 'private-creature' }, 'moth'),
    call('read_sheet', { sheet: 'Tide moth' }, 'read'),
    call('edit_sheets', { ops: [{ op: 'set_notes', sheet: 'Tide moth', text: 'private-note-update' }] }, 'note'),
  ]);
  s.mechanics = m;
  return s;
}

async function capture(s: Story, firstSummary = wrongSummary) {
  const texts: string[] = [];
  const result = await packageBlocks(s, planBlocks(s, 5).blocks, OPENROUTER_BASE_URL, {
    includeUsage: false, generate: async (body) => {
      expect(body.tools).toBeUndefined();
      expect(body.messages.map((m) => m.role)).toEqual(['user']);
      texts.push(String(body.messages[0]!.content));
      return book(texts.length === 1 ? firstSummary : 'The tide was low.');
    },
  });
  expect(result.error).toBeUndefined();
  expect(result.done).toHaveLength(2);
  return { texts, done: result.done, first: result.done[0]!.chapter };
}

function expectOutcomes(text: string) {
  expect(text).toMatch(/Confirmed purchase:.*Keeper: Gold 10 -> 7; item:Oil 0 -> 1.*Chandler: item:Oil 2 -> 1; Gold 0 -> 3/);
  expect(text).toMatch(/Rejected \(constraint\):.*purchase.*Chart.*insufficient_funds/);
  expect(text).toMatch(/Confirmed transfer:.*Keeper: item:Oil 1 -> 0.*Courier: item:Oil 0 -> 1/);
  expect(text).toContain('Confirmed roll: Harbor gate: 2d6: [2, 2] = 4 vs 8 -> failure by 4');
  expect(text).toContain('Confirmed creation: Tide moth');
  expect(text).toMatch(/Duplicate:.*#1.*no second change/i);
  expect(text).toMatch(/Request failure:.*unknown_function/);
  expect(text).toContain(`Conflict (narration): "${claim}"`);
  expect(text).not.toMatch(privateData);
}

describe('SN-040 chapter evidence', () => {
  it('T0: projects public outcomes and separates constraints, failed requests, resends and unclassified legacy attempts', async () => {
    const s = harbor();
    const [constraint, invalid] = s.turns[1]!.receipts!;
    constraint!.failureKind = 'constraint'; invalid!.failureKind = 'request';
    const legacy = { ...constraint!, id: '3' }; delete legacy.failureKind;
    s.turns[1]!.receipts!.push(legacy);
    const t = s.turns[3]!;
    const swipe = { narration: t.narration, receipts: t.receipts!, reasoning: null, toolEvents: [], exchange: [],
      rounds: [], usage: null, model: null, createdAt: 0, guidance: '', after: null };
    t.swipes = [{ ...swipe, narration: 'discarded-alternative', receipts: [{ ...swipe.receipts[0]!,
      rolls: [{ ...swipe.receipts[0]!.rolls![0]!, check: 'discarded-alternative' }] }] }, swipe]; t.swipeIndex = 1;
    for (const turn of s.turns) for (const r of turn.receipts ?? []) {
      r.lines = ['raw-diagnostic']; r.result = 'raw-diagnostic'; r.args = '{"private-proposed":"private-alternative"}';
    }
    const { texts, first, done } = await capture(s);
    expectOutcomes(texts[0]!);
    expectOutcomes(first.mechanicsEvidence!);
    expect(first.mechanicsEvidence).toMatch(/Not applied \(unclassified\):.*Chart.*insufficient_funds/);
    expect(first.summary).toBe(wrongSummary);
    expect(first.provenance![3]!.version).toBe(1);
    expect(first.mechanicsEvidence).toMatch(/Conflict \(summary\): "The Harbor gate check succeeded\.".*failure.*4 vs 8/);
    expect(texts[0]).not.toContain('Conflict (summary)');
    expect(texts[1]).toContain(first.mechanicsEvidence!);
    expect(done[1]!.chapter.mechanicsEvidence).toBeUndefined();
    const reopened = hydrateStory(JSON.parse(JSON.stringify(freezeChapters(s, done.slice(0, 1)).story)))!;
    const [prior] = reopened.chapters, [block] = planBlocks(reopened, 5).blocks;
    const next = buildChapterRequest(reopened, block!, prior!, OPENROUTER_BASE_URL, false);
    expect(next.ok && next.body.messages[0]!.content).toContain(`${wrongSummary}\n\nApp mechanics record:\n${first.mechanicsEvidence}`);
    reopened.mechanics!.settings.enabled = false;
    expect(buildChapterRequest(reopened, block!, prior!, OPENROUTER_BASE_URL, false))
      .toEqual(buildChapterRequest(reopened, block!, prior!.summary, OPENROUTER_BASE_URL, false));
  });

  it('T0: keeps a bounded, deterministic record of complete rows including rarer outcomes', async () => {
    const s = harbor();
    const original = s.turns[0]!.receipts![0]!;
    s.turns[0]!.receipts = Array.from({ length: 64 }, (_, i) => ({ ...original, id: String(i + 1) }));
    s.turns[1]!.receipts![0]!.failureKind = 'constraint';
    const { first } = await capture(s), record = first.mechanicsEvidence!;
    expect(record).toBeTruthy(); expect(record.length).toBeLessThanOrEqual(MAX_CHAPTER_EVIDENCE);
    expect(record).toMatch(/\d+ records omitted/);
    expect(record).toMatch(/Rejected \(constraint\):.*Chart/); expect(record).toContain('Conflict (summary)');
    expect(record).toContain('Confirmed creation: Tide moth'); expect(record).toContain('Confirmed purchase');
    expect((await capture(s)).first.mechanicsEvidence).toBe(record);
  });

  it('T0: does not infer a conflict from unrelated, hypothetical or ambiguous prose', async () => {
    const s = harbor(), t = s.turns[3]!;
    t.narration = 'You hoped\nthe Harbor gate check succeeded. The Outpost check succeeded. The Harbor gate check failed.';
    const roll = t.receipts![0]!.rolls![0]!;
    s.turns[0]!.playerRolls = [{ ...roll, total: 9, faces: [4, 5], success: true, margin: 1 }];
    const { first } = await capture(s);
    expect(first.mechanicsEvidence).toContain('Confirmed roll:');
    expect(first.mechanicsEvidence).not.toContain('Conflict (');
  });

  it('T0: refuses to freeze a chained result when just the preceding app record was edited', async () => {
    const s = harbor(), { done } = await capture(s);
    const first = freezeChapters(s, done.slice(0, 1));
    expect(first.frozen).toHaveLength(1);
    first.story.chapters[0]!.mechanicsEvidence = 'Corrected app record.';
    expect(freezeChapters(first.story, done.slice(1))).toMatchObject({ frozen: [], discarded: expect.stringContaining('previous chapter') });
  });

  it('T1: packages real engine receipts, freezes, reopens and gives the next narrator the receipt rather than the summary as authority', async () => {
    const s = harbor(), { first, done, texts } = await capture(s);
    const frozen = freezeChapters(s, done);
    expect(frozen.frozen).toHaveLength(2);
    const reopened = hydrateStory(JSON.parse(JSON.stringify(frozen.story)))!;
    expect(reopened.chapters[0]!.mechanicsEvidence).toBe(first.mechanicsEvidence);
    const sheets = reopened.mechanics!.sheets;
    expect(sheets.find((v) => v.name === 'Keeper')).toMatchObject({ stats: [{ name: 'Gold', value: 7 }], items: [] });
    expect(sheets.find((v) => v.name === 'Chandler')).toMatchObject({
      stats: [{ name: 'Gold', value: 3 }], items: [{ name: 'Oil', qty: 1 }, { name: 'Chart', qty: 1 }],
    });
    expect(sheets.find((v) => v.name === 'Courier')!.items).toMatchObject([{ name: 'Oil', qty: 1 }]);
    expect(sheets.find((v) => v.name === 'Tide moth')?.kind).toBe('creature');
    expectOutcomes(texts[0]!); expectOutcomes(first.mechanicsEvidence!);
    expect(first.mechanicsEvidence).toContain(`Conflict (summary): "${claim}"`);
    const account = `${wrongSummary}\n\nApp mechanics record:\n${first.mechanicsEvidence}`;
    expect(texts[1]).toContain(account);
    expect(buildSystem(reopened)).toContain(account);
    reopened.mechanics!.settings.enabled = false;
    const off = buildSystem(reopened);
    expect(off).toContain(wrongSummary); expect(off).not.toContain('App mechanics record:');
  });
});
