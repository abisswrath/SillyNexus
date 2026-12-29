import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { appendFile, lstat, mkdir, readdir, rm, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { DEFAULT_MAX_STORY_BYTES, STORY_ID } from './library.ts';
import { atomicWriteFile, PRIVATE_DIR, PRIVATE_FILE, redactSecrets, safeReadBuffer as safeReadFileBuf } from './fsStore.ts';
import { MAX_MEDIA_COUNT_V2, MAX_MEDIA_ITEM_BYTES, MAX_MEDIA_TOTAL_BYTES_V2, MEDIA_ID_RE } from '../src/core/vaultEnvelope.ts';
import { sniffImage } from '../src/core/media.ts';
import { fmtUsd } from '../src/core/spend.ts';
import { LAB_FORMAT, LAB_FULL_NOTE } from '../src/core/labTypes.ts';
import type { LabEvent, LabSource, LabSummary, LabTag } from '../src/core/labTypes.ts';
import { parseRolls } from '../src/core/mechanics/records.ts';
import { diceLine } from '../src/core/mechanics/dice.ts';
import type { DiceResult } from '../src/core/types.ts';

const gz = promisify(gzip);

/** Request helpers owned by server/app.ts. Session auth has already run before the lab routes. */
export interface LabKit {
  dataDir: string;
  /** Bytes of captures plus log kept per story. Defaults to 1 GiB. */
  budget?: number;
  send(res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>): void;
  fail(res: ServerResponse, status: number, code: string, message: string, extra?: Record<string, unknown>): void;
  readAllowed(req: IncomingMessage): boolean;
  originAllowed(req: IncomingMessage): boolean;
  readBody(req: IncomingMessage, max: number): Promise<string | null>;
}

export const LAB_BUDGET_BYTES = 1024 * 1024 * 1024;
export const MAX_LAB_LOG_BYTES = 64 * 1024 * 1024;
export const MAX_LAB_CAPTURE_RAW_BYTES = 16 * 1024 * 1024;
const MAX_LOG_POST = 2 * 1024 * 1024;
const STORY_FILE = 'story.json';
const LOG_FILE = 'log.jsonl';
const FULL_MARK = 'capture-full';

let chain: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
};

const labRoot = (dataDir: string) => join(dataDir, 'lab');
const storyDir = (dataDir: string, id: string) => join(labRoot(dataDir), id);

/** Reads a regular non-symlink file up to `maxBytes`. Returns null when missing, symlinked or oversized. */
async function safeReadBuffer(path: string, maxBytes: number): Promise<Buffer | null> {
  return safeReadFileBuf(path, maxBytes);
}

async function readText(path: string, maxBytes = MAX_LAB_LOG_BYTES): Promise<string | null> {
  const buf = await safeReadBuffer(path, maxBytes);
  return buf === null ? null : buf.toString('utf8');
}

async function atomicWrite(dir: string, name: string, data: string | Buffer): Promise<void> {
  await atomicWriteFile(join(dir, name), data);
}

async function dirBytes(dir: string): Promise<number> {
  let total = 0;
  let names: string[];
  try { names = await readdir(dir); } catch { return 0; }
  for (const n of names) {
    try {
      const s = await lstat(join(dir, n));
      if (s.isSymbolicLink()) continue;
      total += s.isDirectory() ? await dirBytes(join(dir, n)) : s.size;
    } catch { /* removed meanwhile */ }
  }
  return total;
}

interface StoryFile { format: string; version: number; createdAt: number; updatedAt: number; story: Record<string, unknown>; pendingRolls?: DiceResult[] }

async function readStoryFile(dataDir: string, id: string): Promise<StoryFile | null> {
  const t = await readText(join(storyDir(dataDir, id), STORY_FILE));
  if (t === null) return null;
  try {
    const v = JSON.parse(t) as StoryFile;
    return v && v.format === LAB_FORMAT && typeof v.updatedAt === 'number' && v.story && typeof v.story === 'object' ? v : null;
  } catch { return null; }
}

