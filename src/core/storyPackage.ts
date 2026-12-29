// Reads a complete story package: an ISO/IEC 21320 ZIP holding story.json (format version 2 or 3) and every image it names.
// Nothing is created here; the result is handed to the vault in one operation, or discarded.
import { browserCodec, optimizeImage, optimizeUploadsEnabled, type ImageCodec } from './imageOptimize.ts';
import { artworkAspectWarning, type ArtworkRole } from './artwork.ts';
import { MAX_IMAGE_DECODE_BYTES, sniffImageFormat, toBase64 } from './media.ts';
import type { MediaExport } from './storage.ts';
import { collectImagePaths, parseStoryImport, type ImagePath } from './storyImport.ts';
import { CARD_AVATAR, readCardPng } from './characterCard.ts';
import { otherZip } from './otherFiles.ts';
import type { PlayStyle, Story } from './types.ts';
import { MAX_MEDIA_COUNT_V2, MAX_MEDIA_ITEM_BYTES, MAX_MEDIA_TOTAL_BYTES_V2 } from './vaultEnvelope.ts';
import { openZip, ZipError, ZIP_MAX_ENTRY_BYTES, type ZipArchive, type ZipEntry } from './zipReader.ts';

export const MANIFEST_NAME = 'story.json';
const MAX_ERRORS = 25;
const MAX_WARNINGS = 12;
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

export interface PackageProgress {
  phase: 'opening' | 'manifest' | 'validate' | 'images' | 'link';
  done: number;
  total: number;
  /** Package path of the image being checked (phase 'images' only). */
  path?: string;
}

export type LinkKind = ArtworkRole;

/** One image slot of the story and the package file it points at. Names and paths only. */
export interface PackageLink {
  kind: LinkKind;
  slot: string;
  path: string;
  status: 'ok' | 'problem';
  /** Why the file is a problem. */
  message?: string;
}

export interface PackageStats {
  images: number;
  optimizedImages: number;
  originalBytes: number;
  storedBytes: number;
  limitBytes: number;
  limitImages: number;
}

export interface PackageOptions {
  endpoint?: string;
  playStyle?: PlayStyle;
  onProgress?: (p: PackageProgress) => void;
  codec?: ImageCodec;
  /** Defaults to the device's "Optimise uploaded images" preference. */
  optimize?: boolean;
  /** Validates the text and the presence of every image, without decoding any: `media` comes back empty. */
  checkOnly?: boolean;
}

export type PackageResult =
  | { ok: true; stories: Story[]; media: MediaExport[]; warnings: string[]; stats: PackageStats; links: PackageLink[] }
  | { ok: false; reason: string; errors: string[]; links?: PackageLink[] };

const short = (s: unknown): string => {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '';
  return t.length > 60 ? `${t.slice(0, 59)}…` : t;
};

/** Names each image reference ("Cover · Mara", "Background · Harbour") from the document; never reads story text. */
function describeLinks(doc: unknown, refs: ImagePath[]): Array<{ kind: LinkKind; slot: string; path: string }> {
  const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
  const story = rec(rec(doc).story);
  const cast = Array.isArray(story.cast) ? story.cast.map(rec) : [];
  const list = (k: string) => (Array.isArray(story[k]) ? (story[k] as unknown[]).map(rec) : []);
  return refs.map(({ kind, at, path }) => {
    if (kind === 'cover') return { kind, slot: 'Story cover', path };
    const i = Number(at.split('.')[2]);
    if (kind === 'character') return { kind, slot: `Cover · ${short(cast[i]?.name) || `Character ${i + 1}`}`, path };
    if (kind === 'background') return { kind, slot: `Background · ${short(list('backgrounds')[i]?.label) || `Background ${i + 1}`}`, path };
    const fg = list('foregrounds')[i];
    const who = typeof fg?.character === 'string' ? short((cast.find((c) => c.id === fg.character)?.name) ?? fg.character) : '';
    return { kind, slot: `Foreground · ${short(fg?.label) || `Foreground ${i + 1}`}${who ? ` (${who})` : ''}`, path };
  });
}

/** Plain-language headlines; the technical detail goes in `errors`. */
export const NOT_A_PACKAGE = 'This file is not a valid story package. Nothing was imported.';
export const MANIFEST_UNREADABLE = 'The story.json in this package cannot be read. Nothing was imported.';
export const PACKAGE_PROBLEMS = 'This story package is incomplete or has problems. Nothing was imported.';

