import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from '../server/app.ts';
import { selectSwipe } from '../src/core/actions.ts';
import { policyPreset } from '../src/core/appPolicy.ts';
import { MAX_CAST, newCharacter } from '../src/core/factory.ts';
import { openingTurn } from '../src/core/openings.ts';
import { applyProtagonist, buildReconciledProtagonist, protagonistPreset, type ProtagonistProfile } from '../src/core/protagonist.ts';
import { defaultStorySheets } from '../src/core/sheets.ts';
import { buildSystem, profilesOf } from '../src/core/prompts.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { createSampleStory } from './fixtures.ts';

const profile: ProtagonistProfile = { name: 'Juniper Vale', role: 'Archivist', appearance: 'Indigo ink on the cuffs.',
  personality: 'Patient with strangers.', notes: 'Keeps a moonstone bookmark.' };
const pw = 'synthetic-persona-passphrase', nextPw = 'synthetic-changed-persona-passphrase', promptPw = 'synthetic-storyteller-passphrase';

describe('saved protagonist application', () => {
  it('creates a real and independently editable player character in every new copy', () => {
    const seed = createSampleStory(false);
    seed.cast = [];
    const a = applyProtagonist(seed, profile), b = applyProtagonist(seed, profile);
    expect(a.cast).toHaveLength(1);
    expect(a.cast[0]).toMatchObject({ ...profile, present: true, isPlayer: true });
    expect(a.cast[0]!.id).not.toBe(b.cast[0]!.id);
    a.cast[0]!.notes = 'Only in this story';
    expect(b.cast[0]!.notes).toBe(profile.notes); expect(seed.cast).toEqual([]);
    expect(buildSystem(b)).toContain(profile.name); expect(buildSystem(b)).toContain(profile.notes);
  });
  it('replaces only the profile; IDs, per-opening presence, portrait, other cast and literal prose survive switching and reopening', () => {
    const seed = createSampleStory(false), original = seed.cast[0]!;
    original.portrait = 'a'.repeat(32);
    seed.openings = [
      { id: 'op_one', title: 'Desk', narration: 'The old name remains on the desk.', present: [original.id] },
      { id: 'op_two', title: 'Beach', narration: 'A shell rests on the sand.', present: [] },
    ];
    seed.profileBase = profilesOf(seed.cast);
    const started = openingTurn(seed, 'op_one');
    if (typeof started === 'string') throw Error(started);
    const copy = applyProtagonist(started.story, profile);
    expect(copy.cast[0]).toEqual({ ...original, ...profile }); expect(copy.cast.slice(1)).toEqual(started.story.cast.slice(1));
    expect(copy.openings).toEqual(seed.openings); expect(copy.turns[0]!.narration).toBe(seed.openings[0]!.narration);
    expect(copy.turns[0]!.snapshot!.cast[0]?.name).toBe(profile.name);
    expect(copy.profileBase).toBeUndefined(); expect(buildSystem(copy)).toContain(profile.notes);
    const reopened = hydrateStory(JSON.parse(JSON.stringify(copy)))!;
    const alternate = selectSwipe(reopened, 0, 1)!;
    expect(alternate.cast[0]).toMatchObject({ ...profile, id: original.id, present: false, portrait: original.portrait });
    expect(alternate.turns[0]!.narration).toBe(seed.openings[1]!.narration);
    expect(started.story.cast[0]!.name).toBe(original.name);
  });
  it('refuses ambiguous, full or name-colliding casts rather than dropping an NPC or mutating the source', () => {
    const s = createSampleStory(false), before = structuredClone(s);
    expect(() => applyProtagonist(s, { ...profile, name: ` ${s.cast[1]!.name.toUpperCase()} ` })).toThrow(/already uses/);
    expect(() => applyProtagonist({ ...s, cast: s.cast.map(c => ({ ...c, isPlayer: true })) }, profile)).toThrow(/conflicting protagonists/);
    const full = { ...s, cast: Array.from({ length: MAX_CAST }, (_, i) => newCharacter({ name: `Local ${i}` })) };
    expect(() => applyProtagonist(full, profile)).toThrow(/cast is full/);
    for (const invalid of [{ name: ' ' }, { notes: 'a'.repeat(4001) }, { role: 'z'.repeat(201) }]) {
      expect(() => applyProtagonist(s, { ...profile, ...invalid })).toThrow();
    }
    expect(s).toEqual(before); expect(full.cast).toHaveLength(MAX_CAST);
  });

  it('reconciles a conflicting story protagonist with the saved profile, archiving original story details in notes for this story only', () => {
    const seed = createSampleStory(false);
    const storyHero = seed.cast[0]!;
    storyHero.name = 'Alex';
    storyHero.role = 'Uncounted Anomaly';
    storyHero.appearance = 'Dark traveller cloak.';
    storyHero.personality = 'Wary and tactical.';
    storyHero.notes = 'Arrived near Carne Village at midnight.';
    const st = defaultStorySheets(true);
    st.list = [{
      id: 'sh_story_hero', name: 'Alex', aliases: ['You'], castId: storyHero.id, isProtagonist: true,
      text: 'Vitals:\nHP: 50/50\n\nInventory:\n- Waterskin', status: 'active', send: 'auto', aiUpdates: true, origin: 'imported', updatedAt: 1,
    }];
    seed.sheets = st;

    const savedSnapshot = structuredClone(profile);
    const reconciled = applyProtagonist(seed, profile, { mode: 'reconcile' });
    const hero = reconciled.cast.find(c => c.isPlayer)!;
    // Saved identity/traits win while story-specific role stays and replaced story fields are archived in notes.
    expect(hero.name).toBe('Juniper Vale');
    expect(hero.role).toBe('Uncounted Anomaly');
    expect(hero.appearance).toBe(profile.appearance);
    expect(hero.personality).toBe(profile.personality);
    expect(hero.notes).toContain(profile.notes);
    expect(hero.notes).toContain('Arrived near Carne Village at midnight.');
    expect(hero.notes).toContain('[Story original protagonist]');
    expect(hero.notes).toContain('Original name: Alex');
    expect(hero.notes).toContain('Original appearance: Dark traveller cloak.');
    expect(hero.notes).toContain('Original personality: Wary and tactical.');
    // Story sheet is preserved under the new name with the old name kept as an alias.
    const sh = reconciled.sheets!.list[0]!;
    expect(sh.name).toBe('Juniper Vale');
    expect(sh.aliases).toContain('Alex');
    expect(sh.text).toContain('Waterskin');
    // Saved preset object and source story remain untouched.
    expect(profile).toEqual(savedSnapshot);
    expect(seed.cast[0]!.name).toBe('Alex');
  });

  it('resolves multi-isPlayer imports via targetCastId and supports per-story custom overrides without truncating large sheets', () => {
    const seed = createSampleStory(false);
    seed.cast = seed.cast.map(c => ({ ...c, isPlayer: true }));
    const bigSheet = `Vitals:\nHP: 100/100\n\nInventory:\n${Array.from({ length: 450 }, (_, i) => `- Relic item #${i + 1} with extended lore description`).join('\n')}`;
    expect(bigSheet.length).toBeGreaterThan(20_000);
    const withBigSheet: ProtagonistProfile = { ...profile, sheet: bigSheet };
    const built = buildReconciledProtagonist(seed.cast[0]!, withBigSheet, {
      fields: { name: 'saved', role: 'merge', appearance: 'saved', personality: 'story', notes: 'merge' },
      archiveOriginalInNotes: true,
    });
    const out = applyProtagonist(seed, withBigSheet, {
      mode: 'reconcile',
      targetCastId: seed.cast[0]!.id,
      override: { ...built, notes: `${built.notes}\nStory-only tweak.` },
      sheetSource: 'saved',
    });
    expect(out.cast.filter(c => c.isPlayer)).toHaveLength(1);
    expect(out.cast[0]!.notes).toContain('Story-only tweak.');
    expect(out.sheets?.list[0]?.text).toBe(bigSheet);
    expect(out.sheets?.list[0]?.text.length).toBe(bigSheet.length);
  });
});

