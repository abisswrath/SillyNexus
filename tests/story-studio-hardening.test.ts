import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { createServer as createHttp } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlainMedia, getPlainStory, installUpdate, listPlainStories, requestGenerateImage } from '../src/api.ts';
import { createApp } from '../server/app.ts';
import { RateLimiter } from '../server/auth.ts';
import { writeEnvKeys } from '../server/envfile.ts';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import type { ClientResult } from '../src/api.ts';
import type { ChatBody } from '../src/core/types.ts';
import { STUDIO_BLUEPRINTS, buildStoryFromStudio, buildStudioRequest, keepStoryline, keptStoryline, parseStudioDraft, requestStudioDraft } from '../src/core/storyStudio.ts';
import { applyDraftBatchEdits } from '../src/core/storyArchitect.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { hydrateStory } from '../src/core/storage.ts';

let dir = '';
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'sn-st-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('Story Studio core', () => {
  it('builds a clean request, parses fenced JSON drafts, and converts to a valid Story with optional RPG pack', () => {
    const concept = {
      idea: 'Skyship merchants exploring floating ruins',
      genre: 'Fantasy',
      tone: 'Light novel',
      language: 'English',
      openingCount: 2 as const,
      playStyle: DEFAULT_PLAY_STYLE,
      mechanicsPack: 'rpg_affinity' as const,
    };
    const req = buildStudioRequest(concept, DEFAULT_SETTINGS);
    expect(req.ok).toBe(true);

    const fenced = '```json\n' + JSON.stringify({
      title: 'Skyship Meridian',
      premise: 'You captain a rusted airship across floating ruins.',
      scenery: 'harbor',
      time: 'dawn',
      cast: [
        { name: 'Aria', role: 'Captain', appearance: 'Leather coat', personality: 'Bold', notes: '', isPlayer: true, hue: 210 },
        { name: 'Taro', role: 'Navigator', appearance: 'Brass goggles', personality: 'Calm', notes: '', isPlayer: false, hue: 40 },
      ],
      codex: [
        { title: 'Cloud Spire', category: 'location', description: 'Old beacon', content: 'A ruined lighthouse in the clouds.', pinned: false, keywords: ['spire', 'beacon'] },
      ],
      openings: [
        { title: 'Deck at Dawn', narration: 'Wind snaps the canvas sails as the Cloud Spire rises from the fog.' },
      ],
      artPrompts: { cover: 'Airship cover', backgrounds: ['Sky deck'], foregrounds: ['Taro sprite'] },
    }) + '\n```';

    const parsed = parseStudioDraft(fenced, concept);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const story = buildStoryFromStudio(parsed.draft, { endpoint: DEFAULT_SETTINGS.baseUrl });
    expect(story.title).toBe('Skyship Meridian');
    expect(story.cast).toHaveLength(2);
    expect(story.codex[0]!.keywords).toEqual(['spire', 'beacon']);
    expect(story.openings).toHaveLength(1);
    expect(story.sheets?.settings.enabled).toBe(true);
    expect(story.sheets?.list.length).toBeGreaterThanOrEqual(1);
    expect(story.mechanics).toBeUndefined();
  });

  it('ships valid starter blueprints ready for 0-token creation', () => {
    expect(STUDIO_BLUEPRINTS.length).toBeGreaterThanOrEqual(3);
    for (const bp of STUDIO_BLUEPRINTS) {
      const story = buildStoryFromStudio(bp.draft);
      expect(story.title).toBeTruthy();
      expect(story.premise).toBeTruthy();
      expect(story.openings?.length).toBeGreaterThanOrEqual(2);
      expect(story.cast.some((c) => c.isPlayer)).toBe(true);
    }
  });

  it('keeps a Codex entry that has text but no title', () => {
    const entry = { category: 'lore' as const, description: '', pinned: false, keywords: [] };
    const story = buildStoryFromStudio({ ...STUDIO_BLUEPRINTS[0]!.draft, codex: [{ ...entry, title: ' ', content: 'The tide keeps its debts.' }, { ...entry, title: '', content: '' }] });
    expect(story.codex.map((e) => [e.title, e.content])).toEqual([['Untitled', 'The tide keeps its debts.']]);
  });

  it('takes every Codex entry the AI writes, whole', () => {
    const concept = { idea: 'Quay', genre: '', tone: '', language: 'English', openingCount: 1 as const, playStyle: DEFAULT_PLAY_STYLE, mechanicsPack: 'none' as const };
    const keywords = Array.from({ length: 30 }, (_, i) => `${'k'.repeat(70)} ${i}`);
    const codex = (what: string) => Array.from({ length: 60 }, (_, i) => ({ title: `${what} ${i} ${'t'.repeat(200)}`, content: 'c'.repeat(25_000), description: 'd'.repeat(300), callWhen: 'w'.repeat(300), keywords }));
    const parsed = parseStudioDraft(JSON.stringify({ title: 'Quay', premise: 'A quiet night.', cast: [{ name: 'Wren', isPlayer: true }], codex: codex('Draft') }), concept);
    if (!parsed.ok) throw new Error(parsed.message);
    const { next } = applyDraftBatchEdits(parsed.draft, { codex: codex('Architect') });
    const story = buildStoryFromStudio(next);
    expect(story.codex).toHaveLength(120);
    for (const [i, e] of [codex('Draft')[59]!, codex('Architect')[59]!].entries()) expect(story.codex[i * 60 + 59]).toMatchObject(e);
  });

  it('keeps the same profile and sheet rules from a Studio draft through partial Architect edits and play', () => {
    const concept = { idea: 'Quay', genre: '', tone: '', language: 'English', openingCount: 1 as const, playStyle: DEFAULT_PLAY_STYLE, mechanicsPack: 'none' as const };
    const input = {
      title: 'Quay', premise: 'A quiet night.', packs: { dynamicCast: true, notes: true },
      dynamicCast: { budgetTokens: 800, maxPrepare: 1 },
      cast: [
        { name: 'Wren', isPlayer: true },
        {
          name: 'Captain Ana', personality: 'CAPTAIN_MANNER', notes: 'PRIVATE_NOTE',
          context: { rules: { notes: { mode: 'never' } }, fields: [{ label: 'Voice', text: 'VOICE_EXAMPLE', mode: 'active' }] },
          sheet: 'Vitals:\nHP: 12\nSecret: PRIVATE_NUMBER',
          sheetOptions: { context: { rules: [{ section: 'Vitals', field: 'Secret', mode: 'never' }] } },
        },
      ],
    };
    const parsed = parseStudioDraft(JSON.stringify(input), concept);
    if (!parsed.ok) throw new Error(parsed.message);
    const { next } = applyDraftBatchEdits(parsed.draft, {
      core: {
        packs: { functions: true, sheets: true }, sheetUpdates: 'direct', dynamicCast: { delivery: 'temporary' }, narratorGuide: true,
        localRules: [{ name: 'Fog', text: 'FOG_RULE', keywords: ['captain'] }], narratorPrompt: 'Terse prose.',
      },
      cast: [{ name: 'Captain Ana', context: { aliases: ['the skipper'], rules: { role: { mode: 'always' } } }, sheetOptions: { aiUpdates: false } }],
    });
    const story = hydrateStory(buildStoryFromStudio(next))!;
    expect(story.dynamicCast).toMatchObject({ delivery: 'temporary', maxPrepare: 1, budgetTokens: 800 });
    expect(story.sheets!.settings).toMatchObject({ enabled: true, updates: 'direct' });
    expect(story.sheets!.list.find((s) => s.name === 'Captain Ana')).toMatchObject({ aiUpdates: false, status: 'waiting' });
    const cold = buildRequest(story, DEFAULT_SETTINGS, null);
    const active = buildRequest(story, DEFAULT_SETTINGS, 'Ask the skipper, our captain.');
    if (!cold.ok || !active.ok) throw new Error('Expected a playable draft');
    expect(JSON.stringify(cold.body)).not.toMatch(/CAPTAIN_MANNER|VOICE_EXAMPLE|FOG_RULE|HP: 12/);
    expect(active.body.messages[0]!.content).toContain('Terse prose.');
    expect(active.body.messages[0]!.content).toContain('## Narrator guide');
    const tail = active.body.messages.at(-1)!.content;
    expect(tail).toContain('CAPTAIN_MANNER');
    expect(tail).toContain('VOICE_EXAMPLE');
    expect(tail).toContain('FOG_RULE');
    expect(tail).toContain('HP: 12');
    expect(JSON.stringify(active.body)).not.toMatch(/PRIVATE_NOTE|PRIVATE_NUMBER/);
    expect(active.castRefs).toBeUndefined();
  });
});

