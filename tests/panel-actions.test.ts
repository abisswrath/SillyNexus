import { describe, expect, it } from 'vitest';
import {
  buildPanelPromptNote,
  computeNetPanelDiff,
  formatPanelChanges,
  formatPanelPills,
  hasNetPanelDiff,
  replayPanelActions,
  undoPanelPill,
} from '../src/core/panelActions.ts';
import { defaultStorySheets } from '../src/core/sheets.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { runTurn, undoLast } from '../src/core/runTurn.ts';
import { deleteMessage, retryLast } from '../src/core/actions.ts';
import type { GenerateOk, PanelAction } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };
const okReply = (content: string): GenerateOk => ({
  ok: true, content, model: settings.model, finishReason: 'stop',
  usage: null, providerExtras: {}, requestId: null, request: { url: 'mock:', body: '' },
});

const HERO_BASE = [
  'Vitals:',
  'HP: 20/20',
  '',
  'Attributes:',
  'Strength: 10',
  'Agility: 8',
  'Unspent points: 3',
  '',
  'Equipment:',
  'Weapon: Rusty dagger',
  '',
  'Inventory:',
  '- Steel sword',
  '- Lantern',
  '- Broken cup',
  '- Old coin (for sale)',
].join('\n');

describe('Entrega 3 — Protagonist Panel actions, replay, net diff, PAN-11 & Table 8.3', () => {
  it('replays all 6 panel actions, computes exact Table 8.3 phrasing, and supports per-pill Undo', () => {
    const actions: PanelAction[] = [
      { id: 'a1', type: 'point', name: 'Strength', by: 1 },
      { id: 'a2', type: 'point', name: 'Strength', by: 1 },
      { id: 'a3', type: 'equip', item: 'Steel sword', slot: 'Weapon' },
      { id: 'a4', type: 'sell', item: 'Lantern', on: true },
      { id: 'a5', type: 'sell', item: 'Old coin', on: false },
      { id: 'a6', type: 'drop', item: 'Broken cup' },
    ];

    const replayed = replayPanelActions(HERO_BASE, actions);
    expect(replayed.droppedNotices).toEqual([]);
    expect(replayed.validActions).toHaveLength(6);
    expect(replayed.text).toContain('Strength: 12');
    expect(replayed.text).toContain('Unspent points: 1');
    expect(replayed.text).toContain('Weapon: Steel sword');
    expect(replayed.text).toContain('Lantern (to sell)');
    expect(replayed.text).not.toContain('Old coin (for sale)');
    expect(replayed.text).not.toContain('Broken cup');

    const diff = computeNetPanelDiff(HERO_BASE, replayed.text);
    expect(hasNetPanelDiff(diff)).toBe(true);
    const summary = formatPanelChanges(diff);
    expect(summary).toContain('spends 2 unspent points: Strength 10 => 12');
    expect(summary).toContain('equips Steel sword (Weapon) in place of Rusty dagger');
    expect(summary).toContain('decides to sell Lantern when there is a chance');
    expect(summary).toContain('decides to keep Old coin after all');
    expect(summary).toContain('gets rid of Broken cup');

    const pills = formatPanelPills(diff);
    expect(pills.map((p) => p.label)).toEqual([
      'Strength 10 → 12',
      'Equip Steel sword',
      'Sell Lantern',
      'Keep Old coin',
      'Drop Broken cup',
    ]);

    // Undo one pill removes both Strength point clicks cleanly
    const afterUndo = undoPanelPill(actions, 'point', 'Strength');
    expect(afterUndo.some((a) => a.type === 'point')).toBe(false);
    expect(afterUndo).toHaveLength(4);
  });

  it('PAN-11: drops invalidated pending actions with human notices when Sheet AI changes the base sheet', () => {
    const actions: PanelAction[] = [
      { id: 'a1', type: 'equip', item: 'Steel sword', slot: 'Weapon' },
      { id: 'a2', type: 'drop', item: 'Broken cup' },
    ];
    // Background Sheet AI removed Steel sword from inventory before player clicked Send
    const updatedBase = HERO_BASE.replace('- Steel sword\n', '');
    const replayed = replayPanelActions(updatedBase, actions);
    expect(replayed.validActions).toEqual([actions[1]]);
    expect(replayed.droppedNotices).toHaveLength(1);
    expect(replayed.droppedNotices[0]).toMatch(/Steel sword/i);
    expect(replayed.text).not.toContain('Broken cup');
  });

  it('builds narrated vs settled prompt notes, freezes them on the turn, and respects two-baseline snapshot semantics (Table 7.7)', async () => {
    const story = createSampleStory(false);
    const st = defaultStorySheets(true);
    st.list = [{
      id: 'sh_hero', name: 'Kael', aliases: [], castId: null, isProtagonist: true,
      text: HERO_BASE, status: 'active', send: 'auto', aiUpdates: true, origin: 'user', updatedAt: 1,
    }];
    story.sheets = st;

    const actions: PanelAction[] = [{ id: 'a1', type: 'equip', item: 'Steel sword', slot: 'Weapon' }];
    const replayed = replayPanelActions(HERO_BASE, actions);
    const diff = computeNetPanelDiff(HERO_BASE, replayed.text);

    // Narrated mode (default)
    const narratedNote = buildPanelPromptNote(story, 'Kael', diff)!;
    expect(narratedNote.note).toContain('Kael');
    expect(narratedNote.note).toContain('equips Steel sword');

    // Settled mode (narrate = false)
    const settledStory = { ...story, sheets: { ...st, settings: { ...st.settings, narrate: false } } };
    const settledNote = buildPanelPromptNote(settledStory, 'Kael', diff)!;
    expect(settledNote.note).not.toBe(narratedNote.note);

    // Commit a turn with pre-panel snapshot and post-panel preReplySheets
    const prePanelList = structuredClone(st.list);
    const postPanelList = st.list.map((s) => ({ ...s, text: replayed.text }));
    const turnBase = { ...story, sheets: { ...st, list: postPanelList } };
    const r = await runTurn(turnBase, settings, 'I draw my blade.', async () => okReply('The steel sings.'), {
      panelNote: narratedNote.note,
      panelPills: narratedNote.pills,
      panelSummary: narratedNote.summary,
      preReplySheets: postPanelList,
    });
    if (!r.ok) throw new Error(r.aborted ? 'aborted' : r.message);

    // Store pre-panel sheets in snapshot (exactly as App.tsx does)
    const committed = {
      ...r.story,
      turns: r.story.turns.map((t, i) => (i === r.story.turns.length - 1 && t.snapshot ? { ...t, snapshot: { ...t.snapshot, sheets: prePanelList } } : t)),
    };

    // Frozen panelNote stays in history on subsequent requests (never altered even if narrate toggles!)
    const nextBuilt = buildRequest({ ...committed, sheets: { ...committed.sheets!, settings: { ...st.settings, narrate: false } } }, settings, 'Next move.');
    if (!nextBuilt.ok) throw new Error(nextBuilt.reason);
    const histUser = nextBuilt.body.messages.find((m) => m.role === 'user' && m.content.includes('I draw my blade.'))!;
    expect(histUser.content).toContain(narratedNote.note);

    // Retry keeps panel changes (preReplySheets) rather than reverting them!
    const retried = await retryLast(committed, settings, async () => okReply('A second swing.'));
    if (!retried.ok) throw new Error(retried.aborted ? 'aborted' : retried.message);
    expect(retried.story.sheets!.list[0]!.text).toContain('Weapon: Steel sword');

    // Delete reply ONLY keeps panel changes (preReplySheets)
    const delReply = deleteMessage(committed, committed.turns.length - 1, 'reply')!;
    expect(delReply.sheets!.list[0]!.text).toContain('Weapon: Steel sword');

    // Undo / Delete whole turn reverts BEFORE panel clicks (snapshot.sheets)
    const undone = undoLast(committed)!;
    expect(undone.sheets!.list[0]!.text).toContain('Weapon: Rusty dagger');
  });
});
