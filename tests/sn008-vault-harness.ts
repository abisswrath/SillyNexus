/** Test-only harness for the SN-008K controller tests: in-process encrypted-only server, fake storage and legacy media. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../server/library.ts';
import type { MediaExport, StorageLike } from '../src/core/storage.ts';
import { createVaultController } from '../src/core/vaultController.ts';
import { createMemoryBackend, createVaultStore, type VaultStore } from '../src/core/vaultStore.ts';
import type { LegacyMedia, RemoteLibrary, VaultController } from '../src/core/vaultTypes.ts';

export function mapStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } };
}

export function fakeLegacyMedia(initial: MediaExport[] = []): LegacyMedia & { items: Map<string, MediaExport> } {
  const items = new Map(initial.map((m) => [m.id, m]));
  return {
    items,
    async list() { return [...items.keys()]; },
    async read(ids) { return ids.map((i) => items.get(i)).filter((m): m is MediaExport => !!m); },
    async remove(ids) { let n = 0; for (const i of ids) if (items.delete(i)) n++; return n; },
  };
}

export interface Server {
  dir: string;
  lib: LibraryStore;
  remote: RemoteLibrary;
  calls: { deleteStory: number; deleteLibraryConflict: number; putStory: number; getStory: number; putMedia: number; getMedia: number; missingMedia: number };
  /** Every image blob upload attempted, in order (including failed ones). */
  mediaUploads: Array<{ id: string; mediaId: string; bytes: number }>;
  state: { offline: boolean; unauthorized: boolean };
  /** Re-opens the library from disk, like a server restart (drops the cached index). */
  reload(): void;
  write(name: string, text: string): void;
  /** Regular files directly in the data directory (media directories are listed by mediaFiles). */
  files(): Record<string, string>;
  mediaFiles(id: string): string[];
  cleanup(): void;
}

const msg = (m: string) => ({ message: m });

/** The real LibraryStore behind the exact RemoteLibrary shape that src/api.ts exposes. Create it after writing legacy files. */
export function makeServer(dir = mkdtempSync(join(tmpdir(), 'sn008-ctl-')), opts: { maxMediaBytes?: number; mediaGraceMs?: number } = {}): Server {
  let lib = new LibraryStore(dir, undefined, [], opts);
  const calls = { deleteStory: 0, deleteLibraryConflict: 0, putStory: 0, getStory: 0, putMedia: 0, getMedia: 0, missingMedia: 0 };
  const mediaUploads: Server['mediaUploads'] = [];
  const state = { offline: false, unauthorized: false };
  const gate = () => (state.offline ? { ok: false as const, status: 0, ...msg('offline') } : state.unauthorized ? { ok: false as const, status: 401, ...msg('unauthorized') } : null);
  const remote: RemoteLibrary = {
    async listLibrary() {
      const g = gate(); if (g) return g;
      const r = await lib.list();
      return { ok: true, stories: r.stories, conflicts: r.conflicts, readableConflicts: r.readableConflicts, deleted: r.deleted };
    },
    async getStory(id) {
      calls.getStory++;
      const g = gate(); if (g) return g;
      const t = await lib.get(id);
      return t === null ? { ok: false, status: 404, ...msg('missing') } : { ok: true, text: t };
    },
    async putStory(id, text, base, opts) {
      calls.putStory++;
      const g = gate(); if (g) return g;
      const r = await lib.put(id, text, base, opts);
      return r.ok ? { ok: true, updatedAt: r.updatedAt, ...(r.conflict ? { conflict: r.conflict } : {}) } : { ok: false, status: r.status, message: r.message, code: r.code, ...(r.missing ? { missing: r.missing } : {}) };
    },
    async deleteStory(id, base) {
      calls.deleteStory++;
      const g = gate(); if (g) return g;
      const r = await lib.delete(id, base);
      return r.ok ? { ok: true } : { ok: false, status: r.status, message: r.message };
    },
    async readLibraryConflict(name) {
      const g = gate(); if (g) return g;
      const r = await lib.getConflict(name);
      return r.ok ? { ok: true, text: r.text, revision: r.revision } : { ok: false, status: r.status, message: r.message };
    },
    async encryptLibraryConflict(name, text, revision) {
      const g = gate(); if (g) return g;
      const r = await lib.encryptConflict(name, text, revision);
      return r.ok ? { ok: true } : { ok: false, status: r.status, message: r.message };
    },
    async deleteLibraryConflict(name, revision) {
      calls.deleteLibraryConflict++;
      const g = gate(); if (g) return g;
      const r = await lib.deleteConflict(name, revision);
      return r.ok ? { ok: true } : { ok: false, status: r.status, message: r.message };
    },
    async missingMedia(id, ids) {
      calls.missingMedia++;
      const g = gate(); if (g) return g;
      const r = await lib.missingMedia(id, ids);
      return r.ok ? { ok: true, missing: r.missing } : { ok: false, status: r.status, message: r.message };
    },
    async putMedia(id, mediaId, bytes) {
      calls.putMedia++;
      mediaUploads.push({ id, mediaId, bytes: bytes.length });
      const g = gate(); if (g) return g;
      const r = await lib.putMedia(id, mediaId, bytes);
      return r.ok ? { ok: true } : { ok: false, status: r.status, message: r.message };
    },
    async getMedia(id, mediaId) {
      calls.getMedia++;
      const g = gate(); if (g) return g;
      const r = await lib.getMedia(id, mediaId);
      return r.ok ? { ok: true, bytes: new Uint8Array(r.bytes) } : { ok: false, status: r.status, message: r.message };
    },
  };
  return {
    dir, get lib() { return lib; }, remote, calls, state, mediaUploads,
    reload() { lib = new LibraryStore(dir, undefined, [], opts); },
    write(name, text) { writeFileSync(join(dir, name), text); },
    files() {
      const out: Record<string, string> = {};
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        // A background atomic write's temporary file can be listed and then renamed away before it is read.
        if (!d.isFile() || d.name.endsWith('.tmp')) continue;
        try {
          out[d.name] = readFileSync(join(dir, d.name), 'utf8');
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
      }
      return out;
    },
    mediaFiles(id) { try { return readdirSync(join(dir, `${id}.media`)).sort(); } catch { return []; } },
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

export interface Device {
  ctl: VaultController;
  store: VaultStore;
  backend: ReturnType<typeof createMemoryBackend>;
  storage: ReturnType<typeof mapStorage>;
  legacy: ReturnType<typeof fakeLegacyMedia>;
  clock: { t: number };
}

export function makeDevice(server: Server | null, opts: { legacy?: MediaExport[]; storage?: ReturnType<typeof mapStorage>; saveDelayMs?: number; autoSyncDelayMs?: number } = {}): Device {
  const backend = createMemoryBackend();
  const store = createVaultStore(backend);
  const storage = opts.storage ?? mapStorage();
  const legacy = fakeLegacyMedia(opts.legacy ?? []);
  const clock = { t: 1_700_000_000_000 };
  const ctl = createVaultController({
    store, storage, legacyMedia: legacy, saveDelayMs: opts.saveDelayMs ?? 5,
    // off unless a test opts in, so syncs happen only where a test asks for them
    autoSyncDelayMs: opts.autoSyncDelayMs ?? 0,
    now: () => (clock.t += 10),
    ...(server ? { remote: server.remote } : {}),
  });
  return { ctl, store, backend, storage, legacy, clock };
}
