import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { crc32, openZip, ZipError } from '../src/core/zipReader.ts';
import { readStoryPackage, pathProblem, NOT_A_PACKAGE, PACKAGE_PROBLEMS } from '../src/core/storyPackage.ts';
import type { ImageCodec } from '../src/core/imageOptimize.ts';
import { droppedFiles } from '../src/core/droppedFiles.ts';
import { checkBulkItem, importBulkItem, newBulkItem, type BulkTarget } from '../src/core/importFile.ts';
import { serializeSave } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';

const enc = new TextEncoder();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const codec: ImageCodec = { size: async () => ({ width: 160, height: 200 }), encode: async () => null };

interface Ent { name: string; data: Uint8Array; deflate?: boolean; crc?: number; flags?: number }
const u16 = (n: number) => [n & 255, (n >> 8) & 255];
const u32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

function zip(entries: Ent[]): Blob {
  const parts: number[] = [];
  const central: number[] = [];
  for (const e of entries) {
    const nameB = [...enc.encode(e.name)];
    const body = e.deflate ? new Uint8Array(deflateRawSync(e.data)) : e.data;
    const crc = e.crc ?? crc32(e.data);
    const flags = 0x800 | (e.flags ?? 0);
    const method = e.deflate ? 8 : 0;
    const offset = parts.length;
    parts.push(...u32(0x04034b50), ...u16(20), ...u16(flags), ...u16(method), ...u16(0), ...u16(0x21), ...u32(crc),
      ...u32(body.length), ...u32(e.data.length), ...u16(nameB.length), ...u16(0), ...nameB, ...body);
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(flags), ...u16(method), ...u16(0), ...u16(0x21),
      ...u32(crc), ...u32(body.length), ...u32(e.data.length), ...u16(nameB.length), ...u16(0), ...u16(0), ...u16(0),
      ...u16(0), ...u32(0), ...u32(offset), ...nameB);
  }
  const cdOffset = parts.length;
  parts.push(...central);
  parts.push(...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length),
    ...u32(central.length), ...u32(cdOffset), ...u16(0));
  return new Blob([new Uint8Array(parts)]);
}

const story = (over: Record<string, unknown> = {}) => ({
  format: 'sillynexus.story',
  version: 2,
  story: {
    title: 'Pkg',
    premise: 'Premise',
    cast: [{ name: 'Ann', cover: 'covers/ann.png' }],
    backgrounds: [{ label: 'Quay', image: 'bg/quay.png' }],
    foregrounds: [{ label: 'Ann smiles', image: 'fg/ann.png', character: 'Ann' }],
    ...over,
  },
});
const json = (v: unknown): Ent => ({ name: 'story.json', data: enc.encode(JSON.stringify(v)) });
const img = (name: string, extra: Partial<Ent> = {}): Ent => ({ name, data: PNG, ...extra });
const good = () => [json(story()), img('covers/ann.png'), img('bg/quay.png'), img('fg/ann.png', { deflate: true })];
const parsed = (text: string) => {
  const r = parseStoryImport(text);
  if (!r.ok) throw new Error(r.reason);
  return r.stories[0]!;
};
const run = (entries: Ent[]) => readStoryPackage(zip(entries), { codec });
const errs = async (entries: Ent[]) => {
  const r = await run(entries);
  expect(r.ok).toBe(false);
  return r.ok ? '' : [r.reason, ...r.errors].join('\n');
};

describe('SN-013 zip reader', () => {
  it('reads stored and deflated entries and verifies CRC', async () => {
    const z = await openZip(zip(good()));
    expect(z.entries.map((e) => e.name).sort()).toEqual(['bg/quay.png', 'covers/ann.png', 'fg/ann.png', 'story.json']);
    for (const e of z.entries) expect((await z.read(e)).length).toBeGreaterThan(0);
  });
  it('rejects CRC mismatch, duplicates, encryption and garbage', async () => {
    const bad = await openZip(zip([{ name: 'a.bin', data: PNG, crc: 123 }]));
    await expect(bad.read(bad.entries[0]!)).rejects.toBeInstanceOf(ZipError);
    await expect(openZip(zip([img('a.png'), img('a.png')]))).rejects.toBeInstanceOf(ZipError);
    await expect(openZip(zip([img('a.png', { flags: 1 })]))).rejects.toBeInstanceOf(ZipError);
    await expect(openZip(new Blob([new Uint8Array(100)]))).rejects.toBeInstanceOf(ZipError);
  });
  it('rejects a high compression ratio', async () => {
    const z = zip([{ name: 'a.bin', data: new Uint8Array(5_000_000), deflate: true }]);
    await expect(openZip(z).then((a) => a.read(a.entries[0]!))).rejects.toBeInstanceOf(ZipError);
  });
});

