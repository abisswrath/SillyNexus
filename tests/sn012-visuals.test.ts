import { describe, expect, it, vi } from 'vitest';
import type { Story } from '../src/core/types.ts';
import { LEGACY_MEDIA_PROMPT, LEGACY_MEDIA_TURN, defaultPlay } from '../src/core/defaults.ts';
import { applyMediaSelection, mediaOptions } from '../src/core/mediaPicker.ts';
import { parsePlay, parseStory } from '../src/core/storage.ts';
import { MAX_IMAGE_SIDE, SMALL_IMAGE_BYTES, optimizeImage } from '../src/core/imageOptimize.ts';
import type { ImageCodec } from '../src/core/imageOptimize.ts';
import { matchCharacter } from '../src/components/galleryImport.ts';
import { labelFromFile } from '../src/components/stats.ts';
import { createSampleStory } from './fixtures.ts';
import { mediaSinkEpoch, setMediaSink, subscribeMediaSink } from '../src/core/media.ts';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);

const legacyRaw = (scene: object, castExtra: object = {}) => ({
  title: 'Legacy',
  scene,
  cast: [
    { name: 'You', isPlayer: true },
    { name: 'Mira', portrait: A, expressions: { smile: B, angry: C, blank: '' }, expression: 'angry', ...castExtra },
    { name: 'Bram', portrait: B },
  ],
});

describe('SN-012 foreground migration', () => {
  it('turns expression images into flat foregrounds, drops placeholders and follows the scene selection', () => {
    const s = parseStory(legacyRaw({ foreground: 'Mira' }))!;
    expect(s.foregrounds.map((f) => f.label)).toEqual(['Mira - smile', 'Mira - angry']);
    expect(s.foregrounds.map((f) => f.media)).toEqual([B, C]);
    expect(s.foregrounds.every((f) => f.character === 'Mira')).toBe(true);
    expect(s.scene.foreground).toBe('Mira - angry');
    expect(s.cast.find((c) => c.name === 'Mira')?.portrait).toBe(A);
    expect('expressions' in s.cast[1]!).toBe(false);
  });

  it('shows a character with only a portrait as a foreground named after them', () => {
    const s = parseStory(legacyRaw({ foreground: 'Bram' }))!;
    expect(s.foregrounds.find((f) => f.label === 'Bram')).toEqual({ label: 'Bram', media: B, character: 'Bram' });
    expect(s.scene.foreground).toBe('Bram');
  });

  it('keeps the silhouette marker and clears a reference to nothing', () => {
    expect(parseStory(legacyRaw({ foreground: '@figure', foregroundLabel: 'Stranger' }))!.scene.foreground).toBe('@figure');
    const gone = parseStory(legacyRaw({ foreground: 'Nobody', foregroundLabel: 'x' }))!;
    expect(gone.scene.foreground).toBeUndefined();
    expect(gone.scene.foregroundLabel).toBeUndefined();
  });

  it('is idempotent: re-parsing a migrated story changes nothing', () => {
    const once = parseStory(legacyRaw({ foreground: 'Mira' }))!;
    const twice = parseStory(JSON.parse(JSON.stringify(once)))!;
    expect(twice.foregrounds).toEqual(once.foregrounds);
    expect(twice.scene.foreground).toBe(once.scene.foreground);
    const noId = (cast: Story['cast']) => cast.map(({ id: _id, ...rest }) => rest);
    expect(noId(twice.cast)).toEqual(noId(once.cast));
  });

  it('repairs a dangling scene reference in an already-migrated story', () => {
    const base = JSON.parse(JSON.stringify(parseStory(legacyRaw({ foreground: 'Mira' }))!));
    base.scene.foreground = 'mira - SMILE';
    expect(parseStory(base)!.scene.foreground).toBe('Mira - smile');
    base.scene.foreground = 'Gone';
    expect(parseStory(base)!.scene.foreground).toBeUndefined();
  });
});

