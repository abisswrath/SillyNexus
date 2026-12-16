import type { Story } from './types.ts';
import type { OpenStory, VaultResult } from './vaultTypes.ts';
import { MAX_MEDIA_BYTES, sniffImage } from './media.ts';
import { collectMediaRefs, hydrateStory } from './storage.ts';
import type { LabEvent } from './labTypes.ts';
import { LAB_FULL_NOTE } from './labTypes.ts';

/** The server calls the lab controller needs. Injected so tests can run it without a network. */
export interface LabRemote {
  getStory(id: string): Promise<{ ok: true; story: unknown; updatedAt: number; media: string[] } | { ok: false; status: number; message: string }>;
  putStory(id: string, story: unknown, base: number | null): Promise<{ ok: true; updatedAt: number } | { ok: false; status: number; message: string; code?: string }>;
  putMedia(id: string, mediaId: string, bytes: Uint8Array): Promise<{ ok: true } | { ok: false; status: number; message: string }>;
  deleteMedia?(id: string, mediaId: string): Promise<unknown>;
  mediaUrl(id: string, mediaId: string): string;
  log(id: string, events: LabEvent[]): Promise<boolean>;
}

export interface LabSnapshot {
  open: OpenStory | null;
}

export interface LabController {
  subscribe(listener: () => void): () => void;
  getSnapshot(): LabSnapshot;
  open(id: string): Promise<VaultResult>;
  /** Writes a brand-new story (CAS base null), then opens it. */
  create(story: Story): Promise<VaultResult>;
  update(epoch: number, story: Story): VaultResult;
  flush(): Promise<VaultResult>;
  putMedia(epoch: number, file: Blob): Promise<VaultResult<string>>;
  releaseMedia(epoch: number, ids: Iterable<string>): VaultResult<number>;
  mediaUrl(id: string): string | null;
  reloadOpen(): Promise<VaultResult>;
  /** Looks for a newer version saved elsewhere; marks the open story as stale. */
  check(): Promise<void>;
  close(): Promise<VaultResult>;
  /** Queues an event for the story's log; batched, best effort, never throws. */
  note(event: LabEvent): void;
  /** Sends queued log events now. */
  flushLog(): Promise<void>;
}

const ok = <T>(value: T): VaultResult<T> => ({ ok: true, value });
const err = (message: string): VaultResult<never> => ({ ok: false, code: 'server', message });

