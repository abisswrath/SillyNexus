import { describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import { loadModelProviders } from '../server/providers.ts';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { NANOGPT_BASE_URL, OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { buildChapterRequest, memoryOf } from '../src/core/chapters.ts';
import { runTurn } from '../src/core/runTurn.ts';
import { parseMemory, parseProviderChoice, parseStory } from '../src/core/storage.ts';
import {
  parseOpenRouterEndpoints, parseVeniceMetrics, providerChoice, providerParameter, providerSelectionApplies, providerWarnings,
} from '../src/core/providers.ts';
import type { ChatBody, GenerateOk } from '../src/core/types.ts';

const MODEL = 'acme/some-model';
const settings = { ...DEFAULT_SETTINGS, model: MODEL, baseUrl: OPENROUTER_BASE_URL, provider: undefined, reasoning: undefined };
const choice = providerChoice('streamlake/fp8', 'StreamLake (streamlake/fp8)', MODEL, OPENROUTER_BASE_URL);
const ROUTING = { only: ['streamlake/fp8'], allow_fallbacks: false };

const reply = (content: string): GenerateOk => ({
  ok: true, content, reasoning: null, usage: null, providerExtras: {},
  model: MODEL, requestId: null, finishReason: 'stop', request: { url: 'https://mock.invalid', body: '' },
});

const endpointsBody = {
  data: {
    id: MODEL,
    endpoints: [
      {
        provider_name: 'StreamLake', tag: 'streamlake/fp8', quantization: 'fp8', context_length: 131072, max_completion_tokens: 8192,
        pricing: { prompt: '0.0000006', completion: '0.0000022', input_cache_read: '0.0000001' },
        supported_parameters: ['temperature', 'reasoning'], status: -2, uptime_last_30m: 99.5,
        latency_last_30m: { p50: 840, p75: 1200 }, supports_implicit_caching: true,
      },
      { provider_name: 'Baidu', tag: 'baidu/fp8', pricing: { prompt: '0', completion: 'oops' }, uptime_last_30m: 0.98 },
      { provider_name: 'Bad', tag: 'bad tag with spaces' },
      { tag: 'baidu/fp8' },
      'garbage',
    ],
  },
};

async function start(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function stop(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
async function withUpstream(handler: (req: IncomingMessage, res: ServerResponse) => void, fn: (origin: string) => Promise<void>) {
  const up = createServer(handler);
  const origin = await start(up);
  try { await fn(origin); } finally { await stop(up); }
}

describe('OpenRouter endpoint parsing', () => {
  it('keeps full slash tags, converts USD/token once, reads milliseconds and ignores status -2', () => {
    const d = parseOpenRouterEndpoints(endpointsBody)!;
    expect(d.providers.map((p) => p.id)).toEqual(['streamlake/fp8', 'baidu/fp8']);
    const [a, b] = d.providers as [typeof d.providers[number], typeof d.providers[number]];
    expect(a.prices.input).toBeCloseTo(0.6, 9);
    expect(a.prices.output).toBeCloseTo(2.2, 9);
    expect(a.prices.cacheRead).toBeCloseTo(0.1, 9);
    expect(a.ttftMs).toBe(840);
    expect(a.available).toBeNull();
    expect(a.uptimePct).toBeCloseTo(99.5, 5);
    expect(b.uptimePct).toBeCloseTo(0.98, 5);
    expect(b.prices.output).toBeNull();
    expect(providerWarnings(a, { maxTokens: null, effort: '' }).join(' ')).not.toMatch(/unavailable/i);
  });

  it('parses the shape of a real public response (percent uptime, null latency, single-part tags)', () => {
    const d = parseOpenRouterEndpoints({ data: { id: 'openai/gpt-4o-mini', endpoints: [
      { provider_name: 'Azure', tag: 'azure', pricing: { prompt: '0.00000015', completion: '0.0000006', discount: 0 }, status: 0, uptime_last_30m: 100, latency_last_30m: null, throughput_last_30m: null, quantization: null, context_length: 128000 },
      { provider_name: 'DeepInfra', tag: 'deepinfra/fp4', pricing: { prompt: '0.00000025', completion: '0.00000095', input_cache_read: '0.00000013' }, status: 0, uptime_last_30m: 93.26923076923077, latency_last_30m: null, quantization: 'fp4' },
    ] } })!;
    expect(d.providers.map((p) => p.id)).toEqual(['azure', 'deepinfra/fp4']);
    expect(d.providers[0]!.prices.input).toBeCloseTo(0.15, 9);
    expect(d.providers[0]!.uptimePct).toBe(100);
    expect(d.providers[0]!.ttftMs).toBeNull();
    expect(d.providers[1]!.uptimePct).toBeCloseTo(93.269, 2);
    expect(d.providers[1]!.prices.cacheRead).toBeCloseTo(0.13, 9);
  });

  it('rejects a body without endpoints', () => {
    expect(parseOpenRouterEndpoints({})).toBeNull();
    expect(parseOpenRouterEndpoints({ data: { endpoints: 'x' } })).toBeNull();
    expect(parseOpenRouterEndpoints(null)).toBeNull();
  });

  it('preserves selectable Flex tags, ignores batch routes and reads real p50 metrics', () => {
    const raw = { tag: 'deepinfra/fp8/flex', service_tier: 'flex', pricing: { prompt: '0.000000112', discount: 0.3 },
      latency_last_30m: { p50: 1130 }, throughput_last_30m: { p50: 135 }, uptime_last_30m: 100 };
    const rows = parseOpenRouterEndpoints({ data: { endpoints: [raw, { ...raw, tag: 'deepinfra/batch', service_tier: 'batch' }] } })!.providers;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: raw.tag, serviceTier: 'flex', prices: { input: 0.112, output: null }, discountPct: 30, ttftMs: 1130, tps: 135, uptimePct: 100 });
    const fixed = providerChoice(raw.tag, 'DeepInfra Flex', MODEL, OPENROUTER_BASE_URL, 'flex');
    expect(providerParameter(parseProviderChoice(fixed), MODEL, OPENROUTER_BASE_URL)).toEqual({
      ok: true, params: { service_tier: 'flex', provider: { only: [raw.tag], allow_fallbacks: false } },
    });
    expect(providerParameter(fixed, 'different/model', OPENROUTER_BASE_URL).ok).toBe(false);
  });

  it('attributes Venice measurements to the requested model only, never to invented providers', () => {
    const raw = { model: { id: 'm' }, generated_at: '2026-12-01T10:00:00Z', uptime: { last_24h_percent: 98.95 },
      performance: { windows: { '1h': { ttft_ms: { p50: 670 }, tokens_per_second: 68 } } } };
    expect(parseVeniceMetrics(raw, 'm')).toMatchObject({ providers: [], supportsProviderSelection: false, auto: { ttftMs: 670, tps: 68, uptimePct: 98.95 } });
    expect(parseVeniceMetrics(raw, 'other')).toBeNull();
  });
});

describe('OpenRouter discovery loader', () => {
  it('uses the regular telemetry key only on the canonical OpenRouter origin; public alternatives receive none', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = new URL(String(url));
      expect(new Headers(init?.headers).get('authorization')).toBe(u.origin === 'https://openrouter.ai' ? 'Bearer fixture-only' : null);
      expect(init?.redirect).toBe('manual');
      return Response.json(u.origin === 'https://api.nano-gpt.com' ? { providers: [] } : endpointsBody);
    });
    try {
      for (const [endpoint, origin] of [[OPENROUTER_BASE_URL, undefined], [NANOGPT_BASE_URL, undefined], [OPENROUTER_BASE_URL, 'https://fixture.invalid']] as const) {
        expect((await loadModelProviders(endpoint, MODEL, { openRouterApiKey: 'fixture-only', origin })).ok).toBe(true);
      }
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally { fetch.mockRestore(); }
  });
  it('requests the endpoints URL of the exact author/slug without credentials and without following redirects', async () => {
    const seen: { url?: string; auth?: string | string[] }[] = [];
    await withUpstream((req, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(endpointsBody));
    }, async (origin) => {
      const r = await loadModelProviders(OPENROUTER_BASE_URL, MODEL, { origin });
      expect(r.ok).toBe(true);
    });
    expect(seen).toEqual([{ url: '/api/v1/models/acme/some-model/endpoints', auth: undefined }]);
  });

  it('accepts a model variant such as :free, encoding the segment, and still rejects traversal or a bad suffix', async () => {
    const seen: string[] = [];
    await withUpstream((req, res) => { seen.push(req.url ?? ''); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(endpointsBody)); }, async (origin) => {
      expect((await loadModelProviders(OPENROUTER_BASE_URL, 'inclusionai/ling-3.2-flash:free', { origin })).ok).toBe(true);
      for (const bad of ['acme/m:', 'acme/m:a:b', 'acme/m:../x', 'acme/../m:free', 'acme/m:free/x']) {
        const r = await loadModelProviders(OPENROUTER_BASE_URL, bad, { origin });
        expect(r.ok === false && r.code).toBe('invalid_endpoint');
      }
    });
    expect(seen).toEqual(['/api/v1/models/inclusionai/ling-3.2-flash%3Afree/endpoints']);
  });

  it('fails closed for redirects, oversize, bad JSON, wrong shape, 404, 500 and non-provider connections', async () => {
    const run = async (handler: (req: IncomingMessage, res: ServerResponse) => void, opts: { maxBytes?: number } = {}) => {
      let out: Awaited<ReturnType<typeof loadModelProviders>> | undefined;
      await withUpstream(handler, async (origin) => { out = await loadModelProviders(OPENROUTER_BASE_URL, MODEL, { origin, ...opts }); });
      return out!;
    };
    const redirect = await run((_q, res) => { res.statusCode = 302; res.setHeader('location', 'http://127.0.0.1:1/x'); res.end(); });
    expect(redirect.ok === false && redirect.code).toBe('redirect_blocked');
    const big = await run((_q, res) => { res.end(JSON.stringify(endpointsBody)); }, { maxBytes: 50 });
    expect(big.ok === false && big.code).toBe('too_large');
    const bad = await run((_q, res) => { res.end('{nope'); });
    expect(bad.ok === false && bad.code).toBe('bad_upstream_response');
    const shape = await run((_q, res) => { res.end('{"data":{}}'); });
    expect(shape.ok === false && shape.code).toBe('bad_upstream_response');
    const nf = await run((_q, res) => { res.statusCode = 404; res.end('{}'); });
    expect(nf.ok === false && nf.code).toBe('not_found');
    const err = await run((_q, res) => { res.statusCode = 500; res.end('{}'); });
    expect(err.ok === false && err.code).toBe('upstream_error');
    const custom = await loadModelProviders('http://127.0.0.1:9/v1', MODEL);
    expect(custom.ok === false).toBe(true);
    const noAuthor = await loadModelProviders(OPENROUTER_BASE_URL, 'plain-model');
    expect(noAuthor.ok === false).toBe(true);
  });
});

