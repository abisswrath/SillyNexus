import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MechanicalOutcomes } from '../src/components/MechanicalOutcomes.tsx';
import { TurnView, type TurnActions } from '../src/components/TurnView.tsx';
import { authoredOpening } from '../src/core/factory.ts';
import { DEFAULT_PRESENTATION } from '../src/core/defaults.ts';
import { draw } from '../src/core/mechanics/dice.ts';
import { defaultMechanics, executeCalls } from '../src/core/mechanics/index.ts';
import type { DiceResult, Mechanics, MechReceipt, ToolCall } from '../src/core/types.ts';

function campaign() {
  const m = defaultMechanics();
  Object.assign(m.settings, { enabled: true, functions: true, journal: true, target: 'atMost' });
  return m;
}
const call = (name: string, args: object): ToolCall =>
  ({ id: 'synthetic', type: 'function', function: { name, arguments: JSON.stringify(args) } });
function run(calls: ToolCall[], mechanics: Mechanics = campaign(), receipts: MechReceipt[] = []) {
  return executeCalls(mechanics, calls, { receipts, round: 1, cast: [], settings: mechanics.settings, rng: () => 4 });
}
const actor = () => call('create_sheet', { name: 'Glass tern', kind: 'creature', stats: [{ name: 'HP', value: 4, max: 6 }],
  items: [{ name: 'Ribbon', qty: 2 }], conditions: [{ name: 'Tired' }], notes: 'Blue; silver.\n<em>Folded wings</em>' });
const show = (receipts?: readonly MechReceipt[], rolls?: readonly DiceResult[]) =>
  renderToStaticMarkup(createElement(MechanicalOutcomes, { receipts, rolls }));

