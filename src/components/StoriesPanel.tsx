import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { PlayStyle, Story } from '../core/types.ts';
import { PlayStyleEditor } from './PlayStyleEditor.tsx';
import { DEFAULT_PLAY_STYLE } from '../core/playStyle.ts';
import type { MediaExport } from '../core/storage.ts';
import type { VaultMediaItem } from '../core/vaultEnvelope.ts';
import { droppedFiles } from '../core/droppedFiles.ts';
import { importKind, readImportFile } from '../core/importFile.ts';
import type { ConflictCopy, ConflictPreview, ImportedVaults, VaultController, VaultEntry, VaultResult, VaultSnapshot } from '../core/vaultTypes.ts';
import type { LocalStoryController, LocalStoryMeta, LocalStorySnapshot } from '../core/localStories.ts';
import { generateStorySecret, masterVault, type MasterStoryEntry } from '../core/masterVault.ts';
import { LIBRARY_SORTS, playedAt, readLibrarySort, recentlyPlayed, saveLibrarySort, serverStories, sortLibrary } from '../core/libraryIndex.ts';
import type { LibrarySort, LibrarySortKey } from '../core/libraryIndex.ts';
import { forgetNewStory, keepNewStory, newStoryDraft } from '../core/drafts.ts';
import { Field } from './common.tsx';
import { ChangePasswordDialog, cleanupOrder, ConfirmDialog, ConflictDialog, copyLabel, legacySummary, MigrationDialog, SetPasswordDialog, UnlockDialog } from './VaultFlows.tsx';
import { emptySecret, RecoveryKeyDialog } from './VaultDialog.tsx';
import { initialProtectionMode, ProtectionChoice, protectionReady, type ProtectionMode } from './ProtectionChoice.tsx';
import { MasterVaultBanner } from './MasterVaultPanel.tsx';
import { BulkImportDialog } from './BulkImportDialog.tsx';
import { ImportPackageDialog } from './ImportPackageDialog.tsx';
import type { PreparedImport } from './ImportPackageDialog.tsx';
import { noPolicy, policyChoiceReady, PolicyOption, PolicyPanel, type PolicyChoice } from './AppPolicyPanel.tsx';
import { importMessage } from './ImportProgress.tsx';
import { ProtagonistOption, ProtagonistPanel, noProtagonist } from './ProtagonistPanel.tsx';
import type { ProtagonistChoice } from './ProtagonistPanel.tsx';
import { applyProtagonist, protagonistPreset } from '../core/protagonist.ts';
import { LabSection } from './LabSection.tsx';
import { attachPolicy, resolvePolicy } from '../core/appPolicy.ts';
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
  /** Optional local (unencrypted browser-only) stories controller & snapshot. */
  localSnap?: LocalStorySnapshot;
  localController?: LocalStoryController;
  /** Whether the server answers. While that is not known, an empty library says nothing about it. */
  server?: 'checking' | 'down' | 'up';
  onRetryServer?: () => void;
  onOpenLocal?: (id: string) => void | Promise<void>;
  onCreateLocal?: (story: Story, media?: readonly VaultMediaItem[]) => Promise<string | null>;
  onImportLocal?: (stories: Story[], media: MediaExport[]) => Promise<VaultResult<ImportedVaults>>;
  /** Optional: preselect password encryption for new and imported stories (off by default). */
  encryptByDefault?: boolean;
  /** Opens Create Storyline. */
  onOpenStudio?: () => void;
  /** Locks any open story and wipes the Master Vault from RAM. */
  onLockVault?: () => Promise<void>;
  /** A generation is in flight: protected actions that would switch stories are disabled. */
  busy: boolean;
}

const KIT = `${import.meta.env.BASE_URL}story-authoring/`;

type Dialog =
  | { kind: 'unlock'; entry: VaultEntry; hint?: string }
  | { kind: 'duplicate' }
  | { kind: 'password' }
  | { kind: 'delete'; entry: VaultEntry }
  | { kind: 'delete-local'; entry: LocalStoryMeta }
  | { kind: 'encrypt-local'; entry: LocalStoryMeta }
  | { kind: 'decrypt-vault'; entry: VaultEntry }
  | { kind: 'readable'; entry: VaultEntry }
  | { kind: 'exported'; title: string; key: MasterStoryEntry }
  | { kind: 'package'; file?: File; prepared?: PreparedImport }
  | { kind: 'bulk'; files: File[] }
  | { kind: 'migrate'; ids: string[] }
  | { kind: 'conflict'; conflict: ConflictCopy; preview: VaultResult<ConflictPreview> | null };

const NOT_HERE_YET = 'On your server · not on this device yet';
function storedLabel(e: VaultEntry): string {
  if (e.stored === 'server' && e.sync === 'pending') return NOT_HERE_YET;
  const where = e.stored === 'both' ? 'This device and server' : e.stored === 'server' ? 'Server only' : 'This device only';
  const sync = { synced: 'synced', pending: 'sync pending', conflict: 'sync conflict', failed: 'sync failed', 'device-only': '' }[e.sync];
  return sync ? `${where} · ${sync}` : where;
}
function placeLabel(s: LocalStoryMeta, online: boolean): string {
  if (s.stored === 'server') return NOT_HERE_YET;
  if (s.stored !== 'both') return online ? 'This device · not on the server yet' : 'This device only';
  return `This device and server · ${s.unsent ? 'changes not sent yet' : s.behind ? 'newer version on the server' : 'synced'}`;
}

type LibraryItem = LocalStoryMeta | VaultEntry;
const isVault = (s: LibraryItem): s is VaultEntry => 'sync' in s;

