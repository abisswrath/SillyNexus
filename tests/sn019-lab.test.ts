import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createApp } from '../server/app.ts';
import { LAB_BUDGET_BYTES, parseLabTag, renderTranscript, writeCapture } from '../server/lab.ts';
import { turnStartEvent } from '../src/core/labTypes.ts';

const PASS = 'synthetic-lab-passphrase';
const SECRET = 'sk-synthetic-secret-marker-123';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
const MID = 'a'.repeat(32);

let dir = '';
let app: Server;
let base = '';
let cookie = '';
let upstream: Server;
let upstreamUrl = '';
let upstreamBodies: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sn019-'));
  const { createServer } = await import('node:http');
  upstreamBodies = [];
  upstream = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      upstreamBodies.push(body);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'up-1', choices: [{ message: { role: 'assistant', content: 'Hello from upstream.', reasoning: 'Thinking.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } }));
    });
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
  app = createApp({ distDir: 'dist', dataDir: dir, passphrase: PASS, serverApiKey: SECRET, serverKeyHosts: ['127.0.0.1'], upstreamTimeoutMs: 5000 });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: PASS }) });
  cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
});
afterEach(async () => {
  app.close();
  upstream.close();
  await rm(dir, { recursive: true, force: true });
});

const h = (extra: Record<string, string> = {}) => ({ cookie, origin: base, ...extra });
const json = (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, { method, headers: h({ 'content-type': 'application/json' }), body: body === undefined ? undefined : JSON.stringify(body) });
const story = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: 'Lab one', premise: 'p', turns: [], ...extra });
const files = async (sub = '') => (await readdir(join(dir, 'lab', 'one', sub)).catch(() => [])).sort();

