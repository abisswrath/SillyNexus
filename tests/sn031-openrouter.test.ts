import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';
import { OPENROUTER_BASE_URL, isOpenRouter } from '../src/core/endpoint.ts';
import { parseModelList, parseOpenRouterModel } from '../src/core/models.ts';
import { reasoningParameters } from '../src/core/reasoning.ts';
import { pricingOf, usdFromRaw } from '../src/core/spend.ts';
import { normalizeUsage } from '../src/core/usage.ts';
import { SETTINGS_KEY, loadSettings } from '../src/core/storage.ts';
import type { ReasoningPreference } from '../src/core/types.ts';

const OR_KEY = 'sk-or-v1-synthetic-openrouter-key';
const NANO_KEY = 'sk-nano-synthetic-server-key';
const MARKER = { currency: 'USD', costSource: 'usage.cost' };

const OR_CATALOG = {
  data: [
    {
      id: 'anthropic/claude-sonnet-x',
      name: 'Anthropic: Claude Sonnet X',
      description: 'Synthetic fixture.',
      context_length: 200000,
      architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] },
      pricing: { prompt: '0.000003', completion: '0.000015', input_cache_read: '0.0000003', input_cache_write: '0.00000375' },
      top_provider: { context_length: 200000, max_completion_tokens: 64000 },
      supported_parameters: ['max_tokens', 'temperature', 'tools', 'reasoning', 'response_format'],
      reasoning: { supported_efforts: ['low', 'medium', 'high'], mandatory: false },
    },
    {
      id: 'openrouter/auto',
      name: 'Auto Router',
      context_length: 2000000,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      pricing: { prompt: '-1', completion: '-1' },
      supported_parameters: ['max_tokens'],
    },
    {
      id: 'deepseek/r-mandatory',
      context_length: 64000,
      pricing: { prompt: '0', completion: '0' },
      supported_parameters: ['reasoning'],
      reasoning: { supported_efforts: null, mandatory: true },
    },
    {
      id: 'vendor/toggle-only',
      supported_parameters: ['reasoning'],
      reasoning: { mandatory: false },
    },
  ],
};

async function listen(s: Server): Promise<string> {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
function stop(s: Server) {
  s.closeAllConnections();
  s.close();
}

interface Seen { method: string; url: string; headers: IncomingHttpHeaders; body: string }

/** Mock OpenAI-compatible upstream: /models returns the OpenRouter fixture, /chat/completions a priced completion. */
async function withUpstream(fn: (origin: string, seen: Seen[]) => Promise<void>) {
  const seen: Seen[] = [];
  const up = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      res.setHeader('content-type', 'application/json');
      if ((req.url ?? '').startsWith('/v1/models')) return void res.end(JSON.stringify(OR_CATALOG));
      res.end(JSON.stringify({
        model: 'anthropic/claude-sonnet-x',
        choices: [{ message: { content: 'The door creaks open.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280, cost: 0.0048, prompt_tokens_details: { cached_tokens: 1000 } },
      }));
    });
  });
  const origin = await listen(up);
  try { await fn(origin, seen); } finally { stop(up); }
}

async function withApp(opts: AppOptions, fn: (base: string) => Promise<void>) {
  const app = createApp(Object.assign(opts, { distDir: 'dist', upstreamTimeoutMs: 5000 }));
  const base = await listen(app);
  try { await fn(base); } finally { stop(app); }
}

const postJson = (base: string, path: string, value: unknown, method = 'POST') =>
  fetch(base + path, { method, headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify(value) });
const chat = { model: 'anthropic/claude-sonnet-x', messages: [{ role: 'user', content: 'Open the door.' }] };

describe('OpenRouter endpoint detection', () => {
  it('matches only https://openrouter.ai by default', () => {
    expect(isOpenRouter(OPENROUTER_BASE_URL)).toBe(true);
    expect(isOpenRouter('http://openrouter.ai/api/v1')).toBe(false);
    expect(isOpenRouter('https://openrouter.ai.evil.example/api/v1')).toBe(false);
    expect(isOpenRouter('https://api.nano-gpt.com/api/v1')).toBe(false);
    expect(isOpenRouter('')).toBe(false);
  });
});

