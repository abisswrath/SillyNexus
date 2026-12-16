import { createVault, unlockVault, updateVault } from './vaultCrypto.ts';
import { parseEnvelope, serializeEnvelope, type VaultEnvelope } from './vaultEnvelope.ts';

export interface LocalPreset { envelope: string | null; updatedAt: number | null; base: number | null; removed: boolean }
export type ServerPreset = { kind: 'none'; deletedAt?: number } | { kind: 'some'; envelope: string; updatedAt: number };
export interface SyncDecision { action: 'noop' | 'take' | 'upload' | 'delete' | 'clear'; replaced?: boolean }
export interface SyncResult { ok: boolean; offline?: boolean; replaced?: boolean }
export interface PresetStatus { set: boolean; updatedAt: number | null; pending: boolean }
const empty = (): LocalPreset => ({ envelope: null, updatedAt: null, base: null, removed: false });

export function decideSync(local: LocalPreset, server: ServerPreset): SyncDecision {
  const dirty = local.envelope !== null && local.updatedAt !== local.base;
  if (local.removed) {
    if (server.kind === 'none') return { action: 'clear' };
    return server.updatedAt === local.base ? { action: 'delete' } : { action: 'take', replaced: true };
  }
  if (local.envelope === null) return server.kind === 'some' ? { action: 'take' } : { action: 'noop' };
  if (server.kind === 'none') return dirty || server.deletedAt === undefined ? { action: 'upload' } : { action: 'clear' };
  if (server.updatedAt === local.base) return dirty ? { action: 'upload' } : { action: 'noop' };
  if (server.updatedAt === local.updatedAt) return { action: 'noop' };
  return dirty ? { action: 'take', replaced: true } : { action: 'take' };
}

interface PresetConfig<T> {
  id: 'extra-prompt' | 'saved-protagonist';
  title: string;
  storageKey: string;
  pack(value: T): string;
  unpack(text: string): T;
}