describe('SN-012 media picker options and replies', () => {
  const story = (): Story => {
    const s = createSampleStory();
    s.backgrounds = [{ label: 'harbor dusk', media: A }, { label: 'empty slot', media: '' }, { label: 'old mill', media: B }];
    s.foregrounds = [
      { label: 'Mira - smile', media: A, character: 'Mira' },
      { label: 'Placeholder', media: '' },
      { label: 'Keeper', media: B },
    ];
    s.scene.background = 'old mill';
    s.scene.foreground = 'Keeper';
    return s;
  };

  it('offers only images that exist, keyed by gallery position, and reports the current selection', () => {
    const o = mediaOptions(story());
    expect(o.foregrounds.map((f) => f.key)).toEqual(['f0', 'f2']);
    expect(o.backgrounds.map((b) => b.key)).toEqual(['b0', 'b2']);
    expect(o.currentForeground).toBe('f2');
    expect(o.currentBackground).toBe('b2');
  });

  it('falls back to procedural sceneries only when no image background exists', () => {
    const s = story();
    s.backgrounds = [];
    s.scene.background = undefined;
    const o = mediaOptions(s);
    expect(o.backgrounds.every((b) => b.key.startsWith('simple:'))).toBe(true);
    expect(o.currentBackground).toBe(`simple:${s.scene.scenery}`);
  });

  it('applies valid b/f keys and an unlisted figure', () => {
    const s = story();
    expect(applyMediaSelection(s, '{"foreground":"f0","background":"b0","name":""}').status).toBe('selected');
    expect([s.scene.foreground, s.scene.background]).toEqual(['Mira - smile', 'harbor dusk']);
    expect(applyMediaSelection(s, '```json\n{"foreground":"none","background":"b2"}\n```').status).toBe('selected');
    expect(s.scene.foreground).toBe('');
    expect(applyMediaSelection(s, '{"foreground":"unlisted","background":"b0","name":"Stranger"}').status).toBe('selected');
    expect([s.scene.foreground, s.scene.foregroundLabel]).toEqual(['@figure', 'Stranger']);
  });

  it('rejects invalid replies without changing anything', () => {
    const s = story();
    const before = JSON.stringify(s.scene);
    for (const bad of [
      'not json',
      '[]',
      '{"foreground":"f1","background":"b0"}',
      '{"foreground":"f0","background":"b1"}',
      '{"foreground":"f9","background":"b0"}',
      '{"foreground":"f0","background":"simple:woods"}',
      '{"foreground":"unlisted","background":"b0","name":""}',
      '{"foreground":"unlisted","background":"b0","name":"You"}',
    ]) expect(applyMediaSelection(s, bad).status, bad).toBe('error');
    expect(JSON.stringify(s.scene)).toBe(before);
  });
});

describe('SN-012 prompt upgrade', () => {
  const current = defaultPlay().media;
  const parse = (m: object) => parsePlay({ media: m }).media;

  it('replaces the exact old defaults with the new ones', () => {
    const m = parse({ prompt: LEGACY_MEDIA_PROMPT, turnTemplate: LEGACY_MEDIA_TURN });
    expect(m.prompt).toBe(current.prompt);
    expect(m.turnTemplate).toBe(current.turnTemplate);
    expect(m.prompt).toContain('{{foregroundOptions}}');
  });

  it('never touches customised text, even a one-character edit', () => {
    const m = parse({ prompt: `${LEGACY_MEDIA_PROMPT} `, turnTemplate: `${LEGACY_MEDIA_TURN}!` });
    expect(m.prompt).toBe(`${LEGACY_MEDIA_PROMPT} `);
    expect(m.turnTemplate).toBe(`${LEGACY_MEDIA_TURN}!`);
    expect(parse({ prompt: 'My own {{foregroundOptions}}' }).prompt).toBe('My own {{foregroundOptions}}');
  });
});

describe('SN-012 filename labels and character links', () => {
  it('derives a readable label from a file name', () => {
    expect(labelFromFile('harbor_dusk.png')).toBe('harbor dusk');
  });

  it('links a foreground file to the cast member its name starts with', () => {
    const names = ['Mira', 'Mira Vale', 'Bram'];
    expect(matchCharacter('mira_smile.png', names)).toBe('Mira');
    expect(matchCharacter('Mira - angry.webp', names)).toBe('Mira');
    expect(matchCharacter('mira vale - wary.png', names)).toBe('Mira Vale');
    expect(matchCharacter('BRAM.jpg', names)).toBe('Bram');
  });

  it('does not link on a partial word or an unknown name', () => {
    expect(matchCharacter('miranda_smile.png', ['Mira'])).toBeUndefined();
    expect(matchCharacter('stranger.png', ['Mira', 'Bram'])).toBeUndefined();
    expect(matchCharacter('x.png', [''])).toBeUndefined();
  });
});