describe('routing parameter', () => {
  it('sends only the exact advertised tag with fallbacks off, and no order', () => {
    const r = providerParameter(choice, MODEL, OPENROUTER_BASE_URL);
    expect(r).toEqual({ ok: true, params: { provider: ROUTING } });
    expect(r.ok && r.params.provider && typeof r.params.provider === 'object' && 'order' in r.params.provider).toBe(false);
    expect(providerParameter(undefined, MODEL, OPENROUTER_BASE_URL)).toEqual({ ok: true, params: {} });
  });

  it('refuses a choice bound to another model or connection and keeps Nano as a string', () => {
    expect(providerParameter(choice, 'acme/other', OPENROUTER_BASE_URL).ok).toBe(false);
    expect(providerParameter(choice, MODEL, NANOGPT_BASE_URL).ok).toBe(false);
    const nano = providerChoice('slow-quant', 'Slow', 'm', NANOGPT_BASE_URL);
    expect(providerParameter(nano, 'm', NANOGPT_BASE_URL)).toEqual({ ok: true, params: { provider: 'slow-quant' } });
    expect(providerSelectionApplies(OPENROUTER_BASE_URL)).toBe(true);
    expect(providerSelectionApplies('http://127.0.0.1:9/v1')).toBe(false);
  });
});