describe('a draft in one request', () => {
  const concept = { idea: 'Quay', genre: '', tone: '', language: '', openingCount: 1 as const, playStyle: DEFAULT_PLAY_STYLE, mechanicsPack: 'none' as const };
  const settings = { ...DEFAULT_SETTINGS, model: 'maker/writer', provider: undefined };
  const whole = JSON.stringify({ title: 'Quay', premise: 'A quiet night.', cast: [{ name: 'Wren', isPlayer: true }] });
  const said = (content: string, finishReason = 'stop'): ClientResult => ({
    ok: true, content, finishReason, usage: null, providerExtras: {}, requestId: null, model: 'maker/writer', request: { url: '', body: '' },
  });
  const ask = (...answers: ClientResult[]) => {
    const sent: ChatBody[] = [];
    return { sent, answer: requestStudioDraft(concept, settings, async (body) => { sent.push(body); return answers.shift()!; }) };
  };

  it('says when the output limit cut the answer, and hands over what was written', async () => {
    const cut = whole.slice(0, 40);
    expect(await ask(said(`<think>Plan {1}</think>${cut}`, 'length')).answer).toMatchObject({ ok: false, text: cut, message: expect.stringMatching(/reached its output limit/) });
    expect(await ask(said('I would rather talk about it.')).answer).toMatchObject({ ok: false, text: 'I would rather talk about it.', message: expect.stringMatching(/valid JSON/) });
    expect(await ask({ ok: false, error: { code: 'length', message: 'The model reached its output limit before returning text.' } }).answer).toEqual({ ok: false, message: expect.stringMatching(/Ask for a shorter story/) });
    // A complete draft is a draft, whatever the provider says about its end.
    expect(await ask(said(whole, 'length')).answer).toMatchObject({ ok: true, draft: { title: 'Quay' } });
  });

  it('leaves room for a long story, and asks again without a limit when the model takes less', async () => {
    const refused: ClientResult = { ok: false, error: { code: 'upstream_error', message: 'This provider accepts at most 8,192 output tokens.', upstreamStatus: 400 } };
    const small = ask(refused, said(whole));
    expect(await small.answer).toMatchObject({ ok: true });
    expect(small.sent.map((b) => b.max_tokens)).toEqual([16_000, undefined]);
    // With no story language chosen, the player's own words decide it.
    expect(small.sent[0]!.messages.at(-1)!.content).toContain('Language: the language the user concept is written in');
    // Anything else is not asked twice.
    const busy = ask({ ok: false, error: { code: 'upstream_error', message: 'The provider returned HTTP 429.', upstreamStatus: 429, detail: 'Slow down.' } });
    expect(await busy.answer).toEqual({ ok: false, message: 'The provider returned HTTP 429. — Slow down.' });
    expect(busy.sent).toHaveLength(1);
  });
});

