import { describe, expect, it, vi } from 'vitest';
import { continueLast, retryFrom, retryLast, selectSwipe } from '../src/core/actions.ts';
import { DEFAULT_SETTINGS, defaultPlay } from '../src/core/defaults.ts';
import { withPanelChanges } from '../src/core/panelActions.ts';
import { errorWithOffer, INTERRUPTED, keepableText, keepPartial } from '../src/core/partialReply.ts';
import { runTurn, undoLast, type RunResult, type Transport } from '../src/core/runTurn.ts';
import { defaultStorySheets } from '../src/core/sheets.ts';
import { applySpend, ledgerTotal } from '../src/core/spend.ts';
import type { GenerateOk, Story } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };
const reply = (content: string): GenerateOk => ({
  ok: true, model: settings.model, content, finishReason: 'stop', usage: null, requestId: null, providerExtras: {}, request: { url: 'mock:', body: '' },
});
const done = (r: RunResult) => { if (!r.ok) throw new Error(r.aborted ? 'aborted' : r.message); return r; };
const arrived = { text: 'The latch gives way and', reasoning: 'The door first.' };
/** The story once the stopped request is in its spending, which is what the player keeps the text on. */
const stopped = (story: Story) => applySpend(story, [], true);

describe('Keep what arrived', () => {
  it('saves a stopped first reply as a turn that can be undone, retried and extended, without paying or asking again', async () => {
    const base = stopped(createSampleStory());
    base.play = { ...defaultPlay(true), streaming: true };
    const asked = vi.fn();
    const kept = done(await keepPartial(base, arrived, (story, transport) =>
      runTurn(story, settings, 'I push the door.', (...args) => { asked(); return transport(...args); }, { turnId: 'turn-kept' })));
    expect(asked).toHaveBeenCalledTimes(1); // The picture picker is on, and it was not asked.
    expect(kept.turn).toMatchObject({ id: 'turn-kept', kind: 'action', input: 'I push the door.', narration: arrived.text, reasoning: arrived.reasoning, usage: null });
    expect(kept.turn.rounds.map((r) => [r.purpose, r.finishReason])).toEqual([['narration', INTERRUPTED]]);
    expect(kept.turn.media).toBeUndefined();
    expect(kept.story.play).toBe(base.play);
    expect(kept.story.spend).toEqual(base.spend);
    expect(ledgerTotal(kept.story.spend)).toMatchObject({ requests: 1, unknown: 1 });
    expect(undoLast(kept.story)!.turns).toEqual(base.turns);

    const bodies: string[] = [];
    const more: Transport = async (body) => { bodies.push(JSON.stringify(body.messages)); return reply(bodies.length > 1 ? '{}' : 'the hall lies open.'); };
    const extended = done(await continueLast(kept.story, settings, more));
    expect(bodies[0]).toContain(arrived.text);
    expect(extended.turn.narration).toBe(`${arrived.text} the hall lies open.`);
    expect(extended.turn.rounds.filter((r) => r.purpose !== 'media').at(-1)!.finishReason).toBe('stop');
  });

  it('keeps a cut retry as another version, and the cut end of an extension in its place', async () => {
    const first = done(await runTurn(createSampleStory(), settings, 'I wait.', async () => reply('Nothing moves.')));
    const base = stopped(first.story);
    const retried = done(await keepPartial(base, arrived, (story, transport) => retryLast(story, settings, transport, 'Louder.')));
    expect(retried.turn.swipes!.map((s) => s.narration)).toEqual(['Nothing moves.', arrived.text]);
    expect(retried.turn.swipes![1]!.rounds.at(-1)!.finishReason).toBe(INTERRUPTED);
    expect(retried.turn.rounds.at(-1)!.finishReason).toBe(INTERRUPTED);
    expect(selectSwipe(retried.story, retried.story.turns.length - 1, 0)!.turns.at(-1)!.narration).toBe('Nothing moves.');

    const extended = done(await keepPartial(base, arrived, (story, transport) => continueLast(story, settings, transport)));
    expect(extended.turn.narration).toBe(`Nothing moves.\n\n${arrived.text}`);
    expect(extended.turn.rounds.map((r) => r.finishReason)).toEqual(['stop', INTERRUPTED]);
    for (const r of [retried, extended]) expect(r.story.spend).toEqual(base.spend);

    const older = await keepPartial(base, arrived, (story, transport) => retryFrom(story, 0, settings, transport));
    expect(older.ok).toBe(false); // The opening was written by the author and cannot be retried: nothing is saved.
  });

  it('offers only text the player could read, without half a tag or half the private notes', () => {
    expect(keepableText('She turns to the\n')).toBe('She turns to the');
    expect(keepableText('She turns.\n\n<not')).toBe('She turns.');
    expect(keepableText('She turns.\n<notes>\nThe letter is fal')).toBe('She turns.');
    expect(keepableText('She turns.\n<notes>\nThe letter.\n</notes>')).toBe('She turns.\n<notes>\nThe letter.\n</notes>');
    expect(keepableText('She turns.\n<notes>\nThe letter.\n</no')).toBe('She turns.');
    for (const nothing of ['', '  \n', '<plan>Open the door, then', '<notes>\nThe letter.\n</notes>', '<']) expect(keepableText(nothing)).toBe('');
  });

  it('does not say that the text was lost while it can still be kept', () => {
    expect(errorWithOffer('The response stream failed. The incomplete reply was not saved. — The provider reported an error. The partial reply was not saved.'))
      .toBe('The response stream failed. — The provider reported an error. Keep what arrived, or discard it.');
    expect(errorWithOffer('The connection was lost. The incomplete reply was not saved; the provider may still bill it.'))
      .toBe('The connection was lost. The provider may still bill it. Keep what arrived, or discard it.');
  });

  it('applies the changes from the character panel to the turn that is saved, and Undo goes back to before them', async () => {
    const story = createSampleStory();
    const sheets = defaultStorySheets(true);
    sheets.list = [{ id: 'hero', name: 'Kael', aliases: [], castId: null, isProtagonist: true, text: 'Equipment:\nWeapon: Rusty dagger\n\nInventory:\n- Steel sword',
      status: 'active', send: 'auto', aiUpdates: true, origin: 'user', updatedAt: 1 }];
    sheets.pendingActions = [{ id: 'a1', type: 'equip', item: 'Steel sword', slot: 'Weapon' }];
    story.sheets = sheets;
    const finish = (from: Story, transport: Transport) => withPanelChanges(from, (now, panel) => runTurn(now, settings, 'I draw my blade.', transport, panel));
    const cut = await finish(story, async () => ({ ok: false, error: { code: 'network_error', message: 'The connection was lost.' } }));
    expect(cut.ok).toBe(false);
    expect(story.sheets.pendingActions).toHaveLength(1);
    const kept = done(await keepPartial(stopped(story), arrived, finish));
    expect(kept.turn).toMatchObject({ narration: arrived.text, panelPills: 'Equip Steel sword' });
    expect(kept.turn.panelNote).toContain('Steel sword');
    expect(kept.story.sheets).toMatchObject({ pendingActions: [], list: [{ text: expect.stringContaining('Weapon: Steel sword') }] });
    expect(undoLast(kept.story)!.sheets!.list[0]!.text).toContain('Weapon: Rusty dagger');
  });
});
