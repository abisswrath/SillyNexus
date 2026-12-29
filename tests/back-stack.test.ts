import { describe, expect, it, vi } from 'vitest';
import { createBackStack } from '../src/core/backStack.ts';

/** A browser tab: steps through the history arrive later, and a step below the first entry leaves the app. */
function tab(states: unknown[] = [null]) {
  const entries = [...states];
  let index = entries.length - 1;
  let left = false;
  const listeners: (() => void)[] = [];
  const step = async (by: number, own = false) => {
    await new Promise((resolve) => { setTimeout(resolve, 2); });
    // The page cannot step out of its own history: that does nothing. Only the player's Back leaves.
    if (index + by < 0) { left ||= !own; return; }
    if (index + by >= entries.length) return;
    index += by;
    for (const l of listeners) l();
  };
  const settled = () => new Promise<void>((resolve) => { setTimeout(resolve, 12); });
  return {
    win: {
      history: {
        get state() { return entries[index]; },
        pushState: (state: unknown) => { entries.splice(index + 1); entries.push(state); index++; },
        replaceState: (state: unknown) => { entries[index] = state; },
        go: (by = 0) => { void step(by, true); },
      },
      addEventListener: (_type: 'popstate', listener: () => void) => { listeners.push(listener); },
    },
    back: async () => { await step(-1); await settled(); },
    forward: async () => { await step(1); await settled(); },
    settled,
    depth: () => index,
    state: () => entries[index],
    left: () => left,
  };
}

/** A layer as the app has it: closing it takes it off the screen, which removes it from the stack. */
function opener(stack: ReturnType<typeof createBackStack>) {
  return (below = false, state?: Record<string, unknown>) => {
    const layer = { open: true, close: () => { layer.open = false; remove(); } };
    const pressed = vi.fn(() => { layer.close(); });
    const remove = stack.add({ close: pressed, state }, below);
    return Object.assign(layer, { pressed });
  };
}

describe('Back closes what is on top', () => {
  it('closes one layer at a time and leaves the app only when nothing is open', async () => {
    const t = tab(), open = opener(createBackStack(t.win));
    const panel = open(), dialog = open();
    await t.settled();
    expect(t.depth()).toBe(2);
    await t.back();
    expect([panel.open, dialog.open, t.depth()]).toEqual([true, false, 1]);
    await t.back();
    expect([panel.open, t.depth(), t.left()]).toEqual([false, 0, false]);
    await t.back();
    expect(t.left()).toBe(true);
  });

  it('gives the entry back when a layer closes with its own button', async () => {
    const t = tab(), open = opener(createBackStack(t.win));
    const panel = open();
    await t.settled();
    panel.close();
    await t.settled();
    expect(t.depth()).toBe(0);
    expect(panel.pressed).not.toHaveBeenCalled();
  });

  it('leaves the history alone when one layer replaces another', async () => {
    const t = tab(), open = opener(createBackStack(t.win));
    const menu = open();
    await t.settled();
    const entry = t.state();
    menu.close();
    const drawer = open();
    await t.settled();
    expect(t.state()).toBe(entry);
    await t.back();
    expect([drawer.open, t.depth()]).toEqual([false, 0]);
  });

  it('keeps what cannot close, at once or after trying to', async () => {
    const t = tab(), stack = createBackStack(t.win);
    const close = vi.fn<() => boolean | Promise<boolean>>();
    stack.add({ close });
    await t.settled();
    const answers: (() => boolean | Promise<boolean>)[] = [
      () => false,
      () => Promise.resolve(false),
      () => Promise.reject(new Error('could not save')),
    ];
    for (const [i, answer] of answers.entries()) {
      close.mockImplementationOnce(answer);
      await t.back();
      expect([close.mock.calls.length, t.depth(), t.left()]).toEqual([i + 1, 1, false]);
    }
  });

  it('puts the story under what was already open, and saves the state of a layer in its entry', async () => {
    const t = tab(), open = opener(createBackStack(t.win));
    const drawer = open(), story = open(true);
    await t.settled();
    await t.back();
    expect([drawer.open, story.open]).toEqual([false, true]);
    const scene = open(false, { sceneView: true });
    await t.settled();
    expect(t.state()).toMatchObject({ sceneView: true });
    scene.close();
    await t.settled();
    expect(t.state()).not.toHaveProperty('sceneView');
  });

  it('removes the entries a reload left behind, and does not reopen anything with Forward', async () => {
    const t = tab([null, { back: 1 }, { back: 2 }]), open = opener(createBackStack(t.win));
    await t.settled();
    expect(t.depth()).toBe(0);
    const panel = open();
    await t.settled();
    await t.back();
    await t.forward();
    expect([panel.open, t.depth(), t.left()]).toEqual([false, 0, false]);
  });

  it('works on when a layer does not close after all, or there is nothing left to step back to', async () => {
    const t = tab(), stack = createBackStack(t.win, 5);
    const stays = vi.fn(() => {});
    stack.add({ close: stays });
    await t.settled();
    for (const times of [1, 2]) {
      await t.back();
      expect([stays.mock.calls.length, t.depth(), t.left()]).toEqual([times, 1, false]);
    }
    const copied = tab([{ back: 2 }]), open = opener(createBackStack(copied.win, 5));
    await copied.settled();
    const panel = open();
    await copied.settled();
    await copied.back();
    expect([panel.open, copied.depth(), copied.left()]).toEqual([false, 0, false]);
  });

  it('waits for its own step back before it adds the next layer', async () => {
    const t = tab(), open = opener(createBackStack(t.win));
    const menu = open();
    await t.settled();
    menu.close();
    await Promise.resolve(); // The step back is on its way, not there yet.
    await Promise.resolve();
    const drawer = open();
    await t.settled();
    expect([drawer.open, t.depth()]).toEqual([true, 1]);
    await t.back();
    expect([drawer.open, t.depth(), t.left()]).toEqual([false, 0, false]);
  });
});
