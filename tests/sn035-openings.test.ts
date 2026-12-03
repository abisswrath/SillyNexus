import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runLab } from '../scripts/lab.ts';
import { createApp } from '../server/app.ts';
import { retryLast, selectSwipe } from '../src/core/actions.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { takeSnapshot } from '../src/core/factory.ts';
import { hasOpeningChoice, openingTurn } from '../src/core/openings.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { undoLast } from '../src/core/runTurn.ts';
import { serializeSave } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { readStoryPackage } from '../src/core/storyPackage.ts';
import type { ChatBody, Story } from '../src/core/types.ts';
import { crc32 } from '../src/core/zipReader.ts';
import { PNG } from './sn008-vault-fixtures.ts';

const prose = '  Two lanterns blink.\n\nThe quay goes dark.  ';
const first = { title: 'The lamps', narration: prose, scene: { time: 'storm', scenery: 'harbor' }, present: ['  ADA', 'Ada'] };
const second = { title: 'The skylight', narration: 'A green light crosses the roof.', scene: { time: 'night', scenery: 'rooftops' }, present: [] };
const third = { title: 'The return', narration: 'A folded map slides through the letterbox.' };
const three = [first, second, third];
const manifest = (fields: Record<string, unknown>) => JSON.stringify({
  format: 'sillynexus.story', version: 2,
  story: {
    title: 'The messenger', premise: 'A letter has arrived.', scene: { time: 'dawn', scenery: 'woods' },
    cast: [{ name: 'Ada', isPlayer: true, present: true }],
    play: { model: 'synthetic', media: { enabled: false } }, ...fields,
  },
});
const imported = (fields: Record<string, unknown>) => storyOf(parseStoryImport(manifest(fields)));
function storyOf(r: { ok: true; stories: Story[] } | { ok: false; errors: string[] }): Story {
  if (!r.ok) throw new Error(r.errors.join('; '));
  return r.stories[0]!;
}
function choose(s: Story, i: number) {
  const r = openingTurn(s, s.openings![i]!.id, 123);
  if (typeof r === 'string') throw new Error(r);
  return r;
}

/** Uncompressed ZIP entries and central directory, as read by the package importer. */
function zipManifest(json: string, images: [string, Uint8Array][] = []): Blob {
  const enc = new TextEncoder();
  const u16 = (n: number) => [n & 255, (n >>> 8) & 255];
  const u32 = (n: number) => [...u16(n), ...u16(n >>> 16)];
  const entries: [string, Uint8Array][] = [['story.json', enc.encode(json)], ...images];
  const files: number[] = [];
  const central: number[] = [];
  for (const [path, data] of entries) {
    const name = enc.encode(path);
    const header = [...u16(20), ...u16(0x800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc32(data)),
      ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)];
    central.push(...u32(0x02014b50), ...u16(20), ...header, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(files.length), ...name);
    files.push(...u32(0x04034b50), ...header, ...name, ...data);
  }
  const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(central.length), ...u32(files.length), ...u16(0)];
  return new Blob([new Uint8Array(files), new Uint8Array(central), new Uint8Array(end)]);
}

