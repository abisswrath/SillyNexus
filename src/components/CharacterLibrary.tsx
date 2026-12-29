import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  characterLibrary,
  LIBRARY_OF_ANOTHER_VAULT,
  newLibraryCharacter,
  type CharacterLibraryController,
  type CharacterMediaSlot,
  type LibraryCharacter,
} from '../core/characterLibrary.ts';
import { masterVault } from '../core/masterVault.ts';
import { authoringLanguageOptions } from '../core/playStyle.ts';
import { MasterVaultBanner } from './MasterVaultPanel.tsx';
import { ConfirmDialog } from './VaultFlows.tsx';
import { Field, handleTablistKeyDown } from './common.tsx';
import { Icon } from './icons.tsx';
import { CharacterContextControls, StartingSheetControls, setOpt } from './ContextControls.tsx';
import { StartingSheetField } from './SheetEditor.tsx';
import './CharacterLibrary.css';
import './StoryStudio.css';

const VN_READY_TARGET = 10;
/** An imported text can be longer than the editor allows for a new one. It stays whole and can still be edited. */
const room = (limit: number, text: string) => Math.max(limit, text.length);

function CharCoverPreview({ char, lib, className }: { char: LibraryCharacter; lib: CharacterLibraryController; className?: string }) {
  const coverUrl = lib.mediaUrl(char.cover);
  const bgUrl = !coverUrl ? lib.mediaUrl(char.backgrounds[0]?.media) : null;
  const fgUrl = !coverUrl ? lib.mediaUrl(char.foregrounds[0]?.media) : null;
  const fallbackUrl = !coverUrl && !bgUrl && !fgUrl ? lib.mediaUrl(char.illustrations[0]?.media) : null;
  const initials = (char.name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] ?? '').join('') || '?').toUpperCase();

  return (
    <div className={className ?? 'iz-cover-preview'}>
      {coverUrl ? (
        <img className="ch-bg" src={coverUrl} alt={char.name} />
      ) : bgUrl || fgUrl ? (
        <>
          {bgUrl && <img className="ch-bg" src={bgUrl} alt="" />}
          {fgUrl && <img className="ch-fg" src={fgUrl} alt={char.name} />}
        </>
      ) : fallbackUrl ? (
        <img className="ch-bg" src={fallbackUrl} alt={char.name} />
      ) : (
        <span className="ch-card-mono" style={{ background: `radial-gradient(circle at 50% 25%, hsl(${char.hue} 45% 28%), #0e1124)` }}>
          {initials}
        </span>
      )}
    </div>
  );
}

