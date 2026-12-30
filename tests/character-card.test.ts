import { describe, expect, it } from 'vitest';
import { cardToStoryDocument, parseCard, readCardPng } from '../src/core/characterCard.ts';
import { readCardImage, NOT_A_CARD } from '../src/core/storyPackage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';

const enc = new TextEncoder();

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(enc.encode(type), 4);
  out.set(data, 8);
  return out; // The reader does not need a valid CRC.
}

function png(text: Record<string, string>): Uint8Array<ArrayBuffer> {
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, 2);
  new DataView(ihdr.buffer).setUint32(4, 3);
  ihdr[8] = 8; ihdr[9] = 6;
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  for (const [k, v] of Object.entries(text)) {
    const b64 = Buffer.from(v, 'utf8').toString('base64');
    parts.push(chunk('tEXt', enc.encode(`${k}\u0000${b64}`)));
  }
  parts.push(chunk('IEND', new Uint8Array()));
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}

/** A lorebook entry as SillyTavern exports it: each one says `use_regex`, whatever its keys are. */
const entry = (over: Record<string, unknown>, extensions: Record<string, unknown> = {}) => ({
  keys: [], secondary_keys: [], comment: '', content: 'Text.', constant: false, selective: true, insertion_order: 100, enabled: true, position: 'before_char', use_regex: true,
  extensions: { position: 0, depth: 4, probability: 100, useProbability: true, selectiveLogic: 0, group: '', sticky: 0, cooldown: 0, delay: 0, ...extensions }, ...over,
});

const V2 = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: 'Seraphine',
    description: '{{char}} is a lighthouse keeper who distrusts {{user}}.',
    personality: 'Wry, guarded, kind underneath.',
    scenario: '{{user}} arrives at the lighthouse during a storm.',
    first_mes: '*{{char}} looks up.* Who are you?',
    alternate_greetings: ['*The lamp gutters.* Again, {{user}}?'],
    mes_example: '<START>\n{{user}}: Hello.\n{{char}}: Hm.',
    system_prompt: '{{original}} Keep {{char}} terse.',
    post_history_instructions: '',
    creator_notes: 'Thanks for downloading!',
    tags: ['fantasy'],
    character_book: {
      entries: [
        entry({ keys: ['lighthouse', 'lamp'], content: 'The lamp has burned for a century.', comment: 'The Lamp' }),
        entry({ content: 'The sea is always cold.', constant: true }),
        entry({ keys: ['ghost'], content: 'Disabled.', enabled: false }),
        entry({ keys: ['/ghost(ly)?/i'], content: 'Regex.' }),
      ],
    },
  },
};