describe('requests by role', () => {
  it('narration inherits the default, explicit Auto overrides it, and a fixed story choice wins', () => {
    const s = createSampleStory();
    const withDefault = { ...settings, provider: choice };
    s.play!.provider = undefined;
    const inherited = buildRequest(s, withDefault, 'Act');
    expect(inherited.ok && inherited.body.provider).toEqual(ROUTING);
    s.play!.provider = null as never;
    const auto = buildRequest(s, withDefault, 'Act');
    expect(auto.ok && 'provider' in auto.body).toBe(false);
    s.play!.provider = choice;
    const fixed = buildRequest(s, settings, 'Act');
    expect(fixed.ok && fixed.body.provider).toEqual(ROUTING);
    expect(fixed.ok && 'tools' in fixed.body).toBe(false);
    expect(fixed.ok && 'functions' in fixed.body).toBe(false);
  });

  it('media request carries only its own route and never the narrator route', async () => {
    const s = createSampleStory();
    const mediaChoice = providerChoice('baidu/fp8', 'Baidu (baidu/fp8)', 'vis/model', OPENROUTER_BASE_URL);
    s.play!.provider = choice;
    s.play!.media = { ...s.play!.media!, enabled: true, model: 'vis/model', provider: mediaChoice };
    const sent: ChatBody[] = [];
    const r = await runTurn(s, settings, 'Act', async (b) => { sent.push(b); return reply('Narration.'); }, { baseUrl: OPENROUTER_BASE_URL });
    expect(r.ok).toBe(true);
    const narr = sent.filter((b) => b.model === MODEL);
    expect(narr.length).toBeGreaterThan(0);
    for (const b of narr) expect(b.provider).toEqual(ROUTING);
    for (const b of sent.filter((x) => x.model === 'vis/model')) {
      expect(b.provider).toEqual({ only: ['baidu/fp8'], allow_fallbacks: false });
      expect('tools' in b).toBe(false);
    }
  });

  it('an Auto media picker omits routing', async () => {
    const s = createSampleStory();
    s.play!.media = { ...s.play!.media!, enabled: true, model: 'vis/model', provider: undefined };
    const sent: ChatBody[] = [];
    await runTurn(s, settings, 'Act', async (b) => { sent.push(b); return reply('Narration.'); }, { baseUrl: OPENROUTER_BASE_URL });
    for (const b of sent.filter((x) => x.model === 'vis/model')) expect('provider' in b).toBe(false);
  });

  it('manual summary uses its own route and never inherits the narrator route', () => {
    const s = createSampleStory();
    s.play!.provider = choice;
    s.memory = { ...memoryOf(s), model: 'sum/model', provider: undefined };
    const none = buildChapterRequest(s, { from: 0, to: 1 }, '', OPENROUTER_BASE_URL, false);
    expect(none.ok && 'provider' in none.body).toBe(false);
    const sumChoice = providerChoice('baidu/fp8', 'Baidu (baidu/fp8)', 'sum/model', OPENROUTER_BASE_URL);
    s.memory = { ...memoryOf(s), model: 'sum/model', provider: sumChoice };
    const fixed = buildChapterRequest(s, { from: 0, to: 1 }, '', OPENROUTER_BASE_URL, false);
    expect(fixed.ok && fixed.body.provider).toEqual({ only: ['baidu/fp8'], allow_fallbacks: false });
    expect(fixed.ok && 'tools' in fixed.body).toBe(false);
    s.memory = { ...memoryOf(s), model: 'other/model', provider: sumChoice };
    expect(buildChapterRequest(s, { from: 0, to: 1 }, '', OPENROUTER_BASE_URL, false).ok).toBe(false);
  });
});