// One for every card: making one each time took half of the time to draw a large library.
const calendar = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
const date = (t: number) => Number.isNaN(new Date(t).getTime()) ? 'an unknown date' : calendar.format(new Date(t));
/** By calendar days: something played late last night was played yesterday. */
function ago(t: number): string {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days < 7 ? `${days} days ago` : `on ${date(t)}`;
}
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const amount = (n: number) => compact.format(n).replace('K', 'k');
const many = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** When it was played and how big it is. The value the list is sorted by is always included. */
function facts(s: LibraryItem, by?: LibrarySortKey): string {
  const played = playedAt(s);
  return [
    s.tokens === undefined ? `Updated ${date(s.updatedAt)}` : played === null ? 'Not played yet' : `Played ${ago(played)}`,
    s.turns !== undefined && played !== null && many(s.turns, 'turn'),
    by && s.playthroughs && many(s.playthroughs, 'playthrough'),
    by && s.tokens !== undefined && `~${amount(s.tokens)} tokens`,
    by === 'used' && s.used !== undefined && `${amount(s.used)} used`,
    by === 'created' && `created ${date(s.createdAt)}`,
  ].filter(Boolean).join(' · ');
}

const SORT_NOTES: Partial<Record<LibrarySortKey, string>> = {
  size: 'Approximate size of everything a story holds: its world and what has been written in it.',
  used: 'Everything sent to and received from the AI, as your provider reported it.',
};
/** Rows under the latest story before "Show all": on a wide page and on a phone. */
const RECENT_WIDE = 6, RECENT_NARROW = 3;

