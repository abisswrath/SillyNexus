/**
 * Frozen SN-008 client vault contract, shared by the core package (SN-008K, implements it)
 * and the application/UI package (SN-008W, consumes it). Changing a signature or a documented
 * guarantee requires the integrator's approval.
 *
 * Privacy rules for every implementation:
 * - Story content, media bytes, passwords, recovery keys and data keys never reach logs, thrown
 *   messages, plaintext browser/server storage or unencrypted exports.
 * - Locked stories expose only public envelope metadata (id, title, timestamps).
 * - `message` strings are safe to show; they never quote story text or secrets.
 */
import type { LibraryStory } from './libraryIndex.ts';
import type { MediaExport, StorageLike } from './storage.ts';
import type { Story } from './types.ts';
import type { VaultMediaItem } from './vaultEnvelope.ts';
import type { VaultStore } from './vaultStore.ts';
import type * as api from '../api.ts';

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 1024;
/** Shown when the browser's storage does not work. It says nothing about what is stored, so no list may be emptied for it. */
export const UNREADABLE = 'This browser cannot read the stories stored on this device right now, so some may be missing here. Reload the page, or restart the browser if that does not help.';

export type VaultFailure =
  | 'insecure-context'
  | 'locked'
  | 'busy'
  | 'invalid-input'
  | 'weak-password'
  | 'wrong-password'
  | 'wrong-recovery-key'
  | 'no-such-wrap'
  | 'invalid-envelope'
  | 'unsupported'
  | 'corrupt'
  | 'too-large'
  | 'invalid-media'
  | 'quota'
  | 'io'
  | 'stale'
  | 'exists'
  | 'not-found'
  | 'network'
  | 'unauthorized'
  | 'server'
  | 'conflict';

export type VaultResult<T = undefined> = { ok: true; value: T } | { ok: false; code: VaultFailure; message: string };

/** A readable (unencrypted) copy of a protected story that is still known to exist. */
export type ReadableCopy =
  | { kind: 'browser-library' }
  | { kind: 'browser-media'; count: number }
  | { kind: 'server-file' }
  | { kind: 'server-conflict'; name: string };

/** Locked library card: public metadata only. */
/** The numbers are only known for stories opened, created or saved on this device. */
export interface VaultEntry extends LibraryStory {
  stored: 'device' | 'server' | 'both';
  sync: 'synced' | 'pending' | 'conflict' | 'failed' | 'device-only';
  /** Empty when no readable copy is known to remain. */
  readable: ReadableCopy[];
}

/** An unencrypted story in the old browser library and/or on the server, eligible for protection. */
export interface LegacyEntry {
  id: string;
  title: string;
  updatedAt: number;
  sources: ('browser' | 'server')[];
  turns: number;
  images: number;
  /** Referenced images that could not be found; reported before protection, never silently dropped. */
  missingImages: number;
  /** A protected story with this id already exists, so this readable copy is a leftover. */
  protectedCopy: boolean;
  /**
   * Only when `protectedCopy`: 'same' means this readable copy is the verified source of the protected
   * story and may be deleted with `removeReadable`; 'differs' means it is newer than or different from
   * that verified source (or verification never completed), so it must be protected as a separate
   * story with `migrate` and never offered as a leftover to delete.
   */
  leftover?: 'same' | 'differs';
}

/** A server conflict copy (the version that lost a concurrent save). */
export interface ConflictCopy {
  name: string;
  id: string;
  /** Public title when known. */
  title?: string;
  readable: boolean;
  /** Its story is in neither this browser's nor the server's library (deleted), so the copy cannot be opened here. */
  orphan?: boolean;
}

export interface SaveStatus {
  state: 'saved' | 'saving' | 'unsaved' | 'failed';
  message?: string;
  savedAt?: number;
}

export interface OpenStory {
  id: string;
  /** Changes on every open, close and reload. Async work must compare it before applying results. */
  epoch: number;
  story: Story;
  save: SaveStatus;
  /** A newer version saved by another device or tab exists; `reloadOpen()` applies it. */
  newer: boolean;
  conflicts: ConflictCopy[];
  /** Images this story references whose encrypted data is missing or unreadable on this device (the rest of the story is unaffected). */
  brokenMedia?: string[];
}

export type VaultOp =
  | 'start'
  | 'unlock'
  | 'create'
  | 'lock'
  | 'import'
  | 'export'
  | 'password'
  | 'delete'
  | 'duplicate'
  | 'migrate'
  | 'cleanup'
  | 'sync'
  | 'conflict';

export interface VaultBusy {
  op: VaultOp;
  id?: string;
  progress?: { done: number; total: number };
}

