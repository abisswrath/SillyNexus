/**
 * Client vault controller (SN-008K). Owns the open protected story, the encrypted local records, sync with the
 * encrypted-only server library, legacy migration and conflict handling. Plaintext story content, media bytes,
 * passwords, recovery keys and data keys live only in memory and never reach logs, messages or storage.
 */
import * as api from '../api.ts';
import type { PutResponse } from '../api.ts';
import { newId } from './ids.ts';
import { collectMediaRefs, EXPORT_TOO_LARGE, hydrateStory, LIBRARY_KEY, parseStory, parseSyncedStory, storyMedia, type MediaExport, type StorageLike } from './storage.ts';
import type { Story } from './types.ts';
import { carryPolicy } from './appPolicy.ts';
import { fromBase64, sniffImage } from './media.ts';
import {
  convertWithKey, createVault, generateRecoveryKey, openMediaBlob, openVaultWithKey, rekeyMedia, sealMediaBlob, unlockVault, updateVault,
  changePassword as rewrapPassword, type MediaIndex, type UnlockResult,
} from './vaultCrypto.ts';
import {
  BUNDLE_FORMAT, isMediaBlob, MAX_BUNDLE_BYTES, MAX_MEDIA_COUNT_V2, MAX_MEDIA_ITEM_BYTES, MAX_MEDIA_TOTAL_BYTES_V2, parseBundle, parseEnvelope, serializeBundleBlob,
  serializeEnvelope, VaultError, type VaultEnvelope, type VaultEnvelopeV2, type VaultMediaItem,
} from './vaultEnvelope.ts';
import { createVaultStore, type PutResult, type VaultJournal, type VaultRecord, type VaultStore } from './vaultStore.ts';
import { forgetStats, rememberedStats, rememberStats } from './libraryIndex.ts';
import { clearLibraryCovers, libraryCoversEnabled, libraryCoversSupported, recordLibraryCover, removeLibraryCover } from './libraryCovers.ts';
import {
  clearSyncMeta, clearVerified, defaultLegacyMedia, readLegacyEntries, readSyncMeta, readVerified, removeLegacyStory, sha256Hex, updateVerified,
  writeSyncMeta, type SyncMeta, type VerifiedSource,
} from './vaultLegacy.ts';
import {
  PASSWORD_MAX, PASSWORD_MIN, UNREADABLE,
  type ConflictCopy, type ConflictPreview, type CreatedVault, type ExportFile, type ImportedVaults, type ImportInput, type ImportOptions, type ImportOutcome, type ImportProgress, type ImportStepId, type LegacyEntry,
  type LegacyMedia, type MigrationOutcome, type MigrationResult, type NewVaultInput, type OpenStory, type ReadableCopy, type RemoteLibrary,
  type SaveStatus, type VaultBusy, type VaultController, type VaultControllerDeps, type VaultEntry, type VaultFailure, type VaultOp,
  type VaultResult, type VaultSnapshot,
} from './vaultTypes.ts';

type Fail = { ok: false; code: VaultFailure; message: string };
const OK: VaultResult = { ok: true, value: undefined };
const ok = <T>(value: T): VaultResult<T> => ({ ok: true, value });
const fail = (code: VaultFailure, message: string): { ok: false; code: VaultFailure; message: string } => ({ ok: false, code, message });
const ID_RE = /^[\w-]{1,64}$/;
const CONFLICT_RE = /^([\w-]{1,64})\.conflict-\d+(?:-\d+)?\.json$/;
const GENERIC = 'Something went wrong with protected storage.';

function failFrom(e: unknown, fallback: VaultFailure = 'io') {
  if (e instanceof VaultError) return fail(e.code, e.message);
  // Name and stack only: some messages (e.g. JSON parse errors) can quote decrypted text.
  const name = e instanceof Error ? e.name : typeof e;
  console.error(`Protected storage error (${name})`, e instanceof Error ? e.stack?.split('\n').slice(1).join('\n') : '');
  return fail(fallback, `${GENERIC.slice(0, -1)} (${name}).`);
}
function fromRemote(r: { status: number; message?: string }) {
  if (r.status === 0) return fail('network', 'The server could not be reached.');
  if (r.status === 401) return fail('unauthorized', 'Your session on the server has ended. Sign in again.');
  if (r.status === 409) return fail('conflict', 'The server copy changed. Sync before trying again.');
  if (r.status === 412) return fail('stale', 'The server copy changed. Sync before trying again.');
  if (r.status === 404) return fail('not-found', 'That item is not on the server.');
  if (r.status === 413) return fail('too-large', r.message || 'That story is too large for the server.');
  // 424: an image the story references is neither on this device nor on the server
  if (r.status === 424 && r.message) return fail('server', r.message);
  return fail('server', 'The server could not complete that request.');
}
function fromStore(r: Extract<PutResult, { ok: false }>) {
  return fail(r.reason, r.message);
}
function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function memoryStorage(): StorageLike {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); } };
}
const metaOf = (story: Story, createdAt: number, updatedAt: number) => ({ id: story.id, title: story.title.slice(0, 200) || 'Untitled story', createdAt, updatedAt });
const recordOf = (env: VaultEnvelope, journal: VaultJournal, remnants: string[]): VaultRecord => ({
  id: env.story.id, title: env.story.title, updatedAt: env.story.updatedAt, envelope: serializeEnvelope(env), journal, remnants,
});

interface Open {
  id: string;
  epoch: number;
  key: CryptoKey;
  envelope: VaultEnvelopeV2;
  updatedAt: number;
  createdAt: number;
  story: Story;
  /** Decrypted images that are loaded; `index` is the authoritative list (it also holds images that could not be loaded). */
  media: Map<string, VaultMediaItem>;
  index: MediaIndex;
  broken: Set<string>;
  /** Images removed from the index whose local blobs are deleted once a saved record no longer references them. */
  dead: Set<string>;
  urls: Map<string, { url: string; blob: Blob }>;
  save: SaveStatus;
  newer: boolean;
  dirty: boolean;
  mediaDirty: boolean;
  rev: number;
  closed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  chain: Promise<unknown>;
}
interface RecInfo { id: string; title: string; createdAt: number; updatedAt: number; unverified?: boolean }
interface ServerLegacy { story: Story; media: MediaExport[]; updatedAt: number }
interface Cand { id: string; browser?: Story; server?: ServerLegacy }
type Kind = 'browser' | 'server';
type KindState = Partial<Record<Kind, 'same' | 'differs'>>;
/** Record-local marker for a sealed migration whose reopen-and-compare has not completed. */
const UNVERIFIED = 'unverified';
const CONFLICT_MSG = 'A newer version of this story is on the server. Your version was kept there as a conflict copy and is no longer uploaded; reload to continue from the newer version.';
const STALE_MSG = 'The story was closed while this was in progress.';
const LOCK_WAIT_MS = 10_000;

/** Reuse the reader's immutable Blob; only a sealed import needs a snapshot before its buffers are wiped. */
function syncCover(id: string, rev: number, story: Story, media: Iterable<VaultMediaItem>, blob?: Blob): void {
  if (!libraryCoversEnabled() || !libraryCoversSupported()) return;
  try {
    const src = story.cover;
    let item: VaultMediaItem | undefined;
    if (src && !blob) for (const m of media) if (m.id === src) { item = m; break; }
    void recordLibraryCover(id, rev, src ? { src, media: blob ?? (item ? { type: item.type, bytes: item.bytes.slice() } : null) } : null);
  } catch { /* previews are optional */ }
}
function syncOpenCover(o: Open, story: Story = o.story) {
  syncCover(o.id, o.updatedAt, story, o.media.values(), story.cover ? o.urls.get(story.cover)?.blob : undefined);
}
const dropCover = (id: string) => { void removeLibraryCover(id).catch(() => undefined); };

