import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { libraryCoverProblem, libraryCoversEnabled, libraryCoversSupported, readLibraryCover, setLibraryCoversEnabled, subscribeLibraryCovers } from '../core/libraryCovers.ts';
import './LibraryCover.css';

type Preview = { id: string; updatedAt: number; url: string | null; failed?: boolean };

export function LibraryCover({ id, updatedAt, title, canPreview }: { id: string; updatedAt: number; title: string; canPreview: boolean }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const releaseRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!canPreview) { setPreview(null); return; }
    let active = true;
    let request = 0;
    let url: string | null = null;
    const release = () => { if (url) URL.revokeObjectURL(url); url = null; };
    releaseRef.current = release;
    const load = async () => {
      const current = ++request;
      if (!libraryCoversEnabled()) { release(); setPreview(null); return; }
      try {
        const blob = await readLibraryCover(id, updatedAt);
        if (!active || current !== request || !libraryCoversEnabled()) return;
        release();
        url = blob ? URL.createObjectURL(blob) : null;
        setPreview({ id, updatedAt, url });
      } catch {
        if (active && current === request) { release(); setPreview({ id, updatedAt, url: null, failed: true }); }
      }
    };
    const unsubscribe = subscribeLibraryCovers(changed => {
      if (changed === null || changed === id) { setPreview(null); void load(); }
    });
    void load();
    return () => { active = false; unsubscribe(); release(); releaseRef.current = () => {}; };
  }, [id, updatedAt, canPreview]);

  const current = canPreview && preview?.id === id && preview.updatedAt === updatedAt ? preview : null;
  if (current?.url) return <img className="jacket-art" src={current.url} alt="" decoding="async" loading="lazy"
    data-testid="library-cover-preview" onError={() => { releaseRef.current(); setPreview({ id, updatedAt, url: null, failed: true }); }} />;
  const words = title.trim().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean);
  const initials = [words[0], words.length > 1 ? words[words.length - 1] : ''].map(w => [...(w || '')][0] || '').join('').toLocaleUpperCase();
  const tone = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) % 4;
  return <span className={`jacket-bookplate tone-${tone}`} aria-hidden="true" title={current?.failed ? 'Cover preview unavailable on this browser' : undefined}>
    <svg viewBox="0 0 120 180" preserveAspectRatio="none" focusable="false" aria-hidden="true">
      <path d="M11 0v180 M14 0v180 M23 12h86v156H23z" />
      <path d="m23 44 31-32m24 0 31 32m0 92-31 32H54l-31-32 M32 26h12m44 128h12" />
      <path className="plate-emblem" d="m66 39 3 6-3 6-3-6z M66 52v9m-4-4h8 M50 135h32" />
    </svg>
    <span className="jacket-monogram">{initials || '◇'}</span>
  </span>;
}

export function LibraryCoverSetting() {
  const on = useSyncExternalStore(subscribeLibraryCovers, libraryCoversEnabled, () => false);
  const problem = useSyncExternalStore(subscribeLibraryCovers, libraryCoverProblem, () => null);
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const help = useId();
  const change = async (enabled: boolean) => {
    setPending(enabled); setError(false);
    try { await setLibraryCoversEnabled(enabled); }
    catch { if (mountedRef.current) setError(true); }
    finally { if (mountedRef.current) setPending(null); }
  };
  return <div className="library-cover-setting" aria-busy={pending !== null}>
    <label className="switch"><input type="checkbox" checked={(pending ?? on) && libraryCoversSupported()} disabled={pending !== null || !libraryCoversSupported()} aria-describedby={help}
      onChange={e => void change(e.target.checked)} /><span>Show cover previews on this browser</span></label>
    <details className="library-privacy"><summary>About cover previews</summary>
      <p id={help} className="hint">Anyone using this library here can see the thumbnails without a story password. They do not sync. Open older stories once to add their covers; turn this off to remove the previews.</p>
    </details>
    {(error || problem) && <p className="warn-text" role="alert">{problem ?? 'Could not update cover previews. Check that this browser allows site storage and try again.'}</p>}
  </div>;
}