export interface VaultSnapshot {
  /** `isSecureContext` with Web Crypto available. When false every protected operation fails with `insecure-context`. */
  secure: boolean;
  /** The first local listing finished. */
  ready: boolean;
  remote: 'off' | 'on' | 'unauthorized' | 'offline';
  /** The server has said which stories it has, so none is missing from `library`. */
  listed: boolean;
  /** Why `library` may lack some that are stored on this device. */
  problem?: string;
  library: VaultEntry[];
  legacy: LegacyEntry[];
  conflicts: ConflictCopy[];
  open: OpenStory | null;
  busy: VaultBusy | null;
  sync: { state: 'idle' | 'running' | 'failed'; at?: number; message?: string };
}

export interface NewVaultInput {
  story: Story;
  media?: VaultMediaItem[];
  password: string;
  recovery: boolean;
  /** Open the new story after creating it (locking the current one first). */
  open?: boolean;
}

export interface CreatedVault {
  id: string;
  /** Shown once to the user; never stored by the application. */
  recoveryKey?: string;
}

export interface ImportInput {
  stories: Story[];
  media: MediaExport[];
  password: string;
  recovery: boolean;
}

export interface ImportedVaults {
  ids: string[];
  /** One recovery key shared by the whole batch when requested. */
  recoveryKey?: string;
  /** One entry per imported story, in order. Counts and a server reason only. */
  outcomes?: ImportOutcome[];
}

export type ImportStepId = 'encrypt' | 'save-images' | 'verify' | 'save-story' | 'upload' | 'confirm';

/** Counts only: never a key, password, image bytes or story text. `story` is 1-based. */
export type ImportProgress =
  | { step: ImportStepId; status: 'running'; story: number; stories: number; done?: number; total?: number }
  | { step: ImportStepId; status: 'done'; story: number; stories: number; done?: number; total?: number }
  | { step: ImportStepId; status: 'warning' | 'failed'; story: number; stories: number; message: string }
  /** Signed out: steps 'upload' and 'confirm' are replaced by this one event. */
  | { step: 'upload'; status: 'skipped'; story: number; stories: number };

export interface ImportOutcome {
  id: string;
  images: number;
  verified: boolean;
  upload: 'done' | 'warning' | 'signed-out' | 'local-only';
  /** The server's reason when upload is 'warning'. */
  message?: string;
}

export interface ImportOptions {
  onProgress?: (e: ImportProgress) => void;
}

export interface MigrationOutcome {
  id: string;
  title: string;
  ok: boolean;
  /** The sealed copy was reopened and compared with the original before reporting success. */
  verified: boolean;
  message: string;
  /** Readable copies that still exist; removal is a separate, explicit `removeReadable` call. */
  readable: ReadableCopy[];
}

export interface MigrationResult {
  outcomes: MigrationOutcome[];
  /** One recovery key shared by the batch when requested. */
  recoveryKey?: string;
}

export interface ExportFile {
  name: string;
  blob: Blob;
}

export interface ConflictPreview {
  title: string;
  updatedAt: number;
  turns: number;
  readable: boolean;
}

type MediaRemote = Pick<typeof api, 'putMedia' | 'getMedia' | 'missingMedia'>;
/** The image functions are optional so a caller passing only the story functions keeps working: the controller defaults them to `src/api.ts`. */
export type RemoteLibrary = Pick<
  typeof api,
  'listLibrary' | 'getStory' | 'putStory' | 'deleteStory' | 'readLibraryConflict' | 'encryptLibraryConflict' | 'deleteLibraryConflict'
> &
  Partial<MediaRemote>;

export interface LegacyMedia {
  list(): Promise<string[]>;
  read(ids: string[]): Promise<MediaExport[]>;
  remove(ids: string[]): Promise<number>;
}

export interface VaultControllerDeps {
  /** Encrypted records; defaults to the IndexedDB store. */
  store?: VaultStore;
  /** Server library functions from `src/api.ts`; required for remote features. */
  remote?: RemoteLibrary;
  /** localStorage-like storage holding the legacy library and vault sync metadata. */
  storage?: StorageLike;
  /** Old unencrypted media store; defaults to the legacy functions in `media.ts`. */
  legacyMedia?: LegacyMedia;
  now?: () => number;
  /** Debounce before sealing committed changes, in milliseconds. */
  saveDelayMs?: number;
  /** While signed in, quiet time after the last local write before an automatic sync uploads it (default 4000). Zero or less disables it. */
  autoSyncDelayMs?: number;
}

export interface VaultController {
  /** For `useSyncExternalStore`: `getSnapshot()` returns the same object until something changes. */
  subscribe(listener: () => void): () => void;
  getSnapshot(): VaultSnapshot;

  /** Idempotent. Lists encrypted records and the legacy library without decrypting anything. */
  start(): Promise<void>;
  /** Enables server access after sign-in, disables it on sign-out. Enabling refreshes and syncs. */
  setRemote(enabled: boolean): void;
  refresh(): Promise<void>;

