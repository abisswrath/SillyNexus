import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type AppOptions } from '../server/app.ts';
import { explainRefusal } from '../server/openCode.ts';
import { goFigure } from '../src/core/balance.ts';
import { buildChapterRequest } from '../src/core/chapters.ts';
import { DEFAULT_SETTINGS, defaultPlay, defaultMemory } from '../src/core/defaults.ts';
import { isOpenCode, isOpenCodeGo, NANOGPT_BASE_URL, OPENCODE_BASE_URL, OPENCODE_GO_BASE_URL, openCodeRoot, OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { changeConnection, narrationModel, storyOnConnection } from '../src/core/modelChoice.ts';
import { parseModelList } from '../src/core/models.ts';
import { goBill, goLimitsTitle, ofFiveHours, peakHours, peakText, type GoLimits } from '../src/core/openCode.ts';
import { buildRequest, inConversation } from '../src/core/prompts.ts';
import { providerChoice } from '../src/core/providers.ts';
import { runTurn } from '../src/core/runTurn.ts';
import { sheetAiModel } from '../src/core/sheetAi.ts';
import { defaultStorySheets } from '../src/core/sheets.ts';
import { loadSettings, saveSettings } from '../src/core/storage.ts';
import { pricingOf, usdFromRaw } from '../src/core/spend.ts';
import type { ChatBody, ReasoningPreference, Settings, Story } from '../src/core/types.ts';
import { normalizeUsage } from '../src/core/usage.ts';
import { OC_KEY as KEY, PEAK } from './fakeOpenCode.ts';
import { createSampleStory } from './fixtures.ts';

// Shape of GET https://opencode.ai/inference/go/v1/models on 2026-12-27, trimmed.
const chat = (id: string, input: number, output: number, extra: object = {}) => ({
  id, object: 'model', created: 1, owned_by: 'opencode', name: id.toUpperCase(), canonical_id: `deepseek/${id}`, type: 'chat', description: 'Synthetic.', open_weights: true,
  modalities: { input: ['text', 'image/png', 'application/pdf'], output: ['text'] },
  capabilities: { tools: { supported: true }, reasoning: { supported: true, effort: ['high', 'max', 'made-up'] }, structured_output: true },
  limit: { context: 1_000_000, output: 384_000 },
  cost: { text: { input: { price: input, cache: { read: 0.022 } }, output: { price: output } } }, ...extra,
});
const go = (training: boolean) => ({ go: { monthly_usage: { go: 15 }, training, zdr: !training } });
const CATALOG = { object: 'list', data: [
  chat('deepseek-v4-pro', 0.66, 1.98, { ...go(false), cost: { text: { input: { price: 0.66, cache: { read: 0.022 } }, output: { price: 1.98 } }, multipliers: PEAK } }),
  chat('beam-contributor', 0, 0, go(true)), chat('big-pickle', 0, 0),
  // Takes no temperature and only automatic function calls, like several real Go models. Longer contexts cost more.
  chat('strict-1', 1, 2, { ...go(false), capabilities: { temperature: false, top_p: true, tools: { supported: true } }, api: { 'chat-completions': { capabilities: { tools: { choice: ['auto'] } } } },
    cost: { text: { input: { price: 1, overrides: [{ when: { context: { gt: 200_000 } }, price: 2 }] }, output: { price: 2 } } } }),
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

/** `seen` leaves out the public model list, which SillyNexus reads by itself without a key. */
async function withOpenCode(fn: (t: { app: string; base: string; seen: Seen[]; refuse: (status: number, message: string) => void }) => Promise<void>, extra: AppOptions = {}) {
  const seen: Seen[] = [];
  let refusal: { status: number; message: string } | null = null;
  const up = createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8').on('data', (c: string) => (text += c)).on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/inference/go/v1/models' && !req.headers.authorization) return void res.end(JSON.stringify(CATALOG));
      seen.push({ url: req.url ?? '', headers: req.headers, body: text ? JSON.parse(text) as Record<string, unknown> : {} });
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
    // The address most SillyTavern guides give still works.
    expect([isOpenCodeGo('https://opencode.ai/zen/go/v1'), isOpenCodeGo('https://opencode.ai/zen/v1')]).toEqual([true, false]);
    for (const url of ['https://opencode.ai.evil.test/inference/openai/v1', 'http://opencode.ai/inference/openai/v1', 'https://api.opencode.ai/v1']) expect(isOpenCode(url)).toBe(false);
    expect([openCodeRoot(OPENCODE_BASE_URL), openCodeRoot(`${OPENCODE_GO_BASE_URL}/`)]).toEqual(['https://opencode.ai/inference/v1', 'https://opencode.ai/inference/go/v1']);
  });

  it('lists what can be played, with prices and data policy, and leaves out what OpenCode would refuse', async () => {
    const list = parseModelList(CATALOG, 'opencode.ai', 'now', 'opencode')!;
    expect(list.models.map((m) => m.id)).toEqual(['deepseek-v4-pro', 'beam-contributor', 'strict-1']);
    expect(list).toMatchObject({ excluded: 3, basic: false });
    expect(list.models[0]).toMatchObject({
      ownedBy: 'deepseek', contextLength: 1_000_000, maxOutputTokens: 384_000, inputPerM: 0.66, outputPerM: 1.98, cacheReadPerM: 0.022, tieredPricing: false,
      peak: { factor: 2, weekdays: true, hours: [['01:00', '04:00'], ['06:00', '10:00']] }, goMonthly: { go: 15 },
      reasoningEfforts: ['high', 'max'], subscriptionIncluded: true, privacy: 'Zero data retention', capabilities: { toolCalling: true, reasoning: true, vision: true, pdfUpload: true, videoInput: false },
    });
    expect(list.models[1]!.privacy).toBe('Trains on your data');
    expect([list.models[2]!.tieredPricing, list.models[2]!.peak]).toEqual([true, undefined]);
    await withOpenCode(async ({ app, base, seen }) => {
      const r = JSON.parse((await post(app, '/api/models', { baseUrl: base })).text) as { catalog: { models: unknown[]; blocked?: string[] } };
      expect([r.catalog.models.length, r.catalog.blocked]).toEqual([3, undefined]);
      expect(seen[0]).toMatchObject({ url: '/inference/go/v1/models', headers: { authorization: `Bearer ${KEY}`, 'user-agent': 'SillyNexus/9.9.9' } });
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
      // Requests outside a story have no id. One that goes on keeps its own; one that opens differently has another.
      await post(app, '/api/generate', { baseUrl: base, body: { ...ask, messages: [...ask.messages, { role: 'assistant', content: 'Rain.' }, { role: 'user', content: 'Later' }] } });
      await post(app, '/api/generate', { baseUrl: base, body: { ...ask, messages: [ask.messages[0], { role: 'user', content: 'Another story' }] } });
      const ids = seen.slice(1).map((s) => s.headers['x-opencode-session']);
      expect(ids[0]).toMatch(/^sn_[0-9a-f]{32}$/);
      expect([ids[1] === ids[0], ids[2] === ids[0]]).toEqual([true, false]);
    });
    // Chapters, sheets and pictures belong to the conversation of their story and playthrough. Other services get no such id.
    const story: Story = { ...createSampleStory(), playthrough: { id: 'pt_2', name: 'Second' } as Story['playthrough'] };
    const built = buildRequest(story, { ...DEFAULT_SETTINGS, model: 'deepseek-v4-pro', baseUrl: OPENCODE_GO_BASE_URL, provider: undefined, reasoning: undefined }, 'Go');
    const chapter = { model: 'deepseek-v4-pro', messages: [{ role: 'user', content: 'Summarize' }] } as ChatBody;
    expect(built.ok && built.body.session_id).toBe(`sn_${story.id}_pt_2`);
    expect(inConversation(story, OPENCODE_GO_BASE_URL, chapter).session_id).toBe(`sn_${story.id}_pt_2`);
    expect(inConversation(story, NANOGPT_BASE_URL, chapter)).toBe(chapter);
  });

  it('sends each model only the settings it takes', async () => {
    await withOpenCode(async ({ app, base, seen }) => {
      const tools = [{ type: 'function', function: { name: 'roll', description: 'Rolls.', parameters: { type: 'object', properties: {} } } }];
      const settings = { temperature: 0.7, top_p: 0.9, min_p: 0.05, tools, tool_choice: 'none' };
      for (const model of ['deepseek-v4-pro', 'strict-1', 'not-listed']) expect((await post(app, '/api/generate', { baseUrl: base, body: { ...ask, model, ...settings } })).status, model).toBe(200);
      const { min_p: _never, ...most } = settings, { temperature: _refused, ...strict } = most;
      expect(seen.map((s) => { const { model: _m, messages: _t, ...rest } = s.body; return rest; })).toEqual([most, { ...strict, tool_choice: 'auto' }, most]);
    });
  });

  it('accepts Top-P and Min-P for every service, which failed since 0.17.0', async () => {
    await withOpenCode(async ({ app, base, seen }) => {
      expect((await post(app, '/api/generate', { baseUrl: base, body: { ...ask, top_p: 0.9, min_p: 0.05 } })).status).toBe(200);
      expect(seen[0]!.body).toMatchObject({ top_p: 0.9, min_p: 0.05 });
      for (const wrong of [{ top_p: 2 }, { min_p: -1 }, { top_p: '0.9' }]) expect((await post(app, '/api/generate', { baseUrl: base, body: { ...ask, ...wrong } })).status).toBe(400);
    }, { openCodeHosts: [] });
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
      expect([r.status, r.text.includes('Sign in with your OpenCode account')]).toEqual([400, true]);
      expect(seen).toEqual([]);
    }, { openCodeApiKey: undefined });
  });

  it('says what each refusal means and what to do', () => {
    const now = Date.parse('2026-12-28T12:00:00Z'), page = 'https://opencode.ai/console/wrk_1/go';
    const why = (status: number, type: string, metadata: object = {}, retry: string | null = null) =>
      explainRefusal(status, JSON.stringify({ type: 'error', error: { type, message: `Said by OpenCode to ${KEY}.` }, metadata }), retry, [KEY], now)!;
    const limit = { product: 'go-plus', limitName: '5 hour', resetsAt: '2026-12-28T13:12:00Z', action: { kind: 'extra_usage', url: page } };
    expect(why(429, 'GoUsageLimitError', limit)).toBe(
      `Your OpenCode Go Plus 5-hour limit is used up and resets in about 1 h 12 min. All Go models share it. To go on now, choose another provider in Settings → Connection, or turn on “Use balance” or change your plan in OpenCode: ${page}`);
    expect(why(429, 'GoUsageLimitError', { limitName: 'weekly' }, '259200')).toContain('Your OpenCode Go weekly limit is used up and resets in about 3 days.');
    // Any service could name any page in an error.
    expect(why(429, 'GoUsageLimitError', { ...limit, action: { url: 'https://opencode.ai.evil.test/pay' } })).toMatch(/: https:\/\/opencode\.ai\/console\/go$/);
    expect(why(403, 'RegionError')).toContain('Settings › Privacy › Regions › Global');
    expect(why(403, 'EntitlementError', { reason: 'none' })).toMatch(/^This OpenCode workspace has no Go subscription\. If you subscribed in another workspace/);
    expect(why(403, 'EntitlementError', { reason: 'paused', product: 'go', resumesAt: '2026-12-30T12:00:00Z', action: { url: page } })).toBe(`OpenCode Go is paused. It starts again in about 2 days. See ${page}`);
    expect(why(402, 'CreditsError', { source: 'go_balance' })).toContain('Your OpenCode Go limit is used up, and the balance that covers the rest is empty.');
    expect(why(429, 'BudgetLimitError', { coverage: 'models' })).toContain('has a spending limit for this model');
    // What is not known is passed on as OpenCode put it, never with the key.
    expect(why(500, 'SomethingNew')).toMatch(/^OpenCode: Said by OpenCode to (?!.*synthetic)/);
    expect(explainRefusal(502, '<html>', null, [], now)).toBeNull();
  });

  it('shows how much of the subscription a reply used, and when the balance paid', () => {
    const monthly = { go: 15, 'go-plus': 60 };
    const round = (bill: object, extra: object = {}) => ({ usage: normalizeUsage({ prompt_tokens: 1200, completion_tokens: 80, cost: 0, opencode: { ...bill, ...extra } }, { x_opencode: { currency: 'USD', costSource: 'usage.cost', monthly } }) });
    // OpenCode's own example: $1.50 on a model with a $15 limit is a tenth of the month, which is half of the 5-hour limit.
    const tenth = goBill([round({ billing_source: 'go', list_cost: 1.5 })])!;
    expect([tenth, ofFiveHours(tenth.month!)]).toEqual([{ month: 0.1, balance: false }, '50%']);
    // The rounds of one reply add up, on the plan that paid for each.
    expect(goBill([round({ billing_source: 'go-plus', list_cost: 0.03 }), round({ billing_source: 'go-plus', list_cost: 0.06 }), round({ billing_source: 'balance', list_cost: 0.5 })])).toEqual({ month: 0.0015, balance: true });
    expect(goBill([round({ billing_source: 'balance', list_cost: 0.5 })])).toEqual({ month: null, balance: true });
    expect(goBill([{ usage: normalizeUsage({ prompt_tokens: 10, completion_tokens: 1, cost: 0.1 }, {}) }, { usage: null }])).toBeNull();
    // A cached reply uses a third of an uncached one, which has to be visible with cheap models too.
    expect([0.0000001, 0.000055, 0.000165, 0.0084, 0.0184, 0.5, 0].map(ofFiveHours)).toEqual(['<0.01%', '0.03%', '0.08%', '4.2%', '9.2%', '250%', '0%']);
    // Some models leave the cached part out of prompt_tokens. OpenCode's own count has it.
    const cached = (input: number) => round({ billing_source: 'go' }, { tokens: { input, output: 80, cache_read: 8000, cache_write_5m: 0, cache_write_1h: 0 } }).usage;
    expect(cached(1200)).toMatchObject({ promptTokens: 9200, cacheReadTokens: 8000 });
  });

  it('shows the limit that would stop play first', () => {
    const meter = (percent: number | null, limited = false) => ({ percent, limited, resetsAt: '2026-12-28T15:00:00Z' });
    const state = (data: Partial<GoLimits>) => ({ enabled: true, loading: false, at: 1, error: null, data: { rolling: meter(30), weekly: meter(55), monthly: meter(12), plan: 'go-plus', workspace: 'Play', ...data } as GoLimits });
    expect(goFigure(state({}))).toMatchObject({ label: 'Go week', text: '55%' });
    expect(goFigure(state({ rolling: meter(100, true) }))).toMatchObject({ label: 'Go 5 h', text: 'used up' });
    expect(goFigure({ enabled: true, loading: true, data: null, at: null, error: null })).toMatchObject({ label: 'Go limits', text: '…' });
    expect(goLimitsTitle(state({ monthly: meter(0) }))).toMatch(/^OpenCode Go Plus · Play\n5 hours: 30% used · resets .+\nWeek: .+\nMonth: 0% used\nChecked at/);
  });

  it('tells the expensive hours on the reader’s own clock', () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = 'Europe/Madrid';
      expect(peakText(peakHours(PEAK)!, new Date('2026-12-28T12:00:00Z'))).toBe('Costs ×2 at peak hours: 02:00–05:00 and 07:00–11:00 your time, Monday to Friday (UTC).');
      expect(peakText(peakHours(PEAK)!, new Date('2026-07-01T12:00:00Z'))).toContain('03:00–06:00 and 08:00–12:00');
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
    // Another kind of price rule is not guessed at.
    for (const other of [undefined, [], [{ factor: 2 }], [...PEAK, ...PEAK], [{ factor: 2, when: { any: [{ all: [{ utc_hours: { gte: '25:00' } }] }] } }]]) expect(peakHours(other)).toBeNull();
  });

  it('reads the subscription limits and sends its key nowhere else', async () => {
    await withOpenCode(async ({ app, seen }) => {
      expect(JSON.parse((await post(app, '/api/opencode-usage', {})).text)).toEqual({
        ok: true, rolling: { percent: 30, limited: false, resetsAt: '2026-11-21T15:00:00.000Z' },
        weekly: { percent: 100, limited: true, resetsAt: '2026-11-23T00:00:00.000Z' }, monthly: { percent: 50, limited: false, resetsAt: null }, plan: null, workspace: null,
      });
      expect(seen[0]!.headers['user-agent']).toBe('SillyNexus/9.9.9');
    });
    await withOpenCode(async ({ app, base, seen }) => {
      await post(app, '/api/generate', { baseUrl: base, body: ask });
      expect(JSON.stringify(seen)).not.toContain(KEY);
    }, { openCodeHosts: ['opencode.ai'] });
  });
});
