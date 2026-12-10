import { describe, it, expect } from 'vitest';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { createApp } from '../server/app.ts';
import { loadModelProviders } from '../server/providers.ts';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { NANOGPT_BASE_URL } from '../src/core/endpoint.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { buildMediaRequest } from '../src/core/mediaPicker.ts';
import { runTurn, runLoop } from '../src/core/runTurn.ts';
import { retryLast, continueLast } from '../src/core/actions.ts';
import { parseStory } from '../src/core/storage.ts';
import {
  parseProviderDiscovery, providerChoice, providerErrorMessage, providerParameter, providerSelectionApplies, sortProviders, upstreamErrorCode,
} from '../src/core/providers.ts';
import type { ChatBody, GenerateOk } from '../src/core/types.ts';

const MODEL = 'test-model';
const settings = { ...DEFAULT_SETTINGS, model: MODEL, baseUrl: NANOGPT_BASE_URL, provider: undefined, reasoning: undefined };
const choice = providerChoice('slow-quant', 'Slow quant', MODEL, NANOGPT_BASE_URL);

const reply = (content: string): GenerateOk => ({
  ok: true, content, reasoning: null, usage: null, providerExtras: {},
  model: MODEL, requestId: null, finishReason: 'stop', request: { url: 'https://mock.invalid', body: '' },
});