describe('persistence', () => {
  it('round-trips slash tags and legacy Nano ids, and drops malformed choices', () => {
    expect(parseProviderChoice(JSON.parse(JSON.stringify(choice)))).toEqual(choice);
    const nano = providerChoice('slow-quant', 'Slow', 'm', NANOGPT_BASE_URL);
    expect(parseProviderChoice(JSON.parse(JSON.stringify(nano)))).toEqual(nano);
    expect(parseProviderChoice({ ...choice, id: 'a b' })).toBeUndefined();
    expect(parseProviderChoice({ ...choice, id: 'a/b/c/d' })).toBeUndefined();
    expect(parseProviderChoice({ id: 'x' })).toBeUndefined();
    expect(parseProviderChoice({ ...nano, id: 'a/b' })).toBeUndefined();
  });

  it('saves and reopens the three roles, keeping inherit versus Auto', () => {
    const s = createSampleStory();
    s.play!.provider = choice;
    s.play!.media = { ...s.play!.media!, provider: choice };
    s.memory = { ...memoryOf(s), provider: choice };
    const back = parseStory(JSON.parse(JSON.stringify(s)))!;
    expect(back.play!.provider).toEqual(choice);
    expect(back.play!.media!.provider).toEqual(choice);
    expect(memoryOf(back).provider).toEqual(choice);
    expect(parseMemory({ ...memoryOf(s), provider: { id: 'bad id' } }).provider).toBeUndefined();
  });
});

describe('server body validation', () => {
  const post = async (provider: unknown, baseUrl: string) => {
    const server = createApp({ distDir: 'dist', upstreamTimeoutMs: 2000 });
    const base = await start(server);
    try {
      const res = await fetch(base + '/api/generate', {
        method: 'POST', headers: { origin: base, 'content-type': 'application/json' },
        body: JSON.stringify({ baseUrl, apiKey: 'k', body: { model: MODEL, messages: [{ role: 'user', content: 'hi' }], provider } }),
      });
      return res.status;
    } finally { await stop(server); }
  };

  it('rejects malformed or extra routing fields before anything is sent', async () => {
    for (const bad of [
      { only: ['a b'], allow_fallbacks: false },
      { only: ['a/b'], allow_fallbacks: true },
      { only: ['a/b'], allow_fallbacks: false, order: ['a/b'] },
      { only: ['a/b', 'c/d'], allow_fallbacks: false },
      { only: ['a/b'] },
      'a/b',
    ]) expect(await post(bad, OPENROUTER_BASE_URL)).toBe(400);
  });
});
