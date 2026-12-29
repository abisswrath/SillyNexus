// Reads any file the Library can import, and runs an import of many files one by one.
import { isSaveText, MAX_IMPORT_BYTES, type MediaExport } from './storage.ts';
import { parseStoryImport } from './storyImport.ts';
import { NOT_A_CARD, readCardImage, readStoryPackage, type PackageOptions } from './storyPackage.ts';
import type { Story } from './types.ts';
import { isEnvelopeText, MAX_BUNDLE_BYTES } from './vaultEnvelope.ts';

export type ImportKind = 'package' | 'card' | 'json';

/** What a file is, from its first bytes and then its name. Null when it cannot hold a story. */
export async function importKind(file: File): Promise<ImportKind | null> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) return 'package';
  if (head[0] === 0x89 && head[1] === 0x50) return 'card';
  if (/\.json$/i.test(file.name) || file.type === 'application/json' || head[0] === 0x7b || head[0] === 0x5b) return 'json';
  // A damaged file still gets the explanation that fits what it claims to be.
  if (/\.zip$/i.test(file.name) || /zip/.test(file.type)) return 'package';
  if (/\.png$/i.test(file.name) || file.type === 'image/png') return 'card';
  return null;
}

export type ImportRead =
  | { ok: true; kind: 'stories'; stories: Story[]; media: MediaExport[]; warnings: string[]; images: number }
  /** An encrypted export: it keeps its own password. `text` is empty when only checking. */
  | { ok: true; kind: 'protected'; text: string }
  | { ok: false; reason: string; errors: string[] };

const mb = (n: number) => Math.round(n / 1048576);
const tooLarge = (limit: number): ImportRead => ({ ok: false, reason: `File is larger than ${mb(limit)} MB.`, errors: [] });

export async function readImportFile(file: File, kind: ImportKind, opts: PackageOptions = {}): Promise<ImportRead> {
  if (kind !== 'json') {
    const r = kind === 'package' ? await readStoryPackage(file, opts) : await readCardImage(file, opts);
    return r.ok ? { ok: true, kind: 'stories', stories: r.stories, media: r.media, warnings: r.warnings, images: r.stats.images } : { ok: false, reason: r.reason, errors: r.errors };
  }
  if (file.size > MAX_BUNDLE_BYTES) return tooLarge(MAX_BUNDLE_BYTES);
  // Only what the app exports itself may exceed the limit of a written story: check the head before reading a large file.
  const head = await file.slice(0, 4096).text();
  const sealed = isEnvelopeText(head);
  if (!sealed && !isSaveText(head) && file.size > MAX_IMPORT_BYTES) return tooLarge(MAX_IMPORT_BYTES);
  if (sealed) return { ok: true, kind: 'protected', text: opts.checkOnly ? '' : await file.text() };
  const r = parseStoryImport(await file.text(), undefined, opts.endpoint, opts.playStyle);
  return r.ok
    ? { ok: true, kind: 'stories', stories: r.stories, media: opts.checkOnly ? [] : r.media, warnings: r.warnings, images: r.media.length }
    : { ok: false, reason: r.reason, errors: r.errors };
}

export type BulkState = 'checking' | 'ready' | 'problem' | 'skipped' | 'working' | 'done' | 'failed';

/** One chosen file. The stories themselves are read again when their turn comes, so memory holds one file at a time. */
export interface BulkItem {
  id: number;
  file: File;
  kind: ImportKind | null;
  state: BulkState;
  chosen: boolean;
  /** An encrypted export, which keeps its own password. */
  sealed: boolean;
  titles: string[];
  /** A story with one of these titles is already in the library. */
  exists: boolean;
  characters: number;
  images: number;
  /** Stories that define their own protagonist, and whether one of those has a sheet. */
  protagonists: number;
  protagonistSheet: boolean;
  notes: string[];
  problems: string[];
  now: string;
  /** Positions of the stories already saved, so trying again never duplicates them. */
  saved: number[];
}

