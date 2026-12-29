import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { contextWarning, filterModels, formatPerM, formatTokens, parseModel, parseModelList, sortModels } from '../src/core/models.ts';
import { loadModelCatalog } from '../server/models.ts';

const DETAILED = {
  object: 'list',
  data: [
    {
      id: 'a/cheap', name: 'Cheap', owned_by: 'a', context_length: 32000, max_output_tokens: 4000,
      capabilities: { vision: false, tool_calling: true, reasoning: false },
      pricing: { prompt: 0.22, completion: 0.9, cacheReadInputPer1kTokens: 0.000011, currency: 'USD', unit: 'per_million_tokens' },
      subscription: { included: true },
    },
    {
      id: 'b/big', name: 'Big', context_length: 1_000_000,
      capabilities: { vision: true, tool_calling: true, reasoning: true },
      pricing: { prompt: 2, completion: 10, highContextThresholdTokens: 200000, currency: 'USD', unit: 'per_million_tokens' },
    },
    { id: 'c/free', name: 'Free', pricing: { prompt: 0, completion: 0, currency: 'USD', unit: 'per_million_tokens' }, capabilities: { tool_calling: false } },
    { id: 'd/unknown', name: 'Unknown' },
    { id: 'e/other-unit', pricing: { prompt: 5, completion: 5, unit: 'per_1k_tokens' } },
    { id: 'a/cheap', name: 'Dup' },
    { nope: true },
    'junk',
  ],
};

describe('parser', () => {
  const cat = parseModelList(DETAILED, 'x', '2026-01-01T00:00:00Z')!;
  const by = (id: string) => cat.models.find((m) => m.id === id)!;

  it('parses NanoGPT detailed fields with exact units', () => {
    expect(cat.models.map((m) => m.id)).toEqual(    ['a/cheap', 'b/big', 'c/free', 'd/unknown', 'e/other-unit']);
    const a = by('a/cheap');
    expect(a.inputPerM).toBe(0.22);
    expect(a.outputPerM).toBe(0.9);
    expect(a.cacheReadPerM).toBeCloseTo(0.011, 9); // 0.000011 USD per 1k tokens = 0.011 USD per 1M
    expect(a.capabilities.toolCalling).toBe(true);
    expect(a.capabilities.vision).toBe(false);
    expect(a.subscriptionIncluded).toBe(true);
    expect(by('b/big').tieredPricing).toBe(true);
  });

  it('keeps unknown as null, free as 0, and drops prices in other units', () => {
    const u = by('d/unknown');
    expect(u.inputPerM).toBeNull();
    expect(u.contextLength).toBeNull();
    expect(u.capabilities.reasoning).toBeNull();
    expect(by('c/free').inputPerM).toBe(0);
    expect(by('e/other-unit').inputPerM).toBeNull();
  });

  it('never interprets prices without an explicit USD per-million unit', () => {
    const p = (pricing: unknown) => parseModel({ id: 'x', pricing })!;
    const custom = p({ prompt: '0.000001', completion: '0.000002' });
    expect([custom.inputPerM, custom.outputPerM]).toEqual([null, null]);
    const numeric = p({ prompt: 0.000001, completion: 0.000002 });
    expect([numeric.inputPerM, numeric.outputPerM]).toEqual([null, null]);
    expect(p({ prompt: 1, completion: 2, unit: 'per_million_tokens' }).inputPerM).toBeNull(); // no currency
    expect(p({ prompt: 1, completion: 2, currency: 'EUR', unit: 'per_million_tokens' }).inputPerM).toBeNull();
    expect(p({ prompt: 1, completion: 2, currency: 'USD', unit: 'per_million_tokens' }).outputPerM).toBe(2);
    expect(p({ cacheReadInputPer1kTokens: 0.1, currency: 'EUR', unit: 'per_million_tokens' }).cacheReadPerM).toBeNull();
  });

  it('rejects wrong shapes and flags bare ID lists', () => {
    expect(parseModelList({ models: [] }, 's', 't')).toBeNull();
    expect(parseModel({ id: '' })).toBeNull();
    const basic = parseModelList({ data: [{ id: 'x' }, { id: 'y' }] }, 's', 't')!;
    expect(basic.basic).toBe(true);
    expect(cat.basic).toBe(false);
  });

  it('omits dedicated non-chat variants without hiding chat models with optional vision, batch or unknown metadata', () => {
    const c = parseModelList({ data: [
      { id: 'm/chat', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
        capabilities: { vision: true, batch_api: true }, supported_service_tiers: ['default', 'flex'] },
      { id: 'm/chat-vision-exp' }, { id: 'm/vl-27b' }, { id: 'm/chat:batch' }, { id: 'm/chat-only-offline', available: false },
      { id: 'writer', supported_service_tiers: ['batch'] }, { id: 'vector', architecture: { output_modalities: ['embedding'] } },
      { id: 'm/visionary-writer' }, { id: 'custom-bare' },
    ] }, 'local', '')!;
    expect(c.models.map(m => m.id)).toEqual(['m/chat', 'm/visionary-writer', 'custom-bare']);
    expect(c.models[0]?.serviceTiers).toEqual(['flex']);
    expect(c.excluded).toBe(6);
  });

  it('reads Venice model-spec USD rates, distinguishing missing data from a free price', () => {
    const c = parseModelList({ data: [{ id: 'glm', type: 'text', owned_by: 'venice.ai', model_spec: {
      name: 'GLM', availableContextTokens: 128000, pricing: { input: { usd: 0.165 }, cache_input: { usd: 0 } },
      capabilities: { supportsVision: true, quantization: 'fp8' }, privacy: 'private',
    } }] }, 'venice', '', 'venice')!;
    expect(c.models[0]).toMatchObject({ inputPerM: 0.165, outputPerM: null, cacheReadPerM: 0, contextLength: 128000, quantization: 'fp8', privacy: 'private' });
  });
});