const upstreamBody = {
  supportsProviderSelection: true,
  defaultPrice: { inputPer1kTokens: 0.0005, outputPer1kTokens: 0.002 },
  autoTps: 120.5,
  providers: [
    { provider: 'slow-quant', displayName: 'Slow\u0007 quant', available: true, quantization: 'NVFP4', tps: 45.7, region: { code: 'US' },
      pricing: { inputPer1kTokens: 0.0003, outputPer1kTokens: 0.0012, cacheReadInputPer1kTokens: 0.00003 }, privacy: { classification: 'zdr', retainsPrompts: false } },
    { provider: 'fast-eu', tps: 289.1, pricing: { outputPer1kTokens: 0.003 } },
    { provider: 'bad id with spaces' },
    { provider: 'fast-eu' },
    'garbage',
  ],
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

describe('provider binding', () => {
  it('accepts only the same model on the same NanoGPT connection', () => {
    expect(providerParameter(undefined, MODEL, NANOGPT_BASE_URL)).toEqual({ ok: true, params: {} });
    expect(providerParameter(choice, MODEL, NANOGPT_BASE_URL)).toEqual({ ok: true, params: { provider: 'slow-quant' } });
    expect(providerParameter(choice, 'other-model', NANOGPT_BASE_URL).ok).toBe(false);
    expect(providerParameter(choice, MODEL, 'https://other.invalid/v1').ok).toBe(false);
    const local = providerChoice('x', 'X', MODEL, 'http://127.0.0.1:9/v1');
    expect(providerParameter(local, MODEL, 'http://127.0.0.1:9/v1').ok).toBe(false);
    expect(providerSelectionApplies('http://127.0.0.1:9/v1')).toBe(false);
    expect(providerSelectionApplies(NANOGPT_BASE_URL)).toBe(true);
  });
});

describe('requests', () => {
  it('narration carries the provider only when fixed, and a stale choice fails before sending', async () => {
    const s = createSampleStory();
    const auto = buildRequest(s, settings, 'Act');
    expect(auto.ok && 'provider' in auto.body).toBe(false);
    s.play!.provider = choice;
    const fixed = buildRequest(s, settings, 'Act');
    expect(fixed.ok && fixed.body.provider).toBe('slow-quant');
    const sent: ChatBody[] = [];
    const stale = await runTurn(s, { ...settings, model: 'other-model' }, 'Act', async (b) => { sent.push(b); return reply('x'); });
    expect(stale.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('retry and continue keep the fixed provider', async () => {
    let s = createSampleStory();
    s.play!.provider = choice;
    const bodies: ChatBody[] = [];
    const transport = async (b: ChatBody) => { bodies.push(b); return reply('Narration.'); };
    const first = await runTurn(s, settings, 'Act', transport);
    if (!first.ok) throw new Error('setup');
    s = first.story;
    const retried = await retryLast(s, settings, transport);
    if (!retried.ok) throw new Error('retry');
    const continued = await continueLast(retried.story, settings, transport);
    expect(continued.ok).toBe(true);
    expect(bodies.length).toBeGreaterThanOrEqual(3);
    for (const b of bodies.filter((x) => x.model === MODEL)) expect(b.provider).toBe('slow-quant');
  });

  it('media request carries its own provider and nothing else changes', () => {
    const s = createSampleStory();
    const plain = buildMediaRequest(s, 'Narration.', MODEL, false);
    const fixed = buildMediaRequest(s, 'Narration.', MODEL, false, 'slow-quant');
    if (plain && fixed) {
      expect('provider' in plain).toBe(false);
      expect(fixed.provider).toBe('slow-quant');
      expect({ ...fixed, provider: undefined }).toEqual({ ...plain, provider: undefined });
    }
  });

  it('a stale media binding keeps visuals and sends no media request', async () => {
    const s = createSampleStory();
    s.play!.media = { ...s.play!.media!, enabled: true, model: 'visual-model', provider: providerChoice('p', 'P', 'another-model', NANOGPT_BASE_URL) };
    const sent: ChatBody[] = [];
    const r = await runTurn(s, settings, 'Act', async (b) => { sent.push(b); return reply('Narration.'); }, { baseUrl: settings.baseUrl });
    expect(sent.every((b) => b.model === MODEL)).toBe(true);
    expect(r.ok).toBe(true);
  });

  it('a stored media choice without a baseUrl fails closed instead of going out on Auto', async () => {
    const s = createSampleStory();
    s.play!.media = { ...s.play!.media!, enabled: true, model: 'visual-model', provider: providerChoice('p', 'P', 'visual-model', NANOGPT_BASE_URL) };
    const sent: ChatBody[] = [];
    const first = buildRequest(s, settings, 'Act');
    if (!first.ok) throw new Error('build failed');
    const r = await runLoop(s, first.body, async (b) => { sent.push(b); return reply('Narration.'); });
    expect(r.ok).toBe(true);
    expect(sent.map((b) => b.model)).toEqual([MODEL]);
    if (r.ok) expect(JSON.stringify(r.media)).toContain('belongs to another model or connection');
  });
});

describe('storage', () => {
  it('round-trips valid choices and drops invalid ones', () => {
    const s = createSampleStory();
    s.play!.provider = choice;
    s.play!.media = { ...s.play!.media!, provider: choice };
    const back = parseStory(JSON.parse(JSON.stringify(s)))!;
    expect(back.play!.provider).toEqual(choice);
    expect(back.play!.media!.provider).toEqual(choice);
    const bad = JSON.parse(JSON.stringify(s));
    bad.play.provider = { id: 'has space', name: 'x', model: MODEL, endpoint: NANOGPT_BASE_URL };
    bad.play.media.provider = 'slow-quant';
    const parsed = parseStory(bad)!;
    expect(parsed.play!.provider).toBeUndefined();
    expect(parsed.play!.media!.provider).toBeUndefined();
  });
  it('keeps a model-level Flex preference through storage without pinning a fictitious provider', async () => {
    const s = createSampleStory();
    s.play!.provider = providerChoice(null, 'Auto', MODEL, NANOGPT_BASE_URL, 'flex');
    s.play!.media = { ...s.play!.media, enabled: true, model: 'visual', provider: providerChoice('deepinfra-flex', 'DeepInfra Flex', 'visual', NANOGPT_BASE_URL) };
    const back = parseStory(JSON.parse(JSON.stringify(s)))!;
    const bodies: ChatBody[] = [];
    await runTurn(back, settings, 'Act', async b => { bodies.push(b); return reply(b.model === 'visual' ? '{"foreground":"none","background":"simple:hall"}' : 'Narration.'); }, { baseUrl: NANOGPT_BASE_URL });
    expect(bodies[0]?.service_tier).toBe('flex');
    expect(bodies[0]).not.toHaveProperty('provider');
    expect(bodies.at(-1)).toMatchObject({ model: 'visual', provider: 'deepinfra-flex' });
    expect(bodies.at(-1)).not.toHaveProperty('service_tier');
  });
});

describe('discovery parsing', () => {
  it('sanitizes, converts per-1k to per-million, keeps unknowns null and sorts', () => {
    const d = parseProviderDiscovery(upstreamBody)!;
    expect(d.supportsProviderSelection).toBe(true);
    expect(d.providers.map((p) => p.id)).toEqual(['slow-quant', 'fast-eu']);
    const slow = d.providers[0]!;
    expect(slow.name).not.toMatch(/[\u0000-\u001f]/);
    expect(slow.name.replace(/\s+/g, ' ')).toBe('Slow quant');
    expect(slow.prices).toEqual({ input: 0.3, output: 1.2, cacheRead: 0.03 });
    expect(slow.tps).toBe(45.7);
    expect(d.providers[1]!.prices.input).toBeNull();
    expect(d.providers[1]!.ttftMs).toBeNull();
    expect(d.auto.prices.output).toBe(2);
    expect(sortProviders(d.providers, 'speed')[0]!.id).toBe('fast-eu');
    expect(sortProviders(d.providers, 'price')[0]!.id).toBe('slow-quant');
    expect(parseProviderDiscovery({ nope: 1 })).toBeNull();
  });
  it('accepts NanoGPT auto-only responses without a providers array (with or without providerDetails)', () => {
    const autoOnly = parseProviderDiscovery({
      canonicalId: 'z-ai/glm-5.3-abliterated',
      supportsProviderSelection: false,
      message: 'This model does not support provider selection',
      defaultPrice: { inputPer1kTokens: 0.0005, outputPer1kTokens: 0.002 },
      defaultEffectivePricing: {
        currency: 'USD',
        unit: 'per_1k_tokens',
        effective_price: { inputPer1kTokens: 0.000429, outputPer1kTokens: 0.001452, cacheReadInputPer1kTokens: 0.000165 },
      },
      autoTps: 149.8,
      autoTtftMs: 8487,
      autoCacheReadRate: 0.8941,
      providerDetails: [],
    })!;
    expect(autoOnly).not.toBeNull();
    expect(autoOnly.supportsProviderSelection).toBe(false);
    expect(autoOnly.providers).toEqual([]);
    expect(autoOnly.auto.prices).toEqual({ input: 0.429, output: 1.452, cacheRead: 0.165 });
    expect(autoOnly.auto.tps).toBe(149.8);
    expect(autoOnly.auto.ttftMs).toBe(8487);
    expect(autoOnly.auto.cacheReadRate).toBe(0.8941);

    const withDetails = parseProviderDiscovery({
      canonicalId: 'meta/muse-wonder',
      supportsProviderSelection: false,
      providerDetails: [
        { provider: 'meta', available: true, pricing: { inputPer1kTokens: 0.004, outputPer1kTokens: 0.02, cacheReadInputPer1kTokens: 0.0002 }, maxInputTokens: 1048576, privacy: { classification: 'no_training', retainsPrompts: true, training: false }, region: { code: 'US', label: 'United States' } },
      ],
      defaultPrice: { inputPer1kTokens: 0.004, outputPer1kTokens: 0.02 },
      autoTps: 326.7,
    })!;
    expect(withDetails.supportsProviderSelection).toBe(false);
    expect(withDetails.providers).toHaveLength(1);
    expect(withDetails.providers[0]).toMatchObject({ id: 'meta', name: 'meta', prices: { input: 4, output: 20, cacheRead: 0.2 }, maxInputTokens: 1048576 });

    const minimal = parseProviderDiscovery({ canonicalId: 'x/y', supportsProviderSelection: false, message: 'This model does not support provider selection' })!;
    expect(minimal).not.toBeNull();
    expect(minimal.supportsProviderSelection).toBe(false);
    expect(minimal.providers).toEqual([]);
  });
  it('maps provider error codes', () => {
    expect(upstreamErrorCode(JSON.stringify({ error: { code: 'provider_selected' } }))).toBe('provider_selected');
    expect(upstreamErrorCode('not json')).toBeNull();
    expect(providerErrorMessage('provider_unknown_provider')).toMatch(/does not know/);
    expect(providerErrorMessage('whatever')).toBeNull();
  });
});

describe('proxy', () => {
  it('forwards a valid provider to NanoGPT-style hosts and rejects bad values', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const provider = createServer((req, res) => {
      let t = '';
      req.on('data', (c) => { t += c; });
      req.on('end', () => {
        seen.push(JSON.parse(t) as Record<string, unknown>);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], model: MODEL }));
      });
    });
    const upstream = await start(provider);
    const app = createApp({ passphrase: 'synthetic-sn010-passphrase', serverKeyHosts: ['127.0.0.1'] });
    const base = await start(app);
    try {
      const login = await fetch(base + '/api/login', { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: 'synthetic-sn010-passphrase' }) });
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const gen = (extra: Record<string, unknown>) => fetch(base + '/api/generate', {
        method: 'POST', headers: { origin: base, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ baseUrl: `${upstream}/v1`, apiKey: 'synthetic-key', body: { model: MODEL, messages: [{ role: 'user', content: 'hi' }], ...extra } }),
      });
      const good = await gen({ provider: 'slow-quant' });
      expect(good.status).toBe(200);
      expect(seen[0]!.provider).toBe('slow-quant');
      for (const bad of ['has space', '', 7, 'x'.repeat(65), { id: 'x' }]) {
        const r = await gen({ provider: bad });
        expect(r.status).toBe(400);
      }
      expect(seen).toHaveLength(1);
      const none = await gen({});
      expect(none.status).toBe(200);
      expect('provider' in seen[1]!).toBe(false);
    } finally { await stop(app); await stop(provider); }
  });

  it('rejects provider on a non-NanoGPT connection', async () => {
    let hits = 0;
    const provider = createServer((_req, res) => { hits++; res.end('{}'); });
    const upstream = await start(provider);
    const app = createApp({ passphrase: 'synthetic-sn010-passphrase' });
    const base = await start(app);
    try {
      const login = await fetch(base + '/api/login', { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: 'synthetic-sn010-passphrase' }) });
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const r = await fetch(base + '/api/generate', {
        method: 'POST', headers: { origin: base, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ baseUrl: `${upstream}/v1`, apiKey: 'k', body: { model: MODEL, messages: [{ role: 'user', content: 'hi' }], provider: 'slow-quant' } }),
      });
      expect(r.status).toBe(400);
      expect(hits).toBe(0);
    } finally { await stop(app); await stop(provider); }
  });
});