describe('authored opening imports', () => {
  it.each([1, 3, 20])('imports %i ordered choices from both JSON and a ZIP with no extra container fields', async (count) => {
    const openings = Array.from({ length: count }, (_, i) => ({ title: `Door ${i + 1}`, narration: `Bell ${i + 1} sounds.` }));
    const json = manifest({ openings });
    for (const s of [storyOf(parseStoryImport(json)), storyOf(await readStoryPackage(zipManifest(json)))]) {
      expect(hasOpeningChoice(s)).toBe(true);
      expect(s.turns).toEqual([]);
      expect(s.openings!.map(({ title, narration }) => ({ title, narration }))).toEqual(openings);
      expect(new Set(s.openings!.map((o) => o.id)).size).toBe(count);
    }
  });

  it.each([
    ['empty list', { openings: [] }, /story\.openings: below the minimum of 1/],
    ['21 choices', { openings: Array(21).fill(first) }, /story\.openings: exceeds the limit of 20/],
    ['blank title', { openings: [{ ...first, title: ' \t ' }] }, /openings\.0\.title: must not be blank/],
    ['81-character title', { openings: [{ ...first, title: 't'.repeat(81) }] }, /openings\.0\.title: exceeds the limit of 80/],
    ['blank narration', { openings: [{ ...first, narration: '\n  ' }] }, /openings\.0\.narration: must not be blank/],
    ['oversized narration', { openings: [{ ...first, narration: 'n'.repeat(100001) }] }, /openings\.0\.narration: exceeds the limit of 100000/],
    ['unsupported field', { openings: [{ ...first, location: 'Here' }] }, /openings\.0: unsupported field "location"/],
    ['unknown cast member', { openings: [{ ...first, present: ['Another'] }] }, /openings\.0\.present\.0:.*name.*story\.cast/],
    ['41 names', { openings: [{ ...first, present: Array(41).fill('Ada') }] }, /openings\.0\.present: exceeds the limit of 40/],
    ['oversized cast name', { openings: [{ ...first, present: ['A'.repeat(121)] }] }, /openings\.0\.present\.0: exceeds the limit of 120/],
    ['opening and openings', { openings: three, opening: 'Old opening.' }, /choose only one.*openings.*opening.*turns/],
    ['turns and openings', { openings: three, turns: [{ kind: 'opening', narration: 'Earlier.' }] }, /choose only one.*openings.*opening.*turns/],
  ] as const)('rejects %s with the offending field', (_label, fields, error) => {
    const r = parseStoryImport(manifest(fields));
    if (r.ok) throw new Error('Invalid story was accepted');
    expect(r.errors.join('; ')).toMatch(error);
  });

  it('accepts inclusive text limits, folds case-insensitive duplicate names, and distinguishes omitted from empty presence', () => {
    const max = { title: 't'.repeat(80), narration: 'n'.repeat(100000) };
    const s = imported({ openings: [...three, max] });
    expect(s.openings!.map((o) => o.present)).toEqual([[s.cast[0]!.id], [], undefined, undefined]);
    expect(s.openings![0]!.narration).toBe(prose);
    expect(s.openings![3]).toMatchObject(max);
  });

  it('links opening scenes to the same gallery as the base scene in a real image package', async () => {
    const scene = { time: 'storm', background: '  pier', foreground: 'SAIL ' };
    const json = manifest({
      scene, openings: [{ ...first, scene }],
      backgrounds: [{ label: 'Pier', image: 'images/pier.png' }], foregrounds: [{ label: 'Sail', image: 'images/sail.png' }],
    });
    const r = await readStoryPackage(zipManifest(json, [['images/pier.png', PNG], ['images/sail.png', PNG]]), {
      codec: { size: async () => ({ width: 160, height: 200 }), encodeWebp: async () => null },
    });
    const s = storyOf(r);
    expect(s.openings![0]!.scene).toEqual(s.scene);
    expect(s.scene).toMatchObject({ time: 'storm', background: 'Pier', foreground: 'Sail' });
    expect(s.backgrounds[0]!.media).toBeTruthy();
    expect(s.foregrounds[0]!.media).toBeTruthy();
    expect(choose(s, 0).story.scene).toEqual(s.scene);
  });

  it('reports the same bad gallery references and painted-sky warnings for both scene locations', () => {
    const bad = { background: 'Missing', foreground: 'Gone' };
    const rejected = parseStoryImport(manifest({ scene: bad, openings: [{ ...first, scene: bad }] }));
    if (rejected.ok) throw new Error('Unknown labels accepted');
    for (const path of ['story.scene', 'story.openings.0.scene']) {
      for (const field of ['background', 'foreground']) expect(rejected.errors).toContain(`${path}.${field}: must be the label of one of story.${field}s`);
    }
    const sky = { time: 'midday', scenery: 'sand' };
    const warned = parseStoryImport(manifest({ scene: sky, openings: [{ ...first, scene: sky }] }));
    if (!warned.ok) throw new Error(warned.errors.join('; '));
    expect(warned.warnings.filter((w) => w.includes('painted-sky')).map((w) => w.split(':')[0])).toEqual(['story.scene.time and scenery', 'story.openings.0.scene.time and scenery']);
    expect(warned.stories[0]!.openings![0]!.scene).toEqual({ time: 'dusk', scenery: 'harbor' });
  });

  it('preserves the original single-opening and turns formats without a chooser', () => {
    const legacy = imported({ opening: 'Only this.' });
    expect(legacy.turns[0]).toMatchObject({ kind: 'opening', narration: 'Only this.', source: 'author', snapshot: null });
    const history = imported({ turns: [{ kind: 'action', input: 'Wait.', narration: 'The time passes.' }] });
    expect(history.turns[0]).toMatchObject({ kind: 'action', input: 'Wait.', narration: 'The time passes.' });
    for (const s of [legacy, history, imported({})]) expect(hasOpeningChoice(s)).toBe(false);
  });
});