describe('SN-038 player-facing mechanical outcomes', () => {
  it('adds no panel to an ordinary narrative turn', () => {
    expect(show()).toBe('');
    expect(show([], [])).toBe('');
  });

  describe('reader placement of mechanical outcomes', () => {
    const noop = () => {};
    const actions: TurnActions = { retry: async () => false, extend: noop, swipe: noop, edit: noop, deleteFrom: noop, deleteMessage: noop };
    const turn = authoredOpening('The glass tern takes flight.', 1);
    const renderTurn = (props: Partial<Parameters<typeof TurnView>[0]>) => renderToStaticMarkup(createElement(TurnView, {
      turn, index: 0, latest: true, busy: false, retryable: false, actions, ...props,
    }));
    const receipt = run([actor()]).receipts;
    it('puts a single closed disclosure after reasoning and before the prose, even if reasoning starts expanded', () => {
      const html = renderTurn({ turn: { ...turn, reasoning: 'Inspect the wings.', receipts: receipt },
        presentation: { ...DEFAULT_PRESENTATION, expandReasoning: true } });
      const tag = html.match(/<details\b[^>]*aria-label="Mechanical outcomes"[^>]*>/g) ?? [];
      expect(tag).toHaveLength(1);
      expect(tag[0]).not.toMatch(/\sopen\b/);
      expect(html.indexOf('Inspect the wings.')).toBeLessThan(html.indexOf(tag[0]!));
      expect(html.indexOf('Created Glass tern')).toBeLessThan(html.indexOf('The glass tern takes flight.'));
      expect(html.match(/<strong>Created Glass tern<\/strong>/g)).toHaveLength(1);
    });
    it('offers the same disclosure without reasoning, but none for an ordinary turn or an idle tool round', () => {
      const staged = renderTurn({ pending: true, activity: { calling: [], staged: receipt } });
      expect(staged).toMatch(/<details\b[^>]*aria-label="Mechanical outcomes"[^>]*>/);
      expect(staged.indexOf('Created Glass tern')).toBeLessThan(staged.indexOf('The glass tern takes flight.'));
      expect(renderTurn({})).not.toContain('Mechanical outcomes');
      expect(renderTurn({ pending: true, activity: { calling: [], staged: [] } })).not.toContain('Mechanical outcomes');
    });
  });

  it('shows the saved creation and read snapshots as labeled facts, not field mutations or executable markup', () => {
    const { receipts } = run([actor(), call('read_sheet', { sheet: 'Glass tern' })]);
    for (const [i, title] of ['Created Glass tern', 'Read Glass tern'].entries()) {
      const html = show([receipts[i]!]);
      expect(html).toContain('aria-label="Mechanical outcomes"');
      expect(html).toContain(title);
      expect(html).toContain(i === 0 ? 'Applied' : 'Read only');
      expect(html).toContain('<summary>Sheet details</summary>');
      expect(html).toContain('<dt>Stats</dt><dd>HP 4/6</dd>');
      expect(html).toContain('Blue; silver.\n&lt;em&gt;Folded wings&lt;/em&gt;');
      expect(html).not.toMatch(/<em>|<table|sh_[a-z0-9]+|ok (read|create)_sheet|"sheet":/);
    }
  });

  it('renders only the settled per-sheet values, in order, instead of proposed amounts or text lookalikes', () => {
    const { mechanics } = run([actor(), call('create_sheet', { name: 'Porter', kind: 'npc' })]);
    const { receipts } = run([call('edit_sheets', { ops: [
      { op: 'add_stat', sheet: 'Glass tern', name: 'HP', amount: 80 },
      { op: 'give', sheet: 'Glass tern', to: 'Porter', name: 'Ribbon', qty: 1 },
      { op: 'remove_condition', sheet: 'Glass tern', name: 'Tired' },
      { op: 'set_stat', sheet: 'Porter', name: 'Fare', value: 0 },
      { op: 'set_notes', sheet: 'Porter', text: 'Ready.' },
    ] })], mechanics);
    const receipt = { ...receipts[0]!, lines: ['FAKE: HP 4/6 -> 84/6'], result: '{"raw-only":true}' };
    const raw = JSON.stringify(receipt), html = show([receipt]);
    expect(html).toContain('Glass tern field changes</caption>');
    expect(html).toContain('Porter field changes</caption>');
    expect(html).toContain('<th scope="col">Before</th><th scope="col">After</th>');
    expect(html).toContain('<th scope="row">HP</th><td>4/6</td><td>6/6<small');
    expect(html).toContain('Clamped to limit');
    expect(html).toContain('Item: Ribbon</th><td>2</td><td>1</td>');
    expect(html).toContain('Item: Ribbon</th><td>0</td><td>1</td>');
    expect(html).toMatch(/Condition: Tired<\/th><td>present<\/td><td><span[^>]*>None<\/span>/);
    expect(html).toMatch(/Fare<\/th><td><span[^>]*>None<\/span><\/td><td>0<\/td>/);
    expect(html).toMatch(/Notes<\/th><td><span[^>]*>Empty<\/span><\/td><td>Ready\.<\/td>/);
    expect(html).not.toMatch(/FAKE|84\/6|raw-only|"amount":/);
    expect(JSON.stringify(receipt)).toBe(raw);
  });

  it('distinguishes an unchanged field from deleting a sheet with no field rows', () => {
    const { receipts } = run([actor(), call('edit_sheets', { ops: [{ op: 'set_status', sheet: 'Glass tern', status: 'active' }] }),
      call('edit_sheets', { ops: [{ op: 'delete', sheet: 'Glass tern' }] })]);
    expect(show([receipts[1]!])).toContain('No change');
    expect(show([receipts[1]!])).toContain('Status</th><td>active</td><td>active</td>');
    const deleted = show([receipts[2]!]);
    expect(deleted).toContain('Deleted Glass tern');
    expect(deleted).not.toContain('<table');
  });

  it('separates player and DM rolls, preserves every face, and uses the saved comparison, even at target zero', () => {
    const faces = [6, 1, 2];
    const player = draw({ check: 'Listen', notation: '3d6kl2', modifier: -1, target: 3 }, { target: 'atMost' }, () => faces.shift()!);
    const { receipts } = run([call('roll_dice', { check: 'Find the path', notation: '2d6kh1+1', target: 0 })]);
    const html = show(receipts, [player]);
    expect(html).toContain('aria-label="Player roll: Listen"');
    expect(html).toContain('aria-label="DM roll: Find the path"');
    expect(html.indexOf('Player roll: Listen')).toBeLessThan(html.indexOf('DM roll: Find the path'));
    for (const [term, value] of [['Faces', '6, 1, 2'], ['Kept', '1, 2'], ['Modifier', '-1'], ['Total', '2'], ['Result', 'Success by 1'],
      ['Faces', '4, 4'], ['Kept', '4'], ['Modifier', '+1'], ['Total', '5'], ['Target', '0'], ['Result', 'Failure by 5']]) {
      expect(html).toContain(`<dt>${term}</dt><dd>${value}</dd>`);
    }
    const untargeted = show([], [draw({ check: 'Weather', notation: 'd6-4' }, { target: 'atLeast' }, () => 4)]);
    expect(untargeted).toContain('<dt>Total</dt><dd>0</dd>');
    expect(untargeted).toContain('<dt>Target</dt><dd>None</dd>');
    expect(untargeted).not.toMatch(/Success|Failure/);
  });

  it('shows the recorded journal as current state without inventing a previous situation or splitting authored objectives', () => {
    const { receipts } = run([call('update_journal', { situation: 'The gate is open.', objectives: ['Find the seal; keep it dry'],
      quests: [{ title: 'Crossing', status: 'done', progress: '<b>Across</b>' }] })]);
    const html = show(receipts);
    expect(html).toContain('Journal updated');
    expect(html).toContain('<dt>Situation</dt><dd>The gate is open.</dd>');
    expect(html).toContain('<dt>Objectives</dt><dd>Find the seal; keep it dry</dd>');
    expect(html).toContain('<dt>Quest</dt><dd>Crossing — done: &lt;b&gt;Across&lt;/b&gt;</dd>');
    expect(html).not.toMatch(/Before|After|q_[0-9a-f]{16}/);
    expect(show(run([call('update_journal', { objectives: [] })]).receipts)).toContain('The journal is empty.');
  });

  it('does not re-display rejected attempts, duplicate results or unknown functions as applied facts', () => {
    const market = run([call('create_sheet', { name: 'Mapmaker', kind: 'npc', items: [{ name: 'Secret map', qty: 1 }] })]).mechanics;
    const { receipts } = run([actor(), actor(), call('edit_sheets', { ops: [{ op: 'buy', sheet: 'Glass tern', from: 'Mapmaker', name: 'Secret map', price: 99 }] }),
      call('not_offered', { privateArgument: true })], market);
    for (const [i, reason] of ['Duplicate of receipt #1', 'Insufficient funds.', 'Unknown function: not_offered'].entries()) {
      const html = show([{ ...receipts[i + 1]!, changes: receipts[0]!.changes }]);
      expect(html).toContain('Not applied');
      expect(html).toContain(reason);
      expect(html).not.toMatch(/Original result|Nothing in this call|Glass tern|Blue; silver|Secret map|privateArgument|<table/);
    }
  });

  it('keeps incomplete or unfamiliar records honest; diagnostic objects are Inspector-only', () => {
    const [base] = run([actor()]).receipts;
    for (const [tool, text] of [['edit_sheets', 'Field changes were not recorded.'], ['roll_dice', 'Roll details were not recorded.'],
      ['read_sheet', 'Sheet details were not recorded.'], ['update_journal', 'Journal details were not recorded.'], ['future_call', 'No readable outcome']]) {
      const raw = '{"raw-only":{"proposed":99}}';
      const html = show([{ ...base!, tool: tool!, changes: undefined, lines: [raw], result: raw, args: raw }]);
      expect(html).toContain(text);
      expect(html).not.toMatch(/raw-only|proposed|<table/);
    }
  });

  it('folds long values without shortening them or promoting literal markup to elements', () => {
    const notes = `<mark>${'unbroken'.repeat(65)}</mark>`;
    const { receipts } = run([actor(), call('edit_sheets', { ops: [{ op: 'set_notes', sheet: 'Glass tern', text: notes }] })]);
    const html = show([receipts[1]!]);
    expect(html).toContain('<summary>View 1 field</summary>');
    expect(html).toContain(`&lt;mark&gt;${'unbroken'.repeat(65)}&lt;/mark&gt;`);
    expect(html).not.toContain('<mark>');
  });
});
