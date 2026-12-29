/**
 * Replies that outlive their connection. A page that sends an id with its generation gets the answer through here, where all of it is
 * kept for a while. When the phone slept or changed networks, the page asks for the rest with the same id (see `openReply` in
 * src/api.ts), and the provider is never asked twice. The id is 128 random bits made by that page, so nobody else can know it.
 */
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { Writable } from 'node:stream';
import { isDirectLocal } from './auth.ts';

export const REPLY_ID_HEADER = 'x-sillynexus-reply';
const REPLY_ID = /^[0-9a-f]{32}$/;
/** How long a reply waits for a page that lost its connection. After that the provider is stopped, so a page that is gone for good costs no more. */
const KEEP_MS = 5 * 60_000;
/** The same for a page on this computer. Its connection only ends when the page is closed, which a busy computer may do without letting the page say so. */
const KEEP_LOCAL_MS = 15_000;
/** Phones and proxies give up a connection on which nothing arrives. */
const PING_MS = 15_000;
/** Far more than a reply needs. It ends with a copy of its request, which is the largest part. */
const MAX_REPLY_BYTES = 32 * 1024 * 1024;
const MAX_REPLIES = 16;

export interface ReplyLimits { keepMs?: number; keepLocalMs?: number; pingMs?: number }
/** A page that is listening: which chunk it gets next, from which byte of it, and whether its connection is full. */
interface Link { res: ServerResponse; next: number; skip: number; full: boolean }

/** Takes the place of the response in generate(), which writes to it as to a connection that never breaks. */
class Reply extends Writable {
  headersSent = false;
  private chunks: Buffer[] = [];
  /** Where the kept chunks begin and end in the whole reply. */
  private from = 0;
  private to = 0;
  private whole = false;
  private link: Link | null = null;
  /** An answer that is one JSON document, such as an error. It is sent as the last frame, so the page reads a single format. */
  private document: Buffer[] | null = null;
  private keep: NodeJS.Timeout | undefined;
  private readonly keepMs: number;
  private readonly ping: NodeJS.Timeout;

  constructor(keepMs: number, pingMs: number) {
    super({ autoDestroy: false });
    this.keepMs = keepMs;
    this.ping = setInterval(() => { if (this.link) this.add(Buffer.from('\n')); }, pingMs).unref();
    this.wait();
  }

  get connected(): boolean { return this.link !== null; }

  writeHead(_status: number, headers: OutgoingHttpHeaders): this {
    this.headersSent = true;
    if (!String(headers['content-type']).startsWith('application/x-ndjson')) this.document = [];
    return this;
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    if (this.document) this.document.push(chunk);
    else this.add(chunk);
    done();
  }

  override _final(done: () => void): void {
    this.whole = true;
    clearInterval(this.ping);
    if (this.document) this.add(Buffer.concat([Buffer.from('{"type":"result","response":'), ...this.document, Buffer.from('}\n')]));
    else this.flush();
    if (!this.link) this.wait();
    done();
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    clearInterval(this.ping);
    clearTimeout(this.keep);
    this.link?.res.destroy();
    this.link = null;
    this.chunks = [];
    done(error);
  }

  /** Sends the reply from byte `at` on to this page. False when that part is not here. */
  attach(res: ServerResponse, at: number): boolean {
    if (this.destroyed || res.destroyed || !Number.isSafeInteger(at) || at < this.from || at > this.to || (this.whole && at === this.to)) return false;
    const old = this.link, link: Link = { res, next: 0, skip: at - this.from, full: false };
    for (let c = this.chunks[0]; c && link.skip >= c.length; c = this.chunks[++link.next]) link.skip -= c.length;
    this.link = link;
    old?.res.destroy();
    clearTimeout(this.keep);
    res.on('drain', () => { link.full = false; this.flush(); });
    res.on('close', () => {
      if (this.link !== link) return;
      this.link = null;
      this.wait();
    });
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-accel-buffering': 'no',
      [REPLY_ID_HEADER]: 'kept',
    });
    res.flushHeaders();
    this.flush();
    return true;
  }

  private wait(): void {
    clearTimeout(this.keep);
    this.keep = setTimeout(() => this.destroy(), this.keepMs).unref();
  }

  private add(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.to += chunk.length;
    if (!this.whole) this.ping.refresh();
    this.flush();
    if (this.to - this.from <= MAX_REPLY_BYTES) return;
    // Too much to keep. A page that is listening goes on, but can no longer come back for what it already has.
    if (!this.link) return void this.destroy();
    for (const sent of this.chunks.splice(0, this.link.next)) this.from += sent.length;
    this.link.next = 0;
  }

  /** Sends what the page does not have yet, as fast as its connection takes it. */
  private flush(): void {
    const link = this.link;
    if (!link || link.full || link.res.destroyed) return;
    for (let c = this.chunks[link.next]; c; c = this.chunks[link.next]) {
      link.next++;
      const bytes = c.subarray(link.skip);
      link.skip = 0;
      if (!link.res.write(bytes)) {
        link.full = true;
        return;
      }
    }
    if (this.whole && !link.res.writableEnded) link.res.end();
  }
}

export class Replies {
  private readonly byId = new Map<string, Reply>();
  private readonly limits: ReplyLimits;

  constructor(limits: ReplyLimits = {}) {
    this.limits = limits;
  }

  /** What generate() writes to, for a page that sent this id. Null when the id cannot be used. */
  start(id: string, req: IncomingMessage, res: ServerResponse): Reply | null {
    if (!REPLY_ID.test(id) || this.byId.has(id)) return null;
    if (this.byId.size >= MAX_REPLIES) {
      const alone = [...this.byId.values()].filter((r) => !r.connected);
      (alone.find((r) => r.writableFinished) ?? alone[0])?.destroy();
    }
    const { keepMs = KEEP_MS, keepLocalMs = KEEP_LOCAL_MS, pingMs = PING_MS } = this.limits;
    const reply = new Reply(isDirectLocal(req) ? keepLocalMs : keepMs, pingMs);
    this.byId.set(id, reply);
    reply.on('error', () => undefined);
    reply.on('close', () => this.byId.delete(id));
    let open = false;
    const answer = () => { if (!open) open = reply.attach(res, 0); };
    // Not before the whole request is here: browsers may stop sending it when an answer arrives. A refusal does not wait for the rest.
    req.once('end', answer);
    reply.once('finish', answer);
    res.once('close', () => { if (!open) reply.destroy(); });
    return reply;
  }

  get(id: string): Reply | undefined {
    return this.byId.get(id);
  }

  close(): void {
    for (const reply of this.byId.values()) reply.destroy();
  }
}