async function logSizeBytes(dir: string): Promise<number> {
  try {
    const st = await lstat(join(dir, LOG_FILE));
    return st.isFile() && !st.isSymbolicLink() ? st.size : 0;
  } catch { return 0; }
}

async function countLinesStream(filePath: string): Promise<number> {
  try {
    const st = await lstat(filePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size === 0) return 0;
  } catch { return 0; }
  return new Promise<number>((resolve) => {
    let lines = 0;
    const s = createReadStream(filePath, { highWaterMark: 64 * 1024 });
    s.on('data', (chunk: string | Buffer) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      for (let i = 0; i < buf.length; i++) if (buf[i] === 0x0a) lines++;
    });
    s.on('end', () => resolve(lines));
    s.on('error', () => resolve(0));
  });
}

const seqs = new Map<string, number>();
async function nextSeq(dir: string): Promise<number> {
  let n = seqs.get(dir);
  if (n === undefined) n = await countLinesStream(join(dir, LOG_FILE));
  seqs.set(dir, n + 1);
  return n + 1;
}

/** Appends events as JSON lines with server time, a per-story sequence number and the source. Callers hold the serial lock. */
async function appendEvents(dataDir: string, id: string, source: LabSource, events: LabEvent[], maxBytes = MAX_LAB_LOG_BYTES): Promise<boolean> {
  if (!events.length) return true;
  const dir = storyDir(dataDir, id);
  await mkdir(dir, { recursive: true, mode: PRIVATE_DIR });
  const currentBytes = await logSizeBytes(dir);
  let text = '';
  for (const event of events) text += `${JSON.stringify({ t: Date.now(), seq: await nextSeq(dir), source, event })}\n`;
  if (currentBytes + Buffer.byteLength(text, 'utf8') > maxBytes) return false;
  await appendFile(join(dir, LOG_FILE), text, { encoding: 'utf8', mode: PRIVATE_FILE });
  return true;
}

async function usedBytes(dir: string): Promise<number> {
  return (await logSizeBytes(dir)) + (await dirBytes(join(dir, 'captures')));
}

export function parseLabTag(v: unknown): LabTag | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.storyId !== 'string' || !STORY_ID.test(o.storyId)) return null;
  const tag: LabTag = { storyId: o.storyId };
  if (typeof o.turnId === 'string' && o.turnId.length <= 100) tag.turnId = o.turnId;
  if (typeof o.round === 'number' && Number.isInteger(o.round) && o.round >= 0 && o.round < 1000) tag.round = o.round;
  if (typeof o.purpose === 'string' && o.purpose.length <= 40) tag.purpose = o.purpose;
  return tag;
}

export async function labStoryExists(dataDir: string, id: string): Promise<boolean> {
  return (await readStoryFile(dataDir, id)) !== null;
}

export interface CaptureInput {
  tag: LabTag;
  request: { url: string; body: string };
  status: number | null;
  requestId: string | null;
  contentType: string | null;
  startedAt: number;
  timings: { ttfbMs: number | null; firstReasoningMs: number | null; firstContentMs: number | null; totalMs: number };
  /** The normalized result or error the app received. Provider error text is already scrubbed. */
  outcome: unknown;
  timeline: Array<{ kind: 'reasoning' | 'content' | 'tool'; fromMs: number; toMs: number; chars: number; deltas: number }>;
  raw: { lines: Array<[number, string]> } | { body: string };
}