describe('playing an authored opening', () => {
  it('captures independent alternatives and restores all three states, then undoes to the original chooser', () => {
    const before = imported({ openings: three });
    const original = structuredClone(before);
    const { story, turn } = choose(before, 1);
    const state = (s: Story) => [s.scene.time, s.scene.scenery, s.cast.filter((c) => c.present).map((c) => c.name)];
    expect(turn).toMatchObject({
      kind: 'opening', input: '', createdAt: 123, narration: second.narration, source: 'author', swipeIndex: 1,
      snapshot: takeSnapshot(before), rounds: [], model: null, usage: null, prefixHash: null, firstDiff: null, exchange: [], toolEvents: [],
    });
    expect(turn.swipes!.map((s) => [s.openingId, s.narration])).toEqual(before.openings!.map((o) => [o.id, o.narration]));
    for (const s of turn.swipes!) expect(s).toMatchObject({ source: 'author', guidance: '', rounds: [], usage: null, model: null, reasoning: null, exchange: [], toolEvents: [] });
    expect(story.turns).toEqual([turn]);
    expect(hasOpeningChoice(story)).toBe(false);
    expect(state(story)).toEqual(['night', 'rooftops', []]);
    const switched = [0, 1, 2].map((i) => selectSwipe(story, 0, i)!);
    expect(switched.map(state)).toEqual([['storm', 'harbor', ['Ada']], ['night', 'rooftops', []], ['dawn', 'woods', ['Ada']]]);
    expect(switched.map((s) => s.turns[0]!.narration)).toEqual(three.map((o) => o.narration));
    const undo = undoLast(story)!;
    expect(hasOpeningChoice(undo)).toBe(true);
    expect(takeSnapshot(undo)).toEqual(takeSnapshot(original));
    expect(undo.openings).toEqual(original.openings);
    expect(before).toEqual(original);
    expect(story.scene).not.toBe(turn.swipes![1]!.after!.scene);
    expect(turn.swipes![1]!.after!.cast).not.toBe(turn.snapshot!.cast);
    expect(turn.swipes![0]!.after!.codex).not.toBe(turn.swipes![1]!.after!.codex);
    expect(openingTurn(story, 'gone')).toMatch(/already started/);
    expect(openingTurn(before, 'gone')).toMatch(/no longer available/);
    expect(openingTurn(imported({}), 'gone')).toMatch(/no authored openings/);
  });

  it('sends only the selected narration as history, and Retry generates a new swipe from the exact pre-choice request', async () => {
    const before = imported({ openings: three, prompts: { opening: 'Start on the next bell.' } });
    const { story } = choose(before, 1);
    const initial = buildRequest(before, DEFAULT_SETTINGS, null);
    const action = buildRequest(story, DEFAULT_SETTINGS, 'Read the letter.');
    if (!initial.ok || !action.ok) throw new Error('Could not build the synthetic requests');
    expect(action.body.messages.filter((m) => m.role === 'assistant')).toEqual([{ role: 'assistant', content: second.narration }]);
    const sent = JSON.stringify(action.body);
    for (const exclude of [...three.map((o) => o.title), 'Two lanterns blink.', third.narration]) expect(sent).not.toContain(exclude);
    const requests: ChatBody[] = [];
    const r = await retryLast(story, DEFAULT_SETTINGS, async (body) => {
      requests.push(body);
      return { ok: true, content: 'A third bell rings.', reasoning: null, usage: null, providerExtras: {}, model: 'synthetic', requestId: null, finishReason: 'stop', request: { url: 'http://mock.invalid', body: '' } };
    });
    if (!r.ok) throw new Error(r.aborted ? 'aborted' : r.message);
    expect(requests[0]!.messages).toEqual(initial.body.messages);
    expect(requests[0]!.messages.at(-1)?.content).toContain('Start on the next bell.');
    expect(requests).toHaveLength(1);
    expect(r.turn).toMatchObject({ source: 'api', swipeIndex: 3, narration: 'A third bell rings.' });
    expect(r.turn.swipes).toHaveLength(4);
    expect(r.turn.swipes![3]!.after).toEqual(takeSnapshot(before));
    const again = selectSwipe(r.story, 0, 1)!;
    expect(again.turns[0]!.source).toBe('author');
    expect(takeSnapshot(again)).toEqual(takeSnapshot(story));
  });

  it('re-imports a save with fresh IDs and intact links to the cast, swipes and snapshots', () => {
    const s = choose(imported({ openings: three }), 0).story;
    const back = storyOf(parseStoryImport(serializeSave([s])));
    expect(back.id).not.toBe(s.id);
    expect(back.cast[0]!.id).not.toBe(s.cast[0]!.id);
    expect(back.openings!.map((o) => o.id)).not.toEqual(s.openings!.map((o) => o.id));
    expect(back.openings!.map(({ title, narration, scene }) => ({ title, narration, scene }))).toEqual(s.openings!.map(({ title, narration, scene }) => ({ title, narration, scene })));
    expect(back.openings!.map((o) => o.present)).toEqual([[back.cast[0]!.id], [], undefined]);
    expect(back.turns[0]!.swipes!.map((sw) => sw.openingId)).toEqual(back.openings!.map((o) => o.id));
    expect(back.turns[0]!.swipes![0]!.after!.cast[0]!.id).toBe(back.cast[0]!.id);
    expect(takeSnapshot(selectSwipe(back, 0, 1)!)).toEqual(back.turns[0]!.swipes![1]!.after);
  });
});