describe('SN-019 lab store', () => {
  it('creates, lists, reads and deletes with compare-and-set', async () => {
    const put = await json('PUT', '/api/lab/one', { base: null, story: story('one') });
    expect(put.status).toBe(200);
    const { updatedAt } = (await put.json()) as { updatedAt: number };
    expect((await json('PUT', '/api/lab/one', { base: null, story: story('one') })).status).toBe(412);
    const next = await json('PUT', '/api/lab/one', { base: updatedAt, story: story('one', { title: 'Renamed' }) });
    expect(next.status).toBe(200);
    expect(((await next.json()) as { updatedAt: number }).updatedAt).toBeGreaterThan(updatedAt);
    expect((await json('PUT', '/api/lab/one', { base: updatedAt, story: story('one') })).status).toBe(412);
    const list = (await (await json('GET', '/api/lab')).json()) as { stories: Array<{ id: string; title: string }> };
    expect(list.stories.map((s) => [s.id, s.title])).toEqual([['one', 'Renamed']]);
    expect((await json('GET', '/api/lab/one')).status).toBe(200);
    expect((await json('DELETE', '/api/lab/one')).status).toBe(200);
    expect((await json('GET', '/api/lab/one')).status).toBe(404);
  });

  it('rejects bad ids, mismatched bodies and unauthenticated calls', async () => {
    expect((await json('PUT', '/api/lab/one', { base: null, story: story('two') })).status).toBe(400);
    expect((await json('PUT', '/api/lab/..%2Fx', { base: null, story: story('x') })).status).toBe(400);
    expect((await fetch(`${base}/api/lab`)).status).toBe(401);
  });

  it('stores media with sniffing and refuses non-images or missing stories', async () => {
    expect((await fetch(`${base}/api/lab/one/media/${MID}`, { method: 'PUT', headers: h({ 'content-type': 'application/octet-stream' }), body: PNG })).status).toBe(404);
    await json('PUT', '/api/lab/one', { base: null, story: story('one') });
    const bad = await fetch(`${base}/api/lab/one/media/${MID}`, { method: 'PUT', headers: h({ 'content-type': 'application/octet-stream' }), body: new Uint8Array(40) });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const good = await fetch(`${base}/api/lab/one/media/${MID}`, { method: 'PUT', headers: h({ 'content-type': 'application/octet-stream' }), body: PNG });
    expect(good.status).toBe(200);
    const got = await fetch(`${base}/api/lab/one/media/${MID}`, { headers: h() });
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG);
    expect(((await (await json('GET', '/api/lab/one')).json()) as { media: string[] }).media).toEqual([MID]);
    expect((await fetch(`${base}/api/lab/one/media/${'b'.repeat(32)}`, { method: 'PUT', headers: h({ 'content-type': 'application/octet-stream' }), body: new Uint8Array(8 * 1024 * 1024 + 1) })).status).toBe(413);
  });

  it('appends batched log events in order with server time, sequence and source', async () => {
    await json('PUT', '/api/lab/one', { base: null, story: story('one') });
    expect((await json('POST', '/api/lab/one/log', { source: 'ui', events: [turnStartEvent('t1', 'action', 'Go north')] })).status).toBe(200);
    expect((await json('POST', '/api/lab/one/log', { source: 'cli', events: [{ type: 'error', message: 'x' }] })).status).toBe(200);
    expect((await json('POST', '/api/lab/one/log', { source: 'ui', events: 'nope' })).status).toBe(400);
    const rows = (await (await json('GET', '/api/lab/one/log')).text()).trim().split('\n').map((l) => JSON.parse(l) as { seq: number; source: string; t: number });
    expect(rows.map((r) => [r.seq, r.source])).toEqual([[1, 'ui'], [2, 'cli']]);
    expect(rows[0]!.t).toBeGreaterThan(0);
  });

  it('captures request and response for a tagged generate call and never leaks secrets', async () => {
    await json('PUT', '/api/lab/one', { base: null, story: story('one') });
    const body = { model: 'm', messages: [{ role: 'user', content: 'hi' }] };
    const res = await json('POST', '/api/generate', { baseUrl: upstreamUrl, apiKey: '', body, lab: { storyId: 'one', turnId: 't1', round: 0, purpose: 'narration' } });
    expect(res.status).toBe(200);
    expect(upstreamBodies.join('')).not.toContain('"lab"');
    // The response can arrive before capture's last write. Its log event is appended after both atomic renames.
    await expect.poll(async () => (await json('GET', '/api/lab/one/log')).text(), { timeout: 5000 }).toContain('"type":"capture"');
    const caps = await files('captures');
    expect(caps).toEqual(['1.json', '1.sse.gz']);
    const summary = JSON.parse(await readFile(join(dir, 'lab', 'one', 'captures', '1.json'), 'utf8')) as { tag: { turnId: string }; request: { body: string } };
    expect(summary.tag.turnId).toBe('t1');
    expect(summary.request.body).toContain('"hi"');
    expect(gunzipSync(await readFile(join(dir, 'lab', 'one', 'captures', '1.sse.gz'))).toString()).toContain('Hello from upstream.');
    for (const name of await readdir(join(dir, 'lab', 'one'), { recursive: true })) {
      if (!/\.(json|jsonl|md)$/.test(name)) continue;
      const text = await readFile(join(dir, 'lab', 'one', name), 'utf8');
      for (const marker of [SECRET, PASS, 'authorization', 'Bearer']) expect(text, `${name} ${marker}`).not.toContain(marker);
    }
  });

  it('writes nothing without a lab tag and rejects tags for missing stories', async () => {
    const body = { model: 'm', messages: [{ role: 'user', content: 'hi' }] };
    expect((await json('POST', '/api/generate', { baseUrl: upstreamUrl, apiKey: '', body })).status).toBe(200);
    expect((await json('POST', '/api/generate', { baseUrl: upstreamUrl, apiKey: '', body, lab: { storyId: 'ghost' } })).status).toBe(400);
    expect((await json('POST', '/api/generate', { baseUrl: upstreamUrl, apiKey: '', body, lab: { storyId: '../x' } })).status).toBe(400);
    expect(await readdir(dir)).not.toContain('lab');
    expect(upstreamBodies.length).toBe(1);
  });

  it('stops storing raw captures past the budget but keeps the summary and a log-full event', async () => {
    await json('PUT', '/api/lab/one', { base: null, story: story('one') });
    const input = {
      tag: { storyId: 'one', round: 0 }, request: { url: 'u', body: '{}' }, status: 200, requestId: null, contentType: 'application/json', startedAt: 1,
      timings: { ttfbMs: 1, firstReasoningMs: null, firstContentMs: null, totalMs: 2 }, outcome: { ok: true }, timeline: [], raw: { body: 'x'.repeat(5000) },
    };
    await writeCapture(dir, input, [], 1);
    expect(await files('captures')).toEqual(['1.json']);
    expect(LAB_BUDGET_BYTES).toBe(1024 * 1024 * 1024);
    const log = await (await json('GET', '/api/lab/one/log')).text();
    expect(log).toContain('log-full');
    expect(((await (await json('GET', '/api/lab')).json()) as { stories: Array<{ rawStopped?: boolean }> }).stories[0]!.rawStopped).toBe(true);
  });

  it('renders a transcript with input, reasoning, tool call, result and narration', async () => {
    const st = story('one', { turns: [{ id: 't1', kind: 'action', input: 'Check the clock', narration: 'It is night.', reasoning: 'Consider time.', toolEvents: [{ name: 'update_world', args: { clock: 'Night' }, result: 'ok', ok: true }] }] });
    await json('PUT', '/api/lab/one', { base: null, story: st });
    await json('POST', '/api/lab/one/log', { source: 'cli', events: [turnStartEvent('t1', 'action', 'Check the clock'), { type: 'round', turnId: 't1', round: 1, purpose: 'narration', toolChoice: 'auto', model: 'm', finishReason: 'tool_calls', reasoning: 'Consider time.', content: '', toolCalls: [{ name: 'update_world', args: { clock: 'Night' } }] }, { type: 'tool', turnId: 't1', round: 1, name: 'update_world', args: { clock: 'Night' }, result: 'ok', ok: true }, { type: 'turn-commit', turnId: 't1', narration: 'It is night.', stats: { rounds: 1, toolCalls: 1 } }] });
    const md = await (await json('GET', '/api/lab/one/transcript')).text();
    for (const part of ['Check the clock', 'update_world', 'Night', 'It is night.']) expect(md).toContain(part);
    expect(typeof renderTranscript).toBe('function');
  });

  it('pairs each logged request with its capture in order, also for a retry that reuses the turn id', () => {
    const file = { format: 'sillynexus.lab', version: 1, createdAt: 1, updatedAt: 2, story: { title: 'T', turns: [] } };
    const round = (r: number) => ({ type: 'round', turnId: 't1', round: r, purpose: 'narration', toolChoice: 'auto', model: 'm', finishReason: 'stop', content: 'x', toolCalls: [] });
    const log = [turnStartEvent('t1', 'new', 'go'), round(1), round(2), turnStartEvent('t1', 'retry', 'go'), round(1), round(2)]
      .map((event, i) => ({ t: i, seq: i + 1, source: 'ui', event: event as never }));
    const caps = [1, 2, 3, 4].map((n) => ({ n, tag: { storyId: 'one', turnId: 't1' }, status: 200, requestId: null, timings: { ttfbMs: n, firstReasoningMs: null, firstContentMs: null, totalMs: n * 1000 } }));
    const md = renderTranscript(file, 'one', log, caps);
    const order = [...md.matchAll(/· capture (\d+)/g)].map((m) => Number(m[1]));
    expect(order).toEqual([1, 2, 3, 4]);
  });

  it('renders new USD commits and old cent-denominated log entries without relabelling or rewriting them', () => {
    const file = { format: 'sillynexus.lab', version: 1, createdAt: 1, updatedAt: 2, story: {} };
    const log = [
      { type: 'turn-commit', turnCostUsd: 0, spendUsd: 0.00123 },
      { type: 'turn-commit', turnCostSa: '<0.01 SA', spendSa: '1,250.00 SA' },
      { type: 'turn-commit', turnCostSa: 'unknown', spendSa: null },
    ].map((event, seq) => ({ t: 1, seq, source: 'ui', event }));
    const md = renderTranscript(file, 'one', log, []);
    expect(md).toContain('turn cost $0.00 · spend added $0.00123');
    expect(md).toContain('turn cost <$0.0001 · spend added $12.50');
    expect(md).toContain('turn cost unknown · spend added unknown');
  });

  it('parses lab tags strictly', () => {
    expect(parseLabTag({ storyId: 'ok-1', round: 2 })).toEqual({ storyId: 'ok-1', round: 2 });
    expect(parseLabTag({ storyId: 'a/b' })).toBeNull();
    expect(parseLabTag('x')).toBeNull();
    expect(parseLabTag({ storyId: 'a', round: -1 })).toEqual({ storyId: 'a' });
  });
});
