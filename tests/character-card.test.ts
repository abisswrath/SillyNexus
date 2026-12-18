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
        { keys: ['lighthouse', 'lamp'], content: 'The lamp has burned for a century.', enabled: true, comment: 'The Lamp', insertion_order: 0 },
        { keys: [], content: 'The sea is always cold.', enabled: true, constant: true, insertion_order: 1 },
        { keys: ['ghost'], content: 'Disabled.', enabled: false, insertion_order: 2 },
        { keys: ['/ghost/i'], content: 'Regex.', enabled: true, use_regex: true, insertion_order: 3 },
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
    const card = parseCard(V2)!;
    expect(card.skippedBook).toBe(2);
    const { doc, warnings } = cardToStoryDocument(card, false);
    const story = doc.story as Record<string, any>;
    expect(story.title).toBe('Seraphine');
    expect(story.premise).toBe('you arrives at the lighthouse during a storm.');
    expect(story.openings.map((o: any) => o.narration)).toEqual(['*Seraphine looks up.* Who are you?', '*The lamp gutters.* Again, you?']);
    expect(story.cast[0]).toMatchObject({ name: 'Seraphine', personality: 'Wry, guarded, kind underneath.', notes: 'Seraphine is a lighthouse keeper who distrusts you.' });
    expect(story.cast[0].cover).toBeUndefined();
    const codex = story.codex as any[];
    expect(story.cast[0].context.fields[0].text).toContain('---\nyou: Hello.\nSeraphine: Hm.');
    expect(JSON.stringify(codex)).not.toContain('Seraphine: Hm.');
    expect(codex.find((e) => e.title === 'Card instructions')).toMatchObject({ content: 'Keep Seraphine terse.', pinned: true });
    expect(codex.find((e) => e.title === 'The Lamp')).toMatchObject({ keywords: ['lighthouse', 'lamp'], pinned: false });
    expect(codex.find((e) => e.content === 'The sea is always cold.')).toMatchObject({ pinned: true });
    expect(warnings.join(' ')).toMatch(/2 lorebook entries were left out/);
    expect(warnings.join(' ')).toMatch(/creator notes/);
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