const fail = (reason: string, errors: string[]): PackageResult => ({ ok: false, reason, errors: errors.filter((e) => e !== reason).slice(0, MAX_ERRORS) });

const nfc = (s: string): string => s.normalize('NFC');

/** Why a media reference is not a safe package-relative path, or null when it is. */
export function pathProblem(p: string): string | null {
  if (p.includes('\\')) return 'must use "/" separators, not backslashes';
  if (p.startsWith('/')) return 'must be relative (no leading "/")';
  if (/^[A-Za-z]:/.test(p)) return 'must not start with a drive letter';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(p)) return 'contains control characters';
  const segs = p.split('/');
  if (segs.some((s) => s === '')) return 'contains an empty path segment';
  if (segs.some((s) => s === '.' || s === '..')) return 'must not contain "." or ".." segments';
  return null;
}

function randomId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Finds story.json at the root or inside exactly one top-level folder. */
function findManifest(files: ZipEntry[]): { entry: ZipEntry; base: string } | string {
  const roots = files.filter((e) => nfc(e.name) === MANIFEST_NAME);
  const nested = files.filter((e) => {
    const parts = nfc(e.name).split('/');
    return parts.length === 2 && parts[1] === MANIFEST_NAME;
  });
  const root = roots[0];
  const inner = nested[0];
  if (root && roots.length === 1 && nested.length === 0) return { entry: root, base: '' };
  if (inner && roots.length === 0 && nested.length === 1) return { entry: inner, base: `${nfc(inner.name).split('/')[0]}/` };
  if (roots.length + nested.length === 0) return 'The package has no story.json at its root (or inside one top-level folder).';
  return 'The package has more than one story.json; keep exactly one.';
}

