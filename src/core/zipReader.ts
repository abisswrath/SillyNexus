/**
 * Minimal, dependency-free reader for the ISO/IEC 21320-1 ZIP profile (PKWARE APPNOTE 6.3.x subset):
 * stored or deflate entries, ZIP64 sizes, UTF-8 names, no encryption, no multi-volume archives.
 * Entries are read lazily from the central directory through Blob.slice, so a large archive is never
 * held in memory; every entry that is read is checked against its declared size and CRC-32.
 */

export const ZIP_MAX_ENTRIES = 4096;
export const ZIP_MAX_ENTRY_BYTES = 64 * 1024 * 1024;
export const ZIP_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
export const ZIP_MAX_RATIO = 200;
/** The ratio guard only applies above this size; tiny highly repetitive files are harmless. */
const RATIO_FLOOR = 1024 * 1024;

export class ZipError extends Error {}

export interface ZipEntry {
  name: string;
  size: number;
  compressedSize: number;
  method: 0 | 8;
  crc: number;
  offset: number;
  directory: boolean;
}

export interface ZipArchive {
  entries: ZipEntry[];
  read(entry: ZipEntry): Promise<Uint8Array>;
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_LOC64 = 0x07064b50;
const SIG_CEN = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const U32 = 0xffffffff;

let table: Uint32Array | null = null;
export function crc32(bytes: Uint8Array, seed = 0): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = ~seed >>> 0;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

async function slice(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  if (start < 0 || end > blob.size || start > end) throw new ZipError('The archive is truncated or corrupt.');
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u64 = (v: DataView, at: number): number => {
  const n = v.getBigUint64(at, true);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipError('The archive uses sizes that are too large.');
  return Number(n);
};

export async function openZip(blob: Blob): Promise<ZipArchive> {
  if (blob.size < 22) throw new ZipError('This is not a ZIP archive.');
  const tailLen = Math.min(blob.size, 22 + 0xffff);
  const tailStart = blob.size - tailLen;
  const tail = await slice(blob, tailStart, blob.size);
  const tv = view(tail);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === SIG_EOCD && i + 22 + tv.getUint16(i + 20, true) === tail.length) { at = i; break; }
  }
  if (at < 0) throw new ZipError('This is not a ZIP archive (no end-of-central-directory record).');
  const disk = tv.getUint16(at + 4, true);
  const cdDisk = tv.getUint16(at + 6, true);
  let count = tv.getUint16(at + 10, true);
  let cdSize = tv.getUint32(at + 12, true);
  let cdOffset = tv.getUint32(at + 16, true);
  if ((disk !== 0 && disk !== 0xffff) || (cdDisk !== 0 && cdDisk !== 0xffff)) {
    throw new ZipError('Multi-volume ZIP archives are not supported.');
  }
  if (disk === 0xffff || cdDisk === 0xffff || count === 0xffff || cdSize === U32 || cdOffset === U32) {
    const locAt = tailStart + at - 20;
    if (locAt < 0) throw new ZipError('The ZIP64 record is missing.');
    const loc = await slice(blob, locAt, locAt + 20);
    if (view(loc).getUint32(0, true) !== SIG_LOC64) throw new ZipError('The ZIP64 record is missing.');
    if (view(loc).getUint32(4, true) !== 0 || view(loc).getUint32(16, true) !== 1) throw new ZipError('Multi-volume ZIP archives are not supported.');
    const recAt = u64(view(loc), 8);
    const rec = await slice(blob, recAt, recAt + 56);
    const rv = view(rec);
    if (rv.getUint32(0, true) !== SIG_EOCD64) throw new ZipError('The ZIP64 record is corrupt.');
    if (rv.getUint32(16, true) !== 0 || rv.getUint32(20, true) !== 0) throw new ZipError('Multi-volume ZIP archives are not supported.');
    count = u64(rv, 32);
    cdSize = u64(rv, 40);
    cdOffset = u64(rv, 48);
  }
  if (count > ZIP_MAX_ENTRIES) throw new ZipError(`The archive has more than ${ZIP_MAX_ENTRIES} entries.`);
  if (cdOffset + cdSize > blob.size) throw new ZipError('The archive is truncated or corrupt.');
  const cd = await slice(blob, cdOffset, cdOffset + cdSize);
  const cv = view(cd);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || cv.getUint32(p, true) !== SIG_CEN) throw new ZipError('The archive directory is corrupt.');
    const flags = cv.getUint16(p + 8, true);
    const method = cv.getUint16(p + 10, true);
    const crc = cv.getUint32(p + 16, true);
    let csize = cv.getUint32(p + 20, true);
    let usize = cv.getUint32(p + 24, true);
    const nameLen = cv.getUint16(p + 28, true);
    const extraLen = cv.getUint16(p + 30, true);
    const commentLen = cv.getUint16(p + 32, true);
    const diskStart = cv.getUint16(p + 34, true);
    let offset = cv.getUint32(p + 42, true);
    const end = p + 46 + nameLen + extraLen + commentLen;
    if (end > cd.length) throw new ZipError('The archive directory is corrupt.');
    let name: string;
    try {
      name = decoder.decode(cd.subarray(p + 46, p + 46 + nameLen));
    } catch {
      throw new ZipError('A file name in the archive is not valid UTF-8.');
    }
    const label = name.slice(0, 80);
    if (flags & 0x1 || flags & 0x40) throw new ZipError(`“${label}” is encrypted; encrypted archives are not supported.`);
    if (method !== 0 && method !== 8) throw new ZipError(`“${label}” uses an unsupported compression method.`);
    if (diskStart !== 0 && diskStart !== 0xffff) throw new ZipError('Multi-volume ZIP archives are not supported.');
    if (csize === U32 || usize === U32 || offset === U32) {
      let x = p + 46 + nameLen;
      const xEnd = x + extraLen;
      let found = false;
      while (x + 4 <= xEnd) {
        const id = cv.getUint16(x, true);
        const len = cv.getUint16(x + 2, true);
        if (x + 4 + len > xEnd) throw new ZipError('The ZIP64 data of an entry is corrupt.');
        if (id === 0x0001) {
          let q = x + 4;
          const need = (usize === U32 ? 8 : 0) + (csize === U32 ? 8 : 0) + (offset === U32 ? 8 : 0);
          if (len < need) throw new ZipError('The ZIP64 data of an entry is corrupt.');
          if (usize === U32) { usize = u64(cv, q); q += 8; }
          if (csize === U32) { csize = u64(cv, q); q += 8; }
          if (offset === U32) offset = u64(cv, q);
          found = true;
          break;
        }
        x += 4 + len;
      }
      if (!found) throw new ZipError('The ZIP64 data of an entry is missing.');
    }
    const directory = name.endsWith('/');
    const normName = name.normalize('NFC');
    if (seen.has(normName)) throw new ZipError(`The archive lists “${label}” more than once.`);
    seen.add(normName);
    if (offset + 30 > cdOffset || offset + 30 + csize > cdOffset) throw new ZipError(`“${label}” has an invalid archive offset.`);
    if (!directory) {
      if (usize > ZIP_MAX_ENTRY_BYTES) throw new ZipError(`“${label}” is larger than ${ZIP_MAX_ENTRY_BYTES / 1048576} MB.`);
      if (usize > RATIO_FLOOR && csize > 0 && usize / csize > ZIP_MAX_RATIO) throw new ZipError(`“${label}” has a suspicious compression ratio.`);
      if (method === 0 && csize !== usize) throw new ZipError(`“${label}” has inconsistent sizes.`);
      total += usize;
      if (total > ZIP_MAX_TOTAL_BYTES) throw new ZipError('The archive expands to more than 1 GB.');
    }
    entries.push({ name, size: usize, compressedSize: csize, method: method as 0 | 8, crc, offset, directory });
    p = end;
  }
  // Guard against overlapping local entries (overlapping ZIP bomb / ambiguous archive).
  const byOffset = [...entries].sort((a, b) => a.offset - b.offset);
  const nextOffsetByEntry = new Map<ZipEntry, number>();
  for (let i = 0; i < byOffset.length; i++) {
    const cur = byOffset[i]!;
    const nextOffset = i + 1 < byOffset.length ? byOffset[i + 1]!.offset : cdOffset;
    if (cur.offset + 30 + cur.compressedSize > nextOffset) {
      throw new ZipError('The archive contains overlapping entries.');
    }
    nextOffsetByEntry.set(cur, nextOffset);
  }

  async function inflate(raw: Blob, limit: number): Promise<Uint8Array> {
    if (typeof DecompressionStream === 'undefined') throw new ZipError('This browser cannot decompress ZIP files.');
    const reader = raw.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const chunks: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > limit) { await reader.cancel(); throw new ZipError('An entry expands beyond its declared size.'); }
      chunks.push(value);
    }
    const out = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  return {
    entries,
    async read(entry) {
      const label = entry.name.slice(0, 80);
      const head = await slice(blob, entry.offset, entry.offset + 30);
      const hv = view(head);
      if (hv.getUint32(0, true) !== SIG_LOCAL) throw new ZipError(`“${label}” is corrupt (bad local header).`);
      const localFlags = hv.getUint16(6, true);
      const localMethod = hv.getUint16(8, true);
      if (localFlags & 0x1 || localFlags & 0x40) throw new ZipError(`“${label}” is encrypted; encrypted archives are not supported.`);
      if (localMethod !== entry.method) throw new ZipError(`“${label}” is corrupt (local header disagrees with directory).`);
      const localNameLen = hv.getUint16(26, true);
      const localExtraLen = hv.getUint16(28, true);
      const localNameBytes = await slice(blob, entry.offset + 30, entry.offset + 30 + localNameLen);
      let localName: string;
      try { localName = decoder.decode(localNameBytes); } catch { throw new ZipError(`“${label}” has an invalid local file name.`); }
      if (localName !== entry.name) throw new ZipError(`“${label}” is corrupt (local file name disagrees with directory).`);
      const start = entry.offset + 30 + localNameLen + localExtraLen;
      const nextOffset = nextOffsetByEntry.get(entry) ?? cdOffset;
      if (start + entry.compressedSize > nextOffset) throw new ZipError(`“${label}” overlaps another entry or is truncated.`);
      const raw = blob.slice(start, start + entry.compressedSize);
      let bytes: Uint8Array;
      try {
        bytes = entry.method === 0 ? new Uint8Array(await raw.arrayBuffer()) : await inflate(raw, entry.size);
      } catch (e) {
        if (e instanceof ZipError) throw e;
        throw new ZipError(`“${label}” could not be decompressed.`);
      }
      if (bytes.length !== entry.size) throw new ZipError(`“${label}” does not match its declared size.`);
      if (crc32(bytes) !== entry.crc) throw new ZipError(`“${label}” failed its CRC-32 check.`);
      return bytes;
    },
  };
}