describe('discovery route', () => {
  it('loads, sanitizes and sends no credentials, with the model encoded in the path', async () => {
    const seen: Array<{ url: string; auth: string | undefined; cookie: string | undefined }> = [];
    const provider = createServer((req, res) => {
      seen.push({ url: req.url ?? '', auth: req.headers.authorization, cookie: req.headers.cookie });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(upstreamBody));
    });
    const upstream = await start(provider);
    const app = createApp({ passphrase: 'synthetic-sn010-passphrase', serverKeyHosts: ['127.0.0.1'], providersOrigin: upstream });
    const base = await start(app);
    try {
      const post = (value: unknown, cookie = '') => fetch(base + '/api/model-providers', { method: 'POST', headers: { origin: base, cookie, 'content-type': 'application/json' }, body: JSON.stringify(value) });
      expect((await post({ baseUrl: `${upstream}/v1`, model: 'org/model' })).status).toBe(401);
      const login = await fetch(base + '/api/login', { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: 'synthetic-sn010-passphrase' }) });
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const r = await post({ baseUrl: `${upstream}/v1`, model: 'org/model', apiKey: 'synthetic-leak' }, cookie);
      expect(r.status).toBe(200);
      const text = await r.text();
      expect(text).not.toContain('synthetic-leak');
      expect(JSON.parse(text).discovery.providers).toHaveLength(2);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.url).toBe('/api/models/org%2Fmodel/providers');
      expect(seen[0]!.auth).toBeUndefined();
      expect(seen[0]!.cookie).toBeUndefined();
      const refused = await post({ baseUrl: 'https://example.invalid/v1', model: 'm' }, cookie);
      expect(refused.status).toBe(400);
      expect(seen).toHaveLength(1);
    } finally { await stop(app); await stop(provider); }
  });

  it('refuses non-NanoGPT, redirects, oversize and slow upstreams', async () => {
    const mode = { current: 'redirect' };
    const provider = createServer((_req, res) => {
      if (mode.current === 'redirect') { res.statusCode = 302; res.setHeader('location', 'http://127.0.0.1:1/x'); res.end(); }
      else if (mode.current === 'big') { res.setHeader('content-type', 'application/json'); res.end('{"providers":[],"pad":"' + 'x'.repeat(5000) + '"}'); }
      else if (mode.current === 'slow') { /* never answer */ }
      else if (mode.current === '404') { res.statusCode = 404; res.end('{}'); }
    });
    const upstream = await start(provider);
    const opts = { origin: upstream, serverKeyHosts: ['127.0.0.1'] };
    const url = `${upstream}/v1`;
    try {
      expect(await loadModelProviders(url, 'm')).toMatchObject({ ok: false, code: 'not_nanogpt' });
      expect(await loadModelProviders('not a url', 'm', opts)).toMatchObject({ ok: false, code: 'invalid_endpoint' });
      expect(await loadModelProviders(url, 'm', opts)).toMatchObject({ ok: false, code: 'redirect_blocked' });
      mode.current = 'big';
      expect(await loadModelProviders(url, 'm', { ...opts, maxBytes: 1000 })).toMatchObject({ ok: false, code: 'too_large' });
      mode.current = 'slow';
      expect(await loadModelProviders(url, 'm', { ...opts, timeoutMs: 100 })).toMatchObject({ ok: false, code: 'timeout' });
      mode.current = '404';
      expect(await loadModelProviders(url, 'm', opts)).toMatchObject({ ok: false, code: 'not_found' });
    } finally { await stop(provider); }
  });
});