it('lab opening --pick uses 1-based positions, persists the turn, rejects a second pick and never calls generation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sn035-lab-'));
  const passphrase = 'synthetic-opening-lab';
  const app = createApp({ distDir: 'dist', dataDir: dir, passphrase });
  const api: string[] = [];
  app.on('request', (req) => api.push(`${req.method} ${req.url}`));
  app.listen(0, '127.0.0.1');
  try {
    await once(app, 'listening');
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    const run = async (...argv: string[]) => {
      const lines: string[] = [];
      const code = await runLab(argv, { base, passphrase, upstream: base, out: (line) => lines.push(line) });
      return { code, text: lines.join('\n') };
    };
    const path = join(dir, 'synthetic.story.json');
    await writeFile(path, manifest({ openings: three }));
    const imported = await run('import', path);
    expect(imported.code).toBe(0);
    const id = /imported (\S+)/.exec(imported.text)![1]!;
    expect(await run('opening', id, '--pick', '0')).toMatchObject({ code: 1, text: expect.stringContaining('starting at 1') });
    expect(await run('opening', id, '--pick', '4')).toMatchObject({ code: 1, text: expect.stringContaining('between 1 and 3') });
    expect(await run('opening', id, '--pick', '2')).toEqual({ code: 0, text: second.narration });
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ passphrase }) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    const saved = await fetch(`${base}/api/lab/${id}`, { headers: { cookie } });
    expect(saved.status).toBe(200);
    expect((await saved.json()).story).toMatchObject({ turns: [{ narration: second.narration, swipeIndex: 1 }], scene: second.scene, cast: [{ name: 'Ada', present: false }] });
    expect(await run('opening', id, '--pick', '1')).toMatchObject({ code: 1, text: expect.stringContaining('already started') });
    expect(api.filter((a) => a === `PUT /api/lab/${id}`)).toHaveLength(2); // import and pick only
    expect(api.some((a) => a.includes('/api/generate') || a.includes('/api/models'))).toBe(false);
  } finally {
    await new Promise<void>((done) => app.close(() => done()));
    await rm(dir, { recursive: true, force: true });
  }
});