describe('SN-013 story package', () => {
  it('imports a complete package with every image mapped', async () => {
    const r = await run(good());
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const s = r.stories[0]!;
    expect(r.media.length).toBe(3);
    expect(s.cast[0]!.portrait).not.toBe('');
    expect(s.backgrounds[0]!.media).not.toBe('');
    expect(s.foregrounds[0]!.media).not.toBe('');
    const ids = new Set(r.media.map((m) => m.id));
    expect(ids.has(s.cast[0]!.portrait ?? '')).toBe(true);
  });
  it('accepts a single top-level folder and ignores junk', async () => {
    const wrap = good().map((e) => ({ ...e, name: `pkg/${e.name}` }));
    const r = await run([...wrap, img('__MACOSX/pkg/._x.png'), { name: 'pkg/.DS_Store', data: PNG }]);
    expect(r.ok, JSON.stringify(r)).toBe(true);
  });
  it('rejects a missing manifest and multiple folders', async () => {
    expect(await errs([img('a.png')])).toMatch(/story\.json/);
    expect(await errs([json(story()), { name: 'x/story.json', data: enc.encode('{}') }])).toMatch(/story\.json/);
  });
  it('gives a plain headline and keeps technical detail separate', async () => {
    const r = await readStoryPackage(new Blob([enc.encode('not a zip, synthetic')]), { codec });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe(NOT_A_PACKAGE);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/^Not a valid ZIP package/);
    const missing = await run([json(story()), img('covers/ann.png'), img('bg/quay.png')]);
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.reason).toBe(PACKAGE_PROBLEMS);
    expect(missing.errors).not.toContain(missing.reason);
  });
  it('rejects missing and non-image files without importing anything', async () => {
    expect(await errs([json(story()), img('covers/ann.png'), img('bg/quay.png')])).toMatch(/fg\/ann\.png/);
    const notImage: Ent = { name: 'fg/ann.png', data: enc.encode('hello, not an image') };
    expect(await errs([json(story()), img('covers/ann.png'), img('bg/quay.png'), notImage])).toMatch(/fg\/ann\.png/);
  });
  it('requires a cover for every non-player character', async () => {
    const s = story({ cast: [{ name: 'Ann' }], foregrounds: [], backgrounds: [] });
    expect(await errs([json(s)])).toMatch(/cover/);
  });
  it('rejects unsafe paths', async () => {
    for (const p of ['../a.png', '/a.png', 'a\\b.png', 'C:/a.png', 'a//b.png', '']) expect(pathProblem(p), p).not.toBeNull();
    expect(pathProblem('covers/ann.png')).toBeNull();
    const s = story({ cast: [{ name: 'Ann', cover: '../ann.png' }], foregrounds: [], backgrounds: [] });
    expect(await errs([json(s), img('ann.png')])).toMatch(/cast/);
  });
  it('accepts native cover, background and portrait ratios and mixed sprite canvases', async () => {
    const sizes = [[667, 1000], [750, 1000], [667, 889], [755, 1000], [800, 1000], [1000, 1000], [666, 1000], [1600, 900]] as const;
    const files = sizes.map((_, i) => img(`${i}.png`, { data: Uint8Array.from([...PNG, i]) }));
    const doc = story({ cover: '0.png', cast: [{ name: 'Ann', cover: '1.png', isPlayer: true }, { name: 'Lou', cover: '2.png' }],
      backgrounds: [0, 3, 4, 6].map(i => ({ label: `View ${i}`, image: `${i}.png` })),
      foregrounds: [5, 6, 7].map(i => ({ label: `Figure ${i}`, image: `${i}.png` })),
    });
    const r = await readStoryPackage(zip([json(doc), ...files]), { optimize: false, codec: { ...codec, size: async blob => {
      const tag = new Uint8Array(await blob.arrayBuffer()).at(-1)!;
      const [width, height] = sizes[tag]!;
      return { width, height };
    } } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings).toEqual([]);
    expect(r.stats.images).toBe(sizes.length); // The shared paths are decoded and stored only once.
  });
  it('warns about unused files and only the out-of-range roles that actually crop', async () => {
    const r = await readStoryPackage(zip([...good(), img('extra.png')]), {
      codec: { size: async () => ({ width: 300, height: 100 }), encode: async () => null },
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.warnings.join('\n')).toMatch(/extra\.png/);
      expect(r.warnings.find(w => w.includes('bg/quay.png'))).toMatch(/2:3/);
      expect(r.warnings.find(w => w.includes('covers/ann.png'))).toMatch(/3:4/);
      expect(r.warnings.join('\n')).not.toContain('fg/ann.png');
    }
  });
  it('refuses an image that cannot be decoded, and still warns for a horizontal background with optimisation off', async () => {
    const broken = await readStoryPackage(zip(good()), { codec: { size: async () => null, encode: async () => null } });
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.errors.join('\n')).toMatch(/could not be decoded/);
    const wide = await readStoryPackage(zip(good()), { optimize: false, codec: { size: async () => ({ width: 1600, height: 900 }), encode: async () => null } });
    expect(wide.ok).toBe(true);
    if (wide.ok) {
      expect(wide.warnings.find(w => w.includes('bg/quay.png'))).toMatch(/1600×900.*2:3/);
      expect(wide.stats.optimizedImages).toBe(0);
    }
  });
  it('does not echo story content in errors', async () => {
    const s = story({ title: 'TOPSECRET', secret: 'TOPSECRET' });
    expect(await errs([json(s), img('covers/ann.png'), img('bg/quay.png'), img('fg/ann.png')])).not.toContain('TOPSECRET');
  });
  it('imports the shipped example package', async () => {
    const f = fileURLToPath(new URL('../public/story-authoring/example-package.zip', import.meta.url));
    const r = await readStoryPackage(new Blob([readFileSync(f)]), { codec });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    const s = r.stories[0]!;
    expect(r.media.length).toBe(7);
    expect(s.cast.filter((c) => !c.isPlayer).every((c) => c.portrait)).toBe(true);
    expect(s.backgrounds.length).toBe(2);
    expect(s.foregrounds.length).toBe(2);
  });
});