export async function readStoryPackage(file: Blob, opts: PackageOptions = {}): Promise<PackageResult> {
  const { onProgress, codec, optimize = optimizeUploadsEnabled(), checkOnly = false } = opts;
  onProgress?.({ phase: 'opening', done: 0, total: 1 });
  let zip: ZipArchive;
  try {
    zip = await openZip(file);
  } catch (e) {
    return fail(NOT_A_PACKAGE, [e instanceof ZipError ? `Not a valid ZIP package: ${e.message}` : 'Not a valid ZIP package.']);
  }

  const files = zip.entries.filter((e) => !e.directory);
  const found = findManifest(files.filter((e) => !JUNK.test(e.name)));
  if (typeof found === 'string') {
    const other = otherZip(files.map((e) => e.name));
    return other ? { ok: false, reason: other, errors: [] } : fail(NOT_A_PACKAGE, [found]);
  }

  onProgress?.({ phase: 'manifest', done: 0, total: 1 });
  let text: string;
  try {
    if (found.entry.size > ZIP_MAX_ENTRY_BYTES) return fail(MANIFEST_UNREADABLE, ['story.json is too large.']);
    text = new TextDecoder('utf-8', { fatal: true }).decode(await zip.read(found.entry));
  } catch (e) {
    return fail(MANIFEST_UNREADABLE, [e instanceof ZipError ? `story.json cannot be read: ${e.message}` : 'story.json is not valid UTF-8 text.']);
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return fail(MANIFEST_UNREADABLE, ['story.json: not valid JSON']);
  }

  onProgress?.({ phase: 'validate', done: 0, total: 1 });
  const byName = new Map<string, ZipEntry>();
  for (const e of files) {
    const k = nfc(e.name);
    if (byName.has(k)) return fail(NOT_A_PACKAGE, [`The archive contains duplicate file names after Unicode normalization: "${e.name}".`]);
    byName.set(k, e);
  }
  const refs: ImagePath[] = collectImagePaths(doc);
  const slots = describeLinks(doc, refs);
  const problems = new Map<string, string>();
  const buildLinks = (): PackageLink[] => slots.map((s) => {
    const why = problems.get(nfc(s.path));
    return { ...s, ...(why ? { status: 'problem' as const, message: why } : { status: 'ok' as const }) };
  });
  const failL = (reason: string, errs: string[]): PackageResult => ({ ...fail(reason, errs), links: buildLinks() });
  const flag = (path: string, why: string) => { if (!problems.has(path)) problems.set(path, why); };

  const errors: string[] = [];
  const warnings: string[] = [];
  const ids = new Map<string, string>();
  const media: MediaExport[] = [];
  const stats: PackageStats = {
    images: 0, optimizedImages: 0, originalBytes: 0, storedBytes: 0,
    limitBytes: MAX_MEDIA_TOTAL_BYTES_V2, limitImages: MAX_MEDIA_COUNT_V2,
  };

  const unique = new Map<string, ImagePath>();
  for (const ref of refs) {
    const path = nfc(ref.path), first = unique.get(path);
    // Decode a shared file once, but check a cropped use even if it is also a sprite.
    if (!first || (first.kind === 'foreground' && ref.kind !== 'foreground')) unique.set(path, ref);
  }

  const used = new Set<string>();
  const readable: Array<{ path: string; ref: ImagePath; entry: ZipEntry }> = [];
  for (const [path, ref] of unique) {
    const { at } = ref;
    const bad = pathProblem(path);
    if (bad) {
      errors.push(`${at}: image path ${bad}`);
      flag(path, `path ${bad}`);
      continue;
    }
    const entry = byName.get(base(found.base, path));
    if (!entry) {
      errors.push(`${at}: "${path}" is not in the package (paths are case-sensitive)`);
      flag(path, 'not in the package');
      continue;
    }
    used.add(nfc(entry.name));
    readable.push({ path, ref, entry });
  }

  if (readable.length > MAX_MEDIA_COUNT_V2) {
    errors.push(`The story uses ${readable.length} images; the limit is ${MAX_MEDIA_COUNT_V2} per story.`);
  } else if (checkOnly) {
    for (const { path, entry } of readable) {
      ids.set(path, randomId());
      stats.images += 1;
      stats.originalBytes += entry.size;
    }
  } else {
    let done = 0;
    let off = 0;
    for (const { path, ref, entry } of readable) {
      onProgress?.({ phase: 'images', done, total: readable.length, path });
      const { at } = ref;
      done += 1;
      try {
        const bytes = await zip.read(entry);
        const kind = sniffImageFormat(bytes);
        if (!kind.ok) {
          errors.push(`${at}: "${path}" is not a PNG, JPEG, WebP or GIF image`);
          flag(path, 'not a PNG, JPEG, WebP or GIF image');
          continue;
        }
        if (bytes.length > MAX_IMAGE_DECODE_BYTES) {
          errors.push(`${at}: "${path}" is ${(bytes.length / 1048576).toFixed(1)} MB; the limit is ${MAX_MEDIA_ITEM_BYTES / 1048576} MB per image`);
          flag(path, `exceeds the ${MAX_MEDIA_ITEM_BYTES / 1048576} MB image limit`);
          continue;
        }
        const blob = new Blob([bytes as BlobPart], { type: kind.type });
        const img = await optimizeImage(blob, { enabled: optimize, codec });
        // optimizeImage reports no size when it skipped the image (optimisation off, GIF) or could not decode it.
        let { width, height } = img;
        if (!(width > 0 && height > 0)) {
          const dims = await (codec ?? browserCodec).size(blob);
          if (!dims || dims.width < 1 || dims.height < 1) {
            errors.push(`${at}: "${path}" could not be decoded as an image`);
            flag(path, 'could not be decoded as an image');
            continue;
          }
          ({ width, height } = dims);
        }
        if (img.bytes.length > MAX_MEDIA_ITEM_BYTES) {
          errors.push(`${at}: "${path}" is ${(img.bytes.length / 1048576).toFixed(1)} MB${optimize ? ' after optimisation' : ''}; the limit is ${MAX_MEDIA_ITEM_BYTES / 1048576} MB per image`);
          flag(path, optimize ? 'too large after optimisation' : `exceeds the ${MAX_MEDIA_ITEM_BYTES / 1048576} MB image limit`);
          continue;
        }
        const warning = artworkAspectWarning(ref.kind, width, height);
        if (warning) {
          off += 1;
          if (off <= MAX_WARNINGS) warnings.push(`${at}: "${path}" is ${warning}`);
        }
        stats.images += 1;
        stats.originalBytes += bytes.length;
        stats.storedBytes += img.bytes.length;
        if (img.optimized) stats.optimizedImages += 1;
        if (stats.storedBytes > MAX_MEDIA_TOTAL_BYTES_V2) {
          errors.push(`The images total more than ${MAX_MEDIA_TOTAL_BYTES_V2 / 1073741824} GB after optimisation, the per-story limit.`);
          break;
        }
        const id = randomId();
        ids.set(path, id);
        media.push({ id, type: img.type, data: toBase64(img.bytes) });
      } catch (e) {
        errors.push(`${at}: "${path}" ${e instanceof ZipError ? e.message : 'could not be read'}`);
        flag(path, 'could not be read');
      }
    }
    if (off > MAX_WARNINGS) warnings.push(`${off - MAX_WARNINGS} more images are outside the recommended portrait range.`);
    onProgress?.({ phase: 'images', done: readable.length, total: readable.length });
  }

  const unused = files.filter((e) => !JUNK.test(e.name) && e !== found.entry && !used.has(nfc(e.name)));
  if (unused.length) {
    const sample = unused.slice(0, 3).map((e) => `"${e.name}"`).join(', ');
    warnings.push(`${unused.length} file${unused.length === 1 ? ' is' : 's are'} not used by the story and ignored: ${sample}${unused.length > 3 ? '…' : ''}`);
  }

  // Path lookups in the document use the NFC spelling, so resolve through a normalising view of the map.
  const lookup: ReadonlyMap<string, string> = { get: (k: string) => ids.get(nfc(k)) } as unknown as ReadonlyMap<string, string>;
  const parsed = parseStoryImport(text, lookup, opts.endpoint, opts.playStyle);
  if (!parsed.ok) errors.push(...parsed.errors);
  if (!parsed.ok && parsed.errors.length === 0) errors.push(parsed.reason);
  if (errors.length) return failL(PACKAGE_PROBLEMS, errors);
  if (!parsed.ok) return failL(PACKAGE_PROBLEMS, [parsed.reason]);
  onProgress?.({ phase: 'link', done: slots.length, total: slots.length });
  const mergedMedia = parsed.media.length ? [...media, ...parsed.media.filter((m) => !media.some((x) => x.id === m.id))] : media;
  return { ok: true, stories: parsed.stories, media: mergedMedia, warnings: [...warnings, ...parsed.warnings], stats, links: buildLinks() };
}

