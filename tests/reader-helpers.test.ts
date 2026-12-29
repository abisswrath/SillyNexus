import { describe, expect, it, vi } from 'vitest';
import { createDrafts } from '../src/core/drafts.ts';
import { waitUpTo } from '../src/core/waitUpTo.ts';
import { keepAwake, type AwakeWindow } from '../src/core/wakeLock.ts';

const soon = () => new Promise<void>((resolve) => { setTimeout(resolve, 5); });

describe('waitUpTo: Send waits for the sheet update', () => {
  const never = new Promise<void>(() => {});
  const ended = async (done: Promise<void>) => { let yes = false; void done.then(() => { yes = true; }); await soon(); return yes; };

  it('ends at once when the player presses Stop or Send now', async () => {
    const stop = new AbortController();
    const wait = waitUpTo(never, 60_000, stop.signal);
    expect(await ended(wait.done)).toBe(false);
    stop.abort();
    expect(await ended(wait.done)).toBe(true);
    expect(await ended(waitUpTo(never, 60_000, stop.signal).done)).toBe(true);
    const other = waitUpTo(never, 60_000, new AbortController().signal);
    other.skip();
    expect(await ended(other.done)).toBe(true);
  });

  it('ends with the update, even a failed one, or when it takes too long', async () => {
    const { signal } = new AbortController();
    expect(await ended(waitUpTo(Promise.resolve(), 60_000, signal).done)).toBe(true);
    expect(await ended(waitUpTo(Promise.reject(new Error('no answer')), 60_000, signal).done)).toBe(true);
    expect(await ended(waitUpTo(never, 1, signal).done)).toBe(true);
  });
});

describe('keepAwake: the screen stays on while a reply is written', () => {
  function phone(request?: () => Promise<{ released: boolean; release(): Promise<void> }>) {
    const locks: { released: boolean; release(): Promise<void> }[] = [];
    const listeners = new Set<() => void>();
    const ask = vi.fn(request ?? (async () => {
      const lock = { released: false, release: async () => { lock.released = true; } };
      locks.push(lock);
      return lock;
    }));
    const page = { visibilityState: 'visible' as DocumentVisibilityState };
    const document = Object.assign(page, {
      addEventListener: (_type: string, listener: () => void) => { listeners.add(listener); },
      removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener); },
    }) as unknown as AwakeWindow['document'];
    const show = async (state: DocumentVisibilityState) => {
      page.visibilityState = state;
      if (state === 'hidden') for (const lock of locks) lock.released = true; // The browser does this.
      for (const listener of listeners) listener();
      await soon();
    };
    return { host: { navigator: { wakeLock: { request: ask } }, document }, ask, locks, listeners, show };
  }

  it('asks once, again after the player leaves and returns, and lets go at the end', async () => {
    const p = phone();
    const stop = keepAwake(p.host);
    await soon();
    await p.show('visible');
    expect(p.ask).toHaveBeenCalledTimes(1);
    await p.show('hidden');
    expect(p.ask).toHaveBeenCalledTimes(1);
    await p.show('visible');
    expect(p.locks.map((l) => l.released)).toEqual([true, false]);
    stop();
    await soon();
    expect(p.locks.map((l) => l.released)).toEqual([true, true]);
    await p.show('visible');
    expect([p.ask.mock.calls.length, p.listeners.size]).toEqual([2, 0]);
  });

  it('lets go of a lock that arrives after the reply, and works without the feature or when it is refused', async () => {
    const p = phone();
    keepAwake(p.host)();
    await soon();
    expect(p.locks.map((l) => l.released)).toEqual([true]);
    keepAwake({ navigator: {}, document: p.host.document })();
    keepAwake(phone(() => Promise.reject(new Error('low battery'))).host)();
    await soon();
  });
});

describe('drafts: what is being typed survives leaving the story', () => {
  function browser(room = Number.POSITIVE_INFINITY) {
    const saved = new Map<string, string>([['sillynexus.settings.v1', '{}']]);
    return {
      saved,
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { if (value.length > room) throw new Error('QuotaExceededError'); saved.set(key, value); },
      removeItem: (key: string) => { saved.delete(key); },
      key: (i: number) => [...saved.keys()][i] ?? null,
      get length() { return saved.size; },
    };
  }

  it('keeps one text per story, and only those without a password in the browser', () => {
    const storage = browser(), drafts = createDrafts(storage);
    drafts.write('open', 'I knock.', true);
    drafts.write('secret', 'I hide the letter.', false);
    expect([drafts.read('open'), drafts.read('secret'), drafts.read('other')]).toEqual(['I knock.', 'I hide the letter.', '']);
    expect([...storage.saved.values()].join()).not.toContain('letter');
    const reloaded = createDrafts(storage);
    expect([reloaded.read('open'), reloaded.read('secret')]).toEqual(['I knock.', '']);
    drafts.write('open', '', true);
    expect([drafts.read('open'), createDrafts(storage).read('open')]).toEqual(['', '']);
    expect([...storage.saved.keys()]).toEqual(['sillynexus.settings.v1']);
  });

  it('forgets a locked story, and stories that are gone or got a password', () => {
    const storage = browser(), drafts = createDrafts(storage);
    drafts.write('secret', 'I hide the letter.', false);
    drafts.forget('secret');
    expect(drafts.read('secret')).toBe('');
    for (const id of ['a', 'b', 'c']) drafts.write(id, `Text ${id}`, true);
    drafts.keepOnly(['b']);
    const reloaded = createDrafts(storage);
    expect(['a', 'b', 'c'].map(reloaded.read)).toEqual(['', 'Text b', '']);
    drafts.clear();
    expect([drafts.read('b'), createDrafts(storage).read('b'), storage.length]).toEqual(['', '', 1]);
  });

  it('does not bring back an older text when the browser is full', () => {
    const storage = browser(10), drafts = createDrafts(storage);
    drafts.write('open', 'Short.', true);
    drafts.write('open', 'Short, and then much longer.', true);
    expect(drafts.read('open')).toBe('Short, and then much longer.');
    expect(createDrafts(storage).read('open')).toBe('');
  });
});