export function createVaultController(deps: VaultControllerDeps = {}): VaultController {
  const store: VaultStore = deps.store ?? createVaultStore();
  const remote: RemoteLibrary = deps.remote ?? api;
  const remoteMedia = {
    putMedia: remote.putMedia ?? api.putMedia,
    getMedia: remote.getMedia ?? api.getMedia,
    missingMedia: remote.missingMedia ?? api.missingMedia,
  };
  const storage: StorageLike = deps.storage ?? (globalThis.localStorage ?? memoryStorage());
  const legacyMedia: LegacyMedia = deps.legacyMedia ?? defaultLegacyMedia();
  const now = deps.now ?? (() => Date.now());
  const saveDelay = deps.saveDelayMs ?? 800;
  const autoSyncDelay = deps.autoSyncDelayMs ?? 4000;
  const secure = globalThis.isSecureContext !== false && !!globalThis.crypto?.subtle;

  const listeners = new Set<() => void>();
  let snap: VaultSnapshot = { secure, ready: false, remote: 'off', listed: false, library: [], legacy: [], conflicts: [], open: null, busy: null, sync: { state: 'idle' } };
  let open: Open | null = null;
  let epochCounter = 0;
  let busy: VaultBusy | null = null;
  let started: Promise<void> | null = null;
  let recs = new Map<string, RecInfo>();
  let remoteOn = false;
  let remoteStatus: VaultSnapshot['remote'] = 'off';
  let listed = false;
  let problem: string | undefined;
  let remoteList: api.RemoteMeta[] = [];
  let remoteDeleted = new Set<string>();
  let conflictNames: string[] = [];
  let readableNames = new Set<string>();
  let serverLegacy = new Map<string, ServerLegacy>();
  let legacyBrowser: Story[] = [];
  let legacyRaw = new Map<string, { raw: string; hash: string }>();
  let legacyIds = new Set<string>();
  /** Session generation: bumped by discard, lock and clearDevice; async opens compare it before applying results. */
  let gen = 0;
  let running: Promise<unknown> | null = null;
  /** The player is waiting for the running sync, which stops at its next step and goes on later. */
  let pause = false;
  let failedIds = new Set<string>();
  let syncState: VaultSnapshot['sync'] = { state: 'idle' };
  /** A scheduled automatic sync after local changes, or null. */
  let autoTimer: ReturnType<typeof setTimeout> | null = null;

  /** What the library shows of a story once it is locked again: its cover and its numbers. */
  const remember = (o: Open, story: Story = o.story) => { syncOpenCover(o, story); rememberStats(storage, story, o.updatedAt); };
  const forget = (id: string) => { dropCover(id); forgetStats(storage, id); };

  // ---------- snapshot ----------
  const publish = (parts: Partial<VaultSnapshot>) => {
    snap = { ...snap, ...parts };
    for (const l of [...listeners]) l();
  };
  const openSnapshot = (): OpenStory | null => open && {
    id: open.id, epoch: open.epoch, story: open.story, save: open.save, newer: open.newer, conflicts: conflictCopies().filter((c) => c.id === open!.id),
    ...(open.broken.size > 0 ? { brokenMedia: [...open.broken] } : {}),
  };
  const publishOpen = () => publish({ open: openSnapshot() });

  function conflictCopies(): ConflictCopy[] {
    const out: ConflictCopy[] = [];
    const known = new Set([...recs.keys(), ...remoteList.map((m) => m.id), ...legacyBrowser.map((s) => s.id)]);
    for (const name of conflictNames) {
      const m = CONFLICT_RE.exec(name);
      if (!m?.[1]) continue;
      const id = m[1];
      // titles are clear library metadata; the copy itself stays sealed
      const title = recs.get(id)?.title ?? remoteList.find((r) => r.id === id)?.title;
      out.push({ name, id, readable: readableNames.has(name), ...(title ? { title } : {}), ...(known.has(id) ? {} : { orphan: true }) });
    }
    return out;
  }
  function candidates(): Map<string, Cand> {
    const out = new Map<string, Cand>();
    for (const s of legacyBrowser) out.set(s.id, { id: s.id, browser: s });
    for (const [id, server] of serverLegacy) out.set(id, { ...(out.get(id) ?? { id }), server });
    return out;
  }
  function chosen(c: Cand, kinds: Kind[] = ['browser', 'server']): { story: Story; from: Kind } {
    const b = kinds.includes('browser') ? c.browser : undefined;
    const s = kinds.includes('server') ? c.server : undefined;
    if (s && (!b || s.updatedAt > b.updatedAt)) return { story: s.story, from: 'server' };
    return { story: b!, from: 'browser' };
  }
  const present = (c: Cand): Kind[] => [...(c.browser ? ['browser' as const] : []), ...(c.server ? ['server' as const] : [])];
  const targetOk = (t: string) => { const r = recs.get(t); return !!r && !r.unverified; };
  /** Per readable source of a legacy id: 'same' only when it is still exactly the verified source of a finished protected story. */
  function kindState(c: Cand, v: VerifiedSource | undefined): KindState {
    const st: KindState = {};
    if (c.browser) { const b = v?.browser; st.browser = b?.hash && b.hash === legacyRaw.get(c.id)?.hash && targetOk(b.target) ? 'same' : 'differs'; }
    if (c.server) { const s = v?.server; st.server = s && s.updatedAt === c.server.updatedAt && targetOk(s.target) ? 'same' : 'differs'; }
    return st;
  }
  /** What `migrate` would protect for a candidate: the newest readable source that is not already a verified source. */
  function plan(c: Cand, v: VerifiedSource | undefined = readVerified(storage)[c.id]) {
    const st = kindState(c, v);
    const kinds = present(c);
    const todo = kinds.filter((k) => st[k] !== 'same');
    const protectedCopy = recs.has(c.id) || kinds.some((k) => st[k] === 'same');
    const pick = chosen(c, todo.length ? todo : kinds);
    return { st, kinds, todo, protectedCopy, leftover: protectedCopy ? (todo.length ? 'differs' as const : 'same' as const) : undefined, pick };
  }
  function imageStats(c: Cand, from: Kind, story: Story): { found: string[]; missing: number } {
    const available = from === 'server' ? new Set(c.server!.media.map((m) => m.id)) : legacyIds;
    const refs = collectMediaRefs(story);
    const found = [...refs].filter((r) => available.has(r));
    const missing = [...storyMedia(story)].filter((r) => !available.has(r)).length;
    return { found, missing };
  }
  /** Readable copies verified as the source of protected story `target` that still exist unchanged, plus its readable conflict copies. */
  function readableFor(target: string): ReadableCopy[] {
    const out: ReadableCopy[] = [];
    const cands = candidates();
    for (const [src, e] of Object.entries(readVerified(storage))) {
      const c = cands.get(src);
      if (e.browser?.target === target) {
        if (c?.browser && e.browser.hash && e.browser.hash === legacyRaw.get(src)?.hash) out.push({ kind: 'browser-library' });
        const n = e.browser.media.filter((m) => legacyIds.has(m)).length;
        if (n > 0) out.push({ kind: 'browser-media', count: n });
      }
      if (e.server?.target === target && c?.server && c.server.updatedAt === e.server.updatedAt) out.push({ kind: 'server-file' });
    }
    for (const cc of conflictCopies()) if (cc.id === target && cc.readable) out.push({ kind: 'server-conflict', name: cc.name });
    return out;
  }
  function buildLibrary(): VaultEntry[] {
    const out: VaultEntry[] = [];
    const remoteById = new Map(remoteList.filter((m) => m.encrypted).map((m) => [m.id, m]));
    const { base, conflicted } = readSyncMeta(storage);
    const conflictIds = new Set(conflictCopies().map((c) => c.id));
    const stats = rememberedStats(storage);
    for (const r of recs.values()) {
      const rem = remoteById.get(r.id);
      let sync: VaultEntry['sync'];
      if (remoteStatus === 'off') sync = 'device-only';
      else if (conflictIds.has(r.id) || conflicted[r.id] !== undefined) sync = 'conflict';
      else if (failedIds.has(r.id)) sync = 'failed';
      else if (rem && base[r.id] === r.updatedAt && rem.updatedAt === r.updatedAt) sync = 'synced';
      else sync = 'pending';
      out.push({ id: r.id, title: r.title, createdAt: r.createdAt, updatedAt: r.updatedAt, stored: rem ? 'both' : 'device', sync, readable: readableFor(r.id), ...stats(r.id, r.updatedAt) });
    }
    for (const m of remoteById.values()) {
      if (recs.has(m.id)) continue;
      out.push({ id: m.id, title: m.title, createdAt: m.updatedAt, updatedAt: m.updatedAt, stored: 'server', sync: failedIds.has(m.id) ? 'failed' : 'pending', readable: readableFor(m.id), ...stats(m.id, m.updatedAt) });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  function buildLegacy(): LegacyEntry[] {
    const out: LegacyEntry[] = [];
    const verified = readVerified(storage);
    for (const c of candidates().values()) {
      const p = plan(c, verified[c.id]);
      const { story, from } = p.pick;
      const stats = imageStats(c, from, story);
      out.push({
        id: c.id, title: story.title, updatedAt: story.updatedAt, sources: p.kinds,
        turns: story.turns.length, images: stats.found.length, missingImages: stats.missing, protectedCopy: p.protectedCopy,
        ...(p.leftover ? { leftover: p.leftover } : {}),
      });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  let rebuilding: ReturnType<typeof setTimeout> | null = null;
  /** For stories that arrive one after another: a phone would spend more time drawing the library than fetching them. */
  function rebuildSoon() {
    rebuilding ??= setTimeout(rebuild, Math.min(1000, 100 + 5 * snap.library.length));
  }
  function rebuild() {
    if (rebuilding) { clearTimeout(rebuilding); rebuilding = null; }
    publish({ library: buildLibrary(), legacy: buildLegacy(), conflicts: conflictCopies(), open: openSnapshot(), busy, remote: remoteStatus, listed, problem, sync: syncState });
  }

  // ---------- loading ----------
  async function refreshLocal() {
    try {
      const list = await store.list();
      const next = new Map<string, RecInfo>();
      for (const it of list) {
        let createdAt = recs.get(it.id)?.createdAt;
        if (createdAt === undefined) {
          const rec = await store.get(it.id);
          const p = rec ? parseEnvelope(rec.envelope) : null;
          createdAt = p && p.ok ? p.envelope.story.createdAt : it.updatedAt;
        }
        next.set(it.id, { id: it.id, title: it.title, createdAt, updatedAt: it.updatedAt, ...(it.remnants.includes(UNVERIFIED) ? { unverified: true } : {}) });
      }
      recs = next;
      problem = undefined;
    } catch { /* keep the previous list; the next refresh retries */ problem = UNREADABLE; }
  }
  async function reloadLegacy() {
    const entries = readLegacyEntries(storage);
    const raw = new Map<string, { raw: string; hash: string }>();
    for (const e of entries) {
      const prev = legacyRaw.get(e.story.id);
      try { raw.set(e.story.id, { raw: e.raw, hash: prev && prev.raw === e.raw ? prev.hash : await sha256Hex(e.raw) }); } catch { /* unhashable: treated as unverified */ }
    }
    legacyBrowser = entries.map((e) => e.story);
    legacyRaw = raw;
    try { legacyIds = new Set(await legacyMedia.list()); } catch { legacyIds = new Set(); }
  }
  function setRemoteFailure(status: number) {
    if (status === 401) remoteStatus = 'unauthorized';
    else if (status === 0) remoteStatus = 'offline';
  }
  async function refreshRemote(): Promise<VaultResult> {
    if (!remoteOn) return fail('unauthorized', 'Sign in to use the server.');
    const r = await remote.listLibrary();
    if (!r.ok) { setRemoteFailure(r.status); return fromRemote(r); }
    remoteStatus = 'on';
    remoteList = r.stories;
    remoteDeleted = new Set((r.deleted ?? []).map((d) => d.id));
    conflictNames = r.conflicts;
    readableNames = new Set(r.readableConflicts);
    const next = new Map<string, ServerLegacy>();
    let complete = true;
    for (const m of r.stories) {
      if (m.encrypted) continue;
      const cached = serverLegacy.get(m.id);
      if (cached && cached.updatedAt === m.updatedAt) { next.set(m.id, cached); continue; }
      const g = await remote.getStory(m.id);
      if (!g.ok) { complete = false; continue; }
      const p = parseSyncedStory(g.text, m.id);
      if (p.ok) next.set(m.id, { story: p.story, media: p.media, updatedAt: m.updatedAt });
    }
    serverLegacy = next;
    if (complete && remoteOn) listed = true;
    return OK;
  }
  async function refreshAll() {
    await refreshLocal();
    await reloadLegacy();
    if (remoteOn) await refreshRemote();
    rebuild();
  }

  // ---------- operation guard ----------
  /** Waits for the running operation, but not for ever. A sync that needs more than `grace` stops at its next step for this. */
  async function free(grace: number): Promise<boolean> {
    if (!running) return true;
    const makeRoom = () => { if (busy?.op === 'sync' && !busy.id) pause = true; };
    if (!grace) makeRoom();
    const hurry = setTimeout(makeRoom, grace);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), LOCK_WAIT_MS);
      void (async () => { while (running) await running.catch(() => undefined); resolve(false); })();
    });
    clearTimeout(hurry);
    clearTimeout(timer);
    return !timedOut;
  }
  async function guard<T>(op: VaultOp, id: string | undefined, fn: (progress: (done: number, total: number) => void) => Promise<VaultResult<T>>): Promise<VaultResult<T>> {
    // Bringing a whole library to a new device takes a while, and nobody should have to wait for that to open a story.
    if (busy?.op === 'sync' && !busy.id && (op !== 'sync' || id)) await free(0);
    if (busy) return fail('busy', 'Another protected-story operation is still running.');
    busy = { op, ...(id ? { id } : {}) };
    publish({ busy });
    const run = (async () => {
      try {
        return await fn((done, total) => { busy = { op, ...(id ? { id } : {}), progress: { done, total } }; publish({ busy }); });
      } catch (e) {
        return failFrom(e) as VaultResult<T>;
      } finally {
        busy = null;
        running = null;
        pause = false;
        rebuild();
      }
    })();
    running = run;
    return run;
  }
  const needSecure = (): Fail | null => (secure ? null : fail('insecure-context', 'Protected stories need a secure (HTTPS or localhost) connection.'));

  // ---------- automatic upload after local changes ----------
  function cancelAutoSync() {
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
  }
  /** While signed in, syncs once local writes have been quiet for `autoSyncDelay`; every further write restarts the wait. */
  function scheduleAutoSync() {
    if (!remoteOn || autoSyncDelay <= 0) return;
    cancelAutoSync();
    autoTimer = setTimeout(() => { autoTimer = null; void autoSync(); }, autoSyncDelay);
  }
  async function autoSync(): Promise<VaultResult> {
    if (!remoteOn) return OK;
    const r = await guard('sync', undefined, () => syncInner());
    // another protected operation was running: try again after another quiet period
    if (!r.ok && r.code === 'busy') scheduleAutoSync();
    return r;
  }
  /** Deletes the server conflict copies of a story that is gone from the server. A copy that cannot be deleted stays and shows as an orphan. */
  async function deleteConflictsOf(id: string): Promise<void> {
    for (const name of conflictNames.filter((n) => CONFLICT_RE.exec(n)?.[1] === id)) {
      try {
        const r = await remote.readLibraryConflict(name);
        if (!r.ok) continue;
        const d = await remote.deleteLibraryConflict(name, r.revision);
        if (d.ok) conflictNames = conflictNames.filter((n) => n !== name);
      } catch { /* left on the server */ }
    }
  }

  // ---------- open story: saving ----------
  function setSave(o: Open, save: SaveStatus) {
    o.save = save;
    if (open === o) publishOpen();
  }
  function scheduleSave(o: Open) {
    if (o.timer) clearTimeout(o.timer);
    o.timer = setTimeout(() => { o.timer = null; void enqueue(o); }, saveDelay);
  }
  function enqueue(o: Open): Promise<VaultResult> {
    const p = o.chain.then(() => saveNow(o));
    o.chain = p.catch(() => undefined);
    return p;
  }
  async function saveNow(o: Open): Promise<VaultResult> {
    if (o.closed) return fail('locked', 'This story is locked.');
    if (!o.dirty && !o.mediaDirty) return OK;
    const rev = o.rev;
    const story = o.story;
    const index = new Map(o.index);
    const dead = new Set(o.dead);
    setSave(o, { state: 'saving' });
    try {
      const updatedAt = Math.max(now(), o.updatedAt + 1);
      // Key already unlocked o.envelope, so skip redundant full-story decrypt+parse on every autosave.
      const env = await updateVault(o.envelope, o.key, metaOf(story, o.createdAt, updatedAt), JSON.stringify(story), index, { verifiedKey: true });
      if (o.closed) return fail('locked', 'This story is locked.');
      const res = await store.withLock(o.id, async (): Promise<PutResult> => {
        if (o.closed) return { ok: false, reason: 'stale', message: 'This story was closed before it could be saved.' };
        const cur = await store.get(o.id);
        const rec = recordOf(env, cur?.journal ?? 'native', cur?.remnants ?? []);
        return store.put(rec, o.updatedAt);
      });
      if (!res.ok) {
        if (o.closed) return fail('locked', 'This story is locked.');
        if (res.reason === 'stale') o.newer = true;
        setSave(o, { state: 'failed', message: res.message });
        return fromStore(res);
      }
      // Once committed to IndexedDB, finish post-commit bookkeeping/GC even if closed mid-await.
      o.envelope = env;
      o.updatedAt = updatedAt;
      remember(o, story);
      await sweepBlobs(o.id, dead, env);
      for (const id of dead) if (!env.media.includes(id)) o.dead.delete(id);
      const info = recs.get(o.id);
      recs.set(o.id, { ...info, id: o.id, title: env.story.title, createdAt: info?.createdAt ?? o.createdAt, updatedAt });
      scheduleAutoSync();
      if (o.closed) return OK;
      if (o.rev === rev) {
        o.dirty = false;
        o.mediaDirty = false;
        o.save = readSyncMeta(storage).conflicted[o.id] !== undefined
          ? { state: 'failed', message: CONFLICT_MSG, savedAt: now() }
          : { state: 'saved', savedAt: now() };
      } else {
        o.save = { state: 'unsaved' };
        scheduleSave(o);
      }
      if (open === o) publish({ library: buildLibrary(), open: openSnapshot() });
      return OK;
    } catch (e) {
      const f = failFrom(e);
      setSave(o, { state: 'failed', message: f.message });
      return f;
    }
  }
  async function flushOpen(o: Open): Promise<VaultResult> {
    for (let i = 0; i < 6; i++) {
      if (o.timer) { clearTimeout(o.timer); o.timer = null; }
      const r = await enqueue(o);
      if (!r.ok) return r;
      if (!o.dirty && !o.mediaDirty) return OK;
    }
    return fail('busy', 'The story keeps changing; try again in a moment.');
  }

  // ---------- open story: lifecycle ----------
  function revokeUrls(o: Open) {
    for (const { url } of o.urls.values()) { try { URL.revokeObjectURL(url); } catch { /* not supported here */ } }
    o.urls.clear();
  }
  function urlFor(o: Open, item: VaultMediaItem) {
    try {
      const blob = new Blob([item.bytes as BlobPart], { type: item.type });
      o.urls.set(item.id, { url: URL.createObjectURL(blob), blob });
    } catch { /* no object URLs available */ }
  }
  /** Zeroes media buffers once every save queued so far has settled, so an in-flight save never packs zeroed bytes. */
  function zeroLater(o: Open, items: VaultMediaItem[]) {
    if (items.length === 0) return;
    void o.chain.then(() => { for (const m of items) m.bytes.fill(0); });
  }
  function closeOpen(o: Open) {
    o.closed = true;
    gen++;
    if (o.timer) { clearTimeout(o.timer); o.timer = null; }
    revokeUrls(o);
    zeroLater(o, [...o.media.values()]);
    o.media = new Map();
    if (open === o) open = null;
  }
  function openFrom(id: string, key: CryptoKey, envelope: VaultEnvelopeV2, story: Story, media: VaultMediaItem[], index: MediaIndex, broken: string[] = []): Open {
    const o: Open = {
      id, epoch: ++epochCounter, key, envelope, updatedAt: envelope.story.updatedAt, createdAt: envelope.story.createdAt, story,
      media: new Map(media.map((m) => [m.id, m])), index: new Map(index), broken: new Set(broken), dead: new Set(), urls: new Map(),
      save: { state: 'saved' }, newer: false, dirty: false, mediaDirty: false,
      rev: 0, closed: false, timer: null, chain: Promise.resolve(),
    };
    for (const m of media) urlFor(o, m);
    open = o;
    remember(o);
    return o;
  }
  function dropUnreferenced(o: Open, only?: Iterable<string>): number {
    const refs = collectMediaRefs(o.story);
    const candidates = only ? [...only] : [...o.index.keys()];
    let n = 0;
    const dropped: VaultMediaItem[] = [];
    for (const id of candidates) {
      if (!o.index.has(id) || refs.has(id)) continue;
      const m = o.media.get(id);
      if (m) dropped.push(m);
      o.media.delete(id);
      o.index.delete(id);
      o.broken.delete(id);
      o.dead.add(id);
      const u = o.urls.get(id);
      if (u) { try { URL.revokeObjectURL(u.url); } catch { /* not supported here */ } o.urls.delete(id); }
      n++;
    }
    zeroLater(o, dropped);
    if (n > 0) { o.mediaDirty = true; o.rev++; }
    return n;
  }
  async function lockInner(): Promise<VaultResult> {
    gen++;
    const o = open;
    if (!o) return OK;
    dropUnreferenced(o);
    const r = await flushOpen(o);
    if (!r.ok) return r;
    closeOpen(o);
    return OK;
  }
  function discardInner() {
    gen++;
    if (open) closeOpen(open);
  }
  const zero = (items: VaultMediaItem[]) => { for (const m of items) m.bytes.fill(0); };

  function hydrateText(id: string, text: string): Story | null {
    try {
      const s = hydrateStory(JSON.parse(text));
      return s && s.id === id ? s : null;
    } catch { return null; }
  }

  // ---------- blob helpers ----------
  type BlobWrite = { ok: true } | { ok: false; reason: 'stale' | 'quota' | 'io'; message: string };
  const indexOf = (items: VaultMediaItem[]): MediaIndex => new Map(items.map((m) => [m.id, { type: m.type, size: m.bytes.length }]));
  /** Deletes local blobs that no longer belong to `env` (a record already committed). Leftovers are harmless, so errors are ignored. */
  async function sweepBlobs(id: string, ids: Iterable<string>, env: VaultEnvelopeV2 | null) {
    const keep = new Set(env?.media ?? []);
    const del = [...ids].filter((m) => !keep.has(m));
    if (del.length === 0) return;
    try { await store.deleteBlobs(id, del); } catch { /* an unreferenced local blob is never read */ }
  }
  /** Image ids a stored envelope text references (v1 images live inside it, so none). */
  function mediaIdsOf(text: string): string[] {
    const p = parseEnvelope(text);
    return p.ok && p.envelope.version === 2 ? p.envelope.media : [];
  }
  /** Writes sealed blobs for a record that does not exist yet; on failure removes what it wrote. Only for ids this story owns alone. */
  async function putBlobs(id: string, blobs: Map<string, Uint8Array>, onWritten?: (done: number, total: number) => void): Promise<BlobWrite> {
    const written: string[] = [];
    for (const [mid, bytes] of blobs) {
      try {
        const r = await store.putBlob(id, mid, bytes);
        if (!r.ok) { await sweepBlobs(id, written, null); return r; }
      } catch (e) {
        await sweepBlobs(id, written, null);
        return { ok: false, reason: 'io', message: failFrom(e).message };
      }
      written.push(mid);
      onWritten?.(written.length, blobs.size);
    }
    return { ok: true };
  }
  /** A sealed blob from this device, else (when signed in) from the server, which is then stored locally. */
  async function readBlob(id: string, mid: string, cache = true): Promise<Uint8Array | null> {
    let blob: Uint8Array | null = null;
    try { blob = await store.getBlob(id, mid); } catch { blob = null; }
    if (blob || !remoteOn) return blob;
    const g = await remoteMedia.getMedia(id, mid);
    if (!g.ok || !isMediaBlob(g.bytes)) return null;
    if (cache) { try { await store.putBlob(id, mid, g.bytes); } catch { /* still usable for this session */ } }
    return g.bytes;
  }
  /** Decrypts every indexed image; one that is missing or damaged is reported in `broken` and never blocks the rest. */
  async function loadMedia(id: string, key: CryptoKey, index: MediaIndex, stale: () => boolean = () => false): Promise<{ items: VaultMediaItem[]; broken: string[] }> {
    const items: VaultMediaItem[] = [];
    const broken: string[] = [];
    for (const [mid, meta] of index) {
      if (stale()) break;
      const blob = await readBlob(id, mid);
      if (!blob) { broken.push(mid); continue; }
      try { items.push({ id: mid, type: meta.type, bytes: await openMediaBlob(key, id, mid, meta, blob) }); } catch { broken.push(mid); }
    }
    return { items, broken };
  }
  /** Reads every saved image back, decrypts it with the new key and checks it against the index and the story's references. Returns a reason, or null when sound. */
  async function verifySaved(id: string, created: Awaited<ReturnType<typeof createVault>>, unresolved: Set<string>, step?: (done: number, total: number) => void): Promise<string | null> {
    try {
      const back = await openVaultWithKey(created.envelope, created.key, false);
      const total = back.index.size;
      let n = 0;
      for (const [mid, meta] of back.index) {
        const blob = await store.getBlob(id, mid);
        if (!blob) return 'A saved image could not be read back.';
        try { await openMediaBlob(created.key, id, mid, meta, blob); } catch { return 'A saved image did not match its index entry.'; }
        step?.(++n, total);
      }
      if (total === 0) step?.(0, 0);
      const refs = collectMediaRefs(JSON.parse(back.storyText));
      for (const r of refs) if (!back.index.has(r) && !unresolved.has(r)) return 'The story refers to an image that was not saved.';
      return null;
    } catch { return 'The saved copy could not be verified.'; }
  }
  interface SealHooks {
    onSealed?: (done: number, total: number) => void;
    onSaving?: (running: boolean) => void;
    onSaved?: (done: number, total: number) => void;
    onVerify?: (done: number, total: number) => void;
    onVerifyStart?: () => void;
    onVerifyFailed?: (message: string) => void;
    onCommitting?: () => void;
  }
  async function sealNew(story: Story, media: VaultMediaItem[], password: string, recovery: boolean | Uint8Array, journal: VaultJournal, remnants: string[], hooks: SealHooks = {}) {
    const meta = metaOf(story, story.createdAt, story.updatedAt);
    const sourceIds = new Set(media.map((m) => m.id));
    const unresolved = new Set([...collectMediaRefs(story)].filter((r) => !sourceIds.has(r)));
    // every image gets a fresh random id here (never a content hash, never shared with another story)
    const created = await createVault(meta, JSON.stringify(story), media, password, recovery, { onSealed: hooks.onSealed });
    const rec = recordOf(created.envelope, journal, remnants);
    const vf: { msg: string | null } = { msg: null };
    const res = await store.withLock(story.id, async (): Promise<PutResult> => {
      // blobs are sealed under this vault's key: never write them next to another vault's record of the same id
      if (await store.get(story.id)) return { ok: false, reason: 'stale', message: 'exists' };
      hooks.onSaving?.(true);
      const w = await putBlobs(story.id, created.blobs, hooks.onSaved);
      if (!w.ok) return w;
      hooks.onSaving?.(false);
      hooks.onVerifyStart?.();
      vf.msg = await verifySaved(story.id, created, unresolved, hooks.onVerify);
      if (vf.msg) {
        await sweepUncommitted(story.id, created.blobs.keys());
        return { ok: false, reason: 'stale', message: 'verify' };
      }
      hooks.onCommitting?.();
      const put = await store.put(rec, null);
      if (!put.ok) await sweepUncommitted(story.id, created.blobs.keys());
      return put;
    });
    if (vf.msg) { hooks.onVerifyFailed?.(vf.msg); return fail('corrupt', `Nothing was saved: ${vf.msg}`); }
    if (!res.ok) return res.reason === 'stale' ? fail('exists', 'A protected story with this id already exists.') : fromStore(res);
    recs.set(story.id, { id: story.id, title: rec.title, createdAt: story.createdAt, updatedAt: rec.updatedAt });
    scheduleAutoSync();
    const sealedStory = hydrateText(story.id, created.storyText) ?? (JSON.parse(created.storyText) as Story);
    const sealedMedia = media.map((m) => ({ id: created.ids.get(m.id)!, type: m.type, bytes: m.bytes }));
    syncCover(story.id, rec.updatedAt, sealedStory, sealedMedia);
    rememberStats(storage, sealedStory, rec.updatedAt);
    created.blobs.clear();
    return { ok: true as const, created, record: rec, story: sealedStory, media: sealedMedia };
  }
  /** Removes blobs written for a record that did not commit, except any the record now stored still references. */
  async function sweepUncommitted(id: string, ids: Iterable<string>) {
    let keep: string[] = [];
    try { const cur = await store.get(id); keep = cur ? mediaIdsOf(cur.envelope) : []; } catch { return; /* keep everything when unsure */ }
    const k = new Set(keep);
    await sweepBlobs(id, [...ids].filter((m) => !k.has(m)), null);
  }
  /** Writes the v2 form of a v1 record: blobs first, then the record by compare-and-swap. The v1 record stays until that succeeds. */
  async function upgradeRecord(rec: VaultRecord, v1: VaultEnvelope, key: CryptoKey): Promise<VaultResult<{ envelope: VaultEnvelopeV2; storyText: string; media: VaultMediaItem[] }>> {
    const c = await convertWithKey(v1, key);
    try {
      // prove the converted copy before it may replace the old one
      const back = await openVaultWithKey(c.envelope, key, false);
      let same = back.storyText === c.storyText && c.envelope.media.length === c.media.length;
      for (const m of c.media) {
        const meta = back.index.get(m.id);
        const blob = c.blobs.get(m.id);
        if (!meta || !blob || !same) { same = false; break; }
        same = sameBytes(await openMediaBlob(key, rec.id, m.id, meta, blob), m.bytes);
      }
      if (!same) throw new VaultError('corrupt', 'The upgraded copy did not match the original; nothing was changed.');
      const res = await store.withLock(rec.id, async (): Promise<PutResult> => {
        // another tab may have converted (or replaced) this record already: write nothing next to a record we did not read
        const cur = await store.get(rec.id);
        if (!cur || cur.envelope !== rec.envelope) return { ok: false, reason: 'stale', message: 'This story changed on this device. Try again.' };
        const w = await putBlobs(rec.id, c.blobs);
        if (!w.ok) return w;
        const put = await store.put(recordOf(c.envelope, cur.journal, cur.remnants), rec.updatedAt);
        if (!put.ok) await sweepUncommitted(rec.id, c.blobs.keys());
        return put;
      });
      if (!res.ok) { zero(c.media); return fromStore(res); }
      const info = recs.get(rec.id);
      recs.set(rec.id, { ...info, id: rec.id, title: c.envelope.story.title, createdAt: info?.createdAt ?? c.envelope.story.createdAt, updatedAt: c.envelope.story.updatedAt });
      c.blobs.clear();
      return ok({ envelope: c.envelope, storyText: c.storyText, media: c.media });
    } catch (e) { zero(c.media); throw e; }
  }
  /**
   * Does the sealed copy hold exactly `story` and `items`, allowing only that images were given new ids?
   * The two story trees must be identical except where a source image id was replaced, consistently and one-to-one,
   * by a sealed image id; every image's bytes must then match through that mapping. v2 images are read from local blobs.
   */
  async function sealedMatches(id: string, u: UnlockResult, story: Story, items: VaultMediaItem[]): Promise<boolean> {
    const sealedIds = u.version === 1 ? new Set(u.media.map((m) => m.id)) : new Set(u.index.keys());
    if (sealedIds.size !== items.length) return false;
    const srcIds = new Set(items.map((m) => m.id));
    const fwd = new Map<string, string>();
    const back = new Map<string, string>();
    let a: unknown, b: unknown;
    try { a = JSON.parse(JSON.stringify(story)); b = JSON.parse(u.storyText); } catch { return false; }
    const stack: [unknown, unknown][] = [[a, b]];
    while (stack.length) {
      const [x, y] = stack.pop()!;
      if (typeof x === 'string' && typeof y === 'string') {
        const mapped = fwd.get(x);
        if (mapped !== undefined) { if (mapped !== y) return false; continue; }
        if (srcIds.has(x) && sealedIds.has(y) && !back.has(y)) { fwd.set(x, y); back.set(y, x); continue; }
        if (x !== y || back.has(y)) return false;
        continue;
      }
      if (Array.isArray(x) || Array.isArray(y)) {
        if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
        for (let i = 0; i < x.length; i++) stack.push([x[i], y[i]]);
        continue;
      }
      if (x && y && typeof x === 'object' && typeof y === 'object') {
        const kx = Object.keys(x), ky = Object.keys(y);
        if (kx.length !== ky.length || kx.some((k, i) => k !== ky[i])) return false;
        for (const k of kx) stack.push([(x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k]]);
        continue;
      }
      if (x !== y) return false;
    }
    if (fwd.size !== items.length) return false;
    for (const m of items) {
      const sid = fwd.get(m.id)!;
      if (u.version === 1) {
        const x = u.media.find((z) => z.id === sid);
        if (!x || x.type !== m.type || !sameBytes(x.bytes, m.bytes)) return false;
        continue;
      }
      const meta = u.index.get(sid);
      const blob = await store.getBlob(id, sid);
      if (!meta || !blob || meta.type !== m.type) return false;
      try { if (!sameBytes(await openMediaBlob(u.key, id, sid, meta, blob), m.bytes)) return false; } catch { return false; }
    }
    return true;
  }
  function toItems(media: MediaExport[], refs: Set<string>): VaultMediaItem[] {
    const items: VaultMediaItem[] = [];
    for (const m of media) {
      if (!refs.has(m.id)) continue;
      const bytes = fromBase64(m.data);
      if (!bytes) continue;
      const t = sniffImage(bytes);
      if (t.ok) items.push({ id: m.id, type: t.type, bytes });
    }
    return items;
  }
  function checkPassword(p: unknown): Fail | null {
    if (typeof p !== 'string' || p.length < PASSWORD_MIN) return fail('weak-password', `Use a password of at least ${PASSWORD_MIN} characters.`);
    if (p.length > PASSWORD_MAX) return fail('weak-password', `Use a password of at most ${PASSWORD_MAX} characters.`);
    return null;
  }

  // ---------- server helpers ----------
  const UPLOAD_POOL = 3;
  /** Images already moved stay where they are, so the next sync goes on from there. */
  const PAUSED = { status: 503, message: 'The sync stopped for another action and goes on in a moment.' };
  async function pool<T>(items: T[], work: (item: T) => Promise<boolean>): Promise<boolean> {
    let next = 0;
    let all = true;
    const run = async () => { while (all && next < items.length) { const item = items[next++]!; if (!(await work(item))) all = false; } };
    await Promise.all(Array.from({ length: Math.min(UPLOAD_POOL, items.length) }, run));
    return all;
  }
  /** Uploads local blobs the server lacks. A story whose image exists nowhere on this device cannot be uploaded until it is repaired. */
  async function uploadBlobs(id: string, ids: string[], onBlob?: (done: number, total: number) => void): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
    let err: { status: number; message: string } | null = null;
    let sent = 0;
    await pool(ids, async (mid) => {
      if (pause) { err = PAUSED; return false; }
      let blob: Uint8Array | null = null;
      try { blob = await store.getBlob(id, mid); } catch { blob = null; }
      if (!blob) { err = { status: 424, message: 'An image of this story is missing on this device, so it cannot be synced yet.' }; return false; }
      const r = await remoteMedia.putMedia(id, mid, blob);
      if (!r.ok) { err = { status: r.status, message: r.message }; return false; }
      onBlob?.(++sent, ids.length);
      return true;
    });
    return err ? { ok: false, ...(err as { status: number; message: string }) } : { ok: true };
  }
  /** Uploads an envelope with only the images the server does not have yet (v1 envelopes carry theirs inside). */
  async function putWithMedia(id: string, text: string, base: number | undefined, opts?: { migrate?: boolean }, onBlob?: (done: number, total: number) => void): Promise<PutResponse> {
    const p = parseEnvelope(text);
    if (!p.ok || p.envelope.version !== 2) return remote.putStory(id, text, base, opts);
    const ids = p.envelope.media;
    if (ids.length > 0) {
      const m = await remoteMedia.missingMedia(id, ids);
      if (!m.ok) return { ok: false, status: m.status, message: m.message };
      const up = await uploadBlobs(id, m.missing, onBlob);
      if (!up.ok) return up;
    }
    const put = await remote.putStory(id, text, base, opts);
    if (put.ok || put.code !== 'media_missing' || !put.missing || put.missing.length === 0) return put;
    const up = await uploadBlobs(id, put.missing, onBlob);
    if (!up.ok) return up;
    return remote.putStory(id, text, base, opts);
  }
  /** Fetches the images of a v2 envelope the device lacks. A 404 is tolerated (that image is reported broken on open). */
  async function fetchBlobs(id: string, env: VaultEnvelopeV2): Promise<
    | { ok: true; fetched: string[] }
    | { ok: false; storeReason: 'stale' | 'quota' | 'io'; message: string }
    | { ok: false; status: number; message: string }
  > {
    const have = new Set((await store.listBlobIds(id)).map((b) => b.mediaId));
    const need = env.media.filter((m) => !have.has(m));
    const fetched: string[] = [];
    let err: ({ storeReason: 'stale' | 'quota' | 'io'; message: string } | { status: number; message: string }) | null = null;
    await pool(need, async (mid) => {
      if (pause) { err = PAUSED; return false; }
      const g = await remoteMedia.getMedia(id, mid);
      if (!g.ok) { if (g.status === 404) return true; err = { status: g.status, message: g.message }; return false; }
      if (!isMediaBlob(g.bytes)) { err = { status: 502, message: 'The server returned an image that is not valid.' }; return false; }
      const w = await store.putBlob(id, mid, g.bytes);
      if (!w.ok) { err = { storeReason: w.reason, message: w.message }; return false; }
      fetched.push(mid);
      return true;
    });
    return err ? { ok: false, ...(err as { storeReason: 'stale' | 'quota' | 'io'; message: string } | { status: number; message: string }) } : { ok: true, fetched };
  }
  async function downloadInto(id: string, expected: number | null): Promise<VaultResult<VaultRecord>> {
    const g = await remote.getStory(id);
    if (!g.ok) { setRemoteFailure(g.status); return fromRemote(g); }
    const p = parseEnvelope(g.text);
    if (!p.ok || p.envelope.story.id !== id) return fail('invalid-envelope', 'The server copy is not a valid protected story.');
    let fetched: string[] = [];
    if (p.envelope.version === 2) {
      const f = await fetchBlobs(id, p.envelope);
      if (!f.ok) {
        if ('storeReason' in f) return fail(f.storeReason, f.message);
        setRemoteFailure(f.status);
        return fromRemote(f);
      }
      fetched = f.fetched;
    }
    const res = await store.withLock(id, async () => {
      const cur = await store.get(id);
      const put = await store.put(recordOf(p.envelope, cur?.journal ?? 'sealed', cur?.remnants ?? []), expected);
      return { put, cur };
    });
    if (!res.put.ok) {
      // blobs fetched for a record that did not commit may belong to the current record: keep those
      const cur = await store.get(id);
      const keep = new Set(cur ? mediaIdsOf(cur.envelope) : []);
      await sweepBlobs(id, fetched.filter((m) => !keep.has(m)), null);
      return fromStore(res.put);
    }
    const info = recs.get(id);
    recs.set(id, { id, title: p.envelope.story.title, createdAt: info?.createdAt ?? p.envelope.story.createdAt, updatedAt: p.envelope.story.updatedAt });
    // images the previous record referenced and the new one does not
    if (res.cur) await sweepBlobs(id, mediaIdsOf(res.cur.envelope), p.envelope.version === 2 ? p.envelope : null);
    return ok(res.put.record);
  }

  // ---------- sync ----------
  async function syncInner(): Promise<VaultResult> {
    if (!remoteOn) return fail('unauthorized', 'Sign in to sync with the server.');
    syncState = { state: 'running' };
    publish({ sync: syncState });
    const o0 = open;
    let flushFailedId: string | null = null;
    let flushFailMessage: string | undefined;
    if (o0) {
      const flushed = await flushOpen(o0);
      if (!flushed.ok) {
        flushFailedId = o0.id;
        flushFailMessage = flushed.message;
      }
    }
    // everything saved so far is uploaded below; only writes from here on need another automatic sync
    cancelAutoSync();
    const listed = await refreshRemote();
    if (!listed.ok) {
      syncState = { state: 'failed', at: now(), message: listed.message };
      return listed;
    }
    await refreshLocal();
    // The library names what the server has from now on. The stories themselves follow, the latest first.
    rebuild();
    const meta: SyncMeta = readSyncMeta(storage);
    const remoteById = new Map(remoteList.filter((m) => m.encrypted).map((m) => [m.id, m]));
    const legacyOnServer = new Set(remoteList.filter((m) => !m.encrypted).map((m) => m.id));
    const failed = new Set<string>();
    let unauthorized = false;
    let reason: string | undefined;
    if (flushFailedId) {
      failed.add(flushFailedId);
      reason = flushFailMessage;
    }
    const changedAt = (id: string) => Math.max(recs.get(id)?.updatedAt ?? 0, remoteById.get(id)?.updatedAt ?? 0);
    const ids = [...new Set<string>([...recs.keys(), ...remoteById.keys(), ...Object.keys(meta.tombstones)])].sort((a, b) => changedAt(b) - changedAt(a));
    const apply = (id: string, updatedAt: number) => { meta.base[id] = updatedAt; };
    const markConflict = (o: Open) => { o.newer = true; setSave(o, { state: 'failed', message: CONFLICT_MSG }); };

    let last: string | undefined;
    for (const id of ids) {
      if (unauthorized || !remoteOn || pause) break;
      if (id === flushFailedId) continue;
      last = id;
      const rem = remoteById.get(id);
      const local = recs.get(id);
      const curOpen = () => (open?.id === id && !open.closed ? open : null);
      try {
        if (!local) {
          const t = meta.tombstones[id];
          if (rem && t !== undefined && t === rem.updatedAt) {
            const d = await remote.deleteStory(id, t);
            if (d.ok) { delete meta.tombstones[id]; delete meta.base[id]; await deleteConflictsOf(id); } else { failed.add(id); if (d.status === 401) unauthorized = true; }
            continue;
          }
          if (t !== undefined) {
            delete meta.tombstones[id];
            if (!rem && !legacyOnServer.has(id)) await deleteConflictsOf(id);
          }
          if (!rem) continue;
          const d = await downloadInto(id, null);
          if (d.ok) apply(id, rem.updatedAt); else { failed.add(id); reason ??= d.message; if (d.code === 'unauthorized') unauthorized = true; }
          continue;
        }
        if (local.unverified) continue;
        if (legacyOnServer.has(id) && !rem) continue;
        const base = meta.base[id];
        const localChanged = base === undefined || local.updatedAt !== base;
        if (!rem && !localChanged && remoteDeleted.has(id)) {
          // unchanged here since the last sync and deleted on another device (positive tombstone evidence)
          if (curOpen()) continue;
          const d = await store.withLock(id, () => store.delete(id, local.updatedAt));
          if (d.ok) {
            // Reclaim encrypted IDB blobs so remote deletions never leak up to 1 GiB/story.
            try { await store.deleteBlobs(id, (await store.listBlobIds(id)).map((b) => b.mediaId)); } catch { /* ignore */ }
            recs.delete(id); forget(id); delete meta.base[id]; delete meta.conflicted[id];
          } else failed.add(id);
          continue;
        }
        // a story merely missing from the server (lost or restored file) is uploaded again below
        const conflictedAt = meta.conflicted[id];
        if (conflictedAt !== undefined) {
          const op = curOpen();
          if (op) { markConflict(op); continue; }
          if (rem && local.updatedAt === conflictedAt) {
            // this version is already kept on the server as a conflict copy: take the server's version
            const d = await downloadInto(id, local.updatedAt);
            if (d.ok) { apply(id, d.value.updatedAt); delete meta.conflicted[id]; } else failed.add(id);
            continue;
          }
          delete meta.conflicted[id];
        }
        const remoteChanged = rem ? (base === undefined ? rem.updatedAt !== local.updatedAt : rem.updatedAt !== base) : false;
        let download = false;
        if (!rem || localChanged) {
          const rec = await store.get(id);
          if (!rec) continue;
          const put = await putWithMedia(id, rec.envelope, base);
          if (!put.ok) { failed.add(id); reason ??= put.message; if (put.status === 401) unauthorized = true; continue; }
          if (put.conflict && !conflictNames.includes(put.conflict.copy)) conflictNames = [...conflictNames, put.conflict.copy];
          if (put.conflict?.kept === 'server') {
            meta.conflicted[id] = rec.updatedAt;
            const op = curOpen();
            if (op) { markConflict(op); continue; }
            download = true;
          } else apply(id, put.updatedAt);
        } else if (remoteChanged) {
          download = true;
        } else {
          apply(id, local.updatedAt);
        }
        if (download) {
          const op = curOpen();
          if (op) { op.newer = true; publishOpen(); continue; }
          const d = await downloadInto(id, local.updatedAt);
          if (d.ok) { apply(id, d.value.updatedAt); delete meta.conflicted[id]; } else failed.add(id);
        }
      } catch { failed.add(id); } finally {
        if (recs.get(id) !== local) { writeSyncMeta(storage, meta); rebuildSoon(); }
      }
    }
    if (!remoteOn) {
      writeSyncMeta(storage, meta);
      return fail('unauthorized', 'Signed out during sync.');
    }
    writeSyncMeta(storage, meta);
    // The last one was only interrupted.
    if (pause && last !== undefined) failed.delete(last);
    failedIds = failed;
    if (pause) {
      syncState = { state: 'idle' };
      scheduleAutoSync();
      return fail('busy', PAUSED.message);
    }
    await refreshRemote();
    if (unauthorized) remoteStatus = 'unauthorized';
    if (failed.size > 0 || unauthorized) {
      const message = unauthorized ? 'Your session on the server has ended.' : `Some stories could not be synced.${reason ? ` ${reason}` : ''}`;
      syncState = { state: 'failed', at: now(), message };
      return fail(unauthorized ? 'unauthorized' : 'server', message);
    }
    syncState = { state: 'idle', at: now() };
    return OK;
  }

  // ---------- controller ----------
  const controller: VaultController = {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snap,

    start() {
      started ??= (async () => {
        await refreshLocal();
        await reloadLegacy();
        snap = { ...snap, ready: true };
        rebuild();
      })();
      return started;
    },
    setRemote(enabled) {
      if (enabled === remoteOn) return;
      remoteOn = enabled;
      if (!enabled) {
        cancelAutoSync();
        remoteStatus = 'off';
        listed = false;
        remoteList = []; remoteDeleted = new Set(); conflictNames = []; readableNames = new Set(); serverLegacy = new Map(); failedIds = new Set();
        syncState = { state: 'idle' };
        rebuild();
        return;
      }
      remoteStatus = 'on';
      rebuild();
      void controller.sync();
    },
    async refresh() { await refreshAll(); },

    async create(input: NewVaultInput) {
      const sec = needSecure(); if (sec) return sec;
      return guard<CreatedVault>('create', undefined, async () => {
        const weak = checkPassword(input.password); if (weak) return weak;
        const hydrated = hydrateStory(JSON.parse(JSON.stringify(input.story)));
        if (!hydrated) return fail('invalid-input', 'That story cannot be protected.');
        const story = hydrated;
        if (input.open) { const l = await lockInner(); if (!l.ok) return l; }
        const g = gen;
        const media = (input.media ?? []).map((m) => ({ ...m, bytes: m.bytes.slice() }));
        const sealed = await sealNew(story, media, input.password, input.recovery, 'native', []);
        if (!sealed.ok) { zero(media); return sealed; }
        // the vault exists either way; a discard or lock while it was being sealed only cancels opening it
        if (input.open && g === gen) openFrom(story.id, sealed.created.key, sealed.created.envelope, sealed.story, sealed.media, indexOf(sealed.media)); else zero(media);
        return ok<CreatedVault>({ id: story.id, ...(sealed.created.recoveryKey ? { recoveryKey: sealed.created.recoveryKey } : {}) });
      });
    },
    async unlock(id, secret, kind = 'password') {
      const sec = needSecure(); if (sec) return sec;
      return guard('unlock', id, async () => {
        if (open?.id === id && !open.closed) return OK;
        const l = await lockInner(); if (!l.ok) return l;
        const g = gen;
        const stale = () => g !== gen;
        for (let attempt = 0; ; attempt++) {
          let rec = await store.get(id);
          if (stale()) return fail('locked', STALE_MSG);
          if (!rec && remoteOn) {
            const d = await downloadInto(id, null);
            if (!d.ok) return d;
            rec = d.value;
          }
          if (!rec) return fail('not-found', 'That story is not stored on this device.');
          const p = parseEnvelope(rec.envelope);
          if (!p.ok) return fail(p.code, p.message);
          const u = await unlockVault(p.envelope, secret, kind);
          if (stale()) { zero(u.media); return fail('locked', STALE_MSG); }
          if (u.version === 1) {
            // a v1 story is converted once, here, and never written in its old form again
            zero(u.media);
            const up = await upgradeRecord(rec, p.envelope, u.key);
            // another tab converted or changed it meanwhile: open what is stored now
            if (!up.ok && up.code === 'stale' && attempt === 0) continue;
            if (!up.ok) return up;
            const story = hydrateText(id, up.value.storyText);
            if (!story || stale()) { zero(up.value.media); return story ? fail('locked', STALE_MSG) : fail('corrupt', 'The vault is damaged or has been modified.'); }
            openFrom(id, u.key, up.value.envelope, story, up.value.media, indexOf(up.value.media));
            return OK;
          }
          const story = hydrateText(id, u.storyText);
          if (!story) return fail('corrupt', 'The vault is damaged or has been modified.');
          const loaded = await loadMedia(id, u.key, u.index, stale);
          if (stale()) { zero(loaded.items); return fail('locked', STALE_MSG); }
          openFrom(id, u.key, p.envelope as VaultEnvelopeV2, story, loaded.items, u.index, loaded.broken);
          return OK;
        }
      });
    },
    async peekStory(id, secret, kind = 'password') {
      const startGen = gen;
      if (open && !open.closed && open.id === id) return ok(structuredClone(open.story));
      if (!ID_RE.test(id)) return fail('not-found', 'Invalid story id.');
      if (!snap.secure) return fail('insecure-context', 'Protected storage requires HTTPS or localhost.');
      let rec: VaultRecord | null = null;
      try { rec = await store.get(id); } catch { rec = null; }
      if (gen !== startGen) return fail('locked', STALE_MSG);
      if (!rec) return fail('not-found', 'That protected story is not stored on this device.');
      const p = parseEnvelope(rec.envelope);
      if (!p.ok) return fail('corrupt', 'The vault file is damaged.');
      let u: UnlockResult;
      try { u = await unlockVault(p.envelope, secret, kind); } catch (e) { return failFrom(e, 'wrong-password'); }
      if (u.version === 1) zero(u.media);
      if (gen !== startGen) return fail('locked', STALE_MSG);
      const story = hydrateText(id, u.storyText);
      return story ? ok(story) : fail('corrupt', 'The story inside this vault is damaged.');
    },
    async exportForMigration(id, secret, kind = 'password') {
      const startGen = gen;
      const o = open && !open.closed && open.id === id ? open : null;
      if (o) {
        const flushed = await flushOpen(o);
        if (!flushed.ok) return flushed;
        if (gen !== startGen || o.closed || open !== o) return fail('locked', STALE_MSG);
        if (o.broken.size > 0 || o.media.size < o.index.size) {
          return fail('corrupt', 'One or more images in this story could not be loaded. Migration was cancelled so nothing is lost.');
        }
        const media: VaultMediaItem[] = [...o.media.values()].map((m) => ({ id: m.id, type: m.type, bytes: m.bytes.slice() }));
        return ok({ story: structuredClone(o.story), media });
      }
      if (!secret) return fail('locked', 'Enter the story password to decrypt it for migration.');
      if (!ID_RE.test(id)) return fail('not-found', 'Invalid story id.');
      if (!snap.secure) return fail('insecure-context', 'Protected storage requires HTTPS or localhost.');
      let envelopeText: string | null = null;
      try { envelopeText = (await store.get(id))?.envelope ?? null; } catch { envelopeText = null; }
      if (!envelopeText && remoteOn) {
        const got = await remote.getStory(id);
        if (got.ok) envelopeText = got.text;
      }
      if (gen !== startGen) return fail('locked', STALE_MSG);
      if (!envelopeText) return fail('not-found', 'That protected story could not be found.');
      const p = parseEnvelope(envelopeText);
      if (!p.ok) return fail('corrupt', 'The vault file is damaged.');
      let u: UnlockResult;
      try { u = await unlockVault(p.envelope, secret, kind); } catch (e) { return failFrom(e, 'wrong-password'); }
      if (gen !== startGen) { if (u.version === 1) zero(u.media); return fail('locked', STALE_MSG); }
      const story = hydrateText(id, u.storyText);
      if (!story) { if (u.version === 1) zero(u.media); return fail('corrupt', 'The story inside this vault is damaged.'); }
      if (u.version === 1) {
        const media = u.media.map((m) => ({ id: m.id, type: m.type, bytes: m.bytes.slice() }));
        zero(u.media);
        return ok({ story, media });
      }
      const loaded = await loadMedia(id, u.key, u.index, () => gen !== startGen);
      if (gen !== startGen) { zero(loaded.items); return fail('locked', STALE_MSG); }
      if (loaded.broken.length > 0 || loaded.items.length < u.index.size) {
        zero(loaded.items);
        return fail('corrupt', `${loaded.broken.length || (u.index.size - loaded.items.length)} image(s) could not be decrypted or downloaded. Migration was cancelled so your encrypted copy stays intact.`);
      }
      const media = loaded.items.map((m) => ({ id: m.id, type: m.type, bytes: m.bytes.slice() }));
      zero(loaded.items);
      return ok({ story, media });
    },
    async lock() {
      // What was just played is uploaded first, if that is quick.
      if (!await free(2000)) return fail('busy', 'Another protected-story operation is still running. Try again, or close the story without saving.');
      return guard('lock', open?.id, () => lockInner());
    },
    discard() {
      discardInner();
      rebuild();
    },
    async flush() {
      const o = open;
      if (!o) return OK;
      return flushOpen(o);
    },

    update(epoch, story) {
      const o = open;
      if (!o || o.closed || o.epoch !== epoch || story.id !== o.id) return fail('locked', 'This story is locked or was reopened.');
      o.story = story;
      o.rev++;
      o.dirty = true;
      o.save = { state: 'unsaved' };
      scheduleSave(o);
      publishOpen();
      return OK;
    },
    putMedia(epoch, file) {
      const o = open;
      if (!o || o.closed || o.epoch !== epoch) return Promise.resolve(fail('locked', 'This story is locked or was reopened.'));
      // Serialize per-open-story media additions so concurrent uploads cannot both pass the image/byte ceiling.
      const run = o.chain.then(async (): Promise<VaultResult<string>> => {
        if (open !== o || o.closed || o.epoch !== epoch) return fail('locked', 'This story is locked or was reopened.');
        if (file.size > MAX_MEDIA_ITEM_BYTES) return fail('too-large', 'That image is too large (8 MB limit).');
        let total = 0;
        for (const m of o.index.values()) total += m.size;
        if (o.index.size >= MAX_MEDIA_COUNT_V2 || total + file.size > MAX_MEDIA_TOTAL_BYTES_V2) return fail('too-large', 'This story has reached its image storage limit.');
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (open !== o || o.closed || o.epoch !== epoch) return fail('locked', 'This story is locked or was reopened.');
        const t = sniffImage(bytes);
        if (!t.ok) return fail('invalid-media', t.reason);
        let id = randomHex(16);
        while (o.index.has(id) || o.dead.has(id)) id = randomHex(16);
        const item: VaultMediaItem = { id, type: t.type, bytes };
        const blob = await sealMediaBlob(o.key, o.id, item);
        if (open !== o || o.closed || o.epoch !== epoch) { zero([item]); return fail('locked', 'This story is locked or was reopened.'); }
        const w = await store.putBlob(o.id, id, blob);
        if (!w.ok) { zero([item]); return fromStore(w); }
        if (open !== o || o.closed || o.epoch !== epoch) { zero([item]); await sweepBlobs(o.id, [id], null); return fail('locked', 'This story is locked or was reopened.'); }
        o.media.set(id, item);
        o.index.set(id, { type: item.type, size: bytes.length });
        urlFor(o, item);
        o.mediaDirty = true;
        o.rev++;
        o.save = { state: 'unsaved' };
        scheduleSave(o);
        publishOpen();
        return ok(id);
      });
      o.chain = run.catch(() => undefined);
      return run;
    },
    releaseMedia(epoch, ids) {
      const o = open;
      if (!o || o.closed || o.epoch !== epoch) return fail('locked', 'This story is locked or was reopened.');
      const n = dropUnreferenced(o, ids);
      if (n > 0) { o.save = { state: 'unsaved' }; scheduleSave(o); publishOpen(); }
      return ok(n);
    },
    mediaUrl(id) { return open?.urls.get(id)?.url ?? null; },

    async changePassword(current, next, kind = 'password') {
      const sec = needSecure(); if (sec) return sec;
      const o = open;
      if (!o || o.closed) return fail('locked', 'Open the story first.');
      return guard('password', o.id, async () => {
        const weak = checkPassword(next); if (weak) return weak;
        const f = await flushOpen(o); if (!f.ok) return f;
        const run = o.chain.then(async (): Promise<VaultResult> => {
          const env = await rewrapPassword(o.envelope, current, next, kind);
          const res = await store.withLock(o.id, async () => {
            const cur = await store.get(o.id);
            return store.put(recordOf(env, cur?.journal ?? 'native', cur?.remnants ?? []), o.updatedAt);
          });
          if (!res.ok) { if (res.reason === 'stale') o.newer = true; return fromStore(res); }
          o.envelope = env;
          o.updatedAt = env.story.updatedAt;
          const info = recs.get(o.id);
          recs.set(o.id, { id: o.id, title: env.story.title, createdAt: info?.createdAt ?? o.createdAt, updatedAt: o.updatedAt });
          scheduleAutoSync();
          remember(o);
          return OK;
        });
        o.chain = run.catch(() => undefined);
        return run;
      });
    },
    async duplicate(epoch, title, password, recovery) {
      const sec = needSecure(); if (sec) return sec;
      const o = open;
      if (!o || o.closed || o.epoch !== epoch) return fail('locked', 'This story is locked or was reopened.');
      return guard<CreatedVault>('duplicate', o.id, async () => {
        const weak = checkPassword(password); if (weak) return weak;
        const copy = parseStory(JSON.parse(JSON.stringify(o.story)));
        if (!copy) return fail('invalid-input', 'That story cannot be duplicated.');
        const stamp = now();
        const story: Story = { ...carryPolicy(copy, o.story), title: title.trim().slice(0, 200) || `${o.story.title} (copy)`, createdAt: stamp, updatedAt: stamp };
        const refs = collectMediaRefs(story);
        const media = [...o.media.values()].filter((m) => refs.has(m.id)).map((m) => ({ ...m, bytes: m.bytes.slice() }));
        try {
          const sealed = await sealNew(story, media, password, recovery, 'native', []);
          if (!sealed.ok) return sealed;
          return ok<CreatedVault>({ id: story.id, ...(sealed.created.recoveryKey ? { recoveryKey: sealed.created.recoveryKey } : {}) });
        } finally { zero(media); }
      });
    },
    async remove(id) {
      return guard('delete', id, async () => {
        if (open?.id === id) return fail('busy', 'Lock the story before deleting it.');
        const rec = await store.get(id);
        const meta = readSyncMeta(storage);
        const base = meta.base[id];
        let serverBase: number | undefined;
        if (remoteOn) {
          const l = await refreshRemote();
          if (l.ok) {
            const rem = remoteList.find((m) => m.id === id && m.encrypted);
            if (rem) {
              if (rec && rem.updatedAt !== base && rem.updatedAt !== rec.updatedAt) return fail('conflict', 'The server copy changed. Sync before deleting.');
              const d = await remote.deleteStory(id, rem.updatedAt);
              if (!d.ok) return fromRemote(d);
              serverBase = undefined;
              remoteList = remoteList.filter((m) => m.id !== id);
              delete meta.base[id];
            }
            if (!remoteList.some((m) => m.id === id)) await deleteConflictsOf(id);
          } else if (l.code !== 'network') return l;
          else if (!rec) return fail('network', 'That server-only story cannot be deleted while offline.');
          else serverBase = base ?? rec.updatedAt;
        }
        if (rec) {
          const d = await store.withLock(id, () => store.delete(id, rec.updatedAt));
          if (!d.ok) return fromStore(d);
          try { await store.deleteBlobs(id, (await store.listBlobIds(id)).map((b) => b.mediaId)); } catch { /* unreferenced blobs are never read */ }
        } else if (!remoteOn) return fail('not-found', 'That story is not stored on this device.');
        recs.delete(id);
        forget(id);
        if (serverBase !== undefined) meta.tombstones[id] = serverBase;
        else if (!remoteOn && base !== undefined) { meta.tombstones[id] = base; }
        delete meta.base[id];
        delete meta.conflicted[id];
        writeSyncMeta(storage, meta);
        return OK;
      });
    },

    async exportEncrypted(id) {
      return guard('export', id, async () => {
        if (open?.id === id) { const f = await flushOpen(open); if (!f.ok) return f; }
        const rec = await store.get(id);
        if (!rec) return fail('not-found', 'That story is not stored on this device.');
        const p = parseEnvelope(rec.envelope);
        if (!p.ok) return fail(p.code, p.message);
        if (p.envelope.version === 1) {
          return ok<ExportFile>({ name: `${id}.sillynexus-vault.json`, blob: new Blob([rec.envelope], { type: 'application/json' }) });
        }
        // a v2 story is exported with its sealed images; one that cannot be found fails the export instead of being dropped silently
        const blobs = new Map<string, Uint8Array>();
        let size = rec.envelope.length;
        for (const mid of p.envelope.media) {
          const b = await readBlob(id, mid);
          if (!b) return fail('invalid-media', 'An image of this story is missing on this device, so it cannot be exported completely.');
          // As the file will hold it: base64 and its name.
          size += 4 * Math.ceil(b.length / 3) + 40;
          if (size > MAX_BUNDLE_BYTES) return fail('too-large', EXPORT_TOO_LARGE);
          blobs.set(mid, b);
        }
        let blob: Blob;
        try { blob = serializeBundleBlob(p.envelope, blobs); } catch (e) { return failFrom(e); }
        return ok<ExportFile>({ name: `${id}.sillynexus-vault.json`, blob });
      });
    },
    async importEncrypted(text) {
      return guard('import', undefined, async () => {
        let env: VaultEnvelope;
        let blobs = new Map<string, Uint8Array>();
        if (text.slice(0, 4096).includes(BUNDLE_FORMAT)) {
          const b = parseBundle(text);
          if (!b.ok) return fail(b.code, b.message);
          env = b.bundle.envelope;
          blobs = b.bundle.media;
        } else {
          const p = parseEnvelope(text);
          if (!p.ok) return fail(p.code, p.message);
          env = p.envelope;
        }
        if (!ID_RE.test(env.story.id)) return fail('invalid-envelope', 'That file is not a valid protected story.');
        const serialized = serializeEnvelope(env);
        let identical = false;
        const res = await store.withLock(env.story.id, async (): Promise<PutResult> => {
          const existing = await store.get(env.story.id);
          if (existing) {
            identical = existing.envelope === serialized;
            return { ok: false, reason: 'stale', message: 'exists' };
          }
          const w = await putBlobs(env.story.id, blobs);
          if (!w.ok) return w;
          const put = await store.put(recordOf(env, 'sealed', []), null);
          if (!put.ok) await sweepUncommitted(env.story.id, blobs.keys());
          return put;
        });
        if (!res.ok && res.reason === 'stale') {
          if (identical) return ok({ id: env.story.id, title: env.story.title });
          return fail('exists', 'A different version of this story is already stored here.');
        }
        if (!res.ok) return fromStore(res);
        recs.set(env.story.id, { id: env.story.id, title: env.story.title, createdAt: env.story.createdAt, updatedAt: env.story.updatedAt });
        scheduleAutoSync();
        return ok({ id: env.story.id, title: env.story.title });
      });
    },
    async importStories(input: ImportInput, opts?: ImportOptions) {
      const sec = needSecure(); if (sec) return sec;
      const emit = (e: ImportProgress) => { try { opts?.onProgress?.(e); } catch { /* a faulty observer must not affect the import */ } };
      return guard<ImportedVaults>('import', undefined, async (progress) => {
        const weak = checkPassword(input.password); if (weak) return weak;
        const shared = input.recovery ? generateRecoveryKey() : null;
        try {
          const ids: string[] = [];
          const outcomes: ImportOutcome[] = [];
          const n = input.stories.length;
          let done = 0;
          for (const raw of input.stories) {
            progress(done++, n);
            const story = done;
            const ev = (step: ImportStepId, status: 'running' | 'done', d?: number, t?: number) =>
              emit({ step, status, story, stories: n, ...(d !== undefined ? { done: d, total: t } : {}) });
            const story0 = hydrateStory(JSON.parse(JSON.stringify(raw)));
            if (!story0) { emit({ step: 'encrypt', status: 'failed', story, stories: n, message: 'One of the stories is not valid.' }); return fail('invalid-input', 'One of the stories is not valid.'); }
            const id = recs.has(story0.id) ? newId('story') : story0.id;
            const st: Story = { ...story0, id };
            const media = toItems(input.media, collectMediaRefs(st));
            let current: ImportStepId = 'encrypt';
            let reported = false;
            ev('encrypt', 'running', 0, media.length);
            let sealed: Awaited<ReturnType<typeof sealNew>>;
            try {
              sealed = await sealNew(st, media, input.password, shared ? shared.raw : false, 'native', [], {
                onSealed: (d, t) => ev('encrypt', 'running', d, t),
                onSaving: (run) => {
                  if (run) { ev('encrypt', 'done', media.length, media.length); current = 'save-images'; ev('save-images', 'running', 0, media.length); }
                },
                onSaved: (d, t) => ev('save-images', 'running', d, t),
                onVerifyStart: () => { ev('save-images', 'done', media.length, media.length); current = 'verify'; ev('verify', 'running', 0, media.length); },
                onVerify: (d, t) => ev('verify', 'running', d, t),
                onVerifyFailed: (message) => { reported = true; emit({ step: 'verify', status: 'failed', story, stories: n, message }); },
                onCommitting: () => { ev('verify', 'done', media.length, media.length); current = 'save-story'; ev('save-story', 'running'); },
              });
            } finally { zero(media); }
            if (!sealed.ok) {
              if (!reported) emit({ step: current, status: 'failed', story, stories: n, message: sealed.message });
              // If earlier stories in a multi-story batch already sealed under the shared recovery key, still return them + the recovery key.
              if (ids.length > 0 && shared) {
                outcomes.push({ id, images: 0, verified: false, upload: 'warning', message: sealed.message });
                return ok<ImportedVaults>({ ids, outcomes, recoveryKey: shared.text });
              }
              return sealed;
            }
            ev('save-story', 'done');
            ids.push(id);
            const count = sealed.created.ids.size;
            const outcome: ImportOutcome = { id, images: count, verified: true, upload: 'signed-out' };
            if (!remoteOn) {
              emit({ step: 'upload', status: 'skipped', story, stories: n });
            } else {
              ev('upload', 'running', 0, count);
              let up: PutResponse = { ok: false, status: 0, message: 'The upload did not run.' };
              try { up = await putWithMedia(id, sealed.record.envelope, undefined, undefined, (d, t) => ev('upload', 'running', d, t)); }
              catch (e) { up = { ok: false, status: 0, message: failFrom(e).message }; }
              if (!up.ok || up.conflict) {
                const message = up.ok ? 'The server already holds a different story with this id.' : up.message;
                emit({ step: 'upload', status: 'warning', story, stories: n, message });
                outcome.upload = 'warning'; outcome.message = message;
              } else {
                const m = readSyncMeta(storage); m.base[id] = up.updatedAt; writeSyncMeta(storage, m);
                ev('upload', 'done', count, count);
                ev('confirm', 'running');
                const cm = await remoteMedia.missingMedia(id, [...sealed.created.ids.values()]);
                if (cm.ok && cm.missing.length === 0) {
                  ev('confirm', 'done');
                  outcome.upload = 'done';
                } else {
                  const message = cm.ok ? `${cm.missing.length} image${cm.missing.length === 1 ? '' : 's'} not found on the server.` : cm.message;
                  emit({ step: 'confirm', status: 'warning', story, stories: n, message });
                  outcome.upload = 'warning'; outcome.message = message;
                }
                await refreshRemote();
              }
            }
            outcomes.push(outcome);
          }
          progress(done, n);
          return ok<ImportedVaults>({ ids, outcomes, ...(shared ? { recoveryKey: shared.text } : {}) });
        } finally { shared?.raw.fill(0); }
      });
    },

    async migrate(ids, password, recovery) {
      const sec = needSecure(); if (sec) return sec;
      return guard<MigrationResult>('migrate', undefined, async (progress) => {
        const weak = checkPassword(password); if (weak) return weak;
        await refreshLocal();
        await reloadLegacy();
        if (remoteOn) await refreshRemote();
        const shared = recovery ? generateRecoveryKey() : null;
        const outcomes: MigrationOutcome[] = [];
        try {
          let done = 0;
          for (const id of ids) {
            progress(done++, ids.length);
            outcomes.push(await migrateOne(id, password, shared ? shared.raw : false));
          }
          progress(done, ids.length);
        } finally { shared?.raw.fill(0); }
        if (remoteOn) { await syncInner(); }
        return ok<MigrationResult>({ outcomes, ...(shared ? { recoveryKey: shared.text } : {}) });
      });
    },
    async removeReadable(id, copy) {
      return guard('cleanup', id, async () => {
        await refreshLocal();
        await reloadLegacy();
        if (copy.kind === 'server-conflict') {
          if (!recs.has(id)) return fail('not-found', 'Protect this story before removing its readable copy.');
          if (!remoteOn) return fail('unauthorized', 'Sign in to remove the server copy.');
          const m = CONFLICT_RE.exec(copy.name);
          if (!m || m[1] !== id) return fail('invalid-input', 'That conflict copy belongs to another story.');
          const r = await remote.readLibraryConflict(copy.name); if (!r.ok) return fromRemote(r);
          const d = await remote.deleteLibraryConflict(copy.name, r.revision); if (!d.ok) return fromRemote(d);
          await refreshRemote();
          return OK;
        }
        const kind: Kind = copy.kind === 'server-file' ? 'server' : 'browser';
        const all = readVerified(storage);
        // `id` may be the readable copy's own id or the protected story it was verified into
        const src = all[id]?.[kind] ? id : Object.keys(all).find((s) => all[s]![kind]?.target === id);
        const target = src ? all[src]![kind]!.target : undefined;
        if (!src || !target) {
          if (!recs.has(id)) return fail('not-found', 'Protect this story before removing its readable copy.');
          return fail('conflict', 'This readable copy was never verified as the source of the protected story. Protect it as a separate story instead.');
        }
        const t = recs.get(target);
        if (!t) return fail('not-found', 'The protected story for this readable copy is not on this device.');
        if (t.unverified) return fail('conflict', 'Protection of this story did not finish. Protect it again before removing readable copies.');
        const changed = () => fail('conflict', 'This readable copy changed after it was protected. Protect it as a separate story instead.');
        let code: string;
        if (copy.kind === 'browser-library') {
          const b = all[src]!.browser!;
          const cur = legacyRaw.get(src);
          if (cur) {
            if (!b.hash || cur.hash !== b.hash) return changed();
            if (!removeLegacyStory(storage, src, cur.raw)) {
              await reloadLegacy();
              const again = legacyRaw.get(src);
              if (again) return again.raw === cur.raw ? fail('io', 'The old browser library could not be updated.') : changed();
            }
          }
          if (!updateVerified(storage, src, (v) => ({ ...v, browser: { target: b.target, media: b.media } }))) return fail('io', 'Browser storage could not be updated.');
          code = 'browser-library';
        } else if (copy.kind === 'browser-media') {
          const b = all[src]!.browser!;
          const expected = b.media.filter((m) => legacyIds.has(m));
          // images of the verified copy itself may go; any other remaining legacy story keeps the images it uses
          const verifiedCopy = !!b.hash && legacyRaw.get(src)?.hash === b.hash;
          const others = new Set<string>();
          for (const s of legacyBrowser) if (!(s.id === src && verifiedCopy)) collectMediaRefs(s, others);
          const del = expected.filter((m) => !others.has(m));
          try { if (del.length) await legacyMedia.remove(del); } catch { /* verified below */ }
          let left: string[];
          try { const present = new Set(await legacyMedia.list()); left = expected.filter((m) => present.has(m)); } catch { left = expected; }
          if (left.length) {
            await reloadLegacy();
            const sharedN = left.filter((m) => others.has(m)).length;
            return fail('io', sharedN === left.length
              ? `${sharedN} image(s) are still used by other stories in the old library, so they were kept.`
              : `${left.length} readable image(s) could not be removed.`);
          }
          if (!updateVerified(storage, src, (v) => ({ ...v, browser: { ...b, media: [] } }))) return fail('io', 'Browser storage could not be updated.');
          code = 'browser-media';
        } else {
          const sv = all[src]!.server!;
          if (!remoteOn) return fail('unauthorized', 'Sign in to remove the server file.');
          const l = await refreshRemote(); if (!l.ok) return l;
          const m = remoteList.find((x) => x.id === src && !x.encrypted);
          if (m) {
            if (m.updatedAt !== sv.updatedAt) return changed();
            const d = await remote.deleteStory(src, m.updatedAt); if (!d.ok) return fromRemote(d);
          }
          if (!updateVerified(storage, src, ({ server: _s, ...rest }) => rest)) return fail('io', 'Browser storage could not be updated.');
          code = 'server-file';
        }
        await clearRemnants(target, [code]);
        await reloadLegacy();
        if (remoteOn) await refreshRemote();
        return OK;
      });
    },

    sync() { return guard('sync', undefined, () => syncInner()); },
    syncPending() {
      if (!autoTimer) return Promise.resolve(OK);
      cancelAutoSync();
      return autoSync();
    },
    async reloadOpen() {
      return guard('sync', open?.id, async () => {
        const o = open;
        if (!o || o.closed) return fail('locked', 'No story is open.');
        if (o.dirty || o.mediaDirty) return fail('conflict', 'This story has unsaved changes.');
        const startRev = o.rev;
        const g = gen;
        const stale = () => g !== gen || o.closed || open !== o;
        await o.chain;
        if (stale()) return fail('locked', STALE_MSG);
        if (o.rev !== startRev || o.dirty || o.mediaDirty) return fail('conflict', 'This story was edited while reloading.');
        if (remoteOn) {
          const l = await refreshRemote();
          if (stale()) return fail('locked', STALE_MSG);
          if (l.ok) {
            let cur = await store.get(o.id);
            if (stale()) return fail('locked', STALE_MSG);
            const meta0 = readSyncMeta(storage);
            const cAt = meta0.conflicted[o.id];
            if (cur && cAt !== undefined && cur.updatedAt !== cAt) {
              // edits made after the lost conflict exist only here: keep them on the server before taking the newer version
              const put = await putWithMedia(o.id, cur.envelope, meta0.base[o.id]);
              if (!put.ok) { setRemoteFailure(put.status); return fromRemote(put); }
              if (put.conflict && !conflictNames.includes(put.conflict.copy)) conflictNames = [...conflictNames, put.conflict.copy];
              if (put.conflict?.kept === 'incoming') {
                // these edits won by timestamp, so the other device's version became the conflict copy: swap them so that
                // Reload opens the other version while these edits stay on the server as a conflict copy
                const sw = await promoteConflict(o, put.conflict.copy, meta0.base[o.id], put.updatedAt, stale);
                if (!sw.ok) return sw;
              } else if (!put.conflict) { const m = readSyncMeta(storage); m.base[o.id] = put.updatedAt; writeSyncMeta(storage, m); }
              const again = await refreshRemote();
              if (!again.ok) return again;
              cur = await store.get(o.id);
              if (stale()) return fail('locked', STALE_MSG);
            }
            const rem = remoteList.find((m) => m.id === o.id && m.encrypted);
            if (rem && cur && rem.updatedAt > cur.updatedAt) {
              const d = await downloadInto(o.id, cur.updatedAt);
              if (!d.ok) return d;
              const meta = readSyncMeta(storage); meta.base[o.id] = rem.updatedAt; writeSyncMeta(storage, meta);
            }
          }
        }
        const rec = await store.get(o.id);
        if (stale()) return fail('locked', STALE_MSG);
        const clearConflict = () => {
          const meta = readSyncMeta(storage);
          if (meta.conflicted[o.id] !== undefined) { delete meta.conflicted[o.id]; writeSyncMeta(storage, meta); }
        };
        if (!rec || rec.updatedAt === o.updatedAt) {
          clearConflict();
          o.newer = false;
          if (o.save.state === 'failed') o.save = { state: 'saved', savedAt: now() };
          publishOpen();
          return OK;
        }
        const p = parseEnvelope(rec.envelope);
        if (!p.ok) return fail(p.code, p.message);
        let env2: VaultEnvelopeV2;
        let items: VaultMediaItem[];
        let index: MediaIndex;
        let broken: string[] = [];
        let storyText: string;
        if (p.envelope.version === 1) {
          const up = await upgradeRecord(rec, p.envelope, o.key);
          if (!up.ok) return up;
          env2 = up.value.envelope; items = up.value.media; index = indexOf(items); storyText = up.value.storyText;
        } else {
          const u = await openVaultWithKey(p.envelope, o.key, false);
          storyText = u.storyText; index = u.index; env2 = p.envelope;
          const loaded = await loadMedia(o.id, o.key, index, stale);
          items = loaded.items; broken = loaded.broken;
        }
        if (stale()) { zero(items); return fail('locked', STALE_MSG); }
        if (o.rev !== startRev || o.dirty || o.mediaDirty) { zero(items); return fail('conflict', 'This story was edited while reloading.'); }
        const story = hydrateText(o.id, storyText);
        if (!story) { zero(items); return fail('corrupt', 'The vault is damaged or has been modified.'); }
        if (o.timer) { clearTimeout(o.timer); o.timer = null; }
        const oldIds = [...o.index.keys()];
        revokeUrls(o);
        zeroLater(o, [...o.media.values()]);
        o.media = new Map(items.map((m) => [m.id, m]));
        o.index = index;
        o.broken = new Set(broken);
        o.dead = new Set();
        for (const m of items) urlFor(o, m);
        o.envelope = env2;
        o.updatedAt = env2.story.updatedAt;
        o.story = story;
        o.dirty = false;
        o.mediaDirty = false;
        o.epoch = ++epochCounter;
        o.newer = false;
        o.save = { state: 'saved' };
        remember(o, story);
        clearConflict();
        await sweepBlobs(o.id, oldIds, env2);
        publishOpen();
        return OK;
      });
    },

    async previewConflict(name) {
      const m = CONFLICT_RE.exec(name);
      if (!m?.[1]) return fail('invalid-input', 'Not a conflict copy.');
      if (!remoteOn) return fail('unauthorized', 'Sign in to read server copies.');
      const r = await remote.readLibraryConflict(name);
      if (!r.ok) return fromRemote(r);
      const read = await readConflictStory(m[1], r.text, false);
      if (!read.ok) return read;
      return ok<ConflictPreview>({ title: read.value.story.title, updatedAt: read.value.story.updatedAt, turns: read.value.story.turns.length, readable: read.value.readable });
    },
    async resolveConflict(name, action, password) {
      const m = CONFLICT_RE.exec(name);
      if (!m?.[1]) return fail('invalid-input', 'Not a conflict copy.');
      const cid = m[1];
      return guard<{ id?: string }>('conflict', cid, async () => {
        if (!remoteOn) return fail('unauthorized', 'Sign in to resolve server copies.');
        const r = await remote.readLibraryConflict(name);
        if (!r.ok) return fromRemote(r);
        let newId2: string | undefined;
        if (action === 'keep-separate') {
          const sec = needSecure(); if (sec) return sec;
          const weak = checkPassword(password); if (weak) return weak;
          const g = gen;
          const read = await readConflictStory(cid, r.text);
          if (!read.ok) return read;
          if (g !== gen) { zero(read.value.media); return fail('locked', STALE_MSG); }
          const copy = parseStory(JSON.parse(JSON.stringify(read.value.story)));
          if (!copy) { zero(read.value.media); return fail('invalid-input', 'That copy cannot be kept.'); }
          const stamp = now();
          const story: Story = { ...carryPolicy(copy, read.value.story), title: `${copy.title} (conflict copy)`.slice(0, 200), createdAt: stamp, updatedAt: stamp };
          const refs = collectMediaRefs(story);
          const media = read.value.media.filter((x) => refs.has(x.id));
          const sealed = await sealNew(story, media, password!, false, 'native', []);
          zero(read.value.media);
          if (!sealed.ok) return sealed;
          newId2 = story.id;
        }
        const d = await remote.deleteLibraryConflict(name, r.revision);
        if (!d.ok) return fromRemote(d);
        await refreshRemote();
        return ok<{ id?: string }>(newId2 ? { id: newId2 } : {});
      });
    },

    async clearDevice() {
      return guard('cleanup', undefined, async () => {
        cancelAutoSync();
        let failuresPre = 0;
        discardInner();
        try { await clearLibraryCovers(); } catch { failuresPre++; }
        const list = await store.list();
        let failures = failuresPre;
        for (const it of list) {
          const d = await store.withLock(it.id, () => store.delete(it.id, it.updatedAt));
          if (!d.ok) failures++;
        }
        try {
          const all = await store.listBlobs();
          const byStory = new Map<string, string[]>();
          for (const b of all) byStory.set(b.storyId, [...(byStory.get(b.storyId) ?? []), b.mediaId]);
          for (const [sid, mids] of byStory) await store.deleteBlobs(sid, mids);
        } catch { failures++; }
        try { storage.removeItem(LIBRARY_KEY); storage.removeItem(`${LIBRARY_KEY}.corrupt`); } catch { failures++; }
        try {
          const ids = await legacyMedia.list();
          if (ids.length) await legacyMedia.remove(ids);
        } catch { failures++; }
        clearSyncMeta(storage);
        clearVerified(storage);
        forgetStats(storage);
        recs = new Map(); legacyBrowser = []; legacyRaw = new Map(); legacyIds = new Set(); serverLegacy = new Map();
        remoteList = []; remoteDeleted = new Set(); conflictNames = []; readableNames = new Set(); failedIds = new Set();
        syncState = { state: 'idle' };
        if (failures > 0) { await refreshLocal(); return fail('io', 'Some data on this device could not be removed.'); }
        return OK;
      });
    },
  };

  // ---------- helpers that need the controller scope ----------
  async function readConflictStory(id: string, text: string, withMedia = true): Promise<VaultResult<{ story: Story; media: VaultMediaItem[]; readable: boolean }>> {
    const p = parseEnvelope(text);
    if (p.ok) {
      const o = open;
      if (!o || o.closed || o.id !== id) return fail('locked', 'Open this story first to read its sealed conflict copy.');
      try {
        const u = await openVaultWithKey(p.envelope, o.key, p.envelope.version === 1);
        const story = hydrateText(id, u.storyText);
        if (!story) { zero(u.media); return fail('corrupt', 'The conflict copy is damaged.'); }
        let media = u.media;
        if (p.envelope.version === 2 && withMedia) {
          media = [];
          for (const [mid, meta] of u.index) {
            const blob = await readBlob(id, mid, false);
            if (!blob) continue;
            try { media.push({ id: mid, type: meta.type, bytes: await openMediaBlob(o.key, id, mid, meta, blob) }); } catch { /* a damaged image is left out */ }
          }
        }
        return ok({ story, media, readable: false });
      } catch (e) { return failFrom(e, 'corrupt'); }
    }
    const s = parseSyncedStory(text, id);
    if (!s.ok) return fail('invalid-input', 'That conflict copy cannot be read.');
    return ok({ story: s.story, media: withMedia ? toItems(s.media, collectMediaRefs(s.story)) : [], readable: true });
  }

  async function clearRemnants(target: string, codes: string[]): Promise<boolean> {
    const r = await store.withLock(target, async (): Promise<PutResult | null> => {
      const cur = await store.get(target);
      if (!cur || !codes.some((c) => cur.remnants.includes(c))) return null;
      const remnants = cur.remnants.filter((x) => !codes.includes(x));
      const journal: VaultJournal = remnants.length === 0 && cur.journal !== 'native' ? 'complete' : cur.journal;
      return store.put({ ...cur, remnants, journal }, cur.updatedAt);
    });
    if (r && !r.ok) return false;
    if (codes.includes(UNVERIFIED)) { const info = recs.get(target); if (info) { const { unverified: _u, ...rest } = info; recs.set(target, rest); } }
    return true;
  }
  async function sourceMedia(c: Cand, from: Kind, story: Story) {
    const stats = imageStats(c, from, story);
    const want = new Set(stats.found);
    const items = from === 'server' ? toItems(c.server!.media, want) : toItems(stats.found.length ? await legacyMedia.read(stats.found) : [], want);
    // referenced images that exist but could not be sealed (unreadable or not an image) are reported as missing too
    return { items, missing: stats.missing + (stats.found.length - items.length) };
  }
  /** The kinds a sealed copy of `story` (taken from `from`) verifiably stands for: its source plus an identical other source. */
  function coveredKinds(c: Cand, kinds: Kind[], from: Kind, story: Story): Kind[] {
    const text = JSON.stringify(story);
    return kinds.filter((k) => k === from || JSON.stringify(k === 'browser' ? c.browser : c.server?.story) === text);
  }
  const remnantCodes = (c: Cand, covered: Kind[], sealedIds: Set<string>) => [
    ...(covered.includes('browser') ? ['browser-library'] : []),
    ...(covered.includes('browser') && c.browser && [...collectMediaRefs(c.browser)].some((r) => legacyIds.has(r) && sealedIds.has(r)) ? ['browser-media'] : []),
    ...(covered.includes('server') ? ['server-file'] : []),
  ];
  /** Records the verified sources locally first, then clears the record's unverified marker. Only images actually sealed count. */
  async function markVerified(c: Cand, target: string, covered: Kind[], sealedIds: Set<string>): Promise<boolean> {
    const hash = legacyRaw.get(c.id)?.hash;
    const media = c.browser ? [...collectMediaRefs(c.browser)].filter((r) => legacyIds.has(r) && sealedIds.has(r)) : [];
    const wrote = updateVerified(storage, c.id, (v) => ({
      ...v,
      ...(covered.includes('browser') && c.browser ? { browser: { target, media, ...(hash ? { hash } : {}) } } : {}),
      ...(covered.includes('server') && c.server ? { server: { target, updatedAt: c.server.updatedAt } } : {}),
    }));
    return wrote && clearRemnants(target, [UNVERIFIED]);
  }
  /** Replaces the server's readable primary with the verified sealed copy of the same id, then checks the stored bytes. */
  async function replaceServer(c: Cand, envelope: string): Promise<boolean> {
    const put = await putWithMedia(c.id, envelope, c.server!.updatedAt, { migrate: true });
    if (!put.ok) return false;
    const g = await remote.getStory(c.id);
    if (!g.ok || g.text !== envelope) return false;
    const meta = readSyncMeta(storage); meta.base[c.id] = put.updatedAt; writeSyncMeta(storage, meta);
    updateVerified(storage, c.id, ({ server: _s, ...rest }) => rest);
    await store.withLock(c.id, async () => {
      const cur = await store.get(c.id);
      if (!cur) return;
      const rest = cur.remnants.filter((x) => x !== 'server-file');
      await store.put({ ...cur, remnants: rest, journal: rest.length === 0 ? 'complete' : 'local-replaced' }, cur.updatedAt);
    });
    return true;
  }

  /**
   * After Reload uploaded post-conflict edits that won by timestamp: makes the other device's version (now conflict copy
   * `name`) the newest local and server revision, which keeps these edits on the server as a conflict copy, then removes
   * the now-duplicated copy `name`.
   */
  async function promoteConflict(o: Open, name: string, staleBase: number | undefined, oursAt: number, stale: () => boolean): Promise<VaultResult> {
    const r = await remote.readLibraryConflict(name);
    if (!r.ok) { setRemoteFailure(r.status); return fromRemote(r); }
    if (stale()) return fail('locked', STALE_MSG);
    const p = parseEnvelope(r.text);
    if (!p.ok || p.envelope.story.id !== o.id) return fail('invalid-envelope', 'The other version on the server is not a valid protected story.');
    const u = await openVaultWithKey(p.envelope, o.key, p.envelope.version === 1);
    const written: string[] = [];
    try {
      if (stale()) return fail('locked', STALE_MSG);
      const theirs0 = hydrateText(o.id, u.storyText);
      if (!theirs0) return fail('corrupt', 'The other version on the server is damaged.');
      let theirs = theirs0;
      let index: MediaIndex;
      if (p.envelope.version === 2) {
        const f = await fetchBlobs(o.id, p.envelope);
        if (!f.ok) {
          if ('storeReason' in f) return fail(f.storeReason, f.message);
          setRemoteFailure(f.status);
          return fromRemote(f);
        }
        written.push(...f.fetched);
        const have = new Set((await store.listBlobIds(o.id)).map((b) => b.mediaId));
        if (p.envelope.media.some((m) => !have.has(m))) return fail('invalid-media', 'An image of the other version is missing, so it cannot be restored yet.');
        index = u.index;
      } else {
        // images from a v1 copy enter a v2 story: they get fresh ids
        const rk = rekeyMedia(JSON.stringify(theirs0), u.media);
        const re = hydrateText(o.id, rk.text);
        if (!re) return fail('corrupt', 'The other version on the server is damaged.');
        theirs = re;
        const blobs = new Map<string, Uint8Array>();
        for (const m of rk.media) blobs.set(m.id, await sealMediaBlob(o.key, o.id, m));
        const w = await putBlobs(o.id, blobs);
        if (!w.ok) return fromStore(w);
        written.push(...blobs.keys());
        index = indexOf(rk.media);
      }
      if (stale()) { await sweepBlobs(o.id, written.filter((m) => !o.index.has(m)), null); return fail('locked', STALE_MSG); }
      const ts = Math.max(now(), oursAt + 1, o.updatedAt + 1);
      // Preserve p.envelope's password wraps when v2 (so a remote password change is never reverted by o.envelope).
      const baseEnv: VaultEnvelopeV2 = p.envelope.version === 2 ? p.envelope : { ...o.envelope, wraps: p.envelope.wraps.map((w) => ({ ...w })) };
      const env = await updateVault(baseEnv, o.key, metaOf(theirs, o.createdAt, ts), JSON.stringify(theirs), index, { verifiedKey: true });
      // Upload to server BEFORE overwriting local IDB and sweeping local blobs so network/401 failure never diverges local vs server.
      const put = await putWithMedia(o.id, serializeEnvelope(env), staleBase);
      if (!put.ok) {
        await sweepBlobs(o.id, written.filter((m) => !o.index.has(m)), null);
        setRemoteFailure(put.status);
        return fromRemote(put);
      }
      const res = await store.withLock(o.id, async (): Promise<PutResult> => {
        const cur = await store.get(o.id);
        if (!cur) return { ok: false, reason: 'stale', message: 'The story is no longer stored on this device.' };
        return store.put(recordOf(env, cur.journal, cur.remnants), cur.updatedAt);
      });
      if (!res.ok) return fromStore(res);
      recs.set(o.id, { id: o.id, title: env.story.title, createdAt: o.createdAt, updatedAt: env.story.updatedAt });
      await sweepBlobs(o.id, [...o.index.keys()], env);
      if (put.conflict && !conflictNames.includes(put.conflict.copy)) conflictNames = [...conflictNames, put.conflict.copy];
      if (put.conflict?.kept !== 'server') { const m = readSyncMeta(storage); m.base[o.id] = put.updatedAt; writeSyncMeta(storage, m); }
      const d = await remote.deleteLibraryConflict(name, r.revision);
      if (d.ok) conflictNames = conflictNames.filter((n) => n !== name);
      return OK;
    } finally { zero(u.media); }
  }

  async function migrateOne(id: string, password: string, recovery: Uint8Array | false): Promise<MigrationOutcome> {
    const c = candidates().get(id);
    if (!c) return { id, title: id, ok: false, verified: false, message: 'No readable copy of this story was found.', readable: [] };
    const title0 = chosen(c).story.title;
    try {
      const rec = await store.get(id);
      if (rec?.remnants.includes(UNVERIFIED)) return await finishInterrupted(c, rec, password, recovery);
      const p = plan(c);
      if (p.todo.length === 0) return { id, title: title0, ok: false, verified: false, message: 'Already protected and verified; readable copies were left untouched.', readable: readableFor(id) };
      return await protect(c, p.todo, !!rec || p.protectedCopy, password, recovery);
    } catch (e) {
      return { id, title: title0, ok: false, verified: false, message: failFrom(e).message, readable: readableFor(id) };
    }
  }

  /**
   * Seals the newest of `kinds` (under its own id, or as a separate story with new ids), reopens and compares it, and
   * only then records it as verified. Until then the record carries the unverified marker and is never uploaded.
   */
  async function protect(c: Cand, kinds: Kind[], separate: boolean, password: string, recovery: Uint8Array | false): Promise<MigrationOutcome> {
    const { story: src, from } = chosen(c, kinds);
    const covered = coveredKinds(c, kinds, from, src);
    let { items, missing } = await sourceMedia(c, from, src);
    let story = src;
    if (separate) {
      const copy = parseStory(JSON.parse(JSON.stringify(src)));
      if (!copy) { zero(items); return { id: c.id, title: src.title, ok: false, verified: false, message: 'That readable copy cannot be protected.', readable: readableFor(c.id) }; }
      story = { ...carryPolicy(copy, src), title: `${src.title} (other copy)`.slice(0, 200), createdAt: src.createdAt, updatedAt: Math.max(now(), src.updatedAt) };
      // Filter items against the normalized separate copy (which drops snapshots older than SNAPSHOT_KEEP) so sealedMatches succeeds.
      const keepRefs = collectMediaRefs(story);
      const dropped = items.filter((m) => !keepRefs.has(m.id));
      zero(dropped);
      items = items.filter((m) => keepRefs.has(m.id));
    }
    const out = (okFlag: boolean, verified: boolean, message: string): MigrationOutcome =>
      ({ id: story.id, title: story.title, ok: okFlag, verified, message, readable: readableFor(okFlag ? story.id : c.id) });
    const recCopy = recovery ? recovery.slice() : false;
    let sealed: Awaited<ReturnType<typeof sealNew>>;
    try {
      sealed = await sealNew(story, items, password, recCopy, 'sealed', [...remnantCodes(c, covered, new Set(items.map((m) => m.id))), UNVERIFIED]);
    } finally {
      if (recCopy) recCopy.fill(0);
    }
    if (!sealed.ok) { zero(items); return out(false, false, sealed.message); }
    const u = await unlockVault(sealed.created.envelope, password);
    const same = await sealedMatches(story.id, u, story, items);
    // the source (legacy) ids that were sealed: these decide which readable images may be removed later
    const sealedIds = new Set(items.map((m) => m.id));
    zero(u.media); zero(items);
    if (!same) {
      await store.withLock(story.id, () => store.delete(story.id, sealed.record.updatedAt));
      await sweepBlobs(story.id, sealed.created.envelope.media, null);
      recs.delete(story.id);
      forget(story.id);
      return out(false, false, 'The protected copy did not match the original, so nothing was changed.');
    }
    if (!(await markVerified(c, story.id, covered, sealedIds))) {
      return out(false, false, 'The protected copy was sealed but its verification could not be recorded. Run protection again to finish.');
    }
    let message = separate ? 'Protected as a separate story and verified.' : 'Protected and verified.';
    if (missing > 0) message += ` ${missing} referenced image(s) were not found and could not be included.`;
    if (!separate && remoteOn && c.server && covered.includes('server')) {
      if (!(await replaceServer(c, sealed.record.envelope))) message += ' The readable server file could not be replaced yet and is still there.';
    }
    return out(true, true, message);
  }

  /** Retries a migration that was sealed but never verified: finish it when it still matches, else protect the source separately. */
  async function finishInterrupted(c: Cand, rec: VaultRecord, password: string, recovery: Uint8Array | false): Promise<MigrationOutcome> {
    const p = plan(c);
    const kinds = p.todo.length ? p.todo : p.kinds;
    const { story: src, from } = chosen(c, kinds);
    const out = (okFlag: boolean, verified: boolean, message: string): MigrationOutcome =>
      ({ id: c.id, title: src.title, ok: okFlag, verified, message, readable: readableFor(c.id) });
    const env = parseEnvelope(rec.envelope);
    if (!env.ok) return out(false, false, env.message);
    let u: UnlockResult;
    try { u = await unlockVault(env.envelope, password); } catch (e) {
      if (e instanceof VaultError && e.code === 'wrong-password') return out(false, false, 'This story was partly protected earlier with a different password. Use that password to finish.');
      throw e;
    }
    const { items, missing } = await sourceMedia(c, from, src);
    const same = await sealedMatches(c.id, u, src, items);
    // source (legacy) ids, not the fresh ids they were sealed under
    const sealedIds = new Set(items.map((m) => m.id));
    zero(u.media); zero(items);
    if (same) {
      const covered = coveredKinds(c, kinds, from, src);
      if (!(await markVerified(c, c.id, covered, sealedIds))) return out(false, false, 'Verification could not be recorded. Run protection again to finish.');
      let message = 'Protection finished and verified.';
      if (missing > 0) message += ` ${missing} referenced image(s) were not found and could not be included.`;
      const cur = await store.get(c.id);
      if (remoteOn && c.server && covered.includes('server') && cur) {
        if (!(await replaceServer(c, cur.envelope))) message += ' The readable server file could not be replaced yet and is still there.';
      }
      return out(true, true, message);
    }
    // the partly protected copy was changed since: keep it as an ordinary story and protect the readable source on its own
    if (!(await clearRemnants(c.id, [UNVERIFIED, 'browser-library', 'browser-media', 'server-file']))) return out(false, false, 'Browser storage could not be updated.');
    return protect(c, kinds, true, password, recovery);
  }

  return controller;
}
