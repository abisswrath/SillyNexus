import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Background, Foreground, Story } from '../core/types.ts';
import { mediaUrl } from '../core/media.ts';
import { putUploadedImage } from '../core/imageOptimize.ts';
import { storyMedia } from '../core/storage.ts';
import { MAX_MEDIA_COUNT_V2, MAX_MEDIA_TOTAL_BYTES_V2 } from '../core/vaultEnvelope.ts';
import { Thumb, UploadButton } from './common.tsx';
import { BACKGROUND_LIMITS, FOREGROUND_LIMITS, describeItem, labelKey, matchCharacter, planImport, type ImportItem, type Limits, type Slot } from './galleryImport.ts';

/** Tracks the current story id and mount state so async work started for one story never lands in another. */
function useStoryGuard(storyId: string) {
  const idRef = useRef(storyId);
  idRef.current = storyId;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (startId: string) => alive.current && idRef.current === startId;
}

const sizeCache = new Map<string, number>();
const MAX_SIZE_CACHE = 500;

/** Sums the stored size of the story's images. `complete` is false while a size is still unknown. */
function useStoryBytes(ids: string[]): { bytes: number; complete: boolean } {
  const [, tick] = useState(0);
  const key = ids.join(',');
  useEffect(() => {
    let live = true;
    void (async () => {
      let changed = false;
      for (const id of ids) {
        if (sizeCache.has(id)) continue;
        try {
          const url = await mediaUrl(id);
          if (!url) continue;
          const bytes = (await (await fetch(url)).blob()).size;
          if (sizeCache.size >= MAX_SIZE_CACHE) {
            const first = sizeCache.keys().next().value;
            if (first !== undefined) sizeCache.delete(first);
          }
          sizeCache.set(id, bytes);
          changed = true;
        } catch {
          // Do not cache transient lookup failures permanently.
        }
      }
      if (live && changed) tick((n) => n + 1);
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const sizes = ids.map((id) => sizeCache.get(id) ?? -1);
  return { bytes: sizes.reduce((a, n) => a + Math.max(0, n), 0), complete: sizes.every((n) => n >= 0) };
}

function size(bytes: number): string {
  const gb = 1024 * 1024 * 1024;
  if (bytes >= gb) return `${(bytes / gb).toFixed(bytes % gb === 0 ? 0 : 1)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function StorageMeter({ story }: { story: Story }) {
  const ids = [...storyMedia(story)];
  const { bytes, complete } = useStoryBytes(ids);
  const share = Math.min(1, bytes / MAX_MEDIA_TOTAL_BYTES_V2);
  const nearly = complete && share >= 0.8;
  const countNearly = ids.length >= MAX_MEDIA_COUNT_V2 * 0.9;
  return (
    <div className="g-meter">
      <div className="g-meter-bar" aria-hidden="true">
        <span className={nearly ? 'hot' : ''} style={{ transform: `scaleX(${Math.round(share * 100) / 100})` }} />
      </div>
      <p className="hint" data-testid="storage-meter">
        {complete ? `${size(bytes)} of ${size(MAX_MEDIA_TOTAL_BYTES_V2)} used` : 'Measuring image storage…'} · {ids.length} {ids.length === 1 ? 'image' : 'images'}
      </p>
      {(nearly || countNearly) && (
        <p className="warn" role="status">
          This story is close to its image storage limit. Remove images you no longer use, or keep "Optimise uploaded images" on in Settings.
        </p>
      )}
    </div>
  );
}

interface BulkProps {
  label: string;
  hint?: string;
  storyId: string;
  slots: Slot[];
  limits: Limits;
  onApply: (slots: Slot[], items: ImportItem[]) => void;
  onReleased: (ids: string[]) => void;
}

const LIMIT_REASON = /storage limit/i;

/**
 * Multi-file drop area. Plans placement first (capacity, collisions) so rejected files are never written,
 * stores accepted files with progress, then applies the plan against the latest slots and reports every file.
 */
function BulkDrop({ label, hint, storyId, slots, limits, onApply, onReleased }: BulkProps) {
  const ref = useRef<HTMLInputElement>(null);
  const latest = useRef({ slots, onApply, onReleased });
  latest.current = { slots, onApply, onReleased };
  const current = useStoryGuard(storyId);
  const [over, setOver] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<ImportItem[]>([]);
  const take = async (list: FileList | File[]) => {
    const files = [...list];
    if (!files.length || progress) return;
    const startId = storyId;
    setResults([]);
    const pre = planImport(files.map((f) => ({ name: f.name, media: 'pending' })), latest.current.slots, limits);
    const rejected: ImportItem[] = pre.items.filter((i) => i.kind === 'rejected');
    const stored: { name: string; media: string }[] = [];
    const todo = files.filter((_, i) => pre.items[i]!.kind !== 'rejected');
    setProgress({ done: 0, total: todo.length });
    let full = '';
    for (const f of todo) {
      // Stop as soon as the story changes or the gallery closes, so no file is written into another story.
      if (!current(startId)) {
        setProgress(null);
        return;
      }
      if (full) {
        rejected.push({ name: f.name, kind: 'rejected', label: '', reason: full });
      } else {
        const r = await putUploadedImage(f);
        if (r.ok) stored.push({ name: f.name, media: r.id });
        else {
          rejected.push({ name: f.name, kind: 'rejected', label: '', reason: r.reason });
          if (LIMIT_REASON.test(r.reason)) full = r.reason;
        }
      }
      setProgress((p) => (p ? { ...p, done: p.done + 1 } : p));
    }
    if (!current(startId)) {
      setProgress(null);
      return;
    }
    const fin = planImport(stored, latest.current.slots, limits);
    const orphan = stored.filter((_, i) => fin.items[i]!.kind === 'rejected').map((s) => s.media);
    const items = fin.items.map((it, i) => ({ ...it, name: stored[i]!.name }));
    if (stored.length > orphan.length) latest.current.onApply(fin.slots, items);
    if (orphan.length) latest.current.onReleased(orphan);
    setResults([...rejected, ...items]);
    setProgress(null);
  };
  const bad = results.filter((r) => r.kind === 'rejected');
  const good = results.filter((r) => r.kind !== 'rejected');
  return (
    <div
      className={`dropzone${over ? ' over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void take(e.dataTransfer.files);
      }}
    >
      <button type="button" className="dz-btn" disabled={!!progress} onClick={() => ref.current?.click()}>
        <span className="dz-plus" aria-hidden="true">+</span>
        <span>{progress ? `Adding ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…` : label}</span>
        {hint && !progress && <span className="hint">{hint}</span>}
      </button>
      {progress && (
        <div className="dz-progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label="Upload progress">
          <span style={{ transform: `scaleX(${progress.total ? progress.done / progress.total : 0})` }} />
        </div>
      )}
      <input
        ref={ref}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(e) => {
          const f = e.target.files;
          if (f) void take([...f]);
          e.target.value = '';
        }}
      />
      {results.length > 0 && (
        <div className="dz-summary">
          <p role="status">
            {good.length} added{bad.length > 0 && <> · <span className="warn">{bad.length} skipped</span></>}
          </p>
          <details open={bad.length > 0}>
            <summary>Details</summary>
            {good.length > 0 && (
              <ul className="hint dz-results">
                {good.map((r, i) => <li key={i}>{describeItem(r)}</li>)}
              </ul>
            )}
            {bad.length > 0 && (
              <ul className="warn dz-errors" role="alert">
                {bad.map((r, i) => <li key={i}>{describeItem(r)}</li>)}
              </ul>
            )}
          </details>
        </div>
      )}
    </div>
  );
}

/** Single-image drop area (cover). Ignores results that arrive after the story changed. */
function DropZone({ label, hint, onStored, storyId }: { label: string; hint?: string; onStored: (id: string) => void; storyId: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const current = useStoryGuard(storyId);
  const latest = useRef(onStored);
  latest.current = onStored;
  const take = async (list: FileList | File[]) => {
    const f = [...list][0];
    if (!f) return;
    const startId = storyId;
    setBusy(true);
    const r = await putUploadedImage(f);
    if (!current(startId)) return;
    setBusy(false);
    setErrors(r.ok ? [] : [`${f.name}: ${r.reason}`]);
    if (r.ok) latest.current(r.id);
  };
  return (
    <div
      className={`dropzone${over ? ' over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void take(e.dataTransfer.files);
      }}
    >
      <button type="button" className="dz-btn" disabled={busy} onClick={() => ref.current?.click()}>
        <span className="dz-plus" aria-hidden="true">+</span>
        <span>{busy ? 'Saving…' : label}</span>
        {hint && <span className="hint">{hint}</span>}
      </button>
      <input
        ref={ref}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(e) => {
          const f = e.target.files;
          if (f) void take([...f]);
          e.target.value = '';
        }}
      />
      {errors.length > 0 && (
        <ul className="warn dz-errors" role="alert">
          {errors.map((er, i) => <li key={i}>{er}</li>)}
        </ul>
      )}
    </div>
  );
}

/** Label editor that commits on blur or Enter; shows the whole label, wrapped, so long names are never cut off. */
function LabelInput({ value, onCommit, max, aria }: { value: string; onCommit: (v: string) => string | void; max: number; aria: string }) {
  const [v, setV] = useState(value);
  const [prev, setPrev] = useState(value);
  const [err, setErr] = useState('');
  if (prev !== value) {
    setPrev(value);
    setV(value);
    setErr('');
  }
  const commit = () => {
    const next = labelKey(v).slice(0, max).trim();
    if (next && next !== value) {
      const problem = onCommit(next);
      if (problem) {
        setErr(problem);
        setV(value);
      } else setErr('');
    } else {
      setV(value);
      setErr(next ? '' : 'A name is required.');
    }
  };
  return (
    <>
      <textarea
        className="tile-label"
        rows={2}
        value={v}
        maxLength={max}
        title={value}
        aria-label={aria}
        onChange={(e) => setV(e.target.value.replace(/\n/g, ' '))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            (e.target as HTMLTextAreaElement).blur();
          }
          if (e.key === 'Escape') {
            setV(value);
            setErr('');
          }
        }}
      />
      {err && <span className="warn" role="alert">{err}</span>}
    </>
  );
}

interface TileProps {
  label: string;
  media: string;
  alt: string;
  on?: boolean;
  flash?: boolean;
  dataFg?: string;
  className?: string;
  imgClass?: string;
  onToggle?: () => void;
  rename: { aria: string; max: number; commit: (to: string) => string | void } | { fixed: string };
  extra?: ReactNode;
  onReplace: (id: string) => void;
  onRemove: () => void;
  removeAria: string;
}

/** One uniform gallery tile (2:3, or 3:4 for cast covers): thumbnail, full wrapping label, and 44px actions. */
function Tile(p: TileProps) {
  return (
    <li className={`tile${p.on ? ' on' : ''}${p.flash ? ' flash' : ''} ${p.className ?? ''}`} data-fg={p.dataFg}>
      <div className="tile-frame">
        {p.media ? <Thumb id={p.media} alt={p.alt} className={`tile-img ${p.imgClass ?? ''}`} /> : <span className="tile-img empty-thumb" aria-hidden="true" />}
        {p.on && <span className="tile-badge">On stage</span>}
      </div>
      <div className="tile-body">
        {'fixed' in p.rename
          ? <span className="tile-name">{p.rename.fixed}</span>
          : <LabelInput value={p.label} max={p.rename.max} aria={p.rename.aria} onCommit={p.rename.commit} />}
        {p.extra}
        <div className="tile-actions">
          {p.onToggle && (
            <button type="button" className="ghost small-btn" aria-pressed={!!p.on} onClick={p.onToggle}>
              {p.on ? 'Stop showing' : 'Show now'}
            </button>
          )}
          <UploadButton label={p.media ? 'Replace' : 'Add image'} onStored={p.onReplace} />
          <button type="button" className="ghost small-btn danger-text" aria-label={p.removeAria} onClick={p.onRemove}>Remove</button>
        </div>
      </div>
    </li>
  );
}

interface Props {
  story: Story;
  update: (f: (s: Story) => Story) => void;
  /** Called with media ids no longer referenced by this story so the app can offer cleanup. */
  onReleased: (ids: string[]) => void;
  /** A foreground label to scroll to and highlight (opened from the scene). */
  focus?: string;
}

export function GalleryPanel({ story, update, onReleased, focus }: Props) {
  const sid = story.id;
  const current = useStoryGuard(sid);
  const root = useRef<HTMLDivElement>(null);
  const [flash, setFlash] = useState<string | undefined>();
  useEffect(() => {
    if (!focus) return;
    const el = [...(root.current?.querySelectorAll<HTMLElement>('[data-fg]') ?? [])].find((n) => n.dataset.fg === focus);
    if (!el) return;
    el.scrollIntoView?.({ block: 'center' });
    setFlash(focus);
    const t = setTimeout(() => setFlash(undefined), 2200);
    return () => clearTimeout(t);
  }, [focus]);
  const cast = [...story.cast].sort((a, b) => Number(a.isPlayer) - Number(b.isPlayer));
  const npcNames = story.cast.filter((c) => !c.isPlayer).map((c) => c.name);
  /** Wraps a single-image callback so a result stored for another story is ignored. */
  const guarded = (fn: (id: string) => void) => (id: string) => {
    if (current(sid)) fn(id);
  };
  const activeBg = story.scene.background;
  const activeFg = story.scene.foreground;
  const setBackgrounds = (f: (b: Background[]) => Background[]) => update((s) => ({ ...s, backgrounds: f(s.backgrounds) }));
  const setForegrounds = (f: (b: Foreground[]) => Foreground[]) => update((s) => ({ ...s, foregrounds: f(s.foregrounds) }));

  return (
    <div className="gallery" ref={root}>
      <p className="hint gallery-intro">
        Covers and backgrounds use a 2:3 frame; character portraits use 3:4. Foreground sprites keep their full canvas and transparency. The model receives labels only, never image files.
        Use transparent PNG or WebP for foregrounds. {story.backgrounds.length} backgrounds · {story.foregrounds.length} foregrounds.
      </p>
      <StorageMeter story={story} />

      <section className="g-section" aria-labelledby="g-cover">
        <h3 id="g-cover">Story cover</h3>
        <div className="cover-row">
          <div className="cover-frame">
            {story.cover ? <Thumb id={story.cover} alt={`Cover of ${story.title}`} className="cover-img" /> : <span className="cover-empty">{story.title}</span>}
          </div>
          <div className="stack">
            <DropZone storyId={sid} label={story.cover ? 'Replace cover' : 'Add a cover'} hint="Drop an image or choose a file." onStored={(id) => {
              const old = story.cover;
              update((s) => ({ ...s, cover: id }));
              if (old) onReleased([old]);
            }} />
            {story.cover && (
              <button type="button" className="ghost sm danger-text" onClick={() => {
                const old = story.cover;
                update((s) => ({ ...s, cover: undefined }));
                if (old) onReleased([old]);
              }}>
                Remove cover
              </button>
            )}
          </div>
        </div>
      </section>

      <section className="g-section" aria-labelledby="g-chars">
        <h3 id="g-chars">Character covers</h3>
        <p className="hint">One image per character, used on cast cards and as a fallback. Foregrounds are separate and live below.</p>
        {cast.length === 0 && <p className="empty">No characters yet. Add them in Overview → Protagonist &amp; cast.</p>}
        <ul className="tile-grid">
          {cast.map((c) => (
            <Tile
              key={c.id}
              label={c.name}
              media={c.portrait ?? ''}
              alt={`${c.name} cover`}
              className="char-tile"
              rename={{ fixed: `${c.name}${c.isPlayer ? ' · you' : ''}` }}
              removeAria={`Remove ${c.name}'s cover`}
              onReplace={guarded((id) => {
                const old = c.portrait;
                update((s) => ({ ...s, cast: s.cast.map((x) => (x.id === c.id ? { ...x, portrait: id } : x)) }));
                if (old) onReleased([old]);
              })}
              onRemove={() => {
                const old = c.portrait;
                update((s) => ({ ...s, cast: s.cast.map((x) => (x.id === c.id ? { ...x, portrait: undefined } : x)) }));
                if (old) onReleased([old]);
              }}
            />
          ))}
        </ul>
      </section>

      <section className="g-section" aria-labelledby="g-bg">
        <h3 id="g-bg">Backgrounds</h3>
        <p className="hint">The media picker chooses by these labels. Show one now to place it behind the narration.</p>
        <BulkDrop storyId={sid} label="Add backgrounds" hint="Several at once; labels come from file names." slots={story.backgrounds.map((b) => ({ label: b.label, media: b.media }))} limits={BACKGROUND_LIMITS}
          onReleased={onReleased}
          onApply={(slots) => setBackgrounds(() => slots.map((x) => ({ label: x.label, media: x.media })))} />
        {story.backgrounds.length === 0 && <p className="empty">No backgrounds yet.</p>}
        <ul className="tile-grid">
          {story.backgrounds.map((b) => {
            const on = activeBg === b.label;
            return (
              <Tile
                key={b.label}
                label={b.label}
                media={b.media}
                alt={b.label}
                on={on}
                className="bg-tile"
                onToggle={() => update((s) => ({ ...s, scene: { ...s.scene, background: on ? undefined : b.label } }))}
                rename={{
                  aria: `Rename background ${b.label}`,
                  max: BACKGROUND_LIMITS.label,
                  commit: (to) => {
                    if (story.backgrounds.some((x) => x.label !== b.label && labelKey(x.label) === labelKey(to))) return `A background named "${to}" already exists.`;
                    update((s) => ({
                      ...s,
                      backgrounds: s.backgrounds.map((x) => (x.label === b.label ? { ...x, label: to } : x)),
                      scene: s.scene.background === b.label ? { ...s.scene, background: to } : s.scene,
                    }));
                  },
                }}
                removeAria={`Remove background ${b.label}`}
                onReplace={guarded((id) => {
                  setBackgrounds((all) => all.map((x) => (x.label === b.label ? { ...x, media: id } : x)));
                  if (b.media) onReleased([b.media]);
                })}
                onRemove={() => {
                  update((s) => ({
                    ...s,
                    backgrounds: s.backgrounds.filter((x) => x.label !== b.label),
                    scene: s.scene.background === b.label ? { ...s.scene, background: undefined } : s.scene,
                  }));
                  if (b.media) onReleased([b.media]);
                }}
              />
            );
          })}
        </ul>
      </section>

      <section className="g-section" aria-labelledby="g-fg">
        <h3 id="g-fg">Foregrounds</h3>
        <p className="hint">Characters, props or effects shown over the background, one at a time. Start a file name with a character's name (mira_smile.png) to link it automatically.</p>
        <BulkDrop storyId={sid} label="Add foregrounds" hint="Several at once; labels come from file names." slots={story.foregrounds.map((f) => ({ label: f.label, media: f.media }))} limits={FOREGROUND_LIMITS}
          onReleased={onReleased}
          onApply={(slots, items) => setForegrounds((all) => slots.map((x) => {
            const old = all.find((f) => f.label === x.label);
            if (old) return { ...old, media: x.media };
            const from = items.find((i) => i.label === x.label)?.name ?? '';
            const character = matchCharacter(from, npcNames);
            return { label: x.label, media: x.media, ...(character ? { character } : {}) };
          }))} />
        {story.foregrounds.length === 0 && <p className="empty">No foregrounds yet.</p>}
        <ul className="tile-grid">
          {story.foregrounds.map((f) => {
            const on = activeFg === f.label;
            return (
              <Tile
                key={f.label}
                label={f.label}
                media={f.media}
                alt={f.label}
                on={on}
                flash={flash === f.label}
                dataFg={f.label}
                className="fg-tile"
                imgClass="fg-img"
                onToggle={() => update((s) => ({ ...s, scene: { ...s.scene, foreground: on ? '' : f.label } }))}
                rename={{
                  aria: `Rename foreground ${f.label}`,
                  max: FOREGROUND_LIMITS.label,
                  commit: (to) => {
                    if (story.foregrounds.some((x) => x.label !== f.label && labelKey(x.label) === labelKey(to))) return `A foreground named "${to}" already exists.`;
                    update((s) => ({
                      ...s,
                      foregrounds: s.foregrounds.map((x) => (x.label === f.label ? { ...x, label: to } : x)),
                      scene: s.scene.foreground === f.label ? { ...s.scene, foreground: to } : s.scene,
                    }));
                  },
                }}
                extra={(
                  <label className="tile-link">
                    <span>Character</span>
                    <select
                      value={f.character && npcNames.includes(f.character) ? f.character : ''}
                      aria-label={`Character for foreground ${f.label}`}
                      onChange={(e) => {
                        const character = e.target.value;
                        setForegrounds((all) => all.map((x) => {
                          if (x.label !== f.label) return x;
                          const { character: _drop, ...rest } = x;
                          return character ? { ...rest, character } : rest;
                        }));
                      }}
                    >
                      <option value="">None</option>
                      {npcNames.map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                )}
                removeAria={`Remove foreground ${f.label}`}
                onReplace={guarded((id) => {
                  setForegrounds((all) => all.map((x) => (x.label === f.label ? { ...x, media: id } : x)));
                  if (f.media) onReleased([f.media]);
                })}
                onRemove={() => {
                  update((s) => ({
                    ...s,
                    foregrounds: s.foregrounds.filter((x) => x.label !== f.label),
                    scene: s.scene.foreground === f.label ? { ...s.scene, foreground: '' } : s.scene,
                  }));
                  if (f.media) onReleased([f.media]);
                }}
              />
            );
          })}
        </ul>
      </section>
    </div>
  );
}
