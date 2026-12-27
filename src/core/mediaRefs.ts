/**
 * Schema-aware media reference walker shared by both browser storage/sync and server plain-library GC.
 * Never scrapes arbitrary JSON strings (such as telemetry trace IDs or user prose), and always includes
 * turn/swipe snapshot portraits so server GC never deletes an image still referenced by undo/swipe history.
 */
import { LEGACY_MEDIA_ID_RE } from './vaultEnvelope.ts';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function collectStoryMediaRefs(
  story: unknown,
  idPattern: RegExp = LEGACY_MEDIA_ID_RE,
): Set<string> {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === 'string' && idPattern.test(v)) out.add(v);
  };
  if (!isObj(story)) return out;

  add(story.cover);

  const visitCast = (cast: unknown) => {
    if (!Array.isArray(cast)) return;
    for (const c of cast) if (isObj(c)) add(c.portrait);
  };

  visitCast(story.cast);

  if (Array.isArray(story.backgrounds)) {
    for (const b of story.backgrounds) if (isObj(b)) add(b.media);
  }
  if (Array.isArray(story.foregrounds)) {
    for (const f of story.foregrounds) if (isObj(f)) add(f.media);
  }

  if (Array.isArray(story.turns)) {
    for (const t of story.turns) {
      if (!isObj(t)) continue;
      if (isObj(t.snapshot)) visitCast(t.snapshot.cast);
      if (Array.isArray(t.swipes)) {
        for (const sw of t.swipes) {
          if (isObj(sw) && isObj(sw.after)) visitCast(sw.after.cast);
        }
      }
    }
  }

  // Runs that are not open list their images beside the compressed data.
  if (Array.isArray(story.playthroughs)) {
    for (const p of story.playthroughs) if (isObj(p) && Array.isArray(p.media)) p.media.forEach(add);
  }

  return out;
}

/**
 * Remaps media IDs across every schema-defined image slot of a story (e.g. converting legacy 64-hex
 * SHA-256 media IDs to fresh 32-hex random IDs when migrating or importing into passwordless sync).
 */
export function remapStoryMediaIds<T>(story: T, map: ReadonlyMap<string, string>): T {
  if (!map.size || !isObj(story)) return story;
  const swap = <V>(v: V): V => (typeof v === 'string' && map.has(v) ? (map.get(v) as unknown as V) : v);
  const mapCast = (cast: unknown) =>
    Array.isArray(cast)
      ? cast.map((c) => (isObj(c) && typeof c.portrait === 'string' && map.has(c.portrait) ? { ...c, portrait: swap(c.portrait) } : c))
      : cast;

  const next: Record<string, unknown> = { ...story };
  if (typeof next.cover === 'string' && map.has(next.cover)) next.cover = swap(next.cover);
  if (Array.isArray(next.cast)) next.cast = mapCast(next.cast);
  if (Array.isArray(next.backgrounds)) {
    next.backgrounds = next.backgrounds.map((b) => (isObj(b) && typeof b.media === 'string' && map.has(b.media) ? { ...b, media: swap(b.media) } : b));
  }
  if (Array.isArray(next.foregrounds)) {
    next.foregrounds = next.foregrounds.map((f) => (isObj(f) && typeof f.media === 'string' && map.has(f.media) ? { ...f, media: swap(f.media) } : f));
  }
  if (Array.isArray(next.playthroughs)) {
    next.playthroughs = next.playthroughs.map((p) => (isObj(p) && Array.isArray(p.media) ? { ...p, media: p.media.map(swap) } : p));
  }
  if (isObj(next.packageBase) && isObj(next.packageBase.media)) {
    next.packageBase = { ...next.packageBase, media: Object.fromEntries(Object.entries(next.packageBase.media).map(([slot, id]) => [slot, swap(id)])) };
  }
  if (Array.isArray(next.turns)) {
    next.turns = next.turns.map((t) => {
      if (!isObj(t)) return t;
      let changed = false;
      const nt: Record<string, unknown> = { ...t };
      if (isObj(t.snapshot) && Array.isArray(t.snapshot.cast)) {
        const mc = mapCast(t.snapshot.cast);
        nt.snapshot = { ...t.snapshot, cast: mc };
        changed = true;
      }
      if (Array.isArray(t.swipes)) {
        nt.swipes = t.swipes.map((sw) => {
          if (!isObj(sw) || !isObj(sw.after) || !Array.isArray(sw.after.cast)) return sw;
          changed = true;
          return { ...sw, after: { ...sw.after, cast: mapCast(sw.after.cast) } };
        });
      }
      return changed ? nt : t;
    });
  }
  return next as T;
}
