import { createServer } from 'node:http';
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createApp } from '../../server/app.ts';
import { OpenCodeAccount } from '../../server/openCodeAccount.ts';
import { upstreamPost } from '../../server/transport.ts';
import type { ChatBody, ToolCall } from '../../src/core/types.ts';
import { isWireToolCall } from '../../src/core/stream.ts';
import { FakeOpenCode } from '../fakeOpenCode.ts';
import { mine } from './ports.ts';

/** Every file under `dir` that contains a needle as UTF-8 text, raw bytes, or inside any base64 run. */
function scanDir(dir: string, needles: string[], bytes: Buffer[]): { files: string[]; found: Record<string, string[]> } {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      // The app renames temporary files while saving; one may vanish between readdir and stat.
      let dir: boolean;
      try { dir = statSync(p).isDirectory(); } catch { continue; }
      if (dir) walk(p); else files.push(p);
    }
  };
  walk(dir);
  const found: Record<string, string[]> = {};
  const hit = (key: string, file: string) => { (found[key] ??= []).push(relative(dir, file)); };
  for (const f of files) {
    let buf: Buffer;
    try { buf = readFileSync(f); } catch { continue; }
    const decoded = [...buf.toString('latin1').matchAll(/[A-Za-z0-9+/]{24,}={0,2}/g)].map((m) => Buffer.from(m[0], 'base64'));
    needles.forEach((n, i) => {
      const b = Buffer.from(n, 'utf8');
      if (buf.includes(b) || decoded.some((d) => d.includes(b))) hit(`needle${i}`, f);
    });
    bytes.forEach((b, i) => { if (buf.includes(b) || decoded.some((d) => d.includes(b))) hit(`bytes${i}`, f); });
  }
  return { files: files.map((f) => relative(dir, f)), found };
}

const appPort = Number(process.env.SN_TEST_PORT ?? mine.SN_TEST_PORT), providerPort = Number(process.env.SN_TEST_PROVIDER_PORT ?? mine.SN_TEST_PROVIDER_PORT);
const wait = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => { setTimeout(resolve, ms); }) : undefined);

// A loopback-only synthetic provider. Never loads .env.local or contacts a real model.
/** The pieces of a reply leave one by one, without making the tests wait for a slow writer. */
const next = () => new Promise<void>((resolve) => { setImmediate(resolve); });
const calls: ChatBody[] = [];
const toolReplies: Array<{ content: string; tool_calls: ToolCall[]; reasoning?: string }> = [];
/** Holds each reply after its first piece, or after every piece. */
let gated: 'first' | 'each' | undefined;
/** The replies being held. One that is stopped lets go of its own place only. */
const held = new Set<() => void>();
const letGo = () => { for (const go of held) go(); };
let holdToolFragment = false;
let releaseToolFragment: (() => void) | undefined;
let malformedNext = false;
/** Narration to answer with, one per ordinary request; then the usual prose. */
let says: string[] = [];
let limitedReasoning = false;
let omitCurrency = false;
const DEFAULT_MEDIA_REPLY = '{"foreground":"unlisted","background":"simple:hall","name":"Rowan"}';
let mediaReply = DEFAULT_MEDIA_REPLY;
let longPicker = false;
let summaryMode: 'ok' | 'fail' | 'length' = 'ok';
let summaryDelay = 0;
/** Fail only the Nth summary request after the mode was set (0 = every request, per summaryMode). */
let summaryFailAt = 0;
let summarySeen = 0;
let summaryCount = 0;
let summaryGated = false;
const summaryWaiting: Array<() => void> = [];
const releaseSummaries = () => { for (const r of summaryWaiting.splice(0)) r(); };
// NanoGPT-shaped balance for the server's /api/balance (balanceOrigin points here), in USD.
const DEFAULT_BALANCE_USD = 12.5;
let balanceUsd = DEFAULT_BALANCE_USD;
let balanceCalls = 0;
const dataDir = mkdtempSync(join(tmpdir(), 'sillynexus-browser-'));
const prose = [
  'You push the observatory door open with your shoulder, catching the brass handle before it strikes the wall. Rain beads on your sleeves. "I brought the charts," you tell Rowan, setting the waterproof case beside the telescope.',
  'Rowan looks up from a scattered constellation of notes. Her relief becomes a smile when she sees the case. "Then we still have time." She clears a space while you work the stubborn clasps and lay the first sheet flat.',
  'You trace the pencilled route across the paper, comparing its faint marks with the brighter stars beyond the dome. A discrepancy catches your attention: the northern instrument points a little too far east. You turn the adjustment wheel, slowly, until the two readings agree.',
  '"There," you say. Rowan follows the line of your finger. The rain softens against the glass, and between its taps you hear the small, satisfying click of the telescope settling into place.',
].join('\n\n');
// SN-023: a reply in a system-menu style: a `<t>` compact region and one panel split by a blank line.
const systemSheet = [
  '<t>**Dawn · Ashfall Market**',
  '',
  'The System chimes behind your eyes. "Status window," you think, and it unfolds.',
  '',
  '> ### You — System Sheet',
  '> **Status:** Alive · Level 3 · XP 240/300',
  '',
  '> **Skills:** `Ember Lance` · ~~Spark~~',
  '>',
  '> ***Changes*** *(this turn)*',
  '> - **HP:** 40 → 52',
  '> - **Gold:** 12 → 9',
  '',
  '## What changed',
  '1. You rested until dawn.',
  '2. You paid the innkeeper.',
  '',
  '---',
  '</t>',
  'The market wakes around you, and somewhere a bell begins to ring.',
].join('\n');