/** Writes `captures/<n>.json` and `<n>.sse.gz` (unless the budget is spent) plus a `capture` log event. Never throws. */
export async function writeCapture(dataDir: string, input: CaptureInput, secrets: string[] = [], budget = LAB_BUDGET_BYTES): Promise<void> {
  try {
    await serial(async () => {
      const id = input.tag.storyId;
      const dir = storyDir(dataDir, id);
      if (!(await labStoryExists(dataDir, id))) return;
      const capDir = join(dir, 'captures');
      await mkdir(capDir, { recursive: true, mode: PRIVATE_DIR });
      const names = await readdir(capDir);
      const n = names.reduce((m, f) => { const k = /^(\d+)\.json$/.exec(f); return k ? Math.max(m, Number(k[1])) : m; }, 0) + 1;
      const redact = (s: string) => redactSecrets(s, secrets);
      const alreadyFull = (await readText(join(dir, FULL_MARK), 128)) !== null;
      const used = await usedBytes(dir);
      let rawStored = false;
      const events: LabEvent[] = [];
      if (!alreadyFull && used < budget) {
        const rawText = 'lines' in input.raw ? input.raw.lines.map(([ms, d]) => `${ms}\t${d}`).join('\n') : input.raw.body;
        const rawGz = await gz(Buffer.from(redact(rawText), 'utf8'));
        if (used + rawGz.length <= budget) {
          await atomicWrite(capDir, `${n}.sse.gz`, rawGz);
          rawStored = true;
        } else {
          await atomicWrite(dir, FULL_MARK, String(Date.now()));
          events.push({ type: 'log-full', message: LAB_FULL_NOTE });
        }
      } else if (!alreadyFull) {
        await atomicWrite(dir, FULL_MARK, String(Date.now()));
        events.push({ type: 'log-full', message: LAB_FULL_NOTE });
      }
      const summary = JSON.stringify({
        n, at: input.startedAt, tag: input.tag, request: input.request, status: input.status, requestId: input.requestId, contentType: input.contentType,
        timings: input.timings, outcome: input.outcome, timeline: input.timeline, raw: 'lines' in input.raw ? 'sse' : 'json',
      }, null, 2);
      await atomicWrite(capDir, `${n}.json`, redact(summary));
      events.push({ type: 'capture', n, status: input.status, requestId: input.requestId, round: input.tag.round ?? null, turnId: input.tag.turnId ?? null, rawStored, totalMs: input.timings.totalMs });
      await appendEvents(dataDir, id, 'server', events);
    });
  } catch { /* capturing must never break generation */ }
}

async function summaryOf(dataDir: string, id: string): Promise<LabSummary | null> {
  const f = await readStoryFile(dataDir, id);
  if (!f) return null;
  const dir = storyDir(dataDir, id);
  const s = f.story as { title?: unknown; turns?: unknown };
  let bytes = 0;
  try { bytes = (await stat(join(dir, STORY_FILE))).size; } catch { /* gone */ }
  bytes += await dirBytes(join(dir, 'media'));
  return {
    id, title: typeof s.title === 'string' ? s.title : 'Untitled', createdAt: f.createdAt, updatedAt: f.updatedAt,
    turns: Array.isArray(s.turns) ? s.turns.length : 0, bytes, logBytes: await usedBytes(dir),
    ...(await readText(join(dir, FULL_MARK)) ? { rawStopped: true } : {}),
  };
}

async function readBuffer(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > max) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) return null;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

