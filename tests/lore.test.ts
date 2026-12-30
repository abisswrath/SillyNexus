import { describe, expect, it } from 'vitest';
import { createSampleStory, makeScriptedTransport } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { buildRequest, prefixHash } from '../src/core/prompts.ts';
import { runTurn } from '../src/core/runTurn.ts';
import { retryLast } from '../src/core/actions.ts';
import { cleanKeys, firstMention, loreBlock, triggeredLore } from '../src/core/lore.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import type { ChatBody, CodexEntry, Story } from '../src/core/types.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'm1', provider: undefined, reasoning: undefined, historyLimit: 0 };

function entry(title: string, keys: string[], extra: Partial<CodexEntry> = {}): CodexEntry {
  return { id: `x_${title}`, slug: title.toLowerCase(), title, description: '', content: `${title} lore text.`, category: 'location', writable: true, origin: 'author', pinned: false, revealed: true, keywords: keys, ...extra };
}

function withLore(...codex: CodexEntry[]): Story {
  const s = createSampleStory();
  s.codex = codex;
  delete s.codexBase;
  return s;
}

const lastUser = (b: ChatBody) => String(b.messages.at(-1)!.content);
const sent = (b: ChatBody) => b.messages.map((m) => String(m.content)).join('\n');
const count = (b: ChatBody, text: string) => sent(b).split(text).length - 1;

