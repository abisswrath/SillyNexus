import type { Story } from './types.ts';
import type { StorageLike, Library, MediaExport } from './storage.ts';
import { parseSyncedStory, serializeSave, storyMedia } from './storage.ts';
import type { LibraryList, PutResponse, RemoteMeta } from '../api.ts';

export const SYNC_KEY = 'sillynexus.sync.v1';

/** Per-device bookkeeping: the server updatedAt last seen per story, and local deletions not yet sent. */
export interface SyncState {
  seen: Record<string, number>;
  deleted: Record<string, number>;
}

export function loadSyncState(storage: StorageLike): SyncState {
  try {
    const j = JSON.parse(storage.getItem(SYNC_KEY) ?? '') as Partial<SyncState>;
    const clean = (o: unknown): Record<string, number> => {
      const out: Record<string, number> = {};
      if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (/^[\w-]{1,64}$/.test(k) && typeof v === 'number') out[k] = v;
      return out;
    };
    return { seen: clean(j.seen), deleted: clean(j.deleted) };
  } catch {
    return { seen: {}, deleted: {} };
  }
}

export function saveSyncState(storage: StorageLike, s: SyncState): void {
  try {
    storage.setItem(SYNC_KEY, JSON.stringify(s));
  } catch {
    /* sync bookkeeping is best effort */
  }
}

/** Records a local deletion so the next sync removes the server copy (only if nobody changed it meanwhile). */
export function recordDeletion(state: SyncState, id: string): SyncState {
  const base = state.seen[id];
  if (base === undefined) return state;
  const seen = { ...state.seen };
  delete seen[id];
  return { seen, deleted: { ...state.deleted, [id]: base } };
}

export type SyncAction =
  | { kind: 'push'; id: string; base: number | undefined }
  | { kind: 'pull'; id: string }
  | { kind: 'delete'; id: string; base: number }
  | { kind: 'drop'; id: string }
  | { kind: 'forget'; id: string }
  | { kind: 'mark'; id: string; updatedAt: number };

export interface LocalMeta {
  id: string;
  updatedAt: number;
}

/**
 * Decides what to transfer. `ephemeral` holds local stories that were auto-created on a fresh device
 * (id → updatedAt at creation); while untouched they are discarded instead of uploaded when the server already has stories.
 */
export function planSync(local: LocalMeta[], server: RemoteMeta[], state: SyncState, ephemeral: Record<string, number> = {}): SyncAction[] {
  const actions: SyncAction[] = [];
  const srv = new Map(server.map((s) => [s.id, s]));
  const loc = new Map(local.map((s) => [s.id, s]));
  for (const l of local) {
    const s = srv.get(l.id);
    const seen = state.seen[l.id];
    if (!s) {
      if (ephemeral[l.id] === l.updatedAt && server.length > 0) actions.push({ kind: 'drop', id: l.id });
      // Synced before and gone now: another device deleted it. Keep it only if edited here since.
      else if (seen !== undefined && l.updatedAt <= seen) actions.push({ kind: 'drop', id: l.id });
      else actions.push({ kind: 'push', id: l.id, base: undefined });
      continue;
    }
    if (l.updatedAt === s.updatedAt) {
      if (seen !== s.updatedAt) actions.push({ kind: 'mark', id: l.id, updatedAt: s.updatedAt });
    } else if (l.updatedAt > s.updatedAt) {
      actions.push({ kind: 'push', id: l.id, base: seen });
    } else if (seen !== undefined && l.updatedAt > seen) {
      // Both sides changed: let the server resolve (newer wins, the other copy is kept), then pull the winner.
      actions.push({ kind: 'push', id: l.id, base: seen });
    } else {
      actions.push({ kind: 'pull', id: l.id });
    }
  }
  for (const s of server) {
    if (loc.has(s.id)) continue;
    const del = state.deleted[s.id];
    if (del === undefined) actions.push({ kind: 'pull', id: s.id });
    else if (del === s.updatedAt) actions.push({ kind: 'delete', id: s.id, base: del });
    // Edited elsewhere after we deleted it: the edit wins.
    else actions.push({ kind: 'pull', id: s.id });
  }
  for (const id of Object.keys(state.deleted)) if (!srv.has(id) && !loc.has(id)) actions.push({ kind: 'forget', id });
  return actions;
}