describe('the draft of Create Storyline', () => {
  const kept = { draft: { ...STUDIO_BLUEPRINTS[0]!.draft, title: 'Half written' }, idea: 'Fog', genre: 'Noir', tone: 'Dry', images: 2 };
  const browser = (room = Infinity) => {
    const m = new Map<string, string>();
    return { m, getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => { m.delete(k); }, setItem: (k: string, v: string) => { if (v.length > room) throw new DOMException('full', 'QuotaExceededError'); m.set(k, v); } };
  };

  it('comes back from the browser until it is saved or thrown away', () => {
    const store = browser();
    expect(keptStoryline(store)).toBeNull();
    expect(keepStoryline(kept, true, store)).toBe(true);
    expect(keptStoryline(store)).toEqual(kept);
    expect(keepStoryline(null, true, store)).toBe(true);
    expect(keptStoryline(store)).toBeNull();
    expect(store.m.size).toBe(0);
  });

  it('never writes the text of an encrypted story into the browser, and still brings it back', () => {
    const store = browser();
    keepStoryline(kept, true, store);
    expect(keepStoryline(kept, false, store)).toBe(true);
    expect(store.m.size).toBe(0);
    expect(keptStoryline(store)).toEqual(kept);
    keepStoryline(null, false, store);
    expect(keptStoryline(store)).toBeNull();
  });

  it('says when the browser is full, and ignores a damaged copy', () => {
    const full = browser(10);
    expect(keepStoryline(kept, true, full)).toBe(false);
    expect(keptStoryline(full)).toEqual(kept);
    keepStoryline(null, true, full);
    for (const text of ['{', 'null', '{"draft":{}}', JSON.stringify({ ...kept, draft: { ...kept.draft, codex: [{ title: 'x', description: '', content: '' }] } })]) {
      const store = browser();
      keepStoryline(kept, true, store);
      store.m.set([...store.m.keys()][0]!, text);
      expect(keptStoryline(store), text).toBeNull();
    }
  });
});