export const newBulkItem = (file: File, id: number): BulkItem => ({
  id, file, kind: null, state: 'checking', chosen: false, sealed: false, titles: [], exists: false, characters: 0, images: 0,
  protagonists: 0, protagonistSheet: false, notes: [], problems: [], now: '', saved: [],
});

export const sameTitle = (title: string): string => title.trim().toLowerCase();
const unread = 'The file could not be read. Check that it still exists and is not open in another program.';

/** Validates a file without saving anything or decoding its images. */
export async function checkBulkItem(item: BulkItem, library: ReadonlySet<string>, opts: PackageOptions = {}): Promise<BulkItem> {
  try {
    const kind = await importKind(item.file);
    if (!kind) return { ...item, state: 'skipped' };
    const r = await readImportFile(item.file, kind, { ...opts, checkOnly: true });
    if (!r.ok) return r.reason === NOT_A_CARD ? { ...item, kind, state: 'skipped' } : { ...item, kind, state: 'problem', problems: [r.reason, ...r.errors.filter((e) => e !== r.reason)] };
    if (r.kind === 'protected') return { ...item, kind, state: 'ready', chosen: true, sealed: true, titles: [item.file.name.replace(/(\.sillynexus(-vault)?)?\.json$/i, '')] };
    const titles = r.stories.map((s) => s.title);
    const exists = titles.some((t) => library.has(sameTitle(t)));
    const own = r.stories.filter((s) => s.cast.some((c) => c.isPlayer));
    return {
      ...item, kind, state: 'ready', titles, exists, chosen: !exists, images: r.images, notes: r.warnings,
      characters: r.stories.reduce((n, s) => n + s.cast.length, 0),
      protagonists: own.length,
      protagonistSheet: own.some((s) => !!s.sheets?.list.some((x) => x.isProtagonist)),
    };
  } catch {
    return { ...item, state: 'problem', problems: [unread] };
  }
}

/** What happened to one story. `stop` ends the whole import: the next ones would fail for the same reason. */
export interface BulkSaved { error?: string; note?: string; stop?: boolean }

export interface BulkTarget {
  story: (story: Story, media: MediaExport[], say: (now: string) => void) => Promise<BulkSaved>;
  sealed: (text: string) => Promise<BulkSaved>;
}

const said = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** Imports one checked file, story by story. A story that fails does not affect the others. */
export async function importBulkItem(item: BulkItem, target: BulkTarget, opts: PackageOptions, say: (now: string) => void): Promise<{ item: BulkItem; stop: boolean }> {
  const problems: string[] = [];
  const saved = [...item.saved];
  let notes = item.notes;
  let stop = false;
  const add = (r: BulkSaved, at: number, title: string) => {
    const name = item.titles.length > 1 ? `“${title}”: ` : '';
    if (r.error) problems.push(name + r.error); else saved.push(at);
    if (r.note) notes = [...notes, name + r.note];
    stop ||= !!r.stop;
  };
  try {
    say('Reading the file');
    const r = await readImportFile(item.file, item.kind!, {
      ...opts,
      onProgress: (p) => { if (p.phase === 'images' && p.done < p.total) say(`Checking image ${p.done + 1} of ${p.total}`); },
    });
    if (!r.ok) problems.push(r.reason, ...r.errors.filter((e) => e !== r.reason));
    else if (r.kind === 'protected') add(await target.sealed(r.text), 0, '');
    else {
      notes = r.warnings;
      for (const [at, story] of r.stories.entries()) {
        if (saved.includes(at) || stop) continue;
        let out: BulkSaved;
        try { out = await target.story(story, r.media, say); } catch (e) { out = { error: said(e, 'The story could not be saved.') }; }
        add(out, at, story.title);
      }
    }
  } catch (e) {
    problems.push(e instanceof DOMException ? unread : said(e, unread));
  }
  const complete = !problems.length && saved.length >= item.titles.length;
  return { stop, item: { ...item, saved, notes, problems, now: '', state: complete ? 'done' : 'failed', chosen: !complete } };
}