describe('filter and sort', () => {
  const ms = parseModelList(DETAILED, 's', 't')!.models;
  it('searches all words across fields', () => {
    expect(filterModels(ms, { query: 'cheap a' }).map((m) => m.id)).toEqual(['a/cheap']);
    expect(filterModels(ms, { query: 'zzz' })).toEqual([]);
  });
  it('capability filter needs an explicit true; unknown never matches', () => {
    expect(filterModels(ms, { require: ['toolCalling'] }).map((m) => m.id)).toEqual(['a/cheap', 'b/big']);
    expect(filterModels(ms, { require: ['toolCalling', 'vision'] }).map((m) => m.id)).toEqual(['b/big']);
    expect(filterModels(ms, { subscriptionOnly: true }).map((m) => m.id)).toEqual(['a/cheap']);
  });
  it('sorts numerically with unknown last in both directions', () => {
    expect(sortModels(ms, 'inputPrice', 'asc').map((m) => m.id)).toEqual(['c/free', 'a/cheap', 'b/big', 'e/other-unit', 'd/unknown']);
    expect(sortModels(ms, 'inputPrice', 'desc').map((m) => m.id)).toEqual(['b/big', 'a/cheap', 'c/free', 'e/other-unit', 'd/unknown']);
    expect(sortModels(ms, 'context', 'desc').map((m) => m.id).slice(0, 2)).toEqual(['b/big', 'a/cheap']);
    expect(sortModels(ms, 'context', 'asc').map((m) => m.id).slice(0, 2)).toEqual(['a/cheap', 'b/big']);
    expect(sortModels(ms, 'outputPrice', 'asc')[0]!.id).toBe('c/free');
  });
  it('formats without inventing values', () => {
    expect(formatPerM(null)).toBe('unknown');
    expect(formatPerM(0)).toBe('$0.00/M (free)');
    expect(formatPerM(10)).toBe('$10.00/M');
    expect(formatPerM(0.22)).toBe('$0.22/M');
    expect(formatPerM(0.00825)).toBe('$0.00825/M');
    expect(formatTokens(null)).toBe('unknown');
    expect(formatTokens(1_050_000)).toBe('1.05M');
    expect(formatTokens(32000)).toBe('32k');
  });
  it('warns before a request no longer fits the model, and only when the model says how much it takes', () => {
    expect(contextWarning(60_000, 0, 100_000)).toBeNull();
    expect(contextWarning(90_000, 0, null)).toBeNull();
    expect(contextWarning(90_000, 0, 100_000)).toBe('This model takes 100,000 tokens at a time, and the next request almost fills that. The provider refuses a longer one.');
    expect(contextWarning(60_000, 32_000, 100_000)).toContain('Output token limit counts too');
  });
});