const ctOf = (req: IncomingMessage) => (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// ---- Capture of one generate call ------------------------------------------------------------

const MAX_LAB_SENT_CHARS = 4 * 1024 * 1024;

export interface LiveCapture {
  started: number;
  ttfb: number | null;
  status: number | null;
  contentType: string | null;
  lines: Array<[number, string]>;
  linesBytes: number;
  rawBody: string | null;
  firstReasoning: number | null;
  firstContent: number | null;
  timeline: CaptureInput['timeline'];
  sent: string[];
  sentChars: number;
  resultFrame: string | null;
}

/** Records what the server sends to the client (the normalized outcome) without changing it. */
export function startCapture(res: ServerResponse): LiveCapture {
  const cap: LiveCapture = { started: Date.now(), ttfb: null, status: null, contentType: null, lines: [], linesBytes: 0, rawBody: null, firstReasoning: null, firstContent: null, timeline: [], sent: [], sentChars: 0, resultFrame: null };
  const w = res.write.bind(res) as (...a: unknown[]) => boolean;
  const e = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
  const keep = (c: unknown) => {
    const chunk = typeof c === 'string' ? c : c instanceof Uint8Array ? Buffer.from(c).toString('utf8') : '';
    if (!chunk) return;
    // Store terminal result frame separately so prior delta truncation can never split or corrupt JSON.
    if (chunk.includes('"type":"result"')) {
      cap.resultFrame = chunk;
      return;
    }
    if (cap.sentChars >= MAX_LAB_SENT_CHARS) return;
    const slice = chunk.slice(0, MAX_LAB_SENT_CHARS - cap.sentChars);
    cap.sent.push(slice);
    cap.sentChars += slice.length;
  };
  res.write = ((c: unknown, ...r: unknown[]) => { keep(c); return w(c, ...r); }) as typeof res.write;
  res.end = ((c?: unknown, ...r: unknown[]) => { keep(c); return e(c, ...r); }) as typeof res.end;
  return cap;
}

export function noteDelta(cap: LiveCapture, kind: 'reasoning' | 'content', chars: number): void {
  const now = Date.now() - cap.started;
  if (kind === 'reasoning' && cap.firstReasoning === null) cap.firstReasoning = now;
  if (kind === 'content' && cap.firstContent === null) cap.firstContent = now;
  const last = cap.timeline[cap.timeline.length - 1];
  if (last && last.kind === kind) { last.toMs = now; last.chars += chars; last.deltas++; } else cap.timeline.push({ kind, fromMs: now, toMs: now, chars, deltas: 1 });
}

export async function finishCapture(dataDir: string, tag: LabTag, cap: LiveCapture, request: { url: string; body: string }, requestId: string | null, secrets: string[]): Promise<void> {
  const text = cap.resultFrame ?? cap.sent.join('');
  let outcome: unknown = null;
  const rows = text.split('\n').filter(Boolean);
  try {
    const last = JSON.parse(rows[rows.length - 1] ?? 'null') as unknown;
    outcome = isObj(last) && last.type === 'result' ? last.response : last;
  } catch { outcome = { unparsed: text.slice(0, 2000) }; }
  await writeCapture(dataDir, {
    tag, request, status: cap.status, requestId, contentType: cap.contentType, startedAt: cap.started,
    timings: { ttfbMs: cap.ttfb, firstReasoningMs: cap.firstReasoning, firstContentMs: cap.firstContent, totalMs: Date.now() - cap.started },
    outcome, timeline: cap.timeline, raw: cap.lines.length ? { lines: cap.lines } : { body: cap.rawBody ?? '' },
  }, secrets);
}

// ---- Transcript ---------------------------------------------------------------------------------

interface LogLine { t: number; seq: number; source: string; event: LabEvent }

async function readLog(dataDir: string, id: string): Promise<LogLine[]> {
  const t = await readText(join(storyDir(dataDir, id), LOG_FILE));
  if (!t) return [];
  const out: LogLine[] = [];
  for (const line of t.split('\n')) {
    if (!line) continue;
    try { out.push(JSON.parse(line) as LogLine); } catch { /* skip a torn line */ }
  }
  return out;
}

interface CaptureSummary { n: number; tag?: LabTag; status?: number | null; requestId?: string | null; timings?: CaptureInput['timings']; outcome?: { error?: unknown } }

async function readCaptures(dataDir: string, id: string): Promise<CaptureSummary[]> {
  const dir = join(storyDir(dataDir, id), 'captures');
  let names: string[];
  try { names = await readdir(dir); } catch { return []; }
  const out: CaptureSummary[] = [];
  for (const f of names.filter((x) => /^\d+\.json$/.test(x)).sort((a, b) => parseInt(a) - parseInt(b))) {
    const t = await readText(join(dir, f));
    if (!t) continue;
    try { out.push(JSON.parse(t) as CaptureSummary); } catch { /* skip */ }
  }
  return out;
}

const fence = (s: string) => {
  const longest = Math.max(2, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  const f = '`'.repeat(longest + 1);
  return `${f}\n${s}\n${f}`;
};
const quote = (s: string) => s.split('\n').map((l) => `> ${l}`).join('\n');
const sec = (ms: number | null | undefined) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)}s` : 'n/a');
const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : JSON.stringify(v));
const num = (v: unknown) => (typeof v === 'number' ? v : null);

function loggedCost(usd: unknown, legacy: unknown): string {
  if (usd !== undefined) return fmtUsd(num(usd));
  // Older append-only logs stored a formatted cent amount, sometimes only an upper bound.
  const cents = typeof legacy === 'string' && /^(<)?(\d+(?:,\d{3})*(?:\.\d+)?) SA$/.exec(legacy);
  return cents ? `${cents[1] ?? ''}${fmtUsd(Number(cents[2]!.replace(/,/g, '')) / 100)}` : 'unknown';
}

function usageLine(u: unknown): string {
  if (!isObj(u)) return 'usage unknown';
  const p = (k: string) => (typeof u[k] === 'number' ? String(u[k]) : '?');
  return `prompt ${p('promptTokens')}, completion ${p('completionTokens')}, cached ${p('cacheReadTokens')}`;
}

/** Markdown record of everything logged for one lab story. Pure: a story file, its log lines and capture summaries in, text out. */
export function renderTranscript(story: StoryFile, id: string, log: LogLine[], captures: CaptureSummary[]): string {
  const s = story.story as { title?: string; premise?: string; turns?: unknown[] };
  const lines: string[] = [
    `# Lab transcript: ${s.title ?? 'Untitled'}`, '',
    `- Story id: \`${id}\``,
    `- Created: ${new Date(story.createdAt).toISOString()}; updated: ${new Date(story.updatedAt).toISOString()}`,
    `- Turns saved: ${Array.isArray(s.turns) ? s.turns.length : 0}`,
    `- Logged events: ${log.length}`, '',
  ];
  if (s.premise) lines.push('## Premise', '', quote(s.premise), '');
  // Requests of a turn run one after another, so each round takes the next unused capture of its turn (a retry reuses the
  // turn id and comes later). An explicit round tag, when a caller sends one, must agree.
  const used = new Set<number>();
  const capFor = (turnId: unknown, round: unknown) => {
    const c = captures.find((x) => x.tag?.turnId === turnId && !used.has(x.n) && (x.tag?.round === undefined || x.tag?.round === Number(round)));
    if (c) used.add(c.n);
    return c;
  };
  let turnNo = 0;
  for (const { t, seq, source, event: e } of log) {
    const stamp = `${new Date(t).toISOString()} · #${seq} · ${source}`;
    switch (e.type) {
      case 'turn-start':
        turnNo++;
        lines.push(`## Turn ${turnNo} — ${str(e.kind)}`, `_${stamp}_`, '',
          e.input ? `**Input**\n\n${quote(str(e.input))}` : e.kind === 'opening' ? '**Input:** (none, the narrator opens the story)' : '**Input:** (no player message)', '');
        break;
      case 'round': {
        const cap = capFor(e.turnId, e.round);
        lines.push(`### Request ${str(e.round)} — ${str(e.purpose)}`, `tool_choice: ${str(e.toolChoice) || 'not sent'} · model: ${str(e.model)} · finish: ${str(e.finishReason) || 'n/a'}`);
        if (cap?.timings) {
          lines.push(`Timings: first byte ${sec(cap.timings.ttfbMs)}, first reasoning ${sec(cap.timings.firstReasoningMs)}, first content ${sec(cap.timings.firstContentMs)}, total ${sec(cap.timings.totalMs)} · HTTP ${str(cap.status)} · request id ${str(cap.requestId) || 'n/a'} · capture ${cap.n}`);
        }
        if (isObj(e.error)) {
          lines.push('', `**Error** \`${str(e.error.code)}\`: ${str(e.error.message)}${e.error.detail ? ` — ${str(e.error.detail)}` : ''}`);
          if (e.accounting) lines.push('Accounting received before interruption:', fence(str(e.accounting)));
        } else {
          lines.push(`Usage: ${usageLine(e.usage)}`);
          if (e.reasoning) lines.push('', '**Reasoning**', '', quote(str(e.reasoning)));
          const calls = Array.isArray(e.toolCalls) ? e.toolCalls : [];
          if (e.content) lines.push('', calls.length ? '**Content (written alongside function calls)**' : '**Content**', '', quote(str(e.content)));
          else if (!calls.length) lines.push('', '**Content:** (empty)');
        }
        if (e.mechanics) lines.push('Mechanics accounting:', fence(str(e.mechanics)));
        lines.push('');
        break;
      }
      case 'tool':
        lines.push(`**Function call** \`${str(e.tool ?? e.name)}\` (request ${str(e.round)})`, '', 'Arguments:', fence(str(e.args)), `Result${e.ok === false ? ' (failed)' : ''}:`, fence(str(e.result)), '');
        break;
      case 'turn-commit': {
        lines.push('### Saved narration', '', quote(str(e.narration)), '');
        const rolls = parseRolls(e.playerRolls);
        if (rolls?.length) lines.push('Player rolls:', ...rolls.map((r) => `- ${r.check}: ${diceLine(r)}`), '');
        const st = isObj(e.stats) ? e.stats : {};
        lines.push(`Rounds: ${str(st.rounds) || '?'} · function calls: ${str(st.toolCalls) || '0'} · wall time ${sec(num(e.wallMs))} · turn cost ${loggedCost(e.turnCostUsd, e.turnCostSa)} · spend added ${loggedCost(e.spendUsd, e.spendSa)}`, '');
        break;
      }
      case 'error':
        lines.push(`**Error** (${stamp}): ${str(e.message)}${e.detail ? ` — ${str(e.detail)}` : ''}`, '');
        break;
      case 'action':
        lines.push(`- _${stamp}_ **${str(e.name)}**${Object.keys(e).length > 2 ? ` ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'type' && k !== 'name')))}` : ''}`);
        break;
      case 'capture':
        break;
      case 'log-full':
        lines.push(`> ${LAB_FULL_NOTE}`, '');
        break;
      default:
        lines.push(`- _${stamp}_ \`${e.type}\` ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'type')))}`);
    }
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