describe('importing many files', () => {
  const none = new Set<string>();
  const file = (parts: BlobPart, name: string) => new File([parts], name);
  const text = (title: string) => JSON.stringify({ format: 'sillynexus.story', version: 2, story: { title, premise: 'P' } });
  const check = (f: File, library = none) => checkBulkItem(newBulkItem(f, 0), library, { codec });
  const target = (over: Partial<BulkTarget> = {}): BulkTarget => ({ story: async () => ({}), sealed: async () => ({}), ...over });

  it('checks each kind of file without decoding images, and explains what cannot be imported', async () => {
    const refuse: ImageCodec = { size: async () => { throw new Error('decoded'); }, encode: async () => { throw new Error('decoded'); } };
    const pkg = await checkBulkItem(newBulkItem(file(zip(good()), 'pkg.zip'), 0), none, { codec: refuse });
    expect(pkg).toMatchObject({ state: 'ready', chosen: true, titles: ['Pkg'], images: 3, characters: 1 });
    expect(await check(file(text('Harbor'), 'harbor.json'))).toMatchObject({ state: 'ready', chosen: true, titles: ['Harbor'] });
    // Already in the library: listed, but not imported twice unless asked.
    expect(await check(file(text('Harbor'), 'harbor.json'), new Set(['harbor']))).toMatchObject({ state: 'ready', exists: true, chosen: false });
    expect(await check(file('{"format":"sillynexus.vault","version":1}', 'Old tale.sillynexus-vault.json'))).toMatchObject({ state: 'ready', sealed: true, titles: ['Old tale'] });
    const lost = await check(file(zip(good().slice(0, 3)), 'lost.zip'));
    expect(lost).toMatchObject({ state: 'problem', chosen: false });
    expect(lost.problems.join()).toContain('"fg/ann.png" is not in the package');
    expect((await check(file('nonsense', 'broken.zip'))).state).toBe('problem');
    for (const [parts, name] of [[PNG, 'photo.png'], ['notes', 'notes.txt']] as const) expect((await check(file(parts, name))).state).toBe('skipped');
  });

  it('names a file that holds no story and says what to do with it', async () => {
    const chat = '{"user_name":"You","character_name":"Sera","chat_metadata":{}}\n{"name":"Sera","is_user":false,"mes":"Hi"}';
    const files: Array<[BlobPart, string, RegExp]> = [
      ['{"entries":{"0":{"uid":0,"key":["gate"],"keysecondary":[],"content":"Iron."}}}', 'World.json', /lorebook \(World Info\).*export that character as PNG/],
      [chat, 'Sera.jsonl', /SillyTavern chat.*Import the character card/],
      [zip([{ name: 'card.json', data: enc.encode('{}') }]), 'Sera.charx', /\.charx.*PNG or JSON/],
      [zip([{ name: 'character.json', data: enc.encode('{}') }]), 'Sera.zip', /Import it in Characters/],
      ['{"format":"sillynexus.character","version":1,"character":{}}', 'Sera.json', /Import it in Characters/],
    ];
    for (const [parts, name, says] of files) expect(await check(file(parts, name))).toMatchObject({ state: 'problem', problems: [expect.stringMatching(says)] });
  });

  it('reads its own exports up to 256 MB, and other JSON up to 64 MB', async () => {
    const data = 'A'.repeat(65 * 1024 * 1024);
    const save = serializeSave([parsed(text('Big'))], [{ id: 'a'.repeat(32), type: 'image/png', data }]);
    expect(await check(file(save, 'big.sillynexus.json'))).toMatchObject({ state: 'ready', titles: ['Big'], images: 1 });
    expect((await check(file(text(data), 'big.json'))).problems).toEqual(['File is larger than 64 MB.']);
  });

  it('saves story by story, survives a failure and never repeats what was saved', async () => {
    const save = await check(file(serializeSave(['One', 'Two', 'Three'].map((title) => parsed(text(title)))), 'backup.json'));
    expect(save.titles).toEqual(['One', 'Two', 'Three']);
    const seen: string[] = [];
    let broken = true;
    const t = target({ story: async (s) => {
      seen.push(s.title);
      if (s.title === 'Two' && broken) throw new Error('Disk full.');
      return s.title === 'Three' ? { note: 'Not on the server yet.' } : {};
    } });
    const first = await importBulkItem(save, t, { codec }, () => {});
    expect(first).toMatchObject({ stop: false, item: { state: 'failed', chosen: true, saved: [0, 2], problems: ['“Two”: Disk full.'], notes: ['“Three”: Not on the server yet.'] } });
    broken = false;
    const second = await importBulkItem(first.item, t, { codec }, () => {});
    expect(second.item).toMatchObject({ state: 'done', chosen: false, problems: [] });
    expect(seen).toEqual(['One', 'Two', 'Three', 'Two']);
    // A reason that affects every story ends the import instead of failing one by one.
    const locked = await importBulkItem(save, target({ story: async () => ({ error: 'Locked.', stop: true }) }), { codec }, () => {});
    expect(locked).toMatchObject({ stop: true, item: { state: 'failed', problems: ['“One”: Locked.'] } });
  });

  it('hands over the images, and reports one that only fails when it is decoded', async () => {
    const pkg = await check(file(zip(good()), 'pkg.zip'));
    let media = 0;
    expect((await importBulkItem(pkg, target({ story: async (_s, m) => { media = m.length; return {}; } }), { codec }, () => {})).item.state).toBe('done');
    expect(media).toBe(3);
    const bad = await importBulkItem(pkg, target(), { codec: { ...codec, size: async () => null } }, () => {});
    expect(bad.item.state).toBe('failed');
    expect(bad.item.problems.join()).toContain('could not be decoded');
  });

  it('opens dropped folders and keeps only files that can hold a story', async () => {
    const leaf = (name: string) => ({ name, isFile: true, isDirectory: false, file: (ok: (f: File) => void) => ok(new File(['x'], name)) });
    const dir = (name: string, children: unknown[]) => ({ name, isFile: false, isDirectory: true, createReader: () => {
      const batches = [children.slice(0, 2), children.slice(2), []];
      return { readEntries: (ok: (e: unknown[]) => void) => ok(batches.shift() ?? []) };
    } });
    const loose = new File(['x'], 'loose.txt');
    const item = (entry: unknown, f: File | null = null) => ({ kind: 'file', webkitGetAsEntry: () => entry, getAsFile: () => f });
    const tree = dir('stories', [leaf('10.zip'), leaf('2.zip'), leaf('cover.jpg'), dir('more', [leaf('card.png'), leaf('._card.png')]), dir('__MACOSX', [leaf('a.json')])]);
    const drop = (items: unknown[], files: File[]) => droppedFiles({ items, files } as unknown as DataTransfer).then((all) => all.map((f) => f.name));
    expect(await drop([item(tree), item(null, loose)], [loose])).toEqual(['2.zip', '10.zip', 'card.png', 'loose.txt']);
    expect(await drop([item(null, loose)], [loose])).toEqual(['loose.txt']);
  });
});