// OpenCode's address is fixed in the app. In this process it leads to a stand-in, so nothing reaches the real service.
const openCode = new FakeOpenCode();
const hereNotThere = (url: string) => url.replace(/^https:\/\/opencode\.ai\//, `http://127.0.0.1:${providerPort}/`);
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => realFetch(typeof input === 'string' ? hereNotThere(input) : input, init);

const provider = createServer(async (req, res) => {
  if (await openCode.handle(req, res)) return;
  res.setHeader('content-type', 'application/json');
  if (req.url === '/__test/opencode' && req.method === 'POST') {
    let text = '';
    for await (const c of req) text += String(c);
    Object.assign(openCode, JSON.parse(text));
    res.end(JSON.stringify(openCode.seen)); return;
  }
  if (req.url === '/__test/requests') { res.end(JSON.stringify(calls)); return; }
  if (req.url === '/api/check-balance' && req.method === 'POST') {
    balanceCalls++;
    res.end(JSON.stringify({ usd_balance: String(balanceUsd), usd_spendable_balance: String(Math.max(0, balanceUsd - 2.5)), usd_pending_usage: '0.25', nano_balance: '0' }));
    return;
  }
  if (req.url === '/api/subscription/v1/usage') { res.end(JSON.stringify({ active: false, state: 'inactive' })); return; }
  if (req.url === '/__test/balance-calls') { res.end(JSON.stringify({ calls: balanceCalls })); return; }
  if (req.url === '/__test/balance' && req.method === 'POST') {
    let usd = '';
    for await (const c of req) usd += String(c);
    balanceUsd = Number(usd);
    res.end('{}'); return;
  }
  if (req.url === '/__test/reset' && req.method === 'POST') {
    toolReplies.length = 0;
    longPicker = false;
    holdToolFragment = false; releaseToolFragment?.(); releaseToolFragment = undefined;
    calls.length = 0; malformedNext = false; says = []; limitedReasoning = false; omitCurrency = false; mediaReply = DEFAULT_MEDIA_REPLY; summaryMode = 'ok'; summaryDelay = 0; summaryFailAt = 0; summarySeen = 0; summaryCount = 0; summaryGated = false; releaseSummaries(); gated = undefined; letGo(); balanceUsd = DEFAULT_BALANCE_USD; balanceCalls = 0;
    res.end('{}'); return;
  }
  if (req.url === '/__test/gate' && req.method === 'POST') { gated = 'first'; res.end('{}'); return; }
  // Holds after every piece of a reply; each step lets one more through.
  if (req.url === '/__test/gate-each' && req.method === 'POST') { gated = 'each'; res.end('{}'); return; }
  if (req.url === '/__test/step' && req.method === 'POST') { letGo(); res.end('{}'); return; }
  if (req.url === '/__test/release' && req.method === 'POST') { gated = undefined; letGo(); res.end('{}'); return; }
  if (req.url === '/__test/gate-tool' && req.method === 'POST') { holdToolFragment = true; res.end('{}'); return; }
  if (req.url === '/__test/release-tool' && req.method === 'POST') { holdToolFragment = false; releaseToolFragment?.(); res.end('{}'); return; }
  if (req.url === '/__test/fail-next' && req.method === 'POST') { malformedNext = true; res.end('{}'); return; }
  if (req.url === '/__test/say' && req.method === 'POST') {
    let text = '';
    for await (const chunk of req) text += String(chunk);
    says.push(text); res.end('{}'); return;
  }
  if (req.url === '/__test/omit-currency' && req.method === 'POST') { omitCurrency = true; res.end('{}'); return; }
  if (req.url === '/__test/restrict-reasoning' && req.method === 'POST') { limitedReasoning = true; res.end('{}'); return; }
  // Queue one reply for the next tool-enabled request. Ordinary narration never consumes the queue.
  if (req.url === '/__test/tool-reply' && req.method === 'POST') {
    let text = '';
    for await (const chunk of req) text += String(chunk);
    try {
      const reply = JSON.parse(text);
      if (!reply || !Array.isArray(reply.tool_calls) || (!reply.tool_calls.length && !reply.content) || !reply.tool_calls.every(isWireToolCall)
          || (reply.content !== undefined && typeof reply.content !== 'string') || (reply.reasoning !== undefined && typeof reply.reasoning !== 'string')) throw new Error('shape');
      toolReplies.push({ content: reply.content ?? '', tool_calls: reply.tool_calls, reasoning: reply.reasoning });
    } catch { res.statusCode = 400; }
    res.end('{}'); return;
  }
  if (req.url === '/__test/summary-mode' && req.method === 'POST') {
    let mode = '';
    for await (const c of req) mode += String(c);
    const [kind, delay] = mode.split(':');
    const nth = /^fail@(\d+)$/.exec(kind ?? '');
    summaryFailAt = nth ? Number(nth[1]) : 0;
    summarySeen = 0;
    summaryMode = nth ? 'ok' : kind === 'fail' || kind === 'length' ? kind : 'ok';
    summaryDelay = Number(delay) || 0;
    res.end('{}'); return;
  }
  // Holds summary responses: `summary-gate` holds, `summary-step` releases the held ones and keeps holding, `summary-release` stops holding.
  if (req.url === '/__test/summary-gate' && req.method === 'POST') { summaryGated = true; res.end('{}'); return; }
  if (req.url === '/__test/summary-step' && req.method === 'POST') { res.end(JSON.stringify({ released: summaryWaiting.length })); releaseSummaries(); return; }
  if (req.url === '/__test/summary-release' && req.method === 'POST') { summaryGated = false; releaseSummaries(); res.end('{}'); return; }
  if (req.url === '/__test/long-picker' && req.method === 'POST') { longPicker = true; res.end('{}'); return; }
  if (req.url === '/__test/media-reply' && req.method === 'POST') {
    let reply = '';
    for await (const chunk of req) reply += String(chunk);
    mediaReply = reply || DEFAULT_MEDIA_REPLY;
    res.end('{}'); return;
  }
  if (req.url === '/__test/scan' && req.method === 'POST') {
    let text = '';
    for await (const chunk of req) text += String(chunk);
    const q = JSON.parse(text) as { needles?: string[]; bytes?: string[] };
    res.end(JSON.stringify(scanDir(join(dataDir, 'data'), q.needles ?? [], (q.bytes ?? []).map((b) => Buffer.from(b, 'base64')))));
    return;
  }
  if (req.url === '/v1/models?detailed=true') {
    res.end(JSON.stringify({ data: [
      { id: 'synthetic-cheap', name: 'Synthetic affordable storyteller', description: 'Synthetic DeepSeek test fixture, not a real offer.', owned_by: 'deepseek', providers: ['synthetic-route'], open_weights: true, context_length: 128000, max_output_tokens: 8000, reasoning_efforts: limitedReasoning ? ['low'] : ['none', 'low', 'high'], pricing: { currency: 'USD', unit: 'per_million_tokens', prompt: 0.1, completion: 0.2, cacheReadInputPer1kTokens: 0.00001 }, capabilities: { tool_calling: true, reasoning: true } },
      { id: 'synthetic-visual', name: 'Synthetic visual selector', description: 'Synthetic Google test fixture, not a real offer.', owned_by: 'google', providers: ['synthetic-visual-route'], context_length: 32000, max_output_tokens: 1000, pricing: { currency: 'USD', unit: 'per_million_tokens', prompt: 0.02, completion: 0.04 }, capabilities: { structured_output: true } },
      { id: 'synthetic-large', name: 'Synthetic reasoning storyteller', description: 'Synthetic Anthropic test fixture with always-on reasoning.', owned_by: 'anthropic', context_length: 256000, max_output_tokens: 32000, reasoning_efforts: ['low', 'high'], pricing: { currency: 'USD', unit: 'per_million_tokens', prompt: 1, completion: 2 }, capabilities: { tool_calling: true, reasoning: true } },
      { id: 'synthetic-unknown', name: 'Synthetic model with unknown metadata' },
    ] }));
    return;
  }
  if (req.url !== '/v1/chat/completions') { res.statusCode = 404; res.end('{}'); return; }
  let text = '';
  for await (const chunk of req) text += String(chunk);
  const body = JSON.parse(text) as ChatBody;
  calls.push(body);
  if (body.messages[0]?.content?.includes('Turns to summarize:')) {
    const k = ++summaryCount;
    const failNow = summaryMode === 'fail' || (summaryFailAt > 0 && ++summarySeen === summaryFailAt);
    if (summaryGated) await new Promise<void>((resolve) => { summaryWaiting.push(resolve); res.once('close', () => resolve()); });
    if (res.destroyed) return;
    await wait(summaryDelay);
    if (failNow) { res.statusCode = 500; res.end(JSON.stringify({ error: { message: 'synthetic summary failure' } })); return; }
    const cut = summaryMode === 'length';
    res.end(JSON.stringify({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: `SYNTHETIC CHAPTER SUMMARY #${k}: the protagonist brought the charts to Rowan and aligned the telescope.` }, finish_reason: cut ? 'length' : 'stop' }],
      usage: { prompt_tokens: 900, completion_tokens: 60, cost: 0.0001, ...(omitCurrency ? {} : { currency: 'USD' }) },
    }));
    return;
  }
  const media = body.messages[0]?.content?.includes('Choose visual layers') || body.model === 'synthetic-visual';
  const latest = body.messages[body.messages.length - 1];
  const sheet = !media && latest?.role === 'user' && latest.content.includes('Open my System window');
  const toolReply = body.tools?.length ? toolReplies.shift() : undefined;
  const limitedPicker = media && longPicker && (body.max_tokens ?? Infinity) < 930;
  const finishReason = limitedPicker ? 'length' : toolReply?.tool_calls.length ? 'tool_calls' : 'stop';
  const message = {
    role: 'assistant',
    content: limitedPicker ? '' : toolReply?.content ?? (media ? mediaReply : sheet ? systemSheet : says.shift() ?? prose),
    ...(toolReply?.tool_calls.length ? { tool_calls: toolReply.tool_calls } : {}),
    reasoning_content: media || body.reasoning_effort === 'none' ? undefined : toolReply?.reasoning ?? 'Synthetic provider reasoning for display verification.',
  };
  const completion = limitedPicker ? body.max_tokens! : media ? (longPicker ? 930 : 30) : 240;
  const usage = { prompt_tokens: media ? 400 : 1200, completion_tokens: completion, prompt_tokens_details: { cached_tokens: media ? 0 : 800 },
    ...(media && longPicker ? { completion_tokens_details: { reasoning_tokens: Math.min(completion, 900) } } : {}), cost: 0.0001, ...(omitCurrency ? {} : { currency: 'USD' }) };
  if (body.stream) {
    res.setHeader('content-type', 'text/event-stream');
    res.setHeader('x-request-id', 'synthetic-stream-request');
    const emit = (delta: unknown, finish_reason: string | null = null) =>
      res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    if (message.reasoning_content) emit({ reasoning_content: message.reasoning_content });
    if (toolReply?.tool_calls.length) {
      const tool_calls = toolReply.tool_calls.map((c, index) => ({ index, ...c, function: { ...c.function, arguments: c.function.arguments.slice(0, 1) } }));
      emit({ content: message.content, tool_calls });
      if (holdToolFragment) {
        await new Promise<void>((resolve) => { releaseToolFragment = resolve; res.once('close', resolve); });
        releaseToolFragment = undefined;
        if (res.destroyed) return;
      }
      await next();
      emit({ tool_calls: toolReply.tool_calls.map((c, index) => ({ index, function: { arguments: c.function.arguments.slice(1) } })).reverse() }, finishReason);
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }], usage })}\n\ndata: [DONE]\n\n`);
      return;
    }
    {
      const blocks = message.content.match(/.{1,60}/gsu) ?? [message.content];
      for (let i = 0; i < blocks.length; i++) {
        if (res.destroyed) return;
        emit({ content: blocks[i] });
        if (i === 0 && malformedNext) {
          malformedNext = false;
          res.end('data: {"error":{"message":"synthetic failure"}}\n\n');
          return;
        }
        if (gated === 'each' || (i === 0 && gated)) {
          await new Promise<void>((resolve) => {
            const go = () => { held.delete(go); resolve(); };
            held.add(go);
            res.once('close', go);
          });
          if (res.destroyed) return;
        }
        await next();
      }
      emit({}, finishReason);
    }
    res.end(`data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`);
    return;
  }
  res.end(JSON.stringify({
    model: body.model,
    choices: [{ message, finish_reason: finishReason }],
    usage,
  }));
});
provider.listen(providerPort, '127.0.0.1');
// Panels open at once and the scenery stands still: a click waits for whatever moves, and without a graphics card moving scenery takes
// most of the processor. Notices let clicks through, so nothing waits for one to leave (notices.pw.ts checks what they cover).
const still = `*,*::before,*::after{transition-duration:0s!important;transition-delay:0s!important;animation-duration:1ms!important;animation-delay:0s!important;animation-iteration-count:1!important}
.clouds,.bg-layer.on,.flicker,.star,.mist,.shimmer{animation:none!important}.toast{pointer-events:none!important}.toast :is(a,button){pointer-events:auto!important}`;
const distDir = join(dataDir, 'dist');
cpSync('dist', distDir, { recursive: true });
for (const f of readdirSync(join(distDir, 'assets'))) if (/^index-.*\.css$/.test(f)) appendFileSync(join(distDir, 'assets', f), still);
const app = createApp({
  distDir, dataDir: join(dataDir, 'data'),
  passphrase: 'synthetic-browser-passphrase',
  openCodeAccount: new OpenCodeAccount({ file: join(dataDir, '.env.opencode.json'), name: 'SillyNexus/test', usage: 'https://opencode.ai/inference/go/v1/usage' }),
  generationTransport: (url, ...rest) => upstreamPost(hereNotThere(url), ...rest),
  // The balance lookup goes to the synthetic provider, never to NanoGPT.
  balanceOrigin: `http://127.0.0.1:${providerPort}`,
});
// Playwright's request context reuses idle sockets and never retries. With Node's 5 s idle close, a
// fixture call landing on a socket the server is just closing fails with ECONNRESET under load.
// stop() still closes every connection.
provider.keepAliveTimeout = 0;
app.keepAliveTimeout = 0;
app.listen(appPort, '127.0.0.1', () => console.log(`Synthetic browser fixture ready on 127.0.0.1:${appPort}`));

function stop() {
  app.closeAllConnections();
  provider.closeAllConnections();
  app.close(() => provider.close(() => { rmSync(dataDir, { recursive: true, force: true }); process.exit(0); }));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