describe('loadModelCatalog transport', () => {
  interface Seen { url?: string; auth?: string; method?: string; hits: number }
  async function withServer(handler: (req: IncomingMessage, res: ServerResponse, seen: Seen) => void, fn: (base: string, seen: Seen, s: Server) => Promise<void>) {
    const seen: Seen = { hits: 0 };
    const s = createServer((req, res) => {
      seen.hits++;
      seen.url = req.url;
      seen.auth = req.headers.authorization;
      seen.method = req.method;
      handler(req, res, seen);
    });
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    try {
      await fn(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/v1`, seen, s);
    } finally {
      s.closeAllConnections();
      s.close();
    }
  }
  const json = (res: ServerResponse, body: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const LOCAL = ['127.0.0.1'];

  it('sends one exact GET with the typed key and parses the result', async () => {
    await withServer((_q, res) => json(res, DETAILED), async (base, seen) => {
      const r = await loadModelCatalog(base, 'sk-typed', { serverApiKey: 'sk-server', serverKeyHosts: LOCAL });
      expect(r.ok).toBe(true);
      expect(seen.method).toBe('GET');
      expect(seen.url).toBe('/api/v1/models?detailed=true');
      expect(seen.auth).toBe('Bearer sk-typed');
      if (r.ok) expect(r.catalog.models).toHaveLength(5);
    });
  });

  it('uses the stored key only when allowed for the host', async () => {
    await withServer((_q, res) => json(res, DETAILED), async (base, seen) => {
      await loadModelCatalog(base, '', { serverApiKey: 'sk-server', serverKeyHosts: LOCAL });
      expect(seen.auth).toBe('Bearer sk-server');
      await loadModelCatalog(base, '', { serverApiKey: 'sk-server', serverKeyHosts: ['api.nano-gpt.com'] });
      expect(seen.auth).toBeUndefined();
      // default hosts require https NanoGPT: a loopback http endpoint never gets the stored key
      await loadModelCatalog(base, '', { serverApiKey: 'sk-server' });
      expect(seen.auth).toBeUndefined();
    });
  });

  it('refuses redirects without following them', async () => {
    let followed = 0;
    await withServer((_q, res) => { followed++; json(res, DETAILED); }, async (target, _s, _srv) => {
      await withServer((_q, res) => { res.writeHead(302, { location: `${target}/models` }); res.end(); }, async (base) => {
        followed = 0;
        const r = await loadModelCatalog(base, 'sk-typed', {});
        expect(r).toMatchObject({ ok: false, code: 'redirect_blocked' });
        expect(followed).toBe(0);
      });
    });
  });

  it('maps errors to safe messages without leaking the key', async () => {
    const key = 'sk-secret-123';
    await withServer((_q, res, seen) => {
      if (seen.hits === 1) return json(res, { error: key }, 401);
      if (seen.hits === 2) return json(res, { error: key }, 500);
      if (seen.hits === 3) { res.writeHead(200); return void res.end(`not json ${key}`); }
      return json(res, { models: [] });
    }, async (base) => {
      const out = [];
      for (let i = 0; i < 4; i++) out.push(await loadModelCatalog(base, key, {}));
      expect(out.map((r) => (r.ok ? 'ok' : r.code))).toEqual(['unauthorized', 'upstream_error', 'bad_upstream_response', 'bad_upstream_response']);
      expect(JSON.stringify(out)).not.toContain(key);
    });
  });

  it('caps oversize responses', async () => {
    await withServer((_q, res) => json(res, { data: [{ id: 'x'.repeat(100) }] }), async (base) => {
      expect(await loadModelCatalog(base, '', { maxBytes: 50 })).toMatchObject({ ok: false, code: 'too_large' });
    });
  });

  it('times out, honours abort, and reports unreachable', async () => {
    await withServer(() => { /* never answer */ }, async (base) => {
      expect(await loadModelCatalog(base, '', { timeoutMs: 80 })).toMatchObject({ ok: false, code: 'timeout' });
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 50);
      expect(await loadModelCatalog(base, '', { timeoutMs: 5000 }, ac.signal)).toMatchObject({ ok: false, code: 'aborted' });
    });
    expect(await loadModelCatalog('http://127.0.0.1:1/api/v1', '', { timeoutMs: 2000 })).toMatchObject({ ok: false, code: 'unreachable' });
  });

  it('validates the endpoint and key shape before any request', async () => {
    expect(await loadModelCatalog('http://example.com/v1', '', {})).toMatchObject({ ok: false, code: 'invalid_endpoint' });
    expect(await loadModelCatalog('https://api.nano-gpt.com/api/v1', 'bad key\n', {})).toMatchObject({ ok: false, code: 'invalid_endpoint' });
  });
});
