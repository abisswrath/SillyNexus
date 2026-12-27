import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type AppOptions } from '../server/app.ts';
import { buildChapterRequest } from '../src/core/chapters.ts';
import { DEFAULT_SETTINGS, defaultPlay, defaultMemory } from '../src/core/defaults.ts';
import { isOpenCode, isOpenCodeGo, NANOGPT_BASE_URL, OPENCODE_BASE_URL, OPENCODE_GO_BASE_URL, openCodeRoot, OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { changeConnection, narrationModel, storyOnConnection } from '../src/core/modelChoice.ts';
import { parseModelList } from '../src/core/models.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { providerChoice } from '../src/core/providers.ts';
import { runTurn } from '../src/core/runTurn.ts';
import { sheetAiModel } from '../src/core/sheetAi.ts';
import { defaultStorySheets } from '../src/core/sheets.ts';
import { loadSettings, saveSettings } from '../src/core/storage.ts';
import { pricingOf, usdFromRaw } from '../src/core/spend.ts';
import type { ReasoningPreference, Settings, Story } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const KEY = 'oc_sk_synthetic_opencode_key';
// Shape of GET https://opencode.ai/inference/go/v1/models on 2026-12-27, trimmed.
const chat = (id: string, input: number, output: number, extra: object = {}) => ({
  id, object: 'model', created: 1, owned_by: 'opencode', name: id.toUpperCase(), canonical_id: `deepseek/${id}`, type: 'chat', description: 'Synthetic.', open_weights: true,
  modalities: { input: ['text', 'image/png', 'application/pdf'], output: ['text'] },
  capabilities: { tools: { supported: true }, reasoning: { supported: true, effort: ['high', 'max', 'made-up'] }, structured_output: true },
  limit: { context: 1_000_000, output: 384_000 },
  cost: { text: { input: { price: input, cache: { read: 0.022 } }, output: { price: output } }, multipliers: [{ factor: 2 }] }, ...extra,
});
const go = (training: boolean) => ({ go: { monthly_usage: { go: 15 }, training, zdr: !training } });
const CATALOG = { object: 'list', data: [
  chat('deepseek-v4-pro', 0.66, 1.98, go(false)), chat('beam-contributor', 0, 0, go(true)), chat('big-pickle', 0, 0),
  { ...chat('jev-1.16', 0.02, 0, go(false)), type: 'decision' }, { ...chat('voice', 1, 1), type: 'realtime' },
] };
const USAGE = { usage: {
  rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
  weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
  monthly: { status: 'ok', percent: 50, resetsAt: 'soon' },
} };

interface Seen { url: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }
async function listen(s: Server) {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const stop = (s: Server) => { s.closeAllConnections(); s.close(); };

async function withOpenCode(fn: (t: { app: string; base: string; seen: Seen[]; refuse: (status: number, message: string) => void }) => Promise<void>, extra: AppOptions = {}) {
  const seen: Seen[] = [];
  let refusal: { status: number; message: string } | null = null;
  const up = createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8').on('data', (c: string) => (text += c)).on('end', () => {
      seen.push({ url: req.url ?? '', headers: req.headers, body: text ? JSON.parse(text) as Record<string, unknown> : {} });
      res.setHeader('content-type', 'application/json');
      if (refusal) { res.statusCode = refusal.status; return void res.end(JSON.stringify({ type: 'error', error: { type: 'EntitlementError', message: refusal.message } })); }
      if (req.url === '/inference/go/v1/models') return void res.end(JSON.stringify(CATALOG));
      if (req.url === '/inference/go/v1/usage') return void res.end(JSON.stringify(USAGE));
      if (req.url !== '/inference/go/openai/v1/chat/completions') { res.statusCode = 404; return void res.end('{}'); }
      const usage = { prompt_tokens: 1200, completion_tokens: 80, cost: 0, opencode: { billing_source: 'go', list_cost: 0.004, allowance: 0.02 } };
      if (JSON.parse(text).stream) {
        res.setHeader('content-type', 'text/event-stream');
        return void res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Rain.' }, finish_reason: 'stop' }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`);
      }
      res.end(JSON.stringify({ model: 'deepseek-v4-pro', choices: [{ message: { content: 'The door opens.' }, finish_reason: 'stop' }], usage }));
    });
  });
  const origin = await listen(up);
  const base = `${origin}/inference/go/openai/v1`;
  const server = createApp({ distDir: 'dist', upstreamTimeoutMs: 5000, version: '9.9.9', openCodeApiKey: KEY, openCodeHosts: ['127.0.0.1'], openCodeGoUrl: base, serverApiKey: 'sk-nano-never-sent', ...extra });
  const app = await listen(server);
  try { await fn({ app, base, seen, refuse: (status, message) => { refusal = { status, message }; } }); } finally { stop(server); stop(up); }
}
const post = async (app: string, path: string, body: unknown) => {
  const r = await fetch(app + path, { method: 'POST', headers: { origin: app, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, text: await r.text() };
};
const ask = { model: 'deepseek-v4-pro', messages: [{ role: 'system', content: 'You narrate.' }, { role: 'user', content: 'Go' }], include_usage: true };

describe('OpenCode', () => {
  it('knows its two addresses and never trusts a lookalike', () => {
    expect([isOpenCode(OPENCODE_BASE_URL), isOpenCode(OPENCODE_GO_BASE_URL), isOpenCodeGo(OPENCODE_GO_BASE_URL), isOpenCodeGo(OPENCODE_BASE_URL)]).toEqual([true, true, true, false]);
    for (const url of ['https://opencode.ai.evil.test/inference/openai/v1', 'http://opencode.ai/inference/openai/v1', 'https://api.opencode.ai/v1']) expect(isOpenCode(url)).toBe(false);
    expect([openCodeRoot(OPENCODE_BASE_URL), openCodeRoot(`${OPENCODE_GO_BASE_URL}/`)]).toEqual(['https://opencode.ai/inference/v1', 'https://opencode.ai/inference/go/v1']);
  });

  it('lists what can be played, with prices and data policy, and leaves out what OpenCode would refuse', async () => {
    const list = parseModelList(CATALOG, 'opencode.ai', 'now', 'opencode')!;
    expect(list.models.map((m) => m.id)).toEqual(['deepseek-v4-pro', 'beam-contributor']);
    expect(list).toMatchObject({ excluded: 3, basic: false });
    expect(list.models[0]).toMatchObject({
      ownedBy: 'deepseek', contextLength: 1_000_000, maxOutputTokens: 384_000, inputPerM: 0.66, outputPerM: 1.98, cacheReadPerM: 0.022, tieredPricing: true,
      reasoningEfforts: ['high', 'max'], subscriptionIncluded: true, privacy: 'Zero data retention', capabilities: { toolCalling: true, reasoning: true, vision: true, pdfUpload: true, videoInput: false },
    });
    expect(list.models[1]!.privacy).toBe('Trains on your data');
    await withOpenCode(async ({ app, base, seen }) => {
      const r = JSON.parse((await post(app, '/api/models', { baseUrl: base })).text) as { catalog: { models: unknown[] } };
      expect(r.catalog.models).toHaveLength(2);
      expect(seen[0]).toMatchObject({ url: '/inference/go/v1/models', headers: { authorization: `Bearer ${KEY}` } });
    });
  });

  it('names itself, keeps one id per conversation and reports the cost, streamed or not', async () => {
    await withOpenCode(async ({ app, base, seen }) => {
      const r = JSON.parse((await post(app, '/api/generate', { baseUrl: base, body: { ...ask, session_id: 'sn_story_pt_1' } })).text) as { content: string; usage: unknown; providerExtras: unknown };
      expect(r.content).toBe('The door opens.');
      // A reply covered by Go costs nothing, which is not the same as an unknown cost.
      expect(usdFromRaw(r.usage, pricingOf(r.providerExtras))).toBe(0);
      expect(seen[0]!.headers).toMatchObject({ 'user-agent': 'SillyNexus/9.9.9', 'x-opencode-session': 'sn_story_pt_1', authorization: `Bearer ${KEY}` });
      expect(seen[0]!.body).toEqual({ model: ask.model, messages: ask.messages });
      const streamed = await post(app, '/api/generate', { baseUrl: base, body: { ...ask, stream: true, stream_options: { include_usage: true } } });
      expect(streamed.text).toContain('"x_opencode":{"currency":"USD"');
      // Background requests have no id: the same instructions share one, different ones do not.
      await post(app, '/api/generate', { baseUrl: base, body: { ...ask, messages: [ask.messages[0], { role: 'user', content: 'Later' }] } });
      await post(app, '/api/generate', { baseUrl: base, body: { ...ask, messages: [{ role: 'system', content: 'You summarize.' }] } });
      const ids = seen.slice(1).map((s) => s.headers['x-opencode-session']);
      expect(ids[0]).toMatch(/^sn_[0-9a-f]{32}$/);
      expect([ids[1] === ids[0], ids[2] === ids[0]]).toEqual([true, false]);
    });
    const built = buildRequest(createSampleStory(), { ...DEFAULT_SETTINGS, model: 'deepseek-v4-pro', baseUrl: OPENCODE_GO_BASE_URL, provider: undefined, reasoning: undefined }, 'Go');
    expect(built.ok && built.body.session_id).toMatch(/^sn_/);
  });

  it('plays a story set up for another service with the default model, and gives its choices back afterwards', async () => {
    const own = 'deepseek/deepseek-latest';
    const provider = providerChoice('routerhub', 'Routerhub', own, NANOGPT_BASE_URL);
    const reasoning: ReasoningPreference = { mode: 'on', effort: 'high', model: own, endpoint: NANOGPT_BASE_URL, supported: true, efforts: ['high'] };
    const sheets = defaultStorySheets(true, NANOGPT_BASE_URL);
    const play = defaultPlay(true, NANOGPT_BASE_URL);
    const story: Story = { ...createSampleStory(), play: { ...play, model: own, provider, reasoning, media: { ...play.media, provider: providerChoice('routerhub', 'Routerhub', play.media.model, NANOGPT_BASE_URL) } },
      memory: { ...defaultMemory(), model: own, provider, reasoning }, sheets: { ...sheets, settings: { ...sheets.settings, updates: 'manual', model: own, provider, reasoning } } };
    const go: Settings = { ...DEFAULT_SETTINGS, preset: 'opencode', baseUrl: OPENCODE_GO_BASE_URL, model: 'deepseek-v4-pro', provider: undefined, reasoning: undefined };
    const saved = structuredClone(story);
    const run = async (s: Story, settings: Settings) => {
      const models: string[] = [];
      const r = await runTurn(s, settings, 'I look around.', async (body) => {
        models.push(`${body.model} ${String(body.provider)} ${String(body.reasoning_effort)}`);
        return { ok: true, content: 'Rain.', model: body.model, finishReason: 'stop', usage: null, providerExtras: {}, requestId: null, request: { url: 'mock://', body: '' } };
      }, { baseUrl: settings.baseUrl });
      const chapter = buildChapterRequest(s, { from: 0, to: 1 }, '', settings.baseUrl, false, settings.model);
      if (!r.ok || !chapter.ok) throw new Error('The request was refused.');
      return { models, others: [chapter.body.model, sheetAiModel(s, settings.baseUrl, settings.model)], play: r.story.play };
    };
    const here = await run(story, go);
    expect(here.models).toEqual(['deepseek-v4-pro undefined undefined', 'deepseek-v4-pro undefined undefined']);
    expect(here.others).toEqual(['deepseek-v4-pro', 'deepseek-v4-pro']);
    // Playing here saves the story with everything it had chosen elsewhere.
    expect(here.play).toEqual(saved.play);
    expect(story).toEqual(saved);
    const back = await run(story, { ...go, baseUrl: NANOGPT_BASE_URL });
    expect(back.models).toEqual([`${own} routerhub high`, `${play.media.model} routerhub undefined`]);
    expect(back.others).toEqual([own, own]);

    const picked = await run({ ...story, play: { ...story.play!, model: 'glm-5.4' } }, go);
    expect(picked.models[0]).toContain('glm-5.4');
    // An address with no model of its own yet asks for one instead of sending a name it cannot know.
    expect(buildRequest(story, { ...go, model: own }, 'Go')).toMatchObject({ ok: false, reason: expect.stringContaining('“deepseek/deepseek-latest” belongs to another service') });

    // Reasoning changed here is for the model in use, and does not turn the one set aside into one of OpenCode's.
    const here2: ReasoningPreference = { ...reasoning, model: go.model, endpoint: OPENCODE_GO_BASE_URL };
    const thinking = { ...story, play: { ...story.play!, reasoning: here2 } };
    expect((await run(thinking, go)).models[0]).toBe('deepseek-v4-pro undefined high');
    // Back on NanoGPT neither that nor a model picked from OpenCode's list gets in the way.
    const nano: Settings = { ...go, preset: 'nanogpt', baseUrl: NANOGPT_BASE_URL, model: 'default/model' };
    expect((await run(thinking, nano)).models[0]).toBe(`${own} routerhub undefined`);
    expect(narrationModel({ ...thinking, play: { ...thinking.play, model: go.model, provider: undefined } }, nano)).toBe('default/model');
    expect(storyOnConnection(story, NANOGPT_BASE_URL)).toBe(story);
    // A local model has no vendor in its name, but the list it was picked from is on record.
    const local = { ...story, play: { ...story.play!, model: 'llama3.1:8b', provider: undefined, reasoning: { ...reasoning, mode: 'default', model: 'llama3.1:8b', endpoint: 'http://localhost:11434/v1' } satisfies ReasoningPreference } };
    expect(narrationModel(local, go)).toBe('deepseek-v4-pro');
    expect(storyOnConnection(local, 'http://localhost:11434/v1')).toBe(local);
  });

  it('remembers the default model of each service', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
    const reload = (s: Settings) => { saveSettings(storage, s); return loadSettings(storage); };
    const triple = (s: Settings) => [s.model, s.provider?.id, s.reasoning?.effort];
    const nano: Settings = { ...DEFAULT_SETTINGS, model: 'deepseek/deepseek-latest', provider: providerChoice('routerhub', 'Routerhub', 'deepseek/deepseek-latest', NANOGPT_BASE_URL), reasoning: undefined };
    const first = reload(changeConnection(nano, 'opencode', OPENCODE_GO_BASE_URL));
    expect([first.preset, first.baseUrl, ...triple(first)]).toEqual(['opencode', OPENCODE_GO_BASE_URL, '', undefined, undefined]);
    const go = { ...first, model: 'deepseek-v4-pro', reasoning: { mode: 'on', effort: 'max', model: 'deepseek-v4-pro', endpoint: OPENCODE_GO_BASE_URL, supported: true, efforts: ['max'] } satisfies ReasoningPreference };
    const back = reload(changeConnection(go, 'nanogpt', NANOGPT_BASE_URL));
    expect(triple(back)).toEqual(['deepseek/deepseek-latest', 'routerhub', undefined]);
    expect(triple(reload(changeConnection(back, 'opencode', `${OPENCODE_GO_BASE_URL}/`)))).toEqual(['deepseek-v4-pro', undefined, 'max']);
    // OpenRouter shares NanoGPT's names, so the model stays as it always has. A new NanoGPT connection starts with the factory one.
    expect(triple(changeConnection(nano, 'openrouter', OPENROUTER_BASE_URL))).toEqual(['deepseek/deepseek-latest', undefined, undefined]);
    expect(changeConnection({ ...go, choices: undefined }, 'nanogpt', NANOGPT_BASE_URL)).toMatchObject({ model: DEFAULT_SETTINGS.model, provider: DEFAULT_SETTINGS.provider });
  });

  it('passes on why OpenCode refused, without the key', async () => {
    await withOpenCode(async ({ app, base, refuse }) => {
      refuse(403, `OpenCode Go subscription required. ${KEY}`);
      const r = await post(app, '/api/generate', { baseUrl: base, body: ask });
      expect(r.text).toContain('OpenCode: OpenCode Go subscription required.');
      expect(r.text).not.toContain(KEY);
      // A key repeated at the end of a long message is not left half visible.
      refuse(403, `${'x'.repeat(285)} ${KEY}`);
      expect((await post(app, '/api/generate', { baseUrl: base, body: ask })).text).not.toContain(KEY.slice(0, 10));
      refuse(403, `OpenCode Go subscription required. ${KEY}`);
      const usage = await post(app, '/api/opencode-usage', {});
      expect([usage.status, usage.text.includes('subscription required'), usage.text.includes(KEY)]).toEqual([502, true, false]);
    });
    await withOpenCode(async ({ app, base, seen }) => {
      const r = await post(app, '/api/generate', { baseUrl: base, body: ask });
      expect([r.status, r.text.includes('No OpenCode API key')]).toEqual([400, true]);
      expect(seen).toEqual([]);
    }, { openCodeApiKey: undefined });
  });

  it('reads the subscription limits and sends its key nowhere else', async () => {
    await withOpenCode(async ({ app, seen }) => {
      expect(JSON.parse((await post(app, '/api/opencode-usage', {})).text)).toEqual({
        ok: true, rolling: { percent: 30, limited: false, resetsAt: '2026-11-21T15:00:00.000Z' },
        weekly: { percent: 100, limited: true, resetsAt: '2026-11-23T00:00:00.000Z' }, monthly: { percent: 50, limited: false, resetsAt: null },
      });
      expect(seen[0]!.headers['user-agent']).toBe('SillyNexus/9.9.9');
    });
    await withOpenCode(async ({ app, base, seen }) => {
      await post(app, '/api/generate', { baseUrl: base, body: ask });
      expect(JSON.stringify(seen)).not.toContain(KEY);
    }, { openCodeHosts: ['opencode.ai'] });
  });
});