describe('Phase 0 hardening & on-demand image generation', () => {
  it('RateLimiter retains active lockouts instead of wiping the table above 10,000 entries', () => {
    const limiter = new RateLimiter(3, 60_000);
    const t0 = 10_000;
    limiter.fail('attacker', t0);
    limiter.fail('attacker', t0);
    limiter.fail('attacker', t0);
    expect(limiter.blocked('attacker', t0)).toBe(true);
    for (let i = 0; i < 10_005; i++) limiter.fail(`10.0.${Math.floor(i / 256)}.${i % 256}`, t0 + 1);
    expect(limiter.blocked('attacker', t0 + 2)).toBe(true);
  });

  it('writeEnvKeys atomically updates multiple keys in one file write', async () => {
    const file = join(dir, '.env.local');
    await writeFile(file, 'PORT=5173\nCUSTOM_BASE_URL=https://old.example/v1\n', 'utf8');
    await writeEnvKeys(file, [['CUSTOM_BASE_URL', 'https://new.example/v1'], ['CUSTOM_API_KEY', 'sk-custom-999']]);
    const text = await readFile(file, 'utf8');
    expect(text).toContain('PORT=5173');
    expect(text).toContain('CUSTOM_BASE_URL=https://new.example/v1');
    expect(text).toContain('CUSTOM_API_KEY=sk-custom-999');
    expect(text).not.toContain('old.example');
  });

  it('serveStatic returns 400 on malformed percent-encoding and /api/generate-image proxies valid base64 images', async () => {
    const mockUpstream = createHttp((req, res) => {
      if (req.url === '/v1/images/generations') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ b64_json: PNG_1X1_B64 }] }));
        return;
      }
      res.writeHead(404).end();
    });
    mockUpstream.listen(0, '127.0.0.1');
    await once(mockUpstream, 'listening');
    const upPort = (mockUpstream.address() as AddressInfo).port;

    const app: Server = createApp({ distDir: 'dist', dataDir: dir });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const port = (app.address() as AddressInfo).port;
    const origin = `http://127.0.0.1:${port}`;
    try {
      const badStatic = await fetch(`${origin}/%E0%A4%A`);
      expect(badStatic.status).toBe(400);

      const imgRes = await fetch(`${origin}/api/generate-image`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ baseUrl: `http://127.0.0.1:${upPort}/v1`, apiKey: '', model: 'flux-local', prompt: 'A harbor lantern', size: '1024x1536' }),
      });
      expect(imgRes.status).toBe(200);
      const j = (await imgRes.json()) as { ok: boolean; type: string; data: string };
      expect(j.ok).toBe(true);
      expect(j.type).toBe('image/png');
      expect(j.data).toBe(PNG_1X1_B64);
    } finally {
      app.closeAllConnections();
      app.close();
      mockUpstream.closeAllConnections();
      mockUpstream.close();
    }
  });

  it('passes on why the image provider refused, without the key, and asks again without a setting the model does not know', async () => {
    const KEY = 'sk-image-provider-123456', asked: string[] = [];
    const provider = createHttp((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString(); });
      req.on('end', () => {
        asked.push(body);
        const answer = (status: number, text: string) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(text); };
        if (body.includes('"model":"blocked"')) return answer(400, JSON.stringify({ error: { message: `Your prompt was blocked by the safety system (${KEY}).`, code: 'moderation_blocked' } }));
        if (body.includes('"model":"offline"')) return answer(503, '<html><body>Bad gateway</body></html>');
        if (body.includes('response_format')) return answer(400, JSON.stringify({ error: { message: "Unknown parameter: 'response_format'." } }));
        answer(200, JSON.stringify({ data: [{ b64_json: PNG_1X1_B64 }] }));
      });
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const app: Server = createApp({ distDir: 'dist', dataDir: dir });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const origin = `http://127.0.0.1:${(app.address() as AddressInfo).port}`, real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
      if (!url.startsWith('/')) return real(url, init);
      const headers = new Headers(init.headers);
      headers.set('origin', origin);
      return real(origin + url, { ...init, headers });
    });
    try {
      const make = (model: string) => requestGenerateImage(`http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`, KEY, model, 'A harbor lantern');
      expect(await make('blocked')).toEqual({ ok: false, message: 'The image provider refused (HTTP 400): Your prompt was blocked by the safety system ([redacted]).' });
      expect(await make('offline')).toEqual({ ok: false, message: 'The image provider returned HTTP 503 without a reason. Try again later, or choose another image model.' });
      asked.length = 0;
      expect(await make('strict')).toEqual({ ok: true, type: 'image/png', data: PNG_1X1_B64 });
      expect(asked).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
      for (const s of [app, provider]) { s.closeAllConnections(); s.close(); }
    }
  });

  it('waits longer than half a minute for images, stories and updates, but not for ordinary answers', async () => {
    // 200 times faster: the answers take one minute on this clock.
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const clock = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => realTimeout(ms / 200));
    vi.stubGlobal('fetch', (_path: string, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
      const answer = { type: 'image/png', data: PNG_1X1_B64, story: { id: 's' }, version: '9.9.9', stories: [], deleted: [] };
      const timer = setTimeout(() => resolve(Response.json(answer)), 300);
      init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('signal timed out', 'TimeoutError')); });
    }));
    try {
      const [image, story, picture, update, list] = await Promise.all([
        requestGenerateImage('https://images.example/v1', '', 'slow', 'A harbor'), getPlainStory('s'), getPlainMedia('s', 'a'.repeat(32)), installUpdate(), listPlainStories(),
      ]);
      expect(image).toMatchObject({ ok: true, type: 'image/png' });
      expect(story).toMatchObject({ ok: true, story: { id: 's' } });
      expect(picture).not.toBeNull();
      expect(update).toEqual({ ok: true, version: '9.9.9' });
      expect(list.ok).toBe(false);
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