describe('character cards', () => {
  it('reads the card from a PNG, preferring V3', () => {
    expect(readCardPng(png({ chara: JSON.stringify(V2) }))).toBe(JSON.stringify(V2));
    const v3 = JSON.stringify({ ...V2, spec: 'chara_card_v3', spec_version: '3.0' });
    expect(readCardPng(png({ chara: JSON.stringify(V2), ccv3: v3 }))).toBe(v3);
    expect(readCardPng(png({ Software: 'x' }))).toBeNull();
    expect(readCardPng(enc.encode('not a png'))).toBeNull();
  });

  it('recognises V1, V2 and V3 cards, and nothing else', () => {
    expect(parseCard(V2)?.spec).toBe('v2');
    expect(parseCard({ ...V2, spec: 'chara_card_v3' })?.spec).toBe('v3');
    expect(parseCard({ name: 'Old', description: 'x', first_mes: 'Hi' })?.spec).toBe('v1');
    expect(parseCard({ format: 'sillynexus.story', name: 'x', first_mes: 'y', description: 'z' })).toBeNull();
    expect(parseCard({ name: 'Not a card' })).toBeNull();
  });

  it('maps the card to a story: macros, greetings, examples, instructions and lorebook', () => {
    const { doc, warnings } = cardToStoryDocument(parseCard(V2)!, false);
    const story = doc.story as Record<string, any>;
    expect(story.title).toBe('Seraphine');
    // {{user}} waits for the protagonist, who is chosen in the import dialog or later.
    expect(story.premise).toBe('{{user}} arrives at the lighthouse during a storm.');
    expect(story.openings.map((o: any) => o.narration)).toEqual(['*Seraphine looks up.* Who are you?', '*The lamp gutters.* Again, {{user}}?']);
    expect(story.cast[0]).toMatchObject({ name: 'Seraphine', personality: 'Wry, guarded, kind underneath.', notes: 'Seraphine is a lighthouse keeper who distrusts {{user}}.' });
    expect(story.cast[0].cover).toBeUndefined();
    const codex = story.codex as any[];
    expect(story.cast[0].context.fields[0].text).toContain('---\n{{user}}: Hello.\nSeraphine: Hm.');
    expect(JSON.stringify(codex)).not.toContain('Seraphine: Hm.');
    expect(codex.find((e) => e.title === 'Card instructions')).toMatchObject({ content: 'Keep Seraphine terse.', pinned: true });
    expect(codex.find((e) => e.title === 'The Lamp')).toMatchObject({ keywords: ['lighthouse', 'lamp'], pinned: false });
    expect(codex.find((e) => e.content === 'The sea is always cold.')).toMatchObject({ pinned: true });
    expect(warnings).toEqual([
      '2 lorebook entries were left out: 1 disabled in the card, 1 with only regular expressions as trigger words.',
      'SillyNexus does not use these parts of the card: creator notes.',
    ]);
  });

  it('converts what a lorebook can say here and sums up the rest', () => {
    const { doc, warnings } = cardToStoryDocument(parseCard({ ...V2, spec: 'chara_card_v3', data: { ...V2.data,
      creator_notes: '', group_only_greetings: ['Hi, all.'],
      assets: [{ type: 'icon', name: 'main', uri: 'ccdefault:', ext: 'png' }, { type: 'emotion', name: 'angry', uri: 'embeded://a.png', ext: 'png' }],
      post_history_instructions: 'Stay in character.', extensions: { depth_prompt: { prompt: '{{char}} limps.', depth: 4, role: 'system' } },
      character_book: { entries: [
        entry({ keys: ['{{char}}', '/keeper|warden/i', 'keeper'], comment: 'Oath', secondary_keys: ['dream', 'story'], content: '{{char}} swore to stay.' }, { selectiveLogic: 2 }),
        entry({ keys: ['storm'], comment: 'Storm', secondary_keys: ['ship'] }, { probability: 40 }),
        entry({ keys: ['tide'], comment: 'Tide', secondary_keys: ['moon'] }, { selectiveLogic: 3, position: 4, sticky: 2, group: 'sea' }),
      ] },
    } })!, false);
    const codex = (doc.story as Record<string, any>).codex as any[];
    expect(codex.map((e) => [e.title, e.keywords, e.negativeKeywords])).toEqual([
      ['Card instructions', undefined, undefined], ['Oath', ['Seraphine', 'keeper'], ['dream', 'story']], ['Storm', ['storm'], undefined], ['Tide', ['tide'], undefined],
    ]);
    expect(codex[0].content).toBe('Keep Seraphine terse.\n\nStay in character.\n\nSeraphine limps.');
    expect(warnings).toEqual([
      'Regular expressions do not work as trigger words here, so these were left out: /keeper|warden/i. Their entries keep their other trigger words.',
      'SillyNexus does not use these parts of the card: 1 group greeting; 1 extra asset; in the lorebook, conditions on secondary keys (2 entries), trigger probability (1), insertion depth (1), sticky, cooldown or delay (1), inclusion groups (1).',
    ]);
  });

  it('brings a long system prompt and a lorebook of any size, whole', () => {
    const long = 'x'.repeat(21_000), keys = Array.from({ length: 40 }, (_, i) => `${'k'.repeat(80)} ${i}`);
    const { doc, warnings } = cardToStoryDocument(parseCard({ ...V2, data: { ...V2.data, creator_notes: '', post_history_instructions: '', system_prompt: long,
      character_book: { entries: Array.from({ length: 600 }, () => entry({ keys, content: long })) } } })!, false);
    const codex = (doc.story as Record<string, any>).codex as any[];
    expect(codex).toHaveLength(601);
    expect(codex.every((e) => e.content === long)).toBe(true);
    expect(codex[600].keywords).toEqual(keys);
    expect(warnings).toEqual([]);
  });

  it('keeps a long description in the character profile without a duplicate pinned entry', () => {
    const long = 'x'.repeat(5000);
    const { doc } = cardToStoryDocument(parseCard({ name: 'Long', description: long, first_mes: 'Hi' })!, false);
    const story = doc.story as Record<string, any>;
    expect(story.cast[0].context.fields).toContainEqual({ label: 'Description', text: long, mode: 'active' });
    expect(story.codex).toBeUndefined();
    expect(story.opening).toBe('Hi');
  });

  it('imports a JSON card as a story without requiring a portrait', () => {
    const r = parseStoryImport(JSON.stringify(V2));
    if (!r.ok) throw new Error(r.errors.join('; '));
    const s = r.stories[0]!;
    expect(s.title).toBe('Seraphine');
    expect(s.codex.find((e) => e.title === 'The Lamp')?.keywords).toEqual(['lighthouse', 'lamp']);
    expect(s.openings).toHaveLength(2);
    expect(r.warnings.join(' ')).toMatch(/isPlayer/);
  });

  it('imports a PNG card with its picture as cover and portrait', async () => {
    const r = await readCardImage(new Blob([png({ chara: JSON.stringify(V2) })], { type: 'image/png' }), { optimize: false });
    if (!r.ok) throw new Error(r.errors.join('; '));
    const s = r.stories[0]!;
    expect(r.media).toHaveLength(1);
    expect(s.cover).toBe(r.media[0]!.id);
    expect(s.cast[0]!.portrait).toBe(r.media[0]!.id);
    const none = await readCardImage(new Blob([png({})], { type: 'image/png' }), { optimize: false });
    expect(none).toMatchObject({ ok: false, reason: NOT_A_CARD });
  });
});
