import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { PlayStyle, Story } from '../core/types.ts';
import { PlayStyleEditor } from './PlayStyleEditor.tsx';
import { DEFAULT_PLAY_STYLE } from '../core/playStyle.ts';
import { MAX_IMPORT_BYTES } from '../core/storage.ts';
import { isEnvelopeText, MAX_BUNDLE_BYTES } from '../core/vaultEnvelope.ts';
import type { ConflictCopy, ConflictPreview, VaultController, VaultEntry, VaultResult, VaultSnapshot } from '../core/vaultTypes.ts';
import { generateStorySecret, masterVault } from '../core/masterVault.ts';
import { Field } from './common.tsx';
import { ChangePasswordDialog, cleanupOrder, ConfirmDialog, ConflictDialog, copyLabel, legacySummary, MigrationDialog, SetPasswordDialog, UnlockDialog } from './VaultFlows.tsx';
import { emptySecret, NewPasswordFields, secretValid } from './VaultDialog.tsx';
import { MasterVaultBanner } from './MasterVaultPanel.tsx';
import { ImportPackageDialog } from './ImportPackageDialog.tsx';
import type { PreparedImport } from './ImportPackageDialog.tsx';
import { ExtraPromptOption, ExtraPromptPanel, noExtra } from './ExtraPromptPanel.tsx';
import { importMessage } from './ImportProgress.tsx';
import type { ExtraChoice } from './ExtraPromptPanel.tsx';
import { ProtagonistOption, ProtagonistPanel, noProtagonist } from './ProtagonistPanel.tsx';
import type { ProtagonistChoice } from './ProtagonistPanel.tsx';
import { applyProtagonist, protagonistPreset } from '../core/protagonist.ts';
import { LabSection } from './LabSection.tsx';
import { applyProtectedExtra } from '../core/extraPrompt.ts';
import { LibraryCover, LibraryCoverSetting } from './LibraryCover.tsx';
import { Icon } from './icons.tsx';
import './LibraryHome.css';

export interface StoriesProps {
  snap: VaultSnapshot;
  endpoint: string;
  controller: VaultController;
  buildStory: (title: string, premise: string, opening: string, media: boolean, style?: PlayStyle, protagonist?: string) => Story;
  /** The user's default play style, preselected for a new story. */
  playStyle?: PlayStyle;
  /** Shown above the shelf, e.g. the first-run connection card. */
  intro?: ReactNode;
  /** A protected story was opened or created; the host may close the panel. */
  onOpened: () => void;
  showRecoveryKey: (key: string, label: string) => void;
  /** Opens a password-less lab story. */
  onOpenLab?: (id: string) => void;
  /** Opens the integrated Story Studio. */
  onOpenStudio?: () => void;
  /** Locks any open story and wipes the Master Vault from RAM. */
  onLockVault?: () => Promise<void>;
  /** A generation is in flight: protected actions that would switch stories are disabled. */
  busy: boolean;
}

const KIT = `${import.meta.env.BASE_URL}story-authoring/`;

type Dialog =
  | { kind: 'unlock'; entry: VaultEntry }
  | { kind: 'duplicate' }
  | { kind: 'password' }
  | { kind: 'delete'; entry: VaultEntry }
  | { kind: 'readable'; entry: VaultEntry }
  | { kind: 'package'; file?: File; prepared?: PreparedImport }
  | { kind: 'migrate'; ids: string[] }
  | { kind: 'conflict'; conflict: ConflictCopy; preview: VaultResult<ConflictPreview> | null };

function storedLabel(e: VaultEntry): string {
  const where = e.stored === 'both' ? 'This device and server' : e.stored === 'server' ? 'Server only' : 'This device only';
  const sync = { synced: 'synced', pending: 'sync pending', conflict: 'sync conflict', failed: 'sync failed', 'device-only': '' }[e.sync];
  return sync ? `${where} · ${sync}` : where;
}

const date = (t: number) => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
/** Longest wait for the server's story list before an empty library is treated as a first run. */
const LIST_WAIT_MS = 10_000;