function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function createLabController(remote: LabRemote, opts: { saveDelayMs?: number; logDelayMs?: number } = {}): LabController {
  const saveDelay = opts.saveDelayMs ?? 800;
  const logDelay = opts.logDelayMs ?? 1000;
  const listeners = new Set<() => void>();
  let snap: LabSnapshot = { open: null };
  // Offset so a lab epoch never equals a protected-story epoch (the host keys effects on it).
  let epoch = 1_000_000;
  let base = 0;
  let media = new Set<string>();
  let dirty = false;
  let saving: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let queue: LabEvent[] = [];
  let logTimer: ReturnType<typeof setTimeout> | null = null;
  let logging: Promise<void> = Promise.resolve();
  let logId = '';

  const emit = () => listeners.forEach((l) => l());
  const set = (open: OpenStory | null) => { snap = { open }; emit(); };
  const patch = (f: (o: OpenStory) => OpenStory) => { if (snap.open) set(f(snap.open)); };

  function flushLog(): Promise<void> {
    if (logTimer) { clearTimeout(logTimer); logTimer = null; }
    const events = queue;
    queue = [];
    const id = logId;
    if (!events.length || !id) return logging;
    logging = logging.then(async () => { try { await remote.log(id, events); } catch { /* best effort */ } });
    return logging;
  }

  async function save(): Promise<VaultResult> {
    const o = snap.open;
    if (!o) return ok(undefined);
    if (saving) { await saving; return dirty ? save() : ok(undefined); }
    if (!dirty) return ok(undefined);
    dirty = false;
    const at = o.epoch;
    const sent = o.story;
    patch((x) => ({ ...x, save: { ...x.save, state: 'saving' } }));
    let outcome: VaultResult = ok(undefined);
    saving = (async () => {
      let r: Awaited<ReturnType<LabRemote['putStory']>>;
      try {
        r = await remote.putStory(o.id, sent, base);
      } catch (e) {
        r = { ok: false, status: 0, message: e instanceof Error && e.message ? e.message : 'Could not save the lab story.' };
      }
      if (epoch !== at || !snap.open) return;
      if (r.ok) {
        base = r.updatedAt;
        patch((x) => ({ ...x, save: dirty ? { state: 'unsaved' } : { state: 'saved', savedAt: Date.now() } }));
      } else {
        dirty = true;
        const stale = r.status === 412;
        outcome = err(r.message);
        patch((x) => ({ ...x, newer: x.newer || stale, save: { state: 'failed', message: stale ? 'A newer version exists. Nothing was overwritten.' : r.message } }));
      }
    })();
    try { await saving; } finally { saving = null; }
    return outcome;
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void save(); }, saveDelay);
  }

  async function load(id: string): Promise<VaultResult<{ story: Story; updatedAt: number; media: string[] }>> {
    const r = await remote.getStory(id);
    if (!r.ok) return err(r.message);
    const story = hydrateStory(r.story);
    if (!story) return err('This lab story could not be read.');
    return ok({ story, updatedAt: r.updatedAt, media: r.media });
  }

  const finishOpen = (id: string, story: Story, updatedAt: number, ids: string[]) => {
    epoch++;
    base = updatedAt;
    media = new Set(ids);
    dirty = false;
    logId = id;
    set({ id, epoch, story, save: { state: 'saved', savedAt: Date.now() }, newer: false, conflicts: [] });
  };

  const c: LabController = {
    subscribe(l) { listeners.add(l); return () => void listeners.delete(l); },
    getSnapshot: () => snap,
    async open(id) {
      if (snap.open) { const r = await c.close(); if (!r.ok) return r; }
      const r = await load(id);
      if (!r.ok) return r;
      finishOpen(id, r.value.story, r.value.updatedAt, r.value.media);
      return ok(undefined);
    },
    async create(story) {
      if (snap.open) { const r = await c.close(); if (!r.ok) return r; }
      const r = await remote.putStory(story.id, story, null);
      if (!r.ok) return err(r.message);
      finishOpen(story.id, story, r.updatedAt, []);
      return ok(undefined);
    },
    update(at, story) {
      if (!snap.open || snap.open.epoch !== at) return err('The lab story is no longer open.');
      dirty = true;
      set({ ...snap.open, story, save: { state: 'unsaved' } });
      schedule();
      return ok(undefined);
    },
    async flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      const r = await save();
      await flushLog();
      return r;
    },
    async putMedia(at, file) {
      const o = snap.open;
      if (!o || o.epoch !== at) return err('The lab story is no longer open.');
      if (file.size > MAX_MEDIA_BYTES) return err('Images must be 8 MB or smaller.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const kind = sniffImage(bytes);
      if (!kind.ok) return err(kind.reason);
      const id = randomHex(16);
      const r = await remote.putMedia(o.id, id, bytes);
      if (!r.ok) return err(r.status === 413 ? LAB_FULL_NOTE : r.message);
      if (snap.open?.epoch !== at) return err('The lab story is no longer open.');
      media.add(id);
      return ok(id);
    },
    releaseMedia(at, ids) {
      const o = snap.open;
      if (!o || o.epoch !== at) return err('The lab story is no longer open.');
      const refs = collectMediaRefs(o.story);
      let n = 0;
      for (const id of ids) {
        if (!media.has(id) || refs.has(id)) continue;
        media.delete(id);
        void remote.deleteMedia?.(o.id, id);
        n++;
      }
      return ok(n);
    },
    mediaUrl(id) { return snap.open ? remote.mediaUrl(snap.open.id, id) : null; },
    async reloadOpen() {
      const o = snap.open;
      if (!o) return err('No lab story is open.');
      const r = await load(o.id);
      if (!r.ok) return r;
      if (timer) { clearTimeout(timer); timer = null; }
      finishOpen(o.id, r.value.story, r.value.updatedAt, r.value.media);
      return ok(undefined);
    },
    async check() {
      const o = snap.open;
      if (!o || o.newer || saving) return;
      const r = await remote.getStory(o.id);
      if (r.ok && r.updatedAt > base && snap.open?.epoch === o.epoch) patch((x) => ({ ...x, newer: true }));
    },
    async close() {
      if (!snap.open) return ok(undefined);
      const r = await c.flush();
      if (!r.ok && !snap.open?.newer) return r;
      epoch++;
      dirty = false;
      set(null);
      return ok(undefined);
    },
    note(event) {
      if (!snap.open) return;
      queue.push(event);
      if (queue.length >= 100) void flushLog();
      else if (!logTimer) logTimer = setTimeout(() => { logTimer = null; void flushLog(); }, logDelay);
    },
    flushLog,
  };
  return c;
}