// ---- Routes -------------------------------------------------------------------------------------

/** /api/lab and /api/lab/:id[/media/:mediaId | /log | /transcript]: readable, unprotected stories with a full log. */
export async function labRoute(req: IncomingMessage, res: ServerResponse, path: string, kit: LabKit): Promise<void> {
  const method = req.method ?? 'GET';
  const parts = path.slice('/api/lab'.length).split('/').filter(Boolean);
  const read = method === 'GET' || method === 'HEAD';
  if (read ? !kit.readAllowed(req) : !kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const root = labRoot(kit.dataDir);

  if (!parts.length) {
    if (method !== 'GET') return kit.fail(res, 405, 'bad_request', 'Method not allowed.');
    let ids: string[] = [];
    try { ids = (await readdir(root)).filter((n) => STORY_ID.test(n)); } catch { /* none yet */ }
    const list = (await Promise.all(ids.map((id) => summaryOf(kit.dataDir, id)))).filter((x): x is LabSummary => x !== null);
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    return kit.send(res, 200, { ok: true, stories: list });
  }
  const id = parts[0] as string;
  if (!STORY_ID.test(id)) return kit.fail(res, 400, 'invalid_id', 'Invalid story id.');
  const dir = storyDir(kit.dataDir, id);
  const sub = parts[1];

  if (!sub) {
    if (method === 'GET') {
      return void await serial(async () => {
        const f = await readStoryFile(kit.dataDir, id);
        if (!f) return kit.fail(res, 404, 'not_found', 'That lab story does not exist.');
        let media: string[] = [];
        try { media = (await readdir(join(dir, 'media'))).filter((n) => MEDIA_ID_RE.test(n)); } catch { /* none */ }
        return kit.send(res, 200, { ok: true, story: f.story, updatedAt: f.updatedAt, createdAt: f.createdAt, media, ...(f.pendingRolls ? { pendingRolls: f.pendingRolls } : {}) });
      });
    }
    if (method === 'DELETE') {
      await serial(async () => { await rm(dir, { recursive: true, force: true }); seqs.delete(dir); });
      return kit.send(res, 200, { ok: true });
    }
    if (method !== 'PUT') return kit.fail(res, 405, 'bad_request', 'Method not allowed.');
    if (ctOf(req) !== 'application/json') return kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
    const text = await kit.readBody(req, DEFAULT_MAX_STORY_BYTES);
    if (text === null) return kit.fail(res, 413, 'payload_too_large', 'The story is larger than the server limit.');
    let body: unknown;
    try { body = JSON.parse(text); } catch { return kit.fail(res, 400, 'bad_request', 'Invalid JSON.'); }
    if (!isObj(body) || !isObj(body.story) || body.story.id !== id || typeof body.story.title !== 'string' || !Array.isArray(body.story.turns)) {
      return kit.fail(res, 400, 'bad_request', 'The body must be { base, story } with a matching story id.');
    }
    const base = body.base === null || body.base === undefined ? null : typeof body.base === 'number' && Number.isFinite(body.base) ? body.base : undefined;
    if (base === undefined) return kit.fail(res, 400, 'bad_request', 'Invalid base.');
    const rolls = parseRolls(body.pendingRolls);
    if (body.pendingRolls !== undefined && (!Array.isArray(body.pendingRolls) || !rolls || rolls.length !== body.pendingRolls.length)) {
      return kit.fail(res, 400, 'bad_request', 'Invalid pending player rolls.');
    }
    const story = body.story;
    return void await serial(async () => {
      const cur = await readStoryFile(kit.dataDir, id);
      if ((cur ? cur.updatedAt : null) !== base) {
        return kit.send(res, 412, { ok: false, error: { code: 'conflict', message: 'The lab story changed elsewhere.' }, ...(cur ? { updatedAt: cur.updatedAt } : {}) });
      }
      // Server-assigned and strictly increasing, so two writes with an equal story.updatedAt still conflict.
      const updatedAt = Math.max(Date.now(), (cur?.updatedAt ?? 0) + 1);
      // Staged CLI input is outside the story/export. Unrelated UI saves must not consume it.
      const pendingRolls = rolls ?? cur?.pendingRolls;
      const file: StoryFile = { format: LAB_FORMAT, version: 1, createdAt: cur?.createdAt ?? updatedAt, updatedAt, story,
        ...(pendingRolls?.length ? { pendingRolls } : {}) };
      await atomicWrite(dir, STORY_FILE, JSON.stringify(file));
      return kit.send(res, 200, { ok: true, updatedAt });
    });
  }

  if (sub === 'media' && parts[2] && parts.length === 3) {
    const mid = parts[2];
    if (!MEDIA_ID_RE.test(mid)) return kit.fail(res, 400, 'invalid_id', 'Invalid image id.');
    const file = join(dir, 'media', mid);
    if (method === 'GET') {
      return void await serial(async () => {
        const bytes = await safeReadBuffer(file, MAX_MEDIA_ITEM_BYTES);
        if (!bytes) return kit.fail(res, 404, 'not_found', 'That image does not exist.');
        const sn = sniffImage(new Uint8Array(bytes));
        res.writeHead(200, { 'content-type': sn.ok ? sn.type : 'application/octet-stream', 'content-length': bytes.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(bytes);
      });
    }
    if (method === 'DELETE') {
      await serial(async () => { await unlink(file).catch(() => undefined); });
      return kit.send(res, 200, { ok: true });
    }
    if (method !== 'PUT') return kit.fail(res, 405, 'bad_request', 'Method not allowed.');
    if (ctOf(req) !== 'application/octet-stream') return kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/octet-stream.');
    const bytes = await readBuffer(req, MAX_MEDIA_ITEM_BYTES);
    if (bytes === null) return kit.fail(res, 413, 'payload_too_large', 'The image is larger than the lab limit.');
    const sn = sniffImage(new Uint8Array(bytes));
    if (!sn.ok) return kit.fail(res, 415, 'unsupported_media_type', 'Only PNG, JPEG, WebP or GIF images can be stored.');
    return void await serial(async () => {
      if (!(await labStoryExists(kit.dataDir, id))) return kit.fail(res, 404, 'not_found', 'Create the lab story first.');
      const mdir = join(dir, 'media');
      let names: string[] = [];
      try { names = (await readdir(mdir)).filter((n) => MEDIA_ID_RE.test(n)); } catch { /* none */ }
      const existing = names.includes(mid);
      let prevSize = 0;
      if (existing) {
        const prevSt = await lstat(file).catch(() => null);
        prevSize = prevSt && prevSt.isFile() ? prevSt.size : 0;
      } else if (names.length >= MAX_MEDIA_COUNT_V2) {
        return kit.fail(res, 413, 'payload_too_large', 'This lab story has too many images.');
      }
      if ((await dirBytes(mdir)) - prevSize + bytes.length > MAX_MEDIA_TOTAL_BYTES_V2) {
        return kit.fail(res, 413, 'payload_too_large', 'This lab story has too many image bytes.');
      }
      await atomicWrite(mdir, mid, bytes);
      return kit.send(res, 200, { ok: true });
    });
  }

  if (sub === 'log' && parts.length === 2) {
    if (method === 'POST') {
      if (ctOf(req) !== 'application/json') return kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
      const text = await kit.readBody(req, MAX_LOG_POST);
      if (text === null) return kit.fail(res, 413, 'payload_too_large', 'The log batch is too large.');
      let body: unknown;
      try { body = JSON.parse(text); } catch { return kit.fail(res, 400, 'bad_request', 'Invalid JSON.'); }
      if (!isObj(body) || !Array.isArray(body.events) || body.events.length > 500 || !body.events.every((e) => isObj(e) && typeof e.type === 'string' && e.type.length <= 40)) {
        return kit.fail(res, 400, 'bad_request', 'The body must be { source, events } with at most 500 events.');
      }
      const source: LabSource = body.source === 'cli' ? 'cli' : 'ui';
      const events = body.events as LabEvent[];
      return void await serial(async () => {
        if (!(await labStoryExists(kit.dataDir, id))) return kit.fail(res, 404, 'not_found', 'That lab story does not exist.');
        const maxLog = Math.min(kit.budget ?? LAB_BUDGET_BYTES, MAX_LAB_LOG_BYTES);
        const ok = await appendEvents(kit.dataDir, id, source, events, maxLog);
        if (!ok) return kit.fail(res, 413, 'payload_too_large', 'The lab log reached its size limit.');
        return kit.send(res, 200, { ok: true, accepted: events.length });
      });
    }
    if (method !== 'GET') return kit.fail(res, 405, 'bad_request', 'Method not allowed.');
    return void await serial(async () => {
      if (!(await labStoryExists(kit.dataDir, id))) return kit.fail(res, 404, 'not_found', 'That lab story does not exist.');
      const t = (await readText(join(dir, LOG_FILE), MAX_LAB_LOG_BYTES)) ?? '';
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'content-disposition': `attachment; filename="lab-${id}-log.jsonl"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(t);
    });
  }

  if (sub === 'transcript' && parts.length === 2) {
    if (method !== 'GET') return kit.fail(res, 405, 'bad_request', 'Method not allowed.');
    return void await serial(async () => {
      const f = await readStoryFile(kit.dataDir, id);
      if (!f) return kit.fail(res, 404, 'not_found', 'That lab story does not exist.');
      const md = renderTranscript(f, id, await readLog(kit.dataDir, id), await readCaptures(kit.dataDir, id));
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(md);
    });
  }

  return kit.fail(res, 404, 'bad_request', 'Unknown lab route.');
}