/** Applies pulled stories and remote deletions to the current library without clobbering newer local edits. */
export function mergeIntoLibrary(lib: Library, pulled: Story[], drops: LocalMeta[]): Library {
  let stories = lib.stories.slice();
  for (const p of pulled) {
    const i = stories.findIndex((s) => s.id === p.id);
    if (i < 0) stories.push(p);
    else if ((stories[i] as Story).updatedAt < p.updatedAt) stories[i] = p;
  }
  const dropped = stories.filter((s) => !drops.some((d) => d.id === s.id && s.updatedAt <= d.updatedAt));
  stories = dropped;
  if (stories.length === lib.stories.length && stories.every((s, i) => s === lib.stories[i])) return lib;
  const activeId = stories.some((s) => s.id === lib.activeId) ? lib.activeId : (stories[0]?.id ?? '');
  return { stories, activeId };
}

export interface SyncDeps {
  listLibrary(): Promise<LibraryList>;
  getStory(id: string): Promise<{ ok: true; text: string } | { ok: false; status: number; message: string }>;
  putStory(id: string, text: string, base: number | undefined): Promise<PutResponse>;
  deleteStory(id: string, base: number | undefined): Promise<{ ok: true } | { ok: false; status: number; message: string }>;
  exportMedia(ids: Iterable<string>): Promise<MediaExport[]>;
  importMedia(list: MediaExport[]): Promise<number>;
}

export interface SyncResult {
  ok: boolean;
  pulled: Story[];
  drops: LocalMeta[];
  state: SyncState;
  pushed: number;
  notices: string[];
  conflicts: string[];
  error?: string;
  unauthorized?: boolean;
}

/** One sync round against the server library. Network and parse failures are reported, never thrown. */
export async function runSync(stories: Story[], state: SyncState, deps: SyncDeps, ephemeral: Record<string, number> = {}): Promise<SyncResult> {
  const result: SyncResult = { ok: true, pulled: [], drops: [], state: { seen: { ...state.seen }, deleted: { ...state.deleted } }, pushed: 0, notices: [], conflicts: [] };
  const fail = (status: number, message: string): SyncResult => ({ ...result, ok: false, error: message, ...(status === 401 ? { unauthorized: true } : {}) });
  const list = await deps.listLibrary();
  if (!list.ok) return fail(list.status, list.message);
  result.conflicts = list.conflicts;
  const st = result.state;
  const byId = new Map(stories.map((s) => [s.id, s]));
  const toPull: string[] = [];
  for (const a of planSync(stories, list.stories, state, ephemeral)) {
    if (a.kind === 'mark') st.seen[a.id] = a.updatedAt;
    else if (a.kind === 'forget') delete st.deleted[a.id];
    else if (a.kind === 'drop') {
      const s = byId.get(a.id);
      if (s) result.drops.push({ id: s.id, updatedAt: s.updatedAt });
      delete st.seen[a.id];
    } else if (a.kind === 'pull') toPull.push(a.id);
    else if (a.kind === 'delete') {
      const r = await deps.deleteStory(a.id, a.base);
      if (r.ok) delete st.deleted[a.id];
      else if (r.status === 409) {
        delete st.deleted[a.id];
        toPull.push(a.id);
      } else return fail(r.status, r.message);
    } else {
      const s = byId.get(a.id);
      if (!s) continue;
      const text = serializeSave([s], await deps.exportMedia(storyMedia(s)));
      const r = await deps.putStory(a.id, text, a.base);
      if (!r.ok) {
        if (r.status === 401) return fail(401, r.message);
        result.notices.push(`"${s.title}" was not synced: ${r.message}`);
        continue;
      }
      result.pushed++;
      st.seen[a.id] = r.updatedAt;
      if (r.conflict) {
        result.notices.push(
          r.conflict.kept === 'server'
            ? `"${s.title}" was edited on another device more recently. That version was kept; your copy was saved on the server as ${r.conflict.copy}.`
            : `"${s.title}" was also edited on another device. Your newer version was kept; the other was saved on the server as ${r.conflict.copy}.`,
        );
        if (r.conflict.kept === 'server') toPull.push(a.id);
      }
    }
  }
  for (const id of toPull) {
    const r = await deps.getStory(id);
    if (!r.ok) {
      if (r.status === 401) return fail(401, r.message);
      result.notices.push(`A synced story could not be downloaded: ${r.message}`);
      continue;
    }
    const p = parseSyncedStory(r.text, id);
    if (!p.ok) {
      result.notices.push(`A synced story could not be read: ${p.reason}`);
      continue;
    }
    await deps.importMedia(p.media);
    result.pulled.push(p.story);
    st.seen[id] = p.story.updatedAt;
  }
  return result;
}