export function StoriesPanel(p: StoriesProps) {
  const { snap, controller: c } = p;
  const master = useSyncExternalStore(masterVault.subscribe, masterVault.getSnapshot);
  const usualStyle = p.playStyle ?? DEFAULT_PLAY_STYLE;
  const [kept] = useState(newStoryDraft);
  const [title, setTitle] = useState(kept?.title ?? '');
  const [premise, setPremise] = useState(kept?.premise ?? '');
  const [opening, setOpening] = useState(kept?.opening ?? '');
  const [media, setMedia] = useState(kept?.media ?? true);
  const [style, setStyle] = useState<PlayStyle>(kept?.style ?? usualStyle);
  const [hero, setHero] = useState(kept?.hero ?? '');
  const [protectionMode, setProtectionMode] = useState<ProtectionMode>(() => initialProtectionMode(master.unlocked, p.encryptByDefault));
  const [secret, setSecret] = useState({ ...emptySecret });
  const [creating, setCreating] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [policy, setPolicy] = useState<PolicyChoice>(noPolicy);
  const [protagonist, setProtagonist] = useState<ProtagonistChoice>(noProtagonist);
  const [createError, setCreateError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [newOpen, setNewOpen] = useState(kept?.open ?? false);
  // Another section of the Library replaces this one, so what was typed waits outside.
  useEffect(() => {
    keepNewStory({ title, premise, opening, hero, media, open: newOpen, ...(style === usualStyle ? {} : { style }) });
  }, [title, premise, opening, hero, media, newOpen, style]);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(readLibrarySort);
  const [allRecent, setAllRecent] = useState(false);
  const [dragging, setDragging] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const newPanel = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const [migratingId, setMigratingId] = useState<string | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    setProtectionMode((prev) => {
      if (master.unlocked && prev !== 'master') return 'master';
      if (!master.unlocked && prev === 'master') return p.encryptByDefault ? 'password' : 'local';
      return prev;
    });
  }, [master.unlocked, p.encryptByDefault]);
  const disabled = !snap.secure || p.busy;
  const localStories = p.localSnap?.stories ?? [];
  const localOpen = p.localSnap?.open ?? null;
  const problem = p.localSnap?.problem ?? snap.problem;
  const ready = snap.ready && (p.localSnap?.ready !== false || !!problem);
  const emptyHere = ready && !problem && snap.library.length === 0 && snap.legacy.length === 0 && localStories.length === 0;
  // A new device starts empty: wait for the server's lists before calling it a first run, or the form
  // would sit at the top and then jump below the stories the server returns (losing what was typed).
  const elsewhere = serverStories(p.server ?? 'up',
    { on: snap.remote !== 'off', listed: snap.listed, failed: snap.sync.state === 'failed' },
    { on: !!p.localSnap?.remote, listed: !!p.localSnap?.listed, failed: !!p.localSnap?.unreachable });
  const waiting = emptyHere && elsewhere === 'waiting';
  const firstRun = emptyHere && elsewhere === 'known';
  const unprotected = snap.legacy.filter((l) => !(l.protectedCopy && l.leftover === 'same'));
  const remoteOn = snap.remote === 'on';
  const open = snap.open;
  const close = () => setDialog(null);
  const fail = (r: VaultResult<unknown>) => (r.ok ? null : r.message);
  const canDrop = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: fine)').matches;

  const drop = async (data: DataTransfer) => {
    try {
      const files = await droppedFiles(data);
      if (!mountedRef.current) return;
      if (files.length) return await pick(files, true);
      setNotes([]);
      setMsg('Nothing to import here. Drop .zip story packages, .json story files or character cards (.png or .json), or a folder that holds them.');
    } catch {
      if (mountedRef.current) { setNotes([]); setMsg('Could not read the dropped files.'); }
    }
  };

  const pick = async (files: File[], dropped = false) => {
    if (file.current) file.current.value = '';
    const [f] = files;
    if (!f) return;
    setNotes([]);
    if (files.length > 1 && p.onImportLocal) { setMsg(null); return setDialog({ kind: 'bulk', files }); }
    try {
      const kind = await importKind(f) ?? (dropped ? null : 'json');
      if (!mountedRef.current) return;
      if (!kind) return setMsg('Drop a .zip story package, a .json story file or a character card (.png or .json).');
      setMsg(kind === 'card' ? 'Reading the character card…' : null);
      if (kind === 'package') return setDialog({ kind: 'package', file: f });
      const r = await readImportFile(f, kind, { endpoint: p.endpoint, playStyle: p.playStyle });
      if (!mountedRef.current) return;
      if (!r.ok) { setMsg(r.reason); return setNotes(r.errors); }
      if (r.kind === 'protected') {
        const done = await c.importEncrypted(r.text);
        if (mountedRef.current) setMsg(done.ok ? `Imported “${done.value.title}”. It is still protected by its own password.` : done.message);
        return;
      }
      setMsg(null);
      setDialog({ kind: 'package', prepared: { stories: r.stories, media: r.media, warnings: r.warnings } });
    } catch {
      if (mountedRef.current) setMsg('The file could not be imported. Check that it is readable and try again.');
    }
  };

  const create = async () => {
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const built = p.buildStory(title.trim() || 'Untitled story', premise, opening, media, style, protagonist.on ? '' : hero);
      let story = built;
      if (policy.on) {
        try {
          story = attachPolicy(built, await resolvePolicy(policy.password));
        } catch (x) {
          if (mountedRef.current) setCreateError(x instanceof Error ? x.message : 'The app global policy could not be read.');
          return;
        }
      }
      if (protagonist.on) {
        try {
          story = applyProtagonist(story, await protagonistPreset.read(protagonist.password));
        } catch (x) {
          if (mountedRef.current) setCreateError(x instanceof Error ? x.message : 'The saved protagonist could not be read.');
          return;
        }
      }
      if (protectionMode === 'local' && p.onCreateLocal) {
        const errMsg = await p.onCreateLocal(story, []);
        if (errMsg) { if (mountedRef.current) setCreateError(errMsg); return; }
        forgetNewStory();
        if (mountedRef.current) {
          setTitle(''); setPremise(''); setOpening(''); setHero(''); setStyle(p.playStyle ?? DEFAULT_PLAY_STYLE); setSecret({ ...emptySecret }); setPolicy(noPolicy); setProtagonist(noProtagonist); setNewOpen(false);
        }
        p.onOpened();
        return;
      }
      const autoMaster = masterVault.getSnapshot().unlocked && protectionMode === 'master';
      const password = autoMaster ? generateStorySecret() : secret.password;
      const r = await c.create({ story, password, recovery: autoMaster ? false : secret.recovery, open: true });
      let keyringFailed = false;
      if (r.ok && autoMaster) {
        try { await masterVault.putStorySecret(r.value.id, password, 'password'); }
        catch { keyringFailed = true; }
      }
      if (!r.ok) { if (mountedRef.current) setCreateError(r.message); return; }
      forgetNewStory();
      if (mountedRef.current) {
        setTitle(''); setPremise(''); setOpening(''); setHero(''); setStyle(p.playStyle ?? DEFAULT_PLAY_STYLE); setSecret({ ...emptySecret }); setPolicy(noPolicy); setProtagonist(noProtagonist); setNewOpen(false);
      }
      // Always invoke host callbacks (recovery key modal / close drawer) even if opening the story already unmounted StoriesPanel.
      if (keyringFailed) p.showRecoveryKey(password, `Could not register this key in your Master Vault. Save this password to unlock “${story.title}”!`);
      else if (r.value.recoveryKey) p.showRecoveryKey(r.value.recoveryKey, `It unlocks “${story.title}”.`);
      p.onOpened();
    } catch (e) {
      if (mountedRef.current) setCreateError(e instanceof Error ? e.message : 'Could not create the story.');
    } finally {
      if (mountedRef.current) setCreating(false);
    }
  };

  const encryptLocalStory = async (entry: LocalStoryMeta, password: string | null, recovery: boolean): Promise<string | null> => {
    if (!p.localController) return 'Local storage unavailable.';
    const autoMaster = password === null;
    if (autoMaster && !masterVault.getSnapshot().unlocked) return 'Unlock your Master Vault first.';
    if (!autoMaster && !password) return 'Choose a password first.';
    try {
      // Encrypting an outdated copy and deleting the other one would lose what was played on another device.
      const seen = await p.localController.confirmSynced(entry.id);
      if (!seen.ok) return `“${entry.title}” cannot be encrypted yet. ${seen.message}`;
      const read = await p.localController.readForMigration(entry.id);
      if (!read.ok) return read.message;
      const pw = autoMaster ? generateStorySecret() : password;
      const created = await c.create({ story: read.value.story, media: read.value.media, password: pw, recovery: autoMaster ? false : recovery, open: false });
      if (!created.ok) return created.message;
      if (autoMaster) {
        try {
          await masterVault.putStorySecret(created.value.id, pw, 'password');
        } catch {
          // Roll back the encrypted copy if we couldn't record its random key; otherwise show the key so it isn't lost.
          const rolledBack = await c.remove(created.value.id).catch(() => ({ ok: false as const }));
          if (!rolledBack.ok) {
            p.showRecoveryKey(pw, `Could not store this key in your Master Vault. Save this password to unlock “${entry.title}”!`);
            return 'Encrypted story created, but its key could not be stored in the Master Vault. Save the shown password; the local copy was kept.';
          }
          return 'Could not store the new story key in your Master Vault. Your local story was kept unchanged.';
        }
      }
      if (created.value.recoveryKey) p.showRecoveryKey(created.value.recoveryKey, `It unlocks “${entry.title}”.`);
      const again = await p.localController.confirmSynced(entry.id);
      if (!again.ok || again.value !== seen.value) {
        return `“${entry.title}” was encrypted, but its unprotected copy was kept: ${again.ok ? 'it changed on another device in the meantime.' : again.message}`;
      }
      const removedLocal = await p.localController.remove(entry.id);
      if (!removedLocal.ok) {
        return `“${entry.title}” was encrypted, but removing the unencrypted local copy failed: ${removedLocal.message}`;
      }
      if (mountedRef.current) setMsg(`“${entry.title}” is now encrypted${autoMaster ? ' inside your Master Vault' : ''}.`);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : 'Could not encrypt the local story.';
    }
  };

  const protectAllLocalIntoMaster = async () => {
    if (!masterVault.getSnapshot().unlocked || !p.localController) return;
    let moved = 0;
    for (const item of [...localStories]) {
      const errMsg = await encryptLocalStory(item, null, false);
      if (errMsg) { if (mountedRef.current) setMsg(errMsg); return; }
      moved++;
    }
    if (moved > 0 && mountedRef.current) setMsg(`Encrypted ${moved} ${moved === 1 ? 'story' : 'stories'} into your Master Vault.`);
  };

  /** Migrates an encrypted vault story (and all its images) to passwordless server-synced storage, then removes the encrypted copy. */
  const decryptVaultStory = async (entry: VaultEntry, secretText?: string, kind: 'password' | 'recovery' = 'password'): Promise<string | null> => {
    if (!p.localController) return 'Passwordless storage is unavailable.';
    try {
      const isCurrentlyOpen = open?.id === entry.id;
      const saved = !secretText && masterVault.getSnapshot().unlocked ? masterVault.getStorySecret(entry.id) : null;
      const exported = await c.exportForMigration(entry.id, secretText ?? saved?.secret, secretText ? kind : (saved?.kind ?? 'password'));
      if (!exported.ok) return exported.message;
      const { story, media: mediaItems } = exported.value;
      if (isCurrentlyOpen) {
        const locked = await c.lock();
        if (!locked.ok) return locked.message;
      }
      const created = await p.localController.create(story, mediaItems, false);
      if (!created.ok) return created.message;
      const now = p.localController.getSnapshot().stories.find((s) => s.id === created.value);
      const removed = await c.remove(entry.id);
      if (!removed.ok) {
        return `“${entry.title}” was copied to passwordless storage, but removing the old encrypted copy failed: ${removed.message}`;
      }
      if (masterVault.getSnapshot().unlocked && masterVault.hasStorySecret(entry.id)) {
        try { await masterVault.removeStorySecret(entry.id); } catch { /* non-fatal */ }
      }
      if (mountedRef.current) setMsg(created.value === story.id
        ? `“${entry.title}” no longer requires a password${now?.stored === 'both' && !now.unsent ? ' and is synced to your server' : ''}.`
        : `“${entry.title}” no longer requires a password. You already had a copy of it without one, so this one was added as a separate story.`);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : 'Could not remove the story password.';
    }
  };

  const decryptAllMasterStories = async (): Promise<string | null> => {
    if (!masterVault.getSnapshot().unlocked || !p.localController) return 'Unlock your Master Vault first.';
    const linked = snap.library.filter((s) => masterVault.hasStorySecret(s.id));
    if (!linked.length) return 'No linked Master Vault stories to convert.';
    let moved = 0;
    for (const entry of linked) {
      const errMsg = await decryptVaultStory(entry);
      if (errMsg) return `Converted ${moved} of ${linked.length} stories before an error on “${entry.title}”: ${errMsg}`;
      moved++;
    }
    if (mountedRef.current) setMsg(`Converted ${moved} encrypted ${moved === 1 ? 'story' : 'stories'} to passwordless storage.`);
    return null;
  };

  const duplicateOpenEncrypted = async () => {
    if (!open) return;
    if (masterVault.getSnapshot().unlocked) {
      try {
        const pw = generateStorySecret();
        const r = await c.duplicate(open.epoch, `${open.story.title} (copy)`, pw, false);
        if (!mountedRef.current) return;
        if (!r.ok) { setMsg(r.message); return; }
        try {
          await masterVault.putStorySecret(r.value.id, pw, 'password');
          if (mountedRef.current) setMsg(`Duplicated “${open.story.title}” and protected the copy inside your Master Vault.`);
        } catch {
          p.showRecoveryKey(pw, `Could not save the copy's key to your Master Vault. Save this password to unlock “${open.story.title} (copy)”!`);
          if (mountedRef.current) setMsg(`Duplicated “${open.story.title}”, but the Master Vault keyring could not save its key — copy the shown password immediately.`);
        }
      } catch (e) {
        if (mountedRef.current) setMsg(e instanceof Error ? e.message : 'Could not duplicate the story.');
      }
      return;
    }
    setDialog({ kind: 'duplicate' });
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
    try {
      const r = await c.exportEncrypted(id);
      if (!mountedRef.current) return;
      if (!r.ok) { setMsg(r.message); return; }
      download(r.value.name, r.value.blob);
      setMsg(`Exported an encrypted file. It needs the story password to open.${master.configured && !master.unlocked ? ' If your Master Vault keeps that password, unlock the vault and export again to see it.' : ''}`);
      // The vault makes up the passwords of its stories and forgets them with the story. Nobody could open this file then.
      const key = master.unlocked ? masterVault.getStorySecret(id) : null;
      if (key) setDialog({ kind: 'exported', title: snap.library.find((s) => s.id === id)?.title ?? 'this story', key });
    } catch (e) {
      if (mountedRef.current) setMsg(e instanceof Error ? e.message : 'Could not export the story.');
    }
  };
  const review = async (conflict: ConflictCopy) => {
    setDialog({ kind: 'conflict', conflict, preview: null });
    // an orphan's story key is gone with its story, so there is nothing to preview
    if (conflict.orphan && !conflict.readable) return;
    try {
      const preview = await c.previewConflict(conflict.name);
      if (mountedRef.current) setDialog((d) => (d?.kind === 'conflict' && d.conflict.name === conflict.name ? { ...d, preview } : d));
    } catch (e) {
      if (mountedRef.current) {
        const message = e instanceof Error ? e.message : 'Could not preview the conflicting copy.';
        setDialog((d) => (d?.kind === 'conflict' && d.conflict.name === conflict.name ? { ...d, preview: { ok: false, code: 'io', message } } : d));
      }
    }
  };

  const form = (
    <form className="stack card" onSubmit={(e) => { e.preventDefault(); if (e.target !== e.currentTarget) return; void create(); }}>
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
      <PolicyOption value={policy} onChange={setPolicy} unencrypted={protectionMode === 'local'} disabled={disabled || creating} />
      <ProtagonistOption value={protagonist} onChange={setProtagonist} disabled={disabled || creating} />
      <ProtectionChoice
        mode={p.onCreateLocal ? protectionMode : (protectionMode === 'local' ? 'password' : protectionMode)}
        onModeChange={setProtectionMode}
        secret={secret}
        onSecretChange={setSecret}
        secure={snap.secure}
        remoteOn={remoteOn || !!p.localSnap?.remote}
        showRecovery
        disabled={p.busy || creating}
      />
      {createError && <p className="warn" role="alert">{createError}</p>}
      <button type="submit" disabled={p.busy || creating || (protectionMode !== 'local' && !snap.secure) || !protectionReady(protectionMode, master.unlocked, secret) || !policyChoiceReady(policy) || (protagonist.on && !protagonist.password)}>{creating ? 'Creating…' : 'Create story'}</button>
    </form>
  );

  const formReady = ready && !waiting;
  const showForm = newOpen;
  const needle = query.trim().toLocaleLowerCase();
  const everything: LibraryItem[] = [...(p.localController && p.onOpenLocal ? localStories : []), ...snap.library];
  const shown = sortLibrary(needle ? everything.filter((s) => s.title.toLocaleLowerCase().includes(needle)) : everything, sort);
  const count = everything.length;
  const recent = count > 1 && !needle && !newOpen ? recentlyPlayed(everything) : [];
  const [latest, ...earlier] = recent;
  const isOpen = (s: LibraryItem) => (isVault(s) ? open : localOpen)?.id === s.id;
  const reorder = (next: LibrarySort) => { setSort(next); saveLibrarySort(next); };
  const openLocalEntry = (s: LocalStoryMeta) => {
    if (localOpen?.id === s.id) { p.onOpened(); return; }
    if (openingId) return;
    // One that is only on the server has to be fetched first.
    setOpeningId(s.id);
    void Promise.resolve(p.onOpenLocal?.(s.id)).finally(() => { if (mountedRef.current) setOpeningId(null); });
  };
  const openEntry = (s: VaultEntry) => {
    if (open?.id === s.id) { p.onOpened(); return; }
    if (openingId) return;
    const saved = master.unlocked ? masterVault.getStorySecret(s.id) : null;
    if (saved) {
      setOpeningId(s.id);
      setMsg(null);
      void c.unlock(s.id, saved.secret, saved.kind).then((r) => {
        if (mountedRef.current) setOpeningId(null);
        if (r.ok) p.onOpened();
        else if (mountedRef.current) {
          setMsg(`Master Vault key did not unlock “${s.title}” (${r.message}). Enter its password to re-link it.`);
          setDialog({ kind: 'unlock', entry: s });
        }
      }, (err) => {
        if (!mountedRef.current) return;
        setOpeningId(null);
        setMsg(err instanceof Error ? err.message : `Could not unlock “${s.title}”.`);
        setDialog({ kind: 'unlock', entry: s });
      });
      return;
    }
    setDialog({ kind: 'unlock', entry: s });
  };
  const openItem = (s: LibraryItem) => (isVault(s) ? openEntry(s) : openLocalEntry(s));
  const blocked = (s: LibraryItem) => (isVault(s) ? disabled && !isOpen(s) : p.busy) || openingId === s.id;
  /** Under the title in "Continue playing". A locked story says so, because it will ask for its password. */
  const resume = (s: LibraryItem) => `${facts(s)}${isVault(s) && !isOpen(s) && !(master.unlocked && masterVault.hasStorySecret(s.id)) ? ' · locked' : ''}`;
  const coverOf = (s: LibraryItem) => {
    const art = isVault(s) ? null : p.localController?.coverUrl(s.id, s.cover);
    return art ? <img src={art} alt="" className="jacket-art" />
      : <LibraryCover id={s.id} updatedAt={s.updatedAt} title={s.title} canPreview={isVault(s) && (remoteOn || snap.remote === 'offline')} />;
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

  const localCard = (ls: LocalStoryMeta) => {
    const here = isOpen(ls);
    return (
      <li key={`local-${ls.id}`} className={`library-book ${here ? 'active' : ''}`}>
        <div className="library-jacket" aria-hidden="true" onClick={hitPrimary}>
          {coverOf(ls)}
          <span className="jacket-state">{here ? '●' : '○'}</span>
        </div>
        <div className="story-meta library-meta">
          <strong className="library-book-title" title={ls.title}>{ls.title}</strong>
          <span className="library-state">{here ? 'Open' : 'Ready · No password'}</span>
          <span className="library-sub" title={`Created ${date(ls.createdAt)}`}>{facts(ls, sort.by)}</span>
          <span className="library-sub">{placeLabel(ls, !!p.localSnap?.remote)}</span>
        </div>
        <div className="library-actions">
          <button
            type="button"
            className="library-primary"
            disabled={blocked(ls)}
            onClick={() => openLocalEntry(ls)}
          >
            {here ? 'Return to story' : openingId === ls.id ? 'Opening…' : 'Open'}
          </button>
          <details className="library-more">
            <summary aria-label={`More actions for “${ls.title}”`}>More</summary>
            <div className="library-secondary">
              {snap.secure && master.unlocked && (
                <button
                  type="button"
                  className="ghost"
                  disabled={disabled || migratingId !== null}
                  onClick={() => {
                    setMigratingId(ls.id);
                    void encryptLocalStory(ls, null, false).then((err) => {
                      if (!mountedRef.current) return;
                      setMigratingId(null);
                      if (err) setMsg(err);
                    });
                  }}
                >
                  {migratingId === ls.id ? 'Encrypting…' : 'Encrypt into Master Vault'}
                </button>
              )}
              {snap.secure && !master.unlocked && (
                <button type="button" className="ghost" disabled={disabled || migratingId !== null} onClick={() => setDialog({ kind: 'encrypt-local', entry: ls })}>
                  Encrypt with password…
                </button>
              )}
              <button type="button" className="ghost" disabled={p.busy} onClick={() => void p.localController?.duplicate(ls.id).then((r) => { if (mountedRef.current) setMsg(r.ok ? `Duplicated “${ls.title}”.` : r.message); }, (err) => { if (mountedRef.current) setMsg(err instanceof Error ? err.message : 'Could not duplicate story.'); })}>Duplicate</button>
              <button type="button" className="ghost" disabled={p.busy} onClick={() => void p.localController?.exportReadable(ls.id).then((r) => { if (!mountedRef.current) return; if (r.ok) download(r.value.name, r.value.blob); else setMsg(r.message); }, (err) => { if (mountedRef.current) setMsg(err instanceof Error ? err.message : 'Could not export story.'); })}>Export JSON</button>
              <button type="button" className="ghost danger" disabled={p.busy} onClick={() => setDialog({ kind: 'delete-local', entry: ls })}>Delete…</button>
            </div>
          </details>
        </div>
      </li>
    );
  };
  const vaultCard = (s: VaultEntry) => {
    const here = isOpen(s);
    const inMaster = master.unlocked && masterVault.hasStorySecret(s.id);
    const busyHere = openingId === s.id;
    return (
      <li key={`vault-${s.id}`} className={`library-book ${here ? 'active' : 'locked'}`}>
        <div className="library-jacket" aria-hidden="true" onClick={hitPrimary}>
          {coverOf(s)}
          <span className="jacket-state">{here ? '●' : <Icon kind={inMaster ? 'studio' : 'lock'} size={15} />}</span>
        </div>
        <div className="story-meta library-meta">
          <strong className="library-book-title" title={s.title}>{s.title}</strong>
          <span className="library-state">{here ? 'Unlocked' : inMaster ? 'Master Vault' : master.configured && !master.unlocked ? 'Locked · Vault' : 'Locked'}</span>
          <span className="library-sub" title={`Created ${date(s.createdAt)}`}>{facts(s, sort.by)}</span>
          <span className="library-sub">{storedLabel(s)}</span>
          {s.readable.map((r, i) => <span key={i} className="warn-text">{copyLabel(r)}</span>)}
          {s.readable.length > 0 && !remoteOn && <span className="library-sub">Sign in to check the server for readable copies too.</span>}
        </div>
        <div className="library-actions">
          {here
            ? <button type="button" className="library-primary" aria-label={`Return to “${s.title}”`} onClick={p.onOpened}>Return to story</button>
            : <button type="button" className="library-primary" disabled={disabled || busyHere} onClick={() => openEntry(s)}>{busyHere ? 'Opening…' : inMaster ? 'Open' : 'Unlock'}</button>}
          <details className="library-more">
            <summary aria-label={`More actions for “${s.title}”`}>More</summary>
            <div className="library-secondary">
              {here && <button type="button" className="ghost" disabled={disabled} onClick={() => void duplicateOpenEncrypted()}>Duplicate</button>}
              {here && <button type="button" className="ghost" disabled={disabled} onClick={() => setDialog({ kind: 'password' })}>Change password</button>}
              {p.localController && <button type="button" className="ghost" disabled={disabled} onClick={() => setDialog({ kind: 'decrypt-vault', entry: s })}>Remove password…</button>}
              <button type="button" className="ghost" disabled={disabled} onClick={() => void exportOne(s.id)}>Export</button>
              {!here && <button type="button" className="ghost danger" disabled={disabled} onClick={() => setDialog({ kind: 'delete', entry: s })}>Delete…</button>}
            </div>
          </details>
        </div>
        {s.readable.length > 0 && <button type="button" className="ghost" disabled={disabled} onClick={() => setDialog({ kind: 'readable', entry: s })}>Delete readable copies…</button>}
      </li>
    );
  };

  const linkedVaultCount = master.unlocked
    ? snap.library.filter((s) => masterVault.hasStorySecret(s.id)).length
    : 0;

  return (
    <div className="stack vault-library library-home">
      {!snap.secure && (
        <p className="warn" role="alert" data-testid="insecure-notice">
          Protected stories need a secure connection: HTTPS, or this computer's localhost. This page was opened over an insecure address, so creating, unlocking and importing are disabled.
        </p>
      )}
      <header className="library-head">
        <div className="library-heading">
          <h2 className="library-title">Library</h2>
          {snap.ready && count > 0 && <p className="library-count" aria-live="polite">{needle ? `${shown.length} of ${count}` : count} {count === 1 ? 'story' : 'stories'}</p>}
        </div>
        <div className="library-bar">
          {formReady && (!firstRun || newOpen) && (
            <button type="button" className="library-new-toggle" aria-expanded={newOpen} aria-controls="library-new" onClick={toggleNew}>
              <Icon kind={newOpen ? 'close' : 'plus'} /><span className="btn-label">{newOpen ? 'Close new story' : 'New story'}</span>
            </button>
          )}
          {formReady && !firstRun && p.onOpenStudio && (
            <button type="button" className="ghost library-new-toggle" title="Create Storyline" disabled={disabled} onClick={p.onOpenStudio}>
              <Icon kind="writing" size={18} /><span>Create Storyline</span>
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
              void drop(e.dataTransfer);
            }}
          >
            <button type="button" className="ghost" title="Choose one or more ZIP packages, JSON files or PNG character cards" disabled={disabled} onClick={() => file.current?.click()}><Icon kind="import" size={18} />Import stories…</button>
            <input ref={file} type="file" multiple accept="application/json,.json,application/zip,application/x-zip-compressed,.zip,image/png,.png" hidden onChange={(e) => void pick([...e.target.files ?? []])} />
            {canDrop && <span className="hint">or drop ZIP, JSON or PNG files here</span>}
          </div>
        </div>
      </header>
      {!ready && <p className="note" role="status">Opening your library…</p>}
      {problem && <p className="warn" role="alert">{problem}</p>}
      {waiting && <p className="note" role="status">Looking for your stories on the server…</p>}
      {ready && elsewhere === 'unreachable' && (
        <div className="row tight wrap" role="status">
          <p className="note">Your SillyNexus server is not answering, so stories saved only there are not shown.</p>
          {p.onRetryServer && <button type="button" className="ghost small-btn" onClick={p.onRetryServer}>Try again</button>}
        </div>
      )}
      {firstRun && formReady && !newOpen && (
        <section className="library-invite" aria-labelledby="library-invite-title">
          <h3 id="library-invite-title">Start your first story</h3>
          <p>Start with a title and a premise, or use Create Storyline to build a cast, add artwork and write alternate openings.</p>
          <div className="row tight wrap">
            <button type="button" aria-expanded={false} aria-controls="library-new" disabled={p.busy} onClick={toggleNew}><Icon kind="plus" size={18} />New story</button>
            {p.onOpenStudio && (
              <button type="button" className="ghost" disabled={p.busy} onClick={p.onOpenStudio}><Icon kind="writing" size={18} />Create Storyline</button>
            )}
          </div>
        </section>
      )}
      {p.intro}
      {formReady && (
        <MasterVaultBanner
          secure={snap.secure}
          remoteOn={remoteOn}
          busy={p.busy}
          linkedStoryCount={linkedVaultCount}
          localStoryCount={localStories.length}
          onProtectAllLocal={p.localController ? protectAllLocalIntoMaster : undefined}
          onDecryptAllVault={p.localController ? decryptAllMasterStories : undefined}
          onLockAll={p.onLockVault ?? (async () => { masterVault.lock(); })}
          showRecoveryKey={p.showRecoveryKey}
        />
      )}
      {formReady && <div id="library-new" ref={newPanel} className="library-new" hidden={!showForm}>{form}</div>}
      {(count > 1 || query !== '') && (
        <input type="search" className="library-search" aria-label="Search stories" placeholder="Search stories by title" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {latest && (
        <section className="library-recent" aria-labelledby="library-recent-title">
          <h3 id="library-recent-title" className="library-section-title">Continue playing</h3>
          <div className="library-continue">
            <button type="button" className="library-continue-go" aria-label={`Continue “${latest.title}”`} disabled={blocked(latest)} onClick={() => openItem(latest)}>
              <span className="library-continue-cover" aria-hidden="true">{coverOf(latest)}</span>
              <span className="library-continue-text">
                <strong>{latest.title}</strong>
                <span className="library-sub">{resume(latest)}</span>
                <span className="library-resume">{isOpen(latest) ? 'Return to story' : openingId === latest.id ? 'Opening…' : 'Continue'} <Icon kind="next" size={16} /></span>
              </span>
            </button>
          </div>
          {earlier.length > 0 && (
            <ol className={`library-recent-list${allRecent ? ' all' : ''}`} start={2}>
              {(allRecent ? earlier : earlier.slice(0, RECENT_WIDE)).map((s) => (
                <li key={isVault(s) ? `vault-${s.id}` : `local-${s.id}`}>
                  <button type="button" className="ghost" title={s.title} disabled={blocked(s)} onClick={() => openItem(s)}>
                    <span className="library-recent-cover" aria-hidden="true">{coverOf(s)}</span>
                    <strong>{s.title}</strong>
                    <span className="library-sub">{openingId === s.id ? 'Opening…' : resume(s)}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
          {earlier.length > RECENT_NARROW && (
            <button type="button" className={`ghost library-recent-more${earlier.length > RECENT_WIDE ? '' : ' narrow'}`} aria-expanded={allRecent} onClick={() => setAllRecent((v) => !v)}>
              {allRecent ? 'Show fewer' : `Show all ${recent.length} played stories`}
            </button>
          )}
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
      <section className="library-shelf-wrap" aria-label="All stories">
        {count > 1 && (
          <div className="library-shelf-head">
            <h3 className="library-section-title">All stories</h3>
            <div className="library-sort">
              <label><span>Sort by</span>
                <select value={sort.by} onChange={(e) => { const by = e.target.value as LibrarySortKey; reorder({ by, dir: LIBRARY_SORTS[by].first }); }}>
                  {Object.entries(LIBRARY_SORTS).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
              <button type="button" className="ghost" title="Reverse the order" onClick={() => reorder({ ...sort, dir: sort.dir === 'asc' ? 'desc' : 'asc' })}>
                <span aria-hidden="true">{sort.dir === 'asc' ? '↑' : '↓'}</span> {LIBRARY_SORTS[sort.by][sort.dir]}
              </button>
            </div>
            {SORT_NOTES[sort.by] && <p className="hint">{SORT_NOTES[sort.by]}{everything.some((s) => s.tokens === undefined) ? ' Protected stories get their numbers when you first open them on this device.' : ''}</p>}
          </div>
        )}
        {needle && shown.length === 0 && <p className="library-empty" role="status">No story title matches “{query.trim()}”.</p>}
        <ul className="library-shelf" data-testid="story-list">{shown.map((s) => (isVault(s) ? vaultCard(s) : localCard(s)))}</ul>
        {snap.ready && <div className="library-prefs"><LibraryCoverSetting />
          <details className="library-privacy"><summary>Story privacy</summary>
            <p>Stories and original artwork are encrypted before storage or sync. Reloading locks open stories. During play, the story context goes to your chosen model provider; the cover preview does not.</p>
            <p>To sort your library, this device also remembers when each protected story was played, its turns, its size and the tokens it used. That does not sync.</p>
          </details>
        </div>}
      </section>
      <section className="library-tools" aria-label="Writing resources">
        <h3 className="library-section-title">Writing resources</h3>
        <div className="library-tools-grid">
          <PolicyPanel secure={snap.secure} remote={remoteOn} />
          <ProtagonistPanel secure={snap.secure} remote={remoteOn} />
          <details className="card authoring-kit">
            <summary><strong>Write a story with another AI</strong></summary>
            <p className="hint">
              Give another AI the guide, JSON schema and example alongside material you have permission to use. Ask for a v3 story with the packs, cast, sheet rules and writing style you want. Import the JSON, or a ZIP containing story.json and every image it references. Review prompts and choose protection before saving.
            </p>
            <p className="hint">The guide covers packs, narrator tools, sheet reconciliation and updating a story in place. Ask for only the System or Storyteller changes you need. SillyNexus supplies play mode and active pack instructions separately.</p>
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
          key={`${dialog.entry.id}:${dialog.hint ?? ''}`}
          title={dialog.entry.title}
          intro={dialog.hint ?? (master.configured && !master.unlocked ? 'Enter your Master Vault password to unlock your vault and open this story, or enter this story’s own password.' : undefined)}
          rememberLabel={master.unlocked ? 'Save in Master Vault (encrypted) for 1-click open' : undefined}
          onClose={close}
          onSubmit={async (secretText, kind, remember) => {
            // If Master Vault is configured & locked, first try unlocking it with the entered secret so
            // Master-Vault-protected stories open in one step without needing a separate dialog.
            if (master.configured && !master.unlocked) {
              let vaultUnlocked = false;
              try {
                await masterVault.unlock(secretText, kind);
                vaultUnlocked = true;
              } catch { /* Not the Master Vault password — fall through to try as the story's own password. */ }
              if (vaultUnlocked) {
                const saved = masterVault.getStorySecret(dialog.entry.id);
                if (saved) {
                  const r = await c.unlock(dialog.entry.id, saved.secret, saved.kind);
                  if (!mountedRef.current) return null;
                  if (r.ok) { close(); p.onOpened(); return null; }
                  setDialog({ kind: 'unlock', entry: dialog.entry, hint: `Master Vault unlocked, but its saved key did not open “${dialog.entry.title}” (${r.message}). Enter this story’s password to re-link it.` });
                  return null;
                }
                if (mountedRef.current) setDialog({ kind: 'unlock', entry: dialog.entry, hint: `Master Vault unlocked! “${dialog.entry.title}” isn’t linked yet — enter this story’s own password once to open and link it.` });
                return null;
              }
            }
            const r = await c.unlock(dialog.entry.id, secretText, kind);
            if (r.ok) {
              if (masterVault.getSnapshot().unlocked && remember) {
                try { await masterVault.putStorySecret(dialog.entry.id, secretText, kind); } catch { /* non-fatal */ }
              }
              if (mountedRef.current) { close(); p.onOpened(); }
            }
            return fail(r);
          }}
        />
      )}
      {dialog?.kind === 'decrypt-vault' && (() => {
        const canDirect = open?.id === dialog.entry.id || (master.unlocked && masterVault.hasStorySecret(dialog.entry.id));
        if (canDirect) {
          return (
            <ConfirmDialog
              title={`Remove password from “${dialog.entry.title}”?`}
              confirmLabel="Remove password"
              body={
                <div className="stack">
                  <p>
                    This decrypts “{dialog.entry.title}” and all of its images, saves it as a regular passwordless story{p.localSnap?.remote ? ' synced to your SillyNexus server' : ''}, and deletes the old encrypted vault copy.
                  </p>
                  <p className="hint">You can re-encrypt it anytime from Library → More.</p>
                </div>
              }
              onClose={close}
              onConfirm={async () => {
                const errMsg = await decryptVaultStory(dialog.entry);
                if (!errMsg) close();
                return errMsg;
              }}
            />
          );
        }
        return (
          <UnlockDialog
            title={`Remove password from “${dialog.entry.title}”`}
            intro="Enter this story’s current password (or recovery key) once to decrypt it and convert it to passwordless storage."
            onClose={close}
            onSubmit={async (secretText, kind) => {
              const errMsg = await decryptVaultStory(dialog.entry, secretText, kind);
              if (!errMsg) close();
              return errMsg;
            }}
          />
        );
      })()}
      {dialog?.kind === 'delete-local' && (
        <ConfirmDialog
          title={`Delete “${dialog.entry.title}”?`}
          danger
          confirmLabel="Delete story"
          body={<p className="warn">This permanently deletes the story{dialog.entry.playthroughs ? `, its ${dialog.entry.playthroughs} playthroughs` : ''} and its images from this device, from your server and from every other device that syncs with it. Without a backup this cannot be undone.</p>}
          onClose={close}
          onConfirm={async () => {
            if (!p.localController) return 'Local storage unavailable.';
            const r = await p.localController.remove(dialog.entry.id);
            if (r.ok) close();
            return fail(r);
          }}
        />
      )}
      {dialog?.kind === 'encrypt-local' && (
        <SetPasswordDialog
          title={`Encrypt “${dialog.entry.title}”`}
          intro="Choose a password to encrypt this local story and its images. Once encrypted, the unencrypted local copy is removed."
          submitLabel="Encrypt story"
          onClose={close}
          onSubmit={async (pw, rec) => {
            const errMsg = await encryptLocalStory(dialog.entry, pw, rec);
            if (!errMsg) close();
            return errMsg;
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
            body={<p className="warn">The protected story, every playthrough in it and its images are permanently deleted from this device and, when signed in, from the server{copies ? `, together with its ${copies === 1 ? 'sync conflict copy' : `${copies} sync conflict copies`}` : ''}. Without a backup this cannot be undone.</p>}
            onClose={close}
            onConfirm={async () => {
              const r = await c.remove(dialog.entry.id);
              if (r.ok) {
                if (masterVault.getSnapshot().unlocked) await masterVault.removeStorySecret(dialog.entry.id).catch(() => undefined);
                if (mountedRef.current) close();
              }
              return fail(r);
            }}
          />
        );
      })()}
      {dialog?.kind === 'exported' && (
        <RecoveryKeyDialog recoveryKey={dialog.key.secret} what={dialog.key.kind === 'recovery' ? 'recovery key' : 'password'} note="" onDone={close}
          label={`The file you exported from “${dialog.title}” only opens with this. Your Master Vault keeps it for you, but deletes it together with the story.`} />
      )}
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
          encryptByDefault={p.encryptByDefault}
          remoteOn={remoteOn || !!p.localSnap?.remote}
          secure={snap.secure}
          library={[...snap.library, ...localStories].map((s) => s.title)}
          onClose={close}
          importStories={(input, opts) => c.importStories(input, opts)}
          importLocal={p.onImportLocal}
          onImported={(n, recoveryKey, res) => {
            close();
            setMsg(`${res ? importMessage(res) : `Imported ${n} ${n === 1 ? 'story' : 'stories'}.`} Your API key was not imported.`);
            if (recoveryKey) p.showRecoveryKey(recoveryKey, 'It unlocks every story from this import.');
          }}
        />
      )}
      {dialog?.kind === 'bulk' && p.onImportLocal && (
        <BulkImportDialog
          files={dialog.files}
          endpoint={p.endpoint}
          playStyle={p.playStyle}
          library={[...snap.library, ...localStories].map((s) => s.title)}
          masterUnlocked={master.unlocked}
          encryptByDefault={p.encryptByDefault}
          remoteOn={remoteOn || !!p.localSnap?.remote}
          secure={snap.secure}
          importStories={(input, opts) => c.importStories(input, opts)}
          importLocal={p.onImportLocal}
          importEncrypted={(text) => c.importEncrypted(text)}
          remove={(id) => c.remove(id)}
          showRecoveryKey={p.showRecoveryKey}
          onClose={(report) => { close(); if (report) setMsg(report); }}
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