/** One independent password, envelope, local sync base and in-flight sync per library preset. */
export function createProtectedPreset<T>(config: PresetConfig<T>) {
  const { id, title, storageKey } = config;
  const listeners = new Set<() => void>();
  const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
  const changed = () => listeners.forEach(f => f());
  const parse = (text: string | null) => {
    const p = text ? parseEnvelope(text) : null;
    return p?.ok && p.envelope.story.id === id ? p.envelope : null;
  };
  function loadLocal(): LocalPreset {
    try {
      const v: Partial<LocalPreset> | null = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (!v || typeof v !== 'object') return empty();
      const envelope = typeof v.envelope === 'string' && parse(v.envelope) ? v.envelope : null;
      return { envelope, updatedAt: envelope && typeof v.updatedAt === 'number' ? v.updatedAt : null,
        base: typeof v.base === 'number' ? v.base : null, removed: !envelope && v.removed === true };
    } catch { return empty(); } // Storage may be unavailable in an insecure/private browsing context.
  }
  function save(l: LocalPreset) {
    if (!l.envelope && !l.removed && l.base === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, JSON.stringify(l));
    changed();
  }
  const status = (): PresetStatus => {
    const l = loadLocal();
    return { set: l.envelope !== null, updatedAt: l.updatedAt, pending: l.removed || (!!l.envelope && l.updatedAt !== l.base) };
  };
  function requireEnvelope(l: LocalPreset) {
    const env = parse(l.envelope);
    if (!env) throw new Error(`No ${title.toLowerCase()} is set.`);
    return env;
  }
  function checkUnchanged(prior: LocalPreset) {
    const current = loadLocal();
    if (current.envelope !== prior.envelope || current.removed !== prior.removed) throw new Error(`The ${title.toLowerCase()} changed. Open it again.`);
    return current;
  }
  const remember = (env: VaultEnvelope, prior: LocalPreset) => save({ base: checkUnchanged(prior).base,
    envelope: serializeEnvelope(env), updatedAt: env.story.updatedAt, removed: false });
  async function set(value: T, password: string) {
    const prev = loadLocal();
    if (prev.envelope) throw new Error(`A protected ${title.toLowerCase()} already exists. Unlock it to make changes.`);
    const now = Math.max(Date.now(), (prev.base ?? 0) + 1);
    const { envelope } = await createVault({ id, title, createdAt: now, updatedAt: now }, config.pack(value), [], password);
    remember(envelope, prev);
  }
  async function read(password: string) {
    const prior = loadLocal();
    const { storyText } = await unlockVault(requireEnvelope(prior), password);
    checkUnchanged(prior);
    return config.unpack(storyText);
  }
  async function edit(password: string, value: T, newPassword?: string) {
    const prior = loadLocal(), env = requireEnvelope(prior);
    const { key } = await unlockVault(env, password);
    const meta = { id, title, createdAt: env.story.createdAt, updatedAt: Math.max(Date.now(), env.story.updatedAt + 1) };
    const text = config.pack(value);
    const next = newPassword ? (await createVault(meta, text, [], newPassword)).envelope : await updateVault(env, key, meta, text);
    remember(next, prior);
  }
  const remove = () => save({ ...empty(), base: loadLocal().base, removed: true });

  async function req(method: string, body?: unknown) {
    const res = await fetch(`/api/${id}`, { method, credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    const json: Record<string, unknown> = res.ok ? await res.json() : {};
    return { status: res.status, json };
  }
  function serverOf(code: number, json: Record<string, unknown>): ServerPreset | null {
    if (code !== 200 || json.ok !== true) return null;
    if (typeof json.envelope === 'string' && typeof json.updatedAt === 'number' && parse(json.envelope)?.story.updatedAt === json.updatedAt) {
      return { kind: 'some', envelope: json.envelope, updatedAt: json.updatedAt };
    }
    if (json.envelope !== null) return null;
    return typeof json.deletedAt === 'number' && Number.isFinite(json.deletedAt) ? { kind: 'none', deletedAt: json.deletedAt } : { kind: 'none' };
  }
  let running: Promise<SyncResult> | null = null;
  let rerun = false;
  async function run(): Promise<SyncResult> {
    let replaced = false;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const got = await req('GET'), server = serverOf(got.status, got.json);
        if (!server) return { ok: false, offline: true };
        const local = loadLocal(), d = decideSync(local, server);
        if (d.replaced) replaced = true;
        if (d.action === 'noop') {
          if (server.kind === 'some' && local.base !== server.updatedAt && local.updatedAt === server.updatedAt) save({ ...local, base: server.updatedAt });
          return { ok: true, replaced };
        }
        if (d.action === 'clear') { save(empty()); return { ok: true, replaced }; }
        if (d.action === 'take' && server.kind === 'some') {
          save({ envelope: server.envelope, updatedAt: server.updatedAt, base: server.updatedAt, removed: false }); return { ok: true, replaced };
        }
        const upload = d.action === 'upload';
        const base = server.kind === 'some' ? server.updatedAt : null;
        const r = await req(upload ? 'PUT' : 'DELETE', upload ? { envelope: local.envelope, base } : { base });
        if (r.status === 412) continue;
        if (r.status !== 200 || r.json.ok !== true) return { ok: false, offline: r.status >= 500 || r.status === 401 };
        const current = loadLocal();
        if (current.envelope === local.envelope && current.removed === local.removed) {
          save(upload ? { ...local, base: local.updatedAt } : empty()); return { ok: true, replaced };
        }
        // A later edit/remove in this browser wins over an older PUT/DELETE acknowledgment.
        save({ ...current, base: upload ? local.updatedAt : null });
      }
      return { ok: false };
    } catch { return { ok: false, offline: true }; } // Offline or unavailable server: keep the sealed local change.
  }
  const sync = (): Promise<SyncResult> => {
    if (running) {
      rerun = true;
      return running;
    }
    running = (async (): Promise<SyncResult> => {
      try {
        let result: SyncResult = { ok: true };
        let replaced = false;
        do {
          rerun = false;
          result = await run();
          if (result.replaced) replaced = true;
        } while (rerun);
        return replaced && !result.replaced ? { ...result, replaced: true } : result;
      } finally {
        running = null;
      }
    })();
    return running;
  };
  return { loadLocal, status, subscribe, set, read, edit, remove, sync };
}