function MediaSlotSection({
  title,
  hint,
  kind,
  slots,
  lib,
  encrypted,
  onChange,
  vnMeter,
}: {
  title: string;
  hint: string;
  kind: 'fg' | 'bg' | 'ill';
  slots: CharacterMediaSlot[];
  lib: CharacterLibraryController;
  encrypted: boolean;
  onChange: (updater: (prev: CharacterMediaSlot[]) => CharacterMediaSlot[]) => void;
  vnMeter?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const uploadFiles = async (files: FileList | File[]) => {
    const list = [...files];
    if (!list.length) return;
    setBusy(true);
    setErr(null);
    const added: CharacterMediaSlot[] = [];
    try {
      for (const f of list) {
        const r = await lib.putImage(f);
        if (!mountedRef.current) return;
        if (r.ok) {
          const cleanLabel = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 80) || 'Artwork';
          added.push({ label: cleanLabel, media: r.id });
        } else {
          setErr(r.reason);
        }
      }
      if (added.length && mountedRef.current) onChange((prev) => [...prev, ...added]);
    } catch (e) {
      if (mountedRef.current) setErr(e instanceof Error ? e.message : 'Could not save uploaded image.');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const pct = Math.min(100, Math.round((slots.length / VN_READY_TARGET) * 100));

  return (
    <details className="iz-card" open={kind === 'fg' || slots.length > 0}>
      <summary className="iz-row-head" style={{ cursor: 'pointer', listStyle: 'none' }}>
        <h3>{title}</h3>
        <span className="tag">{slots.length}</span>
      </summary>
      <p className="hint">{hint}</p>
      {vnMeter && (
        <div className="iz-vn-ready">
          <div className="iz-vn-head">
            <span><strong>Visual novel ready</strong> <span className="tag">Optional</span></span>
            <span>{slots.length} / {VN_READY_TARGET}</span>
          </div>
          <div className="iz-vn-bar"><span style={{ transform: `scaleX(${pct / 100})` }} /></div>
          <span className="hint">
            {slots.length >= VN_READY_TARGET
              ? 'Great variety of expressions & poses ready for Visual Novel mode.'
              : `${VN_READY_TARGET - slots.length} more sprites to reach full VN expression coverage. Sprites are transparent cut-outs the media picker chooses by name.`}
          </span>
        </div>
      )}
      <div className="row tight wrap">
        <button type="button" className="ghost" disabled={busy} onClick={() => inputRef.current?.click()}>
          {busy ? (encrypted ? 'Encrypting & saving…' : 'Saving…') : `+ Add ${title.toLowerCase()}`}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={(e) => { if (e.target.files) void uploadFiles(e.target.files); e.target.value = ''; }}
        />
      </div>
      {err && <p className="warn" role="alert">{err}</p>}
      {slots.length > 0 && (
        <ul className="iz-media-grid">
          {slots.map((s, i) => {
            const url = lib.mediaUrl(s.media);
            return (
              <li key={`${s.media}-${i}`} className="iz-media-tile">
                <div className={`iz-media-frame${kind === 'fg' ? ' fg' : ''}`}>
                  {url ? <img src={url} alt={s.label} /> : <span className="hint">{encrypted ? 'Encrypted' : 'Unavailable'}</span>}
                </div>
                <input
                  value={s.label}
                  maxLength={80}
                  aria-label={`Label for ${s.label}`}
                  onChange={(e) => {
                    const val = e.target.value;
                    onChange((prev) => prev.map((x, idx) => (idx === i ? { ...x, label: val } : x)));
                  }}
                />
                <button
                  type="button"
                  className="ghost small-btn danger-text"
                  onClick={() => onChange((prev) => prev.filter((_, idx) => idx !== i))}
                >
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}

function CharacterEditor({
  initial,
  lib,
  encrypted,
  onSave,
  onCancel,
  onExport,
}: {
  initial: LibraryCharacter;
  lib: CharacterLibraryController;
  encrypted: boolean;
  onSave: (char: LibraryCharacter) => Promise<void>;
  onCancel: () => void;
  /** Downloads the character. Returns what went wrong, or null. */
  onExport?: () => string | null;
}) {
  const [char, setChar] = useState<LibraryCharacter>(initial);
  const [tab, setTab] = useState<'profile' | 'media' | 'package'>('profile');
  const [previewDesc, setPreviewDesc] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const insertToken = (field: 'summary' | 'description', token = '{{user}}') => {
    setChar((c) => ({ ...c, [field]: `${c[field]}${c[field] && !c[field].endsWith(' ') ? ' ' : ''}${token}` }));
    if (field === 'description') requestAnimationFrame(() => descRef.current?.focus());
  };

  const uploadCover = async (file: File | undefined) => {
    if (!file || uploadingCover) return;
    setUploadingCover(true);
    setError(null);
    try {
      const r = await lib.putImage(file);
      if (!mountedRef.current) return;
      if (!r.ok) { setError(r.reason); return; }
      setChar((c) => ({ ...c, cover: r.id }));
    } catch (e) {
      if (mountedRef.current) setError(e instanceof Error ? e.message : 'Could not save cover image.');
    } finally {
      if (mountedRef.current) setUploadingCover(false);
    }
  };

  const submit = async () => {
    if (saving) return;
    if (!char.name.trim()) { setError('Give the character a name.'); setTab('profile'); return; }
    setSaving(true);
    setError(null);
    try {
      await onSave(char);
    } catch (e) {
      if (mountedRef.current) {
        setError(e instanceof Error ? e.message : 'Could not save character.');
        setSaving(false);
      }
    }
  };

  return (
    <div className="ch-editor">
      <div className="ch-editor-top">
        <button type="button" className="ghost" onClick={onCancel}>‹ Back to Characters</button>
        <h2>{initial.name ? `Edit ${initial.name}` : 'Create Character'}</h2>
        <button type="button" disabled={saving || !char.name.trim()} onClick={() => void submit()}>
          {saving ? 'Saving…' : 'Save Character'}
        </button>
      </div>

      <div className="iz-tabs" role="tablist" aria-label="Character editor sections">
        <button type="button" role="tab" aria-selected={tab === 'profile'} tabIndex={tab === 'profile' ? 0 : -1} onClick={() => setTab('profile')} onKeyDown={(e) => handleTablistKeyDown(e, ['profile', 'media', 'package'] as const, tab, setTab)}>
          <Icon kind="story" size={18} />
          <span>Profile</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'media'} tabIndex={tab === 'media' ? 0 : -1} onClick={() => setTab('media')} onKeyDown={(e) => handleTablistKeyDown(e, ['profile', 'media', 'package'] as const, tab, setTab)}>
          <Icon kind="scene" size={18} />
          <span>Media ({char.foregrounds.length + char.backgrounds.length + char.illustrations.length + (char.cover ? 1 : 0)})</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'package'} tabIndex={tab === 'package' ? 0 : -1} onClick={() => setTab('package')} onKeyDown={(e) => handleTablistKeyDown(e, ['profile', 'media', 'package'] as const, tab, setTab)}>
          <Icon kind="models" size={18} />
          <span>Package</span>
        </button>
      </div>

      {error && <p className="warn" role="alert">{error}</p>}

      {tab === 'profile' && (
        <div className="stack">
          <div className="iz-card">
            <div className="iz-row-head">
              <div>
                <h3>Player Persona</h3>
                <p className="hint">Turn on if this card can be linked as the protagonist you play as in storylines.</p>
              </div>
              <label className="switch">
                <input type="checkbox" aria-label="Player Persona" checked={char.isPersona} onChange={(e) => setChar({ ...char, isPersona: e.target.checked })} />
              </label>
            </div>
            <div className="studio-grid-2">
              <Field label="Name *">
                <input maxLength={120} placeholder="e.g. Lyra Vance, Kuro, Sora" value={char.name} onChange={(e) => setChar({ ...char, name: e.target.value })} />
              </Field>
              <Field label="Language">
                <select value={char.language} onChange={(e) => setChar({ ...char, language: e.target.value })}>
                  {authoringLanguageOptions(char.language).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
            </div>
            <div className="studio-grid-2">
              <Field label="Role / Archetype">
                <input maxLength={room(200, initial.role)} placeholder="e.g. Guild Arcanist, Childhood Friend" value={char.role} onChange={(e) => setChar({ ...char, role: e.target.value })} />
              </Field>
              <Field label="Accent hue">
                <div className="row tight" style={{ alignItems: 'center' }}>
                  <span className="swatch" style={{ background: `hsl(${char.hue} 75% 60%)`, width: 22, height: 22 }} aria-hidden="true" />
                  <input type="range" min={0} max={359} value={char.hue} onChange={(e) => setChar({ ...char, hue: Number(e.target.value) })} />
                </div>
              </Field>
            </div>
            <Field label="Description Summary" hint="Short blurb shown on character cards (not sent to the AI).">
              <textarea rows={2} maxLength={room(280, initial.summary)} placeholder="A sharp-tongued arcanist hiding a soft spot for outsiders." value={char.summary} onChange={(e) => setChar({ ...char, summary: e.target.value })} />
            </Field>
            <div className="row tight">
              <button type="button" className="iz-token-chip" onClick={() => insertToken('summary')}>{'{{user}}'}</button>
            </div>
          </div>

          <div className="iz-card">
            <div className="studio-grid-2">
              <Field label="Appearance">
                <textarea rows={3} maxLength={room(2000, initial.appearance)} placeholder="Hair, eyes, clothing, distinctive visual details…" value={char.appearance} onChange={(e) => setChar({ ...char, appearance: e.target.value })} />
              </Field>
              <Field label="Personality">
                <textarea rows={3} maxLength={room(2000, initial.personality)} placeholder="Voice, quirks, loyalties, fears, speech patterns…" value={char.personality} onChange={(e) => setChar({ ...char, personality: e.target.value })} />
              </Field>
            </div>
            <div className="iz-row-head">
              <div>
                <h3>Full AI Description &amp; Backstory</h3>
                <p className="hint">Detailed lore, relationships and secrets read by the narrator when linked to a storyline.</p>
              </div>
              <button type="button" className="ghost small-btn" onClick={() => setPreviewDesc((v) => !v)}>
                {previewDesc ? 'Edit' : 'Preview'}
              </button>
            </div>
            {previewDesc ? (
              <div className="iz-preview-box">{char.description || 'No description yet.'}</div>
            ) : (
              <textarea
                ref={descRef}
                rows={8}
                maxLength={room(8000, initial.description)}
                placeholder={'Full Name:\nOccupation:\nSpeech style:\nLikes / Dislikes:\nBackstory & secrets:\nHow they treat {{user}}…'}
                value={char.description}
                onChange={(e) => setChar({ ...char, description: e.target.value })}
              />
            )}
            <div className="row tight">
              <button type="button" className="iz-token-chip" onClick={() => insertToken('description')}>{'{{user}}'}</button>
            </div>
            {(initial.notes || char.notes) && (
              <Field label="Notes" hint="The narrator reads them after the description.">
                <textarea rows={4} maxLength={room(4000, initial.notes)} value={char.notes} onChange={(e) => setChar({ ...char, notes: e.target.value })} />
              </Field>
            )}
            <StartingSheetField text={char.sheet} onChange={sheet => setChar({ ...char, sheet, sheetOptions: sheet ? char.sheetOptions : undefined })} />
            <CharacterContextControls name={char.name} isPlayer={char.isPersona} context={char.context} onChange={(context) => setChar(setOpt(char, 'context', context))} />
            {char.sheet?.trim() && <StartingSheetControls text={char.sheet} options={char.sheetOptions} onChange={(options) => setChar(setOpt(char, 'sheetOptions', options))} />}
          </div>
        </div>
      )}

      {tab === 'media' && (
        <div className="stack">
          <div className="iz-card">
            <h3>Cover Preview</h3>
            <div className="iz-cover-box">
              <CharCoverPreview char={char} lib={lib} />
              <div className="stack tight">
                <div className="row tight wrap">
                  <button type="button" className="ghost" disabled={uploadingCover} onClick={() => coverRef.current?.click()}>
                    {uploadingCover ? (encrypted ? 'Encrypting & saving…' : 'Saving…') : char.cover ? 'Replace Custom Cover' : 'Upload Custom Cover'}
                  </button>
                  {char.cover && (
                    <button type="button" className="ghost danger-text" onClick={() => setChar({ ...char, cover: undefined })}>
                      Use auto cover
                    </button>
                  )}
                </div>
                <input
                  ref={coverRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  hidden
                  onChange={(e) => { void uploadCover(e.target.files?.[0]); e.target.value = ''; }}
                />
                <p className="hint">Cover is auto-made from your first foreground sprite + background when no custom cover is set.</p>
              </div>
            </div>
          </div>

          <MediaSlotSection
            title="Foregrounds (Sprites)"
            hint="Transparent PNG or WebP cut-out sprites for expressions and poses (e.g. Lyra - smile, Lyra - angry). Automatically linked to this character when attached to any storyline."
            kind="fg"
            slots={char.foregrounds}
            lib={lib}
            encrypted={encrypted}
            vnMeter
            onChange={(updater) => setChar((cur) => ({ ...cur, foregrounds: updater(cur.foregrounds) }))}
          />
          <MediaSlotSection
            title="Backgrounds"
            hint="Signature locations associated with this character (2:3 vertical scenes)."
            kind="bg"
            slots={char.backgrounds}
            lib={lib}
            encrypted={encrypted}
            onChange={(updater) => setChar((cur) => ({ ...cur, backgrounds: updater(cur.backgrounds) }))}
          />
          <MediaSlotSection
            title="Illustrations"
            hint="Extra character portraits or CG references."
            kind="ill"
            slots={char.illustrations}
            lib={lib}
            encrypted={encrypted}
            onChange={(updater) => setChar((cur) => ({ ...cur, illustrations: updater(cur.illustrations) }))}
          />
        </div>
      )}

      {tab === 'package' && (
        <div className="iz-card">
          <h3>Shareable Character Package</h3>
          <p className="note">
            Export this character together with every foreground sprite, background and cover image into a portable <code>.sillynexus-character.json</code> file. Import it on any device or link this character into multiple storylines.
          </p>
          <div className="row tight wrap">
            {onExport && (
              <button type="button" className="ghost" onClick={() => setError(onExport())}>Download character package</button>
            )}
            <button type="button" disabled={saving || !char.name.trim()} onClick={() => void submit()}>
              {saving ? 'Saving…' : 'Save Character'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function CharacterLibraryPage({
  lib = characterLibrary,
  secure,
  remoteOn,
  busy,
  onLockVault,
  showRecoveryKey,
}: {
  lib?: CharacterLibraryController;
  secure: boolean;
  remoteOn: boolean;
  busy: boolean;
  onLockVault: () => Promise<void>;
  showRecoveryKey: (key: string, label: string) => void;
}) {
  const master = useSyncExternalStore(masterVault.subscribe, masterVault.getSnapshot);
  const snap = useSyncExternalStore(lib.subscribe, lib.getSnapshot);
  const [filter, setFilter] = useState<'all' | 'npc' | 'persona'>('all');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<LibraryCharacter | null>(null);
  const [notice, setNotice] = useState<{ text: string; warn?: boolean } | null>(null);
  const [importing, setImporting] = useState(false);
  const [startingOver, setStartingOver] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    void lib.ensureUnlocked(remoteOn).catch(() => {});
  }, [master.unlocked, master.configured, remoteOn, lib]);

  useEffect(() => {
    if (!snap.unlocked) setEditing(null);
  }, [snap.unlocked]);

  const downloadPkg = (id: string): string | null => {
    let pkg: ReturnType<CharacterLibraryController['exportPackage']>;
    try { pkg = lib.exportPackage(id); } catch (e) { return e instanceof Error ? e.message : 'Could not export this character.'; }
    if (!pkg) return 'This character is no longer in your library.';
    const url = URL.createObjectURL(pkg.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = pkg.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return null;
  };

  const doImport = async (f: File | undefined) => {
    if (!f || importing) return;
    setImporting(true);
    setNotice(null);
    try {
      const r = await lib.importPackage(f);
      if (!mountedRef.current) return;
      if (r.ok) setNotice({ text: [`Imported “${r.character.name}” with ${r.character.foregrounds.length} sprites.`, ...r.notes].join(' ') });
      else setNotice({ text: r.message, warn: true });
    } catch (e) {
      if (mountedRef.current) setNotice({ text: e instanceof Error ? e.message : 'Could not import character package.', warn: true });
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  };

  if (editing && snap.unlocked) {
    return (
      <CharacterEditor
        key={editing.id}
        initial={editing}
        lib={lib}
        encrypted={snap.mode === 'encrypted'}
        onCancel={() => setEditing(null)}
        onExport={snap.characters.some((c) => c.id === editing.id) ? () => downloadPkg(editing.id) : undefined}
        onSave={async (updated) => {
          await lib.upsert(updated);
          if (!mountedRef.current) return;
          setEditing(null);
          setNotice({ text: snap.mode === 'encrypted' ? `Saved “${updated.name}” (encrypted).` : `Saved “${updated.name}”${remoteOn ? '.' : ' (saved locally).'}` });
        }}
      />
    );
  }

  const needle = query.trim().toLowerCase();
  const filtered = snap.characters.filter((c) => {
    if (filter === 'npc' && c.isPersona) return false;
    if (filter === 'persona' && !c.isPersona) return false;
    if (!needle) return true;
    return `${c.name} ${c.summary} ${c.role} ${c.personality}`.toLowerCase().includes(needle);
  });

  return (
    <div className="ch-page">
      <header className="ch-head">
        <div className="ch-head-left">
          <h2>Characters</h2>
          <p>Build a cast once. Reuse characters, personas and their sprites across stories.</p>
        </div>
        <div className="ch-actions">
          <button type="button" disabled={!snap.unlocked || busy} onClick={() => setEditing(newLibraryCharacter())}>
            <Icon kind="plus" size={18} /> Create Character
          </button>
          <button type="button" className="ghost" disabled={!snap.unlocked || busy || importing} onClick={() => importRef.current?.click()}>
            {importing ? 'Importing…' : 'Import Package…'}
          </button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json,application/zip,.zip,image/png,.png,.charx,.jsonl"
            hidden
            onChange={(e) => { void doImport(e.target.files?.[0]); e.target.value = ''; }}
          />
        </div>
      </header>

      {!master.unlocked && (
        <MasterVaultBanner secure={secure} remoteOn={remoteOn} busy={busy} onLockAll={onLockVault} showRecoveryKey={showRecoveryKey} />
      )}
      {!snap.unlocked && !snap.error && (
        <div className="iz-card stack">
          <p className="note">
            {master.configured
              ? 'Your Character Library is encrypted inside your Master Vault. Unlock your Master Vault above to browse, edit and link characters.'
              : 'Opening Character Library…'}
          </p>
        </div>
      )}
      {snap.unlocked && snap.mode === 'local' && (
        <p className="note" role="status">
          {remoteOn
            ? `No password mode — characters and sprites are saved unencrypted${snap.unsynced ? '' : ' and synced to your SillyNexus server'}. Set up a Master Vault above anytime to encrypt them.`
            : 'No password mode — stored unencrypted in this browser and synced once connected to your server. Set up a Master Vault above anytime to encrypt them.'}
        </p>
      )}
      {snap.unlocked && remoteOn && snap.unsynced && (
        <p className="warn" role="status">Your latest changes are only on this device so far. They are sent again with your next change, or when you open Characters again.</p>
      )}
      {snap.error && <p className="warn" role="alert">{snap.error}</p>}
      {snap.error === LIBRARY_OF_ANOTHER_VAULT && (
        <div className="ch-actions"><button type="button" className="ghost" disabled={busy} onClick={() => setStartingOver(true)}>Start a new library…</button></div>
      )}
      {startingOver && (
        <ConfirmDialog
          title="Start a new Character Library?"
          danger
          confirmLabel="Start a new library"
          body={<p>Nobody can open the encrypted one without its Master Vault. Starting again deletes it from this device and from your server. The new one begins with the characters you saved without a password.</p>}
          onClose={() => setStartingOver(false)}
          onConfirm={async () => {
            await lib.startOver(remoteOn);
            if (mountedRef.current) setStartingOver(false);
            return null;
          }}
        />
      )}
      {notice && <p className={notice.warn ? 'warn' : 'note'} role={notice.warn ? 'alert' : 'status'}>{notice.text}</p>}

      {snap.unlocked && (
        <>
          <div className="ch-filterbar">
            <div className="ch-pills" role="group" aria-label="Character type filter">
              <button type="button" className="ch-pill" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
                All ({snap.characters.length})
              </button>
              <button type="button" className="ch-pill" aria-pressed={filter === 'npc'} onClick={() => setFilter('npc')}>
                Characters ({snap.characters.filter((c) => !c.isPersona).length})
              </button>
              <button type="button" className="ch-pill" aria-pressed={filter === 'persona'} onClick={() => setFilter('persona')}>
                Player Personas ({snap.characters.filter((c) => c.isPersona).length})
              </button>
            </div>
            <input
              type="search"
              className="ch-search"
              aria-label="Search characters"
              placeholder="Search characters…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {snap.busy && <p className="note">{snap.mode === 'encrypted' ? 'Decrypting Character Library…' : 'Loading Character Library…'}</p>}
          {!snap.busy && filtered.length === 0 && (
            <div className="ch-empty">
              <h3>{snap.characters.length ? 'No matching characters' : 'Your Character Library is empty'}</h3>
              <p className="hint">
                {snap.characters.length ? 'Try a different name or change the character type.' : 'Create a character from scratch. A story or a character card you import in the Library can save its cast here too.'}
              </p>
              {!snap.characters.length && (
                <button type="button" onClick={() => setEditing(newLibraryCharacter())}>Create your first character</button>
              )}
            </div>
          )}

          {filtered.length > 0 && (
            <ul className="ch-grid" data-testid="character-library-grid">
              {filtered.map((c) => (
                <li key={c.id} className="ch-card">
                  <div className="ch-card-cover" onClick={() => setEditing(c)}>
                    <CharCoverPreview char={c} lib={lib} className="ch-card-cover" />
                    <div className="ch-card-badges">
                      <span className={`ch-badge${c.isPersona ? ' persona' : ''}`}>{c.isPersona ? 'Persona' : 'Character'}</span>
                      {c.foregrounds.length > 0 && <span className="ch-badge">{c.foregrounds.length} {c.foregrounds.length === 1 ? 'sprite' : 'sprites'}</span>}
                    </div>
                  </div>
                  <div className="ch-card-body">
                    <div className="ch-card-name">
                      <span className="swatch" style={{ background: `hsl(${c.hue} 75% 60%)` }} aria-hidden="true" />
                      <span>{c.name}</span>
                    </div>
                    <p className="ch-card-summary">{c.summary || c.role || c.personality || 'No summary yet.'}</p>
                    <div className="ch-card-foot">
                      <button type="button" className="ghost" onClick={() => setEditing(c)}>Edit</button>
                      <button type="button" className="ghost" onClick={() => { const problem = downloadPkg(c.id); setNotice(problem ? { text: problem, warn: true } : null); }}>Export</button>
                      <button
                        type="button"
                        className="ghost danger-text"
                        onClick={() => {
                          if (window.confirm(`Delete “${c.name}” from Character Library? Stories already using copies of this character are untouched.`)) {
                            void lib.remove(c.id).catch((e) => {
                              if (mountedRef.current) setNotice({ text: e instanceof Error ? e.message : `Could not delete “${c.name}”.`, warn: true });
                            });
                          }
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