it('syncs only a separate password-sealed record, unlocks on a second device, rotates credentials and removes only the template', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sn043-preset-')), passphrase = 'synthetic-server-login';
  const app = createApp({ distDir: 'dist', dataDir: dir, passphrase });
  app.listen(0, '127.0.0.1'); await once(app, 'listening');
  onTestFinished(async () => { vi.unstubAllGlobals(); app.closeAllConnections(); await new Promise<void>(r => app.close(() => r())); await rm(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`, endpoint = '/api/saved-protagonist';
  const http = globalThis.fetch;
  expect((await http(base + endpoint)).status).toBe(401);
  const login = await http(base + '/api/login', { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ passphrase }) });
  expect(login.status).toBe(200);
  const headers = { origin: base, cookie: login.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
  let kv = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => kv.set(k, v), removeItem: (k: string) => kv.delete(k) });
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path !== endpoint && path !== '/api/extra-prompt') throw Error('Unexpected non-fixture destination.');
    if (typeof init?.body === 'string') sent.push(init.body);
    return http(base + path, { ...init, headers });
  });
  const remote = async () => (await (await http(base + endpoint, { headers })).json()) as { envelope: string | null; updatedAt: number | null; deletedAt?: number };
  const markers = [...Object.values(profile), pw, nextPw];
  await protagonistPreset.set(profile, pw);
  await expect(protagonistPreset.set(profile, pw)).rejects.toThrow(/already exists/);
  await expect(protagonistPreset.read('synthetic-wrong-password')).rejects.toThrow();
  await policyPreset.set('Different protected prompt', promptPw);
  expect(await policyPreset.sync()).toMatchObject({ ok: true }); expect(await protagonistPreset.sync()).toMatchObject({ ok: true });
  const one = await remote(); expect(one.envelope).toBeTruthy();
  expect(JSON.parse(one.envelope!)).toMatchObject({ version: 2, story: { id: 'saved-protagonist', title: 'Saved protagonist' }, media: [], wraps: [{ kind: 'password' }] });
  for (const text of [...kv.values(), ...sent, one.envelope!, await readFile(join(dir, 'saved-protagonist', 'current.json'), 'utf8')]) {
    for (const marker of markers) expect(text).not.toContain(marker);
  }
  expect((await (await http(base + '/api/library', { headers })).json()).stories).toEqual([]);
  const write = (route: string, method: string, body: object) => http(base + route, { headers, method, body: JSON.stringify(body) });
  expect((await write('/api/extra-prompt', 'PUT', { envelope: one.envelope, base: null })).status).toBe(400);
  expect((await write(endpoint, 'DELETE', { base: 1 })).status).toBe(412);
  const badTitle = JSON.parse(one.envelope!); badTitle.story.title = 'Not the generic public label';
  expect((await write(endpoint, 'PUT', { envelope: JSON.stringify(badTitle), base: one.updatedAt })).status).toBe(400);

  const firstDevice = kv; kv = new Map();
  expect(protagonistPreset.status().set).toBe(false); expect(await protagonistPreset.sync()).toMatchObject({ ok: true });
  expect(await protagonistPreset.read(pw)).toEqual(profile);
  const applied = applyProtagonist(createSampleStory(false), await protagonistPreset.read(pw));
  const newer = { ...profile, notes: 'New independent note.' };
  await expect(protagonistPreset.edit('wrong-old-password', newer)).rejects.toThrow();
  await protagonistPreset.edit(pw, newer, nextPw); expect(await protagonistPreset.sync()).toMatchObject({ ok: true });
  await expect(protagonistPreset.read(pw)).rejects.toThrow(); expect(await protagonistPreset.read(nextPw)).toEqual(newer);
  const secondDevice = kv; kv = firstDevice;
  expect(await protagonistPreset.sync()).toMatchObject({ ok: true }); expect(await protagonistPreset.read(nextPw)).toEqual(newer);
  protagonistPreset.remove(); expect(await protagonistPreset.sync()).toMatchObject({ ok: true });
  expect(await remote()).toMatchObject({ envelope: null, deletedAt: expect.any(Number) });
  expect(await readdir(join(dir, 'saved-protagonist'))).toEqual(['deleted.json']);
  expect(await policyPreset.read(promptPw)).toBe('Different protected prompt'); expect(applied.cast.find(c => c.isPlayer)).toMatchObject(profile);
  kv = secondDevice; expect(await protagonistPreset.sync()).toMatchObject({ ok: true }); expect(protagonistPreset.status().set).toBe(false);
}, 60_000);