describe('keyword lore', () => {
  it('cleans trigger words', () => {
    expect(cleanKeys(' Marrow  Quay, quay ,,Lantern\u0007Guild ')).toEqual(['Marrow Quay', 'quay', 'Lantern Guild']);
    expect(cleanKeys(['A', 'a', 3, 'B'])).toEqual(['A', 'B']);
    const many = Array.from({ length: 60 }, (_, i) => `the ${i}th door of the long gallery behind the old customs house`);
    expect(cleanKeys(many)).toEqual(many);
  });

  it('sends every entry a message mentions, whatever they add up to, and a save keeps them', async () => {
    const codex = Array.from({ length: 40 }, (_, i) => entry(`Place ${i}`, [`place ${i}`], i ? {} : { content: 'Long. '.repeat(6000) }));
    const r = await runTurn(withLore(...codex), settings, codex.map((e) => e.title).join(', '), makeScriptedTransport('x', 1));
    if (!r.ok) throw new Error();
    expect(r.story.turns.at(-1)!.lore).toEqual(codex.map((e) => loreBlock(e)));
    expect(hydrateStory(JSON.parse(JSON.stringify(r.story)))!.turns.at(-1)!.lore).toEqual(codex.map((e) => loreBlock(e)));
  });

  it('matches whole words in spaced scripts and anywhere in others', () => {
    expect(firstMention({ keywords: ['quay'] }, 'We reach the QUAY.')).toBe(13);
    expect(firstMention({ keywords: ['quay'] }, 'the quays are empty')).toBe(-1);
    expect(firstMention({ keywords: ['Ñandú'] }, 'un ñandú corre')).toBe(3);
    expect(firstMention({ keywords: ['港'] }, '私たちは港に着いた')).toBe(4);
    expect(firstMention({ keywords: ['a.b'] }, 'axb')).toBe(-1);
    expect(firstMention({ keywords: ['straße'] }, 'IN DER STRAẞE')).toBe(7);
  });

  it('sends a mentioned entry once, with the turn that mentions it, then keeps it in the cached history', async () => {
    const quay = entry('Marrow Quay', ['Marrow Quay']);
    const other = entry('Lantern Guild', ['guild']);
    const pinned = entry('Pinned', ['marrow quay'], { pinned: true });
    const secret = entry('Secret', ['marrow quay'], { revealed: false });
    let s = withLore(quay, other, pinned, secret);

    const first = buildRequest(s, settings, 'I walk to Marrow Quay.');
    expect(first.ok && first.lore).toEqual([loreBlock(quay)]);
    if (!first.ok) throw new Error();
    expect(lastUser(first.body).startsWith(`[Codex reference]\n${loreBlock(quay)}`)).toBe(true);
    expect(sent(first.body)).not.toContain('Secret lore text.');

    const r1 = await runTurn(s, settings, 'I walk to Marrow Quay.', makeScriptedTransport('x', 1));
    if (!r1.ok) throw new Error();
    s = r1.story;
    expect(s.turns.at(-1)!.lore).toEqual([loreBlock(quay)]);

    // Mentioned again: already in the history, so not repeated, and the history renders exactly as it was sent.
    const second = buildRequest(s, settings, 'Back to Marrow Quay, then to the guild.');
    if (!second.ok) throw new Error();
    expect(second.lore).toEqual([loreBlock(other)]);
    expect(count(second.body, 'Marrow Quay lore text.')).toBe(1);
    const sentFirst = first.body.messages.at(-1)!.content as string;
    const historyUser = second.body.messages.find((m) => m.role === 'user' && String(m.content).includes('I walk to Marrow Quay.'));
    expect(sentFirst.startsWith(String(historyUser!.content))).toBe(true);
  });

  it('sends an entry again once its turn leaves the context, or when its text changed', async () => {
    let s = withLore(entry('Marrow Quay', ['quay']));
    const r1 = await runTurn(s, settings, 'To the quay.', makeScriptedTransport('x', 1));
    if (!r1.ok) throw new Error();
    s = r1.story;
    const r2 = await runTurn(s, settings, 'I wait.', makeScriptedTransport('x', 2));
    if (!r2.ok) throw new Error();
    s = r2.story;
    const limited = buildRequest(s, { ...settings, historyLimit: 1 }, 'Back to the quay.');
    expect(limited.ok && limited.lore).toHaveLength(1);
    expect(buildRequest(s, settings, 'Back to the quay.')).not.toHaveProperty('lore');
    s.codex[0]!.content = 'Rebuilt after the fire.';
    const edited = buildRequest(s, settings, 'Back to the quay.');
    expect(edited.ok && edited.lore).toEqual(['### Marrow Quay\nRebuilt after the fire.']);
  });

  it('triggers from the latest reply, but not on Extend', () => {
    const s = withLore(entry('Lighthouse', ['lighthouse']));
    s.turns.at(-1)!.narration += ' A lighthouse burns on the cliff.';
    expect(triggeredLore(s.codex, [], 'A lighthouse burns')).toHaveLength(1);
    const next = buildRequest(s, settings, 'I wait.');
    expect(next.ok && next.lore).toHaveLength(1);
    expect(buildRequest(s, settings, '', { continue: true })).not.toHaveProperty('lore');
  });

  it('keeps the prefix stable across turns and stores lore through a retry and a save', async () => {
    let s = withLore(entry('Marrow Quay', ['quay']));
    const r1 = await runTurn(s, settings, 'To the quay.', makeScriptedTransport('x', 1));
    if (!r1.ok) throw new Error();
    const retried = await retryLast(r1.story, settings, makeScriptedTransport('x', 1));
    if (!retried.ok) throw new Error();
    expect(retried.story.turns.at(-1)!.lore).toEqual([loreBlock(s.codex[0]!)]);
    s = hydrateStory(JSON.parse(JSON.stringify(retried.story)))!;
    expect(s.turns.at(-1)!.lore).toEqual([loreBlock(s.codex[0]!)]);
    expect(s.codex[0]!.keywords).toEqual(['quay']);
    const a = buildRequest(s, settings, 'I wait.');
    const r2 = await runTurn(s, settings, 'I wait.', makeScriptedTransport('x', 2));
    if (!a.ok || !r2.ok) throw new Error();
    const b = buildRequest(r2.story, settings, 'And again.');
    if (!b.ok) throw new Error();
    // The earlier part of the request is unchanged, so the provider can reuse its cache.
    const prefix = { ...a.body, messages: a.body.messages.slice(0, -1) };
    const later = { ...b.body, messages: b.body.messages.slice(0, a.body.messages.length - 1) };
    expect(prefixHash(later)).toBe(prefixHash(prefix));
  });

  it('imports packages written with keywords, and with the development name keys', () => {
    for (const field of ['keywords', 'keys']) {
      const pkg = { format: 'sillynexus.story', version: 2, story: { title: 'Quay', premise: 'A port town.', codex: [{ title: 'Marrow Quay', content: 'Fog and cranes.', [field]: ['quay'] }] } };
      const r = parseStoryImport(JSON.stringify(pkg));
      if (!r.ok) throw new Error(r.errors.join('; '));
      expect(r.stories[0]!.codex[0]).toMatchObject({ pinned: false, keywords: ['quay'] });
      expect(r.stories[0]!.codex[0]).not.toHaveProperty('keys');
    }
  });

  it('never sends a secret entry because of a keyword', () => {
    const secret = entry('Vault', ['vault'], { revealed: false });
    expect(triggeredLore([secret], [], 'We open the vault.')).toEqual([]);
  });
});