describe('OpenRouter catalogue parser', () => {
  it('converts per-token USD strings to per-million and keeps routers unknown', () => {
    const cat = parseModelList(OR_CATALOG, 'openrouter.ai', '2026-01-01T00:00:00.000Z', 'openrouter')!;
    expect(cat.basic).toBe(false);
    const sonnet = cat.models.find((m) => m.id === 'anthropic/claude-sonnet-x')!;
    expect(sonnet).toMatchObject({
      name: 'Anthropic: Claude Sonnet X', ownedBy: 'anthropic', contextLength: 200000, maxOutputTokens: 64000,
      inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75,
      reasoningEfforts: ['low', 'medium', 'high'], subscriptionIncluded: null,
    });
    expect(sonnet.capabilities).toMatchObject({ reasoning: true, toolCalling: true, vision: true, pdfUpload: true, structuredOutput: true, audioInput: false, parallelToolCalls: null });
    const auto = cat.models.find((m) => m.id === 'openrouter/auto')!;
    expect(auto.inputPerM).toBeNull();
    expect(auto.outputPerM).toBeNull();
    expect(auto.capabilities.reasoning).toBe(false);
  });

  it('maps reasoning metadata: null = every effort, mandatory never offers none, omitted efforts = on/off only', () => {
    const mandatory = parseOpenRouterModel(OR_CATALOG.data[2])!;
    expect(mandatory.reasoningEfforts).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(mandatory.inputPerM).toBe(0);
    expect(parseOpenRouterModel(OR_CATALOG.data[3])!.reasoningEfforts).toEqual(['none']);
  });

  it('leaves the default dialect unchanged for the same payload', () => {
    const cat = parseModelList(OR_CATALOG, 'x', 'now')!;
    const m = cat.models.find((x) => x.id === 'anthropic/claude-sonnet-x')!;
    expect(m.inputPerM).toBeNull();
    expect(m.capabilities.reasoning).toBeNull();
  });
});

describe('OpenRouter reasoning parameters', () => {
  const pref = (over: Partial<ReasoningPreference>): ReasoningPreference => ({
    mode: 'on', effort: '', model: 'm', endpoint: OPENROUTER_BASE_URL, supported: true, efforts: ['none', 'low', 'high'], ...over,
  });
  it('uses the unified reasoning object', () => {
    expect(reasoningParameters(pref({ effort: 'high' }), 'm', OPENROUTER_BASE_URL)).toEqual({ ok: true, params: { reasoning: { effort: 'high' } } });
    expect(reasoningParameters(pref({ mode: 'off' }), 'm', OPENROUTER_BASE_URL)).toEqual({ ok: true, params: { reasoning: { effort: 'none' } } });
    expect(reasoningParameters(pref({}), 'm', OPENROUTER_BASE_URL)).toEqual({ ok: true, params: { reasoning: { enabled: true } } });
    expect(reasoningParameters(pref({ mode: 'default' }), 'm', OPENROUTER_BASE_URL)).toEqual({ ok: true, params: {} });
  });
  it('never sends Off to a model without an advertised none', () => {
    expect(reasoningParameters(pref({ mode: 'off', efforts: ['low'] }), 'm', OPENROUTER_BASE_URL).ok).toBe(false);
  });
});

describe('OpenRouter cost', () => {
  it('reads usage.cost as USD only with the server marker', () => {
    const usage = { prompt_tokens: 10, completion_tokens: 2, cost: 0.0042 };
    expect(usdFromRaw(usage, MARKER)).toBe(0.0042);
    expect(usdFromRaw(usage, null)).toBeNull();
    expect(usdFromRaw({ prompt_tokens: 10 }, MARKER)).toBeNull();
    expect(pricingOf({ x_openrouter: MARKER })).toEqual(MARKER);
    const n = normalizeUsage({ ...usage, prompt_tokens_details: { cached_tokens: 8 } }, { x_openrouter: MARKER })!;
    expect(n.costUsd).toBe(0.0042);
    expect(n.cacheReadTokens).toBe(8);
  });
});

describe('OpenRouter settings', () => {
  const store = (v: unknown) => {
    const m = new Map([[SETTINGS_KEY, JSON.stringify(v)]]);
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, x: string) => void m.set(k, x), removeItem: (k: string) => void m.delete(k) };
  };
  it('keeps the openrouter preset, its model, and usage on by default', () => {
    const s = loadSettings(store({ preset: 'openrouter', baseUrl: OPENROUTER_BASE_URL, model: 'anthropic/claude-sonnet-x' }));
    expect(s).toMatchObject({ preset: 'openrouter', baseUrl: OPENROUTER_BASE_URL, model: 'anthropic/claude-sonnet-x', includeUsage: true });
    expect(s.provider).toBeUndefined();
    expect(loadSettings(store({ preset: 'openrouter', baseUrl: OPENROUTER_BASE_URL })).model).toBe('');
    expect(loadSettings(store({ preset: 'custom', baseUrl: 'https://x.example/v1' })).includeUsage).toBe(false);
  });
});