describe('SN-012 image optimisation decisions', () => {
  const png = (n: number) => {
    const b = new Uint8Array(n);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return new Blob([b], { type: 'image/png' });
  };
  const codec = (dims: { width: number; height: number } | null, encoded: number | null): ImageCodec & { calls: Array<[number, number]> } => {
    const calls: Array<[number, number]> = [];
    return {
      calls,
      size: async () => dims,
      encode: async (_b, w, h) => {
        calls.push([w, h]);
        return encoded === null ? null : new Blob([new Uint8Array(encoded)], { type: 'image/webp' });
      },
    };
  };

  it('downsizes large images (never upscaling) and keeps the aspect ratio', async () => {
    const c = codec({ width: 3200, height: 4000 }, 100_000);
    const out = await optimizeImage(png(800_000), { codec: c });
    expect(c.calls).toEqual([[1280, 1600]]);
    expect(out).toMatchObject({ optimized: true, type: 'image/webp', width: 1280, height: 1600 });
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(MAX_IMAGE_SIDE);
  });

  it('leaves small images that already fit untouched, without encoding', async () => {
    const c = codec({ width: 800, height: 1000 }, 10);
    const out = await optimizeImage(png(SMALL_IMAGE_BYTES), { codec: c });
    expect(c.calls).toEqual([]);
    expect(out).toMatchObject({ optimized: false, type: 'image/png', width: 800, height: 1000 });
  });

  it('keeps the original when the re-encode saves less than the minimum', async () => {
    const out = await optimizeImage(png(400_000), { codec: codec({ width: 800, height: 1000 }, 390_000) });
    expect(out.optimized).toBe(false);
    expect(out.bytes.length).toBe(400_000);
  });

  it('re-encodes a mid-size image that fits when the saving is large enough', async () => {
    const out = await optimizeImage(png(400_000), { codec: codec({ width: 800, height: 1000 }, 120_000) });
    expect(out).toMatchObject({ optimized: true, width: 800, height: 1000 });
  });

  it('makes images smaller in Safari too, which gives a PNG when asked for WebP', async () => {
    let alpha = 255;
    vi.stubGlobal('createImageBitmap', async () => ({ width: 3000, height: 4000, close() {} }));
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() { return { drawImage() {}, getImageData: () => ({ data: Uint8ClampedArray.of(9, 9, 9, 255, 9, 9, 9, alpha) }) }; }
      async convertToBlob({ type }: { type: string }) {
        return type === 'image/jpeg' ? new Blob([new Uint8Array(90_000)], { type }) : new Blob([new Uint8Array(300_000)], { type: 'image/png' });
      }
    });
    expect(await optimizeImage(png(900_000))).toMatchObject({ optimized: true, type: 'image/jpeg', width: 1200, height: 1600 });
    alpha = 40;
    expect(await optimizeImage(png(900_000))).toMatchObject({ optimized: true, type: 'image/png', width: 1200, height: 1600 });
    vi.unstubAllGlobals();
  });

  it('never alters GIFs, disabled uploads, undecodable images or failed encodes', async () => {
    const gif = new Blob([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, ...new Array(500_000).fill(0)])], { type: 'image/gif' });
    const c = codec({ width: 3000, height: 3000 }, 10);
    expect((await optimizeImage(gif, { codec: c })).optimized).toBe(false);
    expect((await optimizeImage(png(500_000), { codec: c, enabled: false })).optimized).toBe(false);
    expect(c.calls).toEqual([]);
    expect((await optimizeImage(png(500_000), { codec: codec(null, 10) })).optimized).toBe(false);
    expect((await optimizeImage(png(500_000), { codec: codec({ width: 3000, height: 3000 }, null) })).optimized).toBe(false);
    expect((await optimizeImage(new Blob([new Uint8Array([1, 2, 3])]), { codec: c })).optimized).toBe(false);
  });
});

describe('SN-012 media sink epoch', () => {
  it('notifies subscribers and bumps the epoch when the sink changes', () => {
    const calls: number[] = [];
    const start = mediaSinkEpoch();
    const off = subscribeMediaSink(() => calls.push(mediaSinkEpoch()));
    setMediaSink({ put: async () => ({ ok: false, reason: 'x' }), url: () => null });
    setMediaSink(null);
    off();
    setMediaSink(null);
    expect(calls).toEqual([start + 1, start + 2]);
    expect(mediaSinkEpoch()).toBe(start + 3);
  });
});