function base(prefix: string, path: string): string {
  return nfc(`${prefix}${path}`);
}

export const NOT_A_CARD = 'This picture holds no character card. Nothing was imported.';

/**
 * Reads a SillyTavern character card saved as a PNG: the card text becomes a story, and the picture becomes the
 * story cover and the character's portrait. Plain JSON cards go through `parseStoryImport` directly.
 */
export async function readCardImage(file: Blob, opts: PackageOptions = {}): Promise<PackageResult> {
  const { codec, optimize = optimizeUploadsEnabled(), checkOnly = false } = opts;
  if (file.size > MAX_MEDIA_ITEM_BYTES * 4) return { ok: false, reason: NOT_A_CARD, errors: ['The picture is too large to be a character card.'] };
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImageFormat(rawBytes);
  if (!kind.ok) return { ok: false, reason: NOT_A_CARD, errors: [kind.reason] };
  const json = readCardPng(rawBytes);
  if (!json) return { ok: false, reason: NOT_A_CARD, errors: [] };
  const img = checkOnly ? { bytes: rawBytes, type: kind.type, optimized: false } : await optimizeImage(new Blob([rawBytes as BlobPart], { type: kind.type }), { enabled: optimize, codec });
  if (!checkOnly && img.bytes.length > MAX_MEDIA_ITEM_BYTES) {
    return { ok: false, reason: PACKAGE_PROBLEMS, errors: [`The card picture is ${(img.bytes.length / 1048576).toFixed(1)} MB${optimize ? ' after optimisation' : ''}; the limit is ${MAX_MEDIA_ITEM_BYTES / 1048576} MB.`] };
  }
  const id = randomId();
  const parsed = parseStoryImport(json, new Map([[CARD_AVATAR, id]]), opts.endpoint, opts.playStyle);
  if (!parsed.ok) return { ok: false, reason: parsed.reason, errors: parsed.errors };
  const stats: PackageStats = { images: 1, optimizedImages: img.optimized ? 1 : 0, originalBytes: rawBytes.length, storedBytes: img.bytes.length, limitBytes: MAX_MEDIA_TOTAL_BYTES_V2, limitImages: MAX_MEDIA_COUNT_V2 };
  return { ok: true, stories: parsed.stories, media: checkOnly ? [] : [{ id, type: img.type, data: toBase64(img.bytes) }], warnings: parsed.warnings, stats, links: [] };
}