describe('/api/server-key?provider=openrouter', () => {
  it('saves, replaces and removes only the OpenRouter key, never echoing it', async () => {
    const or: (string | undefined)[] = [];
    const nano: (string | undefined)[] = [];
    const opts: AppOptions = { serverApiKey: NANO_KEY, persistServerKey: async (k) => void nano.push(k), persistOpenRouterKey: async (k) => void or.push(k) };
    await withApp(opts, async (base) => {
      const put = (k: string) => postJson(base, '/api/server-key?provider=openrouter', { apiKey: k }, 'PUT');
      const first = await put(OR_KEY);
      expect(first.status).toBe(200);
      const text = await first.text();
      expect(text).not.toContain(OR_KEY);
      expect(JSON.parse(text)).toEqual({ ok: true, openRouterKey: true });
      expect((await put(`${OR_KEY}-2`)).status).toBe(200);
      expect(or).toEqual([OR_KEY, `${OR_KEY}-2`]);
      expect(opts.openRouterApiKey).toBe(`${OR_KEY}-2`);
      const health = await (await fetch(base + '/api/health')).text();
      expect(JSON.parse(health)).toMatchObject({ serverKey: true, openRouterKey: true });
      expect(health).not.toContain(OR_KEY);
      const del = await fetch(base + '/api/server-key?provider=openrouter', { method: 'DELETE', headers: { origin: base } });
      expect(del.status).toBe(200);
      expect(or).toEqual([OR_KEY, `${OR_KEY}-2`, undefined]);
      expect(opts.openRouterApiKey).toBeUndefined();
      expect(opts.serverApiKey).toBe(NANO_KEY);
      expect(nano).toEqual([]);
    });
  });

  it('is disabled without a persist function', async () => {
    await withApp({ persistServerKey: async () => {} }, async (base) => {
      expect((await postJson(base, '/api/server-key?provider=openrouter', { apiKey: OR_KEY }, 'PUT')).status).toBe(404);
    });
  });
});

describe('OpenRouter server key routing', () => {
  it('generate uses the OpenRouter key on OpenRouter only and marks the cost as USD', async () => {
    await withUpstream(async (origin, seen) => {
      await withApp({ serverApiKey: NANO_KEY, openRouterApiKey: OR_KEY, openRouterKeyHosts: ['127.0.0.1'] }, async (base) => {
        const res = await postJson(base, '/api/generate', { baseUrl: `${origin}/v1`, apiKey: '', body: chat });
        const text = await res.text();
        expect(res.status).toBe(200);
        expect(text).not.toContain(OR_KEY);
        const j = JSON.parse(text);
        expect(j.providerExtras).toEqual({ x_openrouter: MARKER });
        expect(normalizeUsage(j.usage, j.providerExtras)!.costUsd).toBe(0.0048);
        expect(seen[0]!.headers.authorization).toBe(`Bearer ${OR_KEY}`);
        expect(JSON.stringify(seen)).not.toContain(NANO_KEY);
      });
    });
  });

  it('a typed key overrides the OpenRouter server key', async () => {
    await withUpstream(async (origin, seen) => {
      await withApp({ openRouterApiKey: OR_KEY, openRouterKeyHosts: ['127.0.0.1'] }, async (base) => {
        await postJson(base, '/api/generate', { baseUrl: `${origin}/v1`, apiKey: 'sk-typed-in-browser', body: chat });
        expect(seen[0]!.headers.authorization).toBe('Bearer sk-typed-in-browser');
      });
    });
  });

  it('never sends the OpenRouter key to NanoGPT or other hosts, nor the NanoGPT key to OpenRouter', async () => {
    await withUpstream(async (origin, seen) => {
      await withApp({ serverApiKey: NANO_KEY, serverKeyHosts: ['127.0.0.1'], openRouterApiKey: OR_KEY }, async (base) => {
        const res = await postJson(base, '/api/generate', { baseUrl: `${origin}/v1`, apiKey: '', body: chat });
        const j = await res.json();
        expect(seen[0]!.headers.authorization).toBe(`Bearer ${NANO_KEY}`);
        expect(j.providerExtras).toEqual({});
      });
      await withApp({ openRouterApiKey: OR_KEY }, async (base) => {
        await postJson(base, '/api/generate', { baseUrl: `${origin}/v1`, apiKey: '', body: chat });
        expect(seen[1]!.headers.authorization).toBeUndefined();
      });
      await withApp({ serverApiKey: NANO_KEY, openRouterApiKey: OR_KEY, openRouterKeyHosts: ['127.0.0.1'] }, async (base) => {
        await postJson(base, '/api/models', { baseUrl: `${origin}/v1`, apiKey: '' });
        expect(seen[2]!.headers.authorization).toBe(`Bearer ${OR_KEY}`);
      });
      expect(JSON.stringify(seen.slice(0, 2))).not.toContain(OR_KEY);
      expect(JSON.stringify(seen[2])).not.toContain(NANO_KEY);
    });
  });

  it('the catalogue route parses OpenRouter metadata with the server key and never echoes it', async () => {
    await withUpstream(async (origin, seen) => {
      await withApp({ openRouterApiKey: OR_KEY, openRouterKeyHosts: ['127.0.0.1'] }, async (base) => {
        const res = await postJson(base, '/api/models', { baseUrl: `${origin}/v1`, apiKey: '' });
        const text = await res.text();
        expect(res.status).toBe(200);
        expect(text).not.toContain(OR_KEY);
        expect(seen[0]!.url).toBe('/v1/models?detailed=true');
        const j = JSON.parse(text);
        const m = j.catalog.models.find((x: { id: string }) => x.id === 'anthropic/claude-sonnet-x');
        expect(m).toMatchObject({ inputPerM: 3, outputPerM: 15, reasoningEfforts: ['low', 'medium', 'high'] });
      });
    });
  });
});