export function StoriesPanel(p: StoriesProps) {
  const { snap, controller: c } = p;
  const master = useSyncExternalStore(masterVault.subscribe, masterVault.getSnapshot);
  const [title, setTitle] = useState('');
  const [premise, setPremise] = useState('');
  const [opening, setOpening] = useState('');
  const [media, setMedia] = useState(true);
  const [style, setStyle] = useState<PlayStyle>(p.playStyle ?? DEFAULT_PLAY_STYLE);
  const [hero, setHero] = useState('');
  const [useMaster, setUseMaster] = useState(master.unlocked);
  const [secret, setSecret] = useState({ ...emptySecret });
  const [creating, setCreating] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [extra, setExtra] = useState<ExtraChoice>(noExtra);
  const [protagonist, setProtagonist] = useState<ProtagonistChoice>(noProtagonist);
  const [createError, setCreateError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [newOpen, setNewOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [dragging, setDragging] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const newPanel = useRef<HTMLDivElement>(null);
  useEffect(() => { setUseMaster(master.unlocked); }, [master.unlocked]);
  const disabled = !snap.secure || p.busy;
  const emptyHere = snap.ready && snap.library.length === 0 && snap.legacy.length === 0;
  // A new device starts empty: wait for the server's list before calling it a first run, or the form
  // would sit at the top and then jump below the stories the server returns (losing what was typed).
  const listing = emptyHere && snap.remote === 'on' && snap.sync.at === undefined && snap.sync.state !== 'failed';
  const [waitedForList, setWaitedForList] = useState(false);
  useEffect(() => {
    if (!listing) return;
    const t = setTimeout(() => setWaitedForList(true), LIST_WAIT_MS);
    return () => clearTimeout(t);
  }, [listing]);
  const waiting = listing && !waitedForList;
  const firstRun = emptyHere && !waiting;
  const unprotected = snap.legacy.filter((l) => !(l.protectedCopy && l.leftover === 'same'));
  const remoteOn = snap.remote === 'on';
  const open = snap.open;
  const close = () => setDialog(null);
  const fail = (r: VaultResult<unknown>) => (r.ok ? null : r.message);
  const canDrop = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: fine)').matches;

  const dropFile = async (f: File | undefined) => {
    if (!f) return;
    const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
    const zip = head[0] === 0x50 && head[1] === 0x4b;
    const json = /\.json$/i.test(f.name) || f.type === 'application/json' || head[0] === 0x7b || head[0] === 0x5b;
    const png = head[0] === 0x89 && head[1] === 0x50;
    if (!zip && !json && !png) { setNotes([]); return setMsg('Drop a .zip story package, a .json story file or a character card (.png or .json).'); }
    await doImport(f);
  };

  const doImport = async (f: File | undefined) => {
    if (!f) return;
    if (file.current) file.current.value = '';
    setNotes([]);
    const mb = (n: number) => Math.round(n / 1048576);
    if (/\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed') {
      setMsg(null);
      return setDialog({ kind: 'package', file: f });
    }
    if (/\.png$/i.test(f.name) || f.type === 'image/png') {
      try {
        setMsg('Reading the character card…');
        const { readCardImage } = await import('../core/storyPackage.ts');
        const r = await readCardImage(f, { endpoint: p.endpoint, playStyle: p.playStyle });
        if (!r.ok) { setMsg(r.reason); return setNotes(r.errors); }
        setMsg(null);
        return setDialog({ kind: 'package', prepared: { stories: r.stories, media: r.media, warnings: r.warnings } });
      } catch {
        return setMsg('The importer could not be loaded. Reload the page and try again.');
      }
    }
    if (f.size > MAX_BUNDLE_BYTES) return setMsg(`File is larger than ${mb(MAX_BUNDLE_BYTES)} MB.`);
    // Only protected bundles may exceed the readable-file limit: check the head before reading a large file.
    if (f.size > MAX_IMPORT_BYTES && !isEnvelopeText(await f.slice(0, 4096).text())) return setMsg(`File is larger than ${mb(MAX_IMPORT_BYTES)} MB.`);
    const text = await f.text();
    if (isEnvelopeText(text)) {
      const r = await c.importEncrypted(text);
      return setMsg(r.ok ? `Imported “${r.value.title}”. It is still protected by its own password.` : r.message);
    }
    try {
      const { parseStoryImport } = await import('../core/storyImport.ts');
      const r = parseStoryImport(text, undefined, p.endpoint, p.playStyle);
      if (!r.ok) { setMsg(r.reason); return setNotes(r.errors); }
      setMsg(null);
      setDialog({ kind: 'package', prepared: { stories: r.stories, media: r.media, warnings: r.warnings } });
    } catch {
      setMsg('The importer could not be loaded. Reload the page and try again.');
    }
  };

  const create = async () => {
    setCreating(true);
    setCreateError(null);
    const built = p.buildStory(title.trim() || 'Untitled story', premise, opening, media, style, protagonist.on ? '' : hero);
    let story = built;
    if (extra.on) {
      try {
        story = await applyProtectedExtra(built, extra.password);
      } catch (x) {
        setCreating(false);
        return setCreateError(x instanceof Error ? x.message : 'The extra storyteller prompt could not be read.');
      }
    }
    if (protagonist.on) {
      try {
        story = applyProtagonist(story, await protagonistPreset.read(protagonist.password));
      } catch (x) {
        setCreating(false);
        return setCreateError(x instanceof Error ? x.message : 'The saved protagonist could not be read.');
      }
    }
    const autoMaster = master.unlocked && useMaster;
    const password = autoMaster ? generateStorySecret() : secret.password;
    const r = await c.create({ story, password, recovery: autoMaster ? false : secret.recovery, open: true });
    if (r.ok && autoMaster) {
      try { await masterVault.putStorySecret(r.value.id, password, 'password'); }
      catch { setMsg('Story created, but its key could not be added to the Master Vault.'); }
    }
    setCreating(false);
    if (!r.ok) return setCreateError(r.message);
    setTitle(''); setPremise(''); setOpening(''); setHero(''); setStyle(p.playStyle ?? DEFAULT_PLAY_STYLE); setSecret({ ...emptySecret }); setExtra(noExtra); setProtagonist(noProtagonist); setNewOpen(false);
    if (r.value.recoveryKey) p.showRecoveryKey(r.value.recoveryKey, `It unlocks “${story.title}”.`);
    p.onOpened();
  };

  const download = (name: string, blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportOne = async (id: string) => {
    const r = await c.exportEncrypted(id);
    if (r.ok) { download(r.value.name, r.value.blob); setMsg('Exported an encrypted file. It needs the story password to open.'); }
    else setMsg(r.message);
  };
  const review = async (conflict: ConflictCopy) => {
    setDialog({ kind: 'conflict', conflict, preview: null });
    // an orphan's story key is gone with its story, so there is nothing to preview
    if (conflict.orphan && !conflict.readable) return;
    const preview = await c.previewConflict(conflict.name);
    setDialog((d) => (d?.kind === 'conflict' && d.conflict.name === conflict.name ? { ...d, preview } : d));
  };

  const form = (
    <form className="stack card" onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <h3>New story</h3>
      <Field label="Title"><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></Field>
      <Field label="Premise" hint="Who your character is, where the story starts, and what is at stake. This is sent to the model."><textarea rows={4} value={premise} onChange={(e) => setPremise(e.target.value)} /></Field>
      <Field label="Opening text (optional)" hint="Your own first passage. Leave empty to ask the narrator to open the scene."><textarea rows={3} value={opening} onChange={(e) => setOpening(e.target.value)} /></Field>
      <PlayStyleEditor label="How do you want to play?" value={style} onChange={setStyle} />
      {!protagonist.on && <Field label="Your character’s name (optional)" hint="Adds your character to the cast so the narrator knows who you play. Useful in first or third person. Add details later in Protagonist & cast."><input value={hero} maxLength={120} onChange={(e) => setHero(e.target.value)} /></Field>}
      <label className="switch">
        <input type="checkbox" checked={media} onChange={(e) => setMedia(e.target.checked)} />
        <span>AI background &amp; foreground picker</span>
      </label>
      <p className="hint">One separate text-only model request after each reply. Its model, prompt and cost are visible in Story settings. No images are generated.</p>
      <ExtraPromptOption value={extra} onChange={setExtra} disabled={disabled || creating} />
      <ProtagonistOption value={protagonist} onChange={setProtagonist} disabled={disabled || creating} />
      {master.unlocked && (
        <label className="switch">
          <input type="checkbox" checked={useMaster} onChange={(e) => setUseMaster(e.target.checked)} />
          <span>Protect automatically with Master Vault (unique 256-bit key)</span>
        </label>
      )}
      {!(master.unlocked && useMaster) && <NewPasswordFields value={secret} onChange={setSecret} showRecovery />}
      {createError && <p className="warn" role="alert">{createError}</p>}
      <button type="submit" disabled={disabled || creating || (!(master.unlocked && useMaster) && !secretValid(secret)) || (extra.on && !extra.password) || (protagonist.on && !protagonist.password)}>{creating ? 'Creating…' : 'Create story'}</button>
    </form>
  );

  const formReady = snap.ready && !waiting;
  const showForm = newOpen;
  const needle = query.trim().toLocaleLowerCase();
  const shown = needle ? snap.library.filter((s) => s.title.toLocaleLowerCase().includes(needle)) : snap.library;
  const count = snap.library.length;
  // With a few stories on the shelf, the most recently updated one gets a "continue" shortcut at the top.
  const recent = count >= 2 && !needle ? snap.library.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)) : undefined;
  const openEntry = (s: VaultEntry) => {
    if (open?.id === s.id) { p.onOpened(); return; }
    const saved = master.unlocked ? masterVault.getStorySecret(s.id) : null;
    if (saved) {
      setOpeningId(s.id);
      setMsg(null);
      void c.unlock(s.id, saved.secret, saved.kind).then((r) => {
        setOpeningId(null);
        if (r.ok) p.onOpened();
        else {
          setMsg(`Master Vault key did not unlock “${s.title}” (${r.message}). Enter its password to re-link it.`);
          setDialog({ kind: 'unlock', entry: s });
        }
      });
      return;
    }
    setDialog({ kind: 'unlock', entry: s });
  };
  const toggleNew = () => {
    const next = !newOpen;
    setNewOpen(next);
    if (next) requestAnimationFrame(() => newPanel.current?.querySelector<HTMLInputElement>('input')?.focus());
  };
  // Clicking a jacket is a pointer shortcut to the card's real, focusable primary button.
  const hitPrimary = (e: React.MouseEvent<HTMLElement>) => {
    const b = e.currentTarget.closest('li')?.querySelector<HTMLButtonElement>('button.library-primary');
    if (b && !b.disabled) { b.focus(); b.click(); }
  };

  return (
    <div className="stack vault-library library-home">
      {!snap.secure && (
        <p className="warn" role="alert" data-testid="insecure-notice">
          Protected stories need a secure connection: HTTPS, or this computer's localhost. This page was opened over an insecure address, so creating, unlocking and importing are disabled.
        </p>
      )}
      {p.intro}
      {snap.ready && !waiting && (
        <MasterVaultBanner
          secure={snap.secure}
          busy={p.busy}
          onLockAll={p.onLockVault ?? (async () => { masterVault.lock(); })}
          showRecoveryKey={p.showRecoveryKey}
        />
      )}
      <header className="library-head">
        <div className="library-heading">
          <h2 className="library-title">Library</h2>
          {snap.ready && count > 0 && <p className="library-count" aria-live="polite">{needle ? `${shown.length} of ${count}` : count} {count === 1 ? 'story' : 'stories'}</p>}
        </div>
        <div className="library-bar">
          {formReady && p.onOpenStudio && (
            <button type="button" className="library-new-toggle" disabled={disabled} onClick={p.onOpenStudio}>
              <Icon kind="studio" /><span className="btn-label">Story Studio</span>
            </button>
          )}
          {formReady && (!firstRun || newOpen) && (
            <button type="button" className={`ghost library-new-toggle${newOpen ? ' is-open' : ''}`} aria-expanded={newOpen} aria-controls="library-new" onClick={toggleNew}>
              <Icon kind={newOpen ? 'close' : 'plus'} /><span className="btn-label">{newOpen ? 'Close new story' : 'New story'}</span>
            </button>
          )}
          <div
            className={`library-import${dragging ? ' dragging' : ''}`}
            data-testid="import-drop"
            onDragOver={(e) => { if (!disabled && canDrop && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              setDragging(false);
              if (disabled || !canDrop) return;
              e.preventDefault();
              void dropFile(e.dataTransfer.files[0]);
            }}
          >
            <button type="button" className="ghost" disabled={disabled} onClick={() => file.current?.click()}>Import a story…</button>
            <input ref={file} type="file" accept="application/json,.json,application/zip,application/x-zip-compressed,.zip,image/png,.png" hidden onChange={(e) => void doImport(e.target.files?.[0])} />
            {canDrop && <span className="hint">or drop a .zip package, .json file or character card (.png) here</span>}
          </div>
          {(count >= 5 || query !== '') && (
            <input type="search" className="library-search" aria-label="Search stories" placeholder="Search stories" value={query} onChange={(e) => setQuery(e.target.value)} />
          )}
        </div>
      </header>
      {!snap.ready && <p className="note" role="status">Opening your library…</p>}
      {waiting && <p className="note" role="status">Looking for your stories on the server…</p>}
      {firstRun && formReady && !newOpen && (
        <section className="library-invite" aria-labelledby="library-invite-title">
          <h3 id="library-invite-title">Start your first story</h3>
          <p>Every story is encrypted with a password you choose before it is stored or synced. While a story is open, each reply still sends its context to your model provider.</p>
          <button type="button" aria-expanded={false} aria-controls="library-new" disabled={disabled} onClick={toggleNew}>New story</button>
        </section>
      )}
      {formReady && <div id="library-new" ref={newPanel} className="library-new" hidden={!showForm}>{form}</div>}
      {recent && (
        <section className={`library-continue${open?.id === recent.id ? ' active' : ''}`} aria-label="Continue reading">
          <div className="library-continue-cover" aria-hidden="true" onClick={() => !disabled && openEntry(recent)}>
            <LibraryCover id={recent.id} updatedAt={recent.updatedAt} title={recent.title} canPreview={remoteOn || snap.remote === 'offline'} />
          </div>
          <div className="library-continue-text">
            <span className="library-continue-kicker">{open?.id === recent.id ? 'Open now' : 'Continue reading'}</span>
            <strong>{recent.title}</strong>
            <span className="library-sub">Updated {date(recent.updatedAt)}</span>
            <button type="button" className="library-continue-go" disabled={disabled && open?.id !== recent.id} aria-label={`Continue “${recent.title}”`} onClick={() => openEntry(recent)}>
              {open?.id === recent.id ? 'Return' : 'Continue'}
            </button>
          </div>
        </section>
      )}
      {msg && (
        <div className="note import-report" role="status">
          <p>{msg}</p>
          {notes.length > 0 && <ul>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
        </div>
      )}
      {snap.conflicts.length > 0 && (
        <section className="card stack" aria-label="Sync conflicts">
          <h3>Sync conflicts</h3>
          <ul className="vault-list">
            {snap.conflicts.map((cf) => (
              <li key={cf.name} className="legacy-row">
                <div className="story-meta">
                  <strong>{cf.orphan ? 'Copy of a deleted story' : cf.title ? `Copy of “${cf.title}”` : 'A conflicting copy'}</strong>
                  <span>{cf.readable ? 'Unencrypted copy on the server' : 'Encrypted copy on the server'}{cf.orphan ? ' · its story is no longer in your library' : ''}</span>
                </div>
                <button type="button" className="ghost" disabled={disabled} onClick={() => void review(cf)}>Review…</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {snap.legacy.length > 0 && (
        <section className="card stack legacy" aria-label="Unprotected stories" data-testid="legacy-list">
          <h3>Unprotected stories</h3>
          <p className="note">These stories are stored unencrypted. Protect them with a password before opening.{remoteOn ? '' : ' Sign in to check the server for more of them.'}</p>
          <ul className="vault-list">
            {snap.legacy.map((l) => (
              <li key={l.id} className="legacy-row">
                <div className="story-meta"><strong>{l.title || 'Untitled story'}</strong><span>{legacySummary(l)}</span></div>
                {l.protectedCopy && l.leftover === 'same'
                  ? <p className="hint">A protected copy of this story already exists and matches this readable copy, so it is left over. Delete it from the protected story's card.</p>
                  : <>
                    {l.protectedCopy && <p className="warn-text">This readable copy is newer than, or different from, the protected story. Protect it as a separate story so nothing is lost; it is not offered for deletion.</p>}
                    {l.missingImages > 0 && <p className="warn-text">{l.missingImages} referenced image{l.missingImages === 1 ? ' is' : 's are'} missing and cannot be protected.</p>}
                    <button type="button" disabled={disabled} onClick={() => setDialog({ kind: 'migrate', ids: [l.id] })}>{l.protectedCopy ? 'Protect as a separate story…' : 'Protect…'}</button>
                  </>}
              </li>
            ))}
          </ul>
          {unprotected.length > 1 && <button type="button" className="ghost" disabled={disabled} onClick={() => setDialog({ kind: 'migrate', ids: unprotected.map((l) => l.id) })}>Protect all…</button>}
        </section>
      )}
      <section className="library-shelf-wrap" aria-label="Protected stories">
        {firstRun && <p className="library-empty">Your first story will appear here as a jacket.</p>}
        {needle && shown.length === 0 && <p className="library-empty" role="status">No story title matches “{query.trim()}”.</p>}
        <ul className="library-shelf" data-testid="story-list">
          {shown.map((s) => {
            const isOpen = open?.id === s.id;
            const inMaster = master.unlocked && masterVault.hasStorySecret(s.id);
            const busyHere = openingId === s.id;
            return (
              <li key={s.id} className={`library-book ${isOpen ? 'active' : 'locked'}`}>
                <div className="library-jacket" aria-hidden="true" onClick={hitPrimary}>
                  <LibraryCover id={s.id} updatedAt={s.updatedAt} title={s.title} canPreview={remoteOn || snap.remote === 'offline'} />
                  <span className="jacket-state">{isOpen ? '●' : inMaster ? '✦' : <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" focusable="false"><path d="M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z" /></svg>}</span>
                </div>
                <div className="story-meta library-meta">
                  <strong className="library-book-title" title={s.title}>{s.title}</strong>
                  <span className="library-state">{isOpen ? 'Unlocked' : inMaster ? 'Master Vault' : 'Locked'}</span>
                  <span className="library-sub">{storedLabel(s)}</span>
                  <span className="library-sub" title={`Created ${date(s.createdAt)}`}>Updated {date(s.updatedAt)}</span>
                  {s.readable.map((r, i) => <span key={i} className="warn-text">{copyLabel(r)}</span>)}
                  {s.readable.length > 0 && !remoteOn && <span className="library-sub">Sign in to check the server for readable copies too.</span>}
                </div>
                <div className="library-actions">
                  {isOpen
                    ? <button type="button" className="library-primary" aria-label={`Return to “${s.title}”`} onClick={p.onOpened}>Return to story</button>
                    : <button type="button" className="library-primary" disabled={disabled || busyHere} onClick={() => openEntry(s)}>{busyHere ? 'Opening…' : inMaster ? 'Open' : 'Unlock'}</button>}
                  <details className="library-more">
                    <summary aria-label={`More actions for “${s.title}”`}>More</summary>
                    <div className="library-secondary">
                      {isOpen && <button type="button" className="ghost" disabled={disabled} onClick={() => setDialog({ kind: 'duplicate' })}>Duplicate</button>}
                      {isOpen && <button type="button" className="ghost" disabled={disabled} onClick={() => setDialog({ kind: 'password' })}>Change password</button>}
                      <button type="button" className="ghost" disabled={disabled} onClick={() => void exportOne(s.id)}>Export</button>
                      {!isOpen && <button type="button" className="ghost danger" disabled={disabled} onClick={() => setDialog({ kind: 'delete', entry: s })}>Delete…</button>}
                    </div>
                  </details>
                </div>
                {s.readable.length > 0 && <button type="button" className="ghost" disabled={disabled} onClick={() => setDialog({ kind: 'readable', entry: s })}>Delete readable copies…</button>}
              </li>
            );
          })}
        </ul>
        {snap.ready && <div className="library-prefs"><LibraryCoverSetting />
          <details className="library-privacy"><summary>Story privacy</summary>
            <p>Stories and original artwork are encrypted before storage or sync. Reloading locks open stories. During play, the story context goes to your chosen model provider; the cover preview does not.</p>
          </details>
        </div>}
      </section>
      <section className="library-tools" aria-label="Writing resources">
        <h3 className="library-section-title">Writing resources</h3>
        <div className="library-tools-grid">
          <ExtraPromptPanel secure={snap.secure} remote={remoteOn} />
          <ProtagonistPanel secure={snap.secure} remote={remoteOn} />
          <details className="card authoring-kit">
            <summary><strong>Write a story with another AI</strong></summary>
            <p className="hint">
              Download the guide, schema and example package, then give them to ChatGPT or another assistant together with material you are allowed to use. Import the .zip package it builds: story.json plus every cover, background and foreground image. Everything is checked before anything is created, you choose a password, and it is added as a new protected story with all its images. A story.json without its images cannot be imported.
            </p>
            <div className="row tight wrap">
              <a className="ghost" href={`${KIT}SKILL.md`} download="SKILL.md">Authoring guide</a>
              <a className="ghost" href={`${KIT}story.schema.json`} download="story.schema.json">JSON schema</a>
              <a className="ghost" href={`${KIT}example.story.json`} download="example.story.json">Example story</a>
              <a className="ghost" href={`${KIT}example-package.zip`} download="example-package.zip">Example package</a>
            </div>
          </details>
        </div>
      </section>
      {p.onOpenLab && <div className="library-lab"><LabSection buildStory={p.buildStory} endpoint={p.endpoint} onOpen={p.onOpenLab} busy={p.busy} remote={remoteOn} /></div>}

      {dialog?.kind === 'unlock' && (
        <UnlockDialog
          title={dialog.entry.title}
          rememberLabel={master.unlocked ? 'Save in Master Vault (encrypted) for 1-click open' : undefined}
          onClose={close}
          onSubmit={async (secretText, kind, remember) => {
            const r = await c.unlock(dialog.entry.id, secretText, kind);
            if (r.ok) {
              if (master.unlocked && remember) {
                try { await masterVault.putStorySecret(dialog.entry.id, secretText, kind); } catch { /* non-fatal */ }
              }
              close(); p.onOpened();
            }
            return fail(r);
          }}
        />
      )}
      {dialog?.kind === 'duplicate' && open && (
        <SetPasswordDialog
          title="Duplicate story"
          intro="The copy is a separate story with its own new password."
          submitLabel="Duplicate"
          onClose={close}
          onSubmit={async (pw, rec) => {
            const r = await c.duplicate(open.epoch, `${open.story.title} (copy)`, pw, rec);
            if (!r.ok) return r.message;
            if (master.unlocked) {
              try { await masterVault.putStorySecret(r.value.id, pw, 'password'); } catch { /* non-fatal */ }
            }
            close();
            if (r.value.recoveryKey) p.showRecoveryKey(r.value.recoveryKey, `It unlocks “${open.story.title} (copy)”.`);
            return null;
          }}
        />
      )}
      {dialog?.kind === 'password' && open && (
        <ChangePasswordDialog
          title={open.story.title}
          onClose={close}
          onSubmit={async (current, next, kind) => {
            const r = await c.changePassword(current, next, kind);
            if (r.ok) {
              if (master.unlocked && masterVault.hasStorySecret(open.id)) {
                try { await masterVault.putStorySecret(open.id, next, 'password'); } catch { /* non-fatal */ }
              }
              close(); setMsg('Password changed.');
            }
            return fail(r);
          }}
        />
      )}
      {dialog?.kind === 'delete' && (() => {
        const copies = snap.conflicts.filter((x) => x.id === dialog.entry.id).length;
        return (
          <ConfirmDialog
            title={`Delete “${dialog.entry.title}”?`}
            danger
            confirmLabel="Delete story"
            body={<p className="warn">The protected story and its images are permanently deleted from this device and, when signed in, from the server{copies ? `, together with its ${copies === 1 ? 'sync conflict copy' : `${copies} sync conflict copies`}` : ''}. Without a backup this cannot be undone.</p>}
            onClose={close}
            onConfirm={async () => {
              const r = await c.remove(dialog.entry.id);
              if (r.ok) {
                if (master.unlocked) await masterVault.removeStorySecret(dialog.entry.id).catch(() => undefined);
                close();
              }
              return fail(r);
            }}
          />
        );
      })()}
      {dialog?.kind === 'readable' && (
        <ConfirmDialog
          title="Delete readable copies?"
          danger
          confirmLabel="Delete readable copies"
          body={<>
            <p className="warn">This permanently deletes the unencrypted copies of “{dialog.entry.title}” known to SillyNexus. The protected copy stays.</p>
            <ul className="plain">{dialog.entry.readable.map((r, i) => <li key={i}>{copyLabel(r)}</li>)}</ul>
            <p className="hint">Copies outside this app, such as old exports, OneDrive or other backups, are not affected.</p>
          </>}
          onClose={close}
          onConfirm={async () => {
            for (const r of cleanupOrder(dialog.entry.readable)) {
              const res = await c.removeReadable(dialog.entry.id, r);
              if (!res.ok) return res.message;
            }
            close();
            return null;
          }}
        />
      )}
      {dialog?.kind === 'package' && (
        <ImportPackageDialog
          endpoint={p.endpoint}
          playStyle={p.playStyle}
          file={dialog.file}
          prepared={dialog.prepared}
          masterUnlocked={master.unlocked}
          onClose={close}
          importStories={(input, opts) => c.importStories(input, opts)}
          onImported={(n, recoveryKey, res) => {
            close();
            setMsg(`${res ? importMessage(res) : `Imported ${n} ${n === 1 ? 'story' : 'stories'}.`} Your API key was not imported.`);
            if (recoveryKey) p.showRecoveryKey(recoveryKey, 'It unlocks every story from this import.');
          }}
        />
      )}
      {dialog?.kind === 'migrate' && (
        <MigrationDialog
          legacy={unprotected}
          remoteOn={remoteOn}
          initialIds={dialog.ids}
          migrate={(ids, pw, rec) => c.migrate(ids, pw, rec)}
          removeReadable={(id, copy) => c.removeReadable(id, copy)}
          progress={snap.busy?.op === 'migrate' ? snap.busy.progress ?? null : null}
          onClose={close}
        />
      )}
      {dialog?.kind === 'conflict' && (
        <ConflictDialog
          preview={dialog.preview}
          orphan={!!dialog.conflict.orphan && !dialog.conflict.readable}
          onClose={close}
          onResolve={async (action, pw) => {
            const r = await c.resolveConflict(dialog.conflict.name, action, pw);
            if (r.ok) close();
            return fail(r);
          }}
        />
      )}
    </div>
  );
}