  /** Seals a new story with a fresh key. Opening locks the current story first. */
  create(input: NewVaultInput): Promise<VaultResult<CreatedVault>>;
  /**
   * Opens one story. Locks the currently open story first; if its pending changes cannot be saved
   * the current story stays open and this call fails with that save failure.
   */
  unlock(id: string, secret: string, kind?: 'password' | 'recovery'): Promise<VaultResult>;
  /**
   * Decrypts and reads a story strictly in memory without changing or locking the currently open story.
   * Used by authorised local tools such as the Story Architect when reading a user-selected story.
   */
  peekStory(id: string, secret: string, kind?: 'password' | 'recovery'): Promise<VaultResult<Story>>;
  /**
   * Decrypts a story together with all of its images so it can be migrated to passwordless storage.
   * Does not modify or delete the encrypted vault record itself.
   */
  exportForMigration(id: string, secret?: string, kind?: 'password' | 'recovery'): Promise<VaultResult<{ story: Story; media: VaultMediaItem[] }>>;
  /** Saves pending changes, then drops the key, story, media and object URLs. On save failure the story stays open. */
  lock(): Promise<VaultResult>;
  /** Drops the open story immediately without saving (sign-out, auth loss, explicit discard). */
  discard(): void;
  /** Waits until every committed change of the open story is sealed and stored. */
  flush(): Promise<VaultResult>;

  /**
   * Records a committed change of the open story (never a partial stream). Synchronous: the snapshot
   * reflects it immediately and sealing is queued. Fails with `locked` for a stale epoch or another id.
   */
  update(epoch: number, story: Story): VaultResult;
  /** Validates and keeps an image in memory for the open story; returns a new random hex id. */
  putMedia(epoch: number, file: Blob): Promise<VaultResult<string>>;
  /** Forgets images the open story no longer references anywhere (including undo snapshots). */
  releaseMedia(epoch: number, ids: Iterable<string>): VaultResult<number>;
  /** Object URL for an image of the open story, or null. */
  mediaUrl(id: string): string | null;

  /** Rewraps the open story's key; requires its current password or recovery key. */
  changePassword(current: string, next: string, kind?: 'password' | 'recovery'): Promise<VaultResult>;
  /** Encrypted copy of the open story with new ids and its referenced images, under a new password. */
  duplicate(epoch: number, title: string, password: string, recovery: boolean): Promise<VaultResult<CreatedVault>>;
  /** Deletes a closed story's encrypted copies here and on the server (if unchanged there), and its server conflict copies. */
  remove(id: string): Promise<VaultResult>;

  /** The stored encrypted envelope as a downloadable file; no password needed and no plaintext. */
  exportEncrypted(id: string): Promise<VaultResult<ExportFile>>;
  /** Restores an exported envelope. Same id: no-op when identical, `exists` otherwise. */
  importEncrypted(text: string): Promise<VaultResult<{ id: string; title: string }>>;
  /** Seals validated imported stories (AI-authored JSON or old saves) as new protected stories. */
  importStories(input: ImportInput, opts?: ImportOptions): Promise<VaultResult<ImportedVaults>>;

  /**
   * Protects legacy stories under their existing ids: seals, reopens and compares, stores locally and
   * replaces the server's readable primary when present. Never deletes readable originals.
   * An entry with `leftover: 'differs'` is protected as a separate story with new ids; the existing
   * protected story is untouched.
   */
  migrate(ids: string[], password: string, recovery: boolean): Promise<VaultResult<MigrationResult>>;
  /**
   * Removes one readable copy after its protected version has been verified. Refuses with `conflict`
   * any copy that is not the verified source of the protected story (newer, different or unverified).
   */
  removeReadable(id: string, copy: ReadableCopy): Promise<VaultResult>;

  sync(): Promise<VaultResult>;
  /** Runs a scheduled automatic sync at once, for example when the tab is hidden. Resolves OK when none is pending. */
  syncPending(): Promise<VaultResult>;
  /** Applies a newer stored/server version to the open story when it has no unsaved changes. */
  reloadOpen(): Promise<VaultResult>;
  /** Summary of a conflict copy: readable copies are parsed, sealed copies need their story open. */
  previewConflict(name: string): Promise<VaultResult<ConflictPreview>>;
  /** `keep-separate` turns the copy into a new protected story (password required) before deleting it. */
  resolveConflict(name: string, action: 'delete' | 'keep-separate', password?: string): Promise<VaultResult<{ id?: string }>>;

  /**
   * Discards the open story without saving, then deletes every encrypted record, the legacy library,
   * legacy images and vault sync metadata kept by this browser. Server copies are untouched and
   * return on the next sync; no deletion is propagated to the server.
   */
  clearDevice(): Promise<VaultResult>;
}
