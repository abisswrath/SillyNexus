import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatBody, GenerateOk } from '../src/core/types.ts';
import { createSampleStory, makeScriptedTransport } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { parseSave, serializeSave } from '../src/core/storage.ts';
import { buildRequest, firstDiff, prefixHash } from '../src/core/prompts.ts';
import { canUndo, runTurn, undoLast } from '../src/core/runTurn.ts';
import type { Transport } from '../src/core/runTurn.ts';
import { sniffImage } from '../src/core/media.ts';
import { normalizeUsage } from '../src/core/usage.ts';
import { createApp } from '../server/app.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'm1', provider: undefined, reasoning: undefined };
const reply = (content: string, usage: unknown = null): GenerateOk => ({
  ok: true,
  content,
  usage,
  providerExtras: {},
  requestId: null,
  model: 'm1',
  finishReason: 'stop',
  request: { url: 'mock://', body: '' },
});

describe('save migration v1 → v2', () => {
  it('upgrades a v1 save with defaults for new fields and strips the volatile scene from context', () => {
    const v1 = {
      format: 'sillynexus.save',
      version: 1,
      stories: [
        {
          title: 'Old tale',
          premise: 'p',
          prompts: { context: '# {{title}}\n\n## Scene\n{{scene}}\n\n## Cast\n{{cast}}' },
          scene: { location: 'Pier', time: 'night', scenery: 'harbor', situation: 's' },
          cast: [{ name: 'Ann', role: 'r', present: true, hue: 10 }],
          turns: [{ kind: 'action', input: 'look', narration: 'You look.', source: 'api' }],
        },
      ],
    };
    const res = parseSave(JSON.stringify(v1));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const s = res.stories[0]!;
    expect(s.prompts.context).not.toContain('{{scene}}');
    expect(s.prompts.context).toContain('{{cast}}');
    expect(s.codex).toEqual([]);
    expect(s.chapters).toEqual([]);
    expect('world' in s).toBe(false);
    expect(s.rpg.enabled).toBe(false);
    expect('tools' in s).toBe(false);
    expect(s.cast[0]!.sheet.stats).toEqual([]);
    expect(s.turns[0]!.toolEvents).toEqual([]);
    expect(s.turns[0]!.exchange).toEqual([]);
    const again = parseSave(serializeSave(res.stories));
    expect(again.ok && again.stories[0]!.title).toBe('Old tale');
    expect(JSON.parse(serializeSave(res.stories)).version).toBe(2);
  });
  it('rejects unknown versions', () => {
    expect(parseSave(JSON.stringify({ format: 'sillynexus.save', version: 3, stories: [{}] })).ok).toBe(false);
  });
});

describe('cache-ordered prompt', () => {
  it('keeps the prefix byte-stable across consecutive turns; only the tail differs', async () => {
    const s = createSampleStory();
    const a = buildRequest(s, settings, 'I look around.');
    if (!a.ok) throw new Error(a.reason);
    const res = await runTurn(s, settings, 'I look around.', makeScriptedTransport('I look around.', 1));
    if (!res.ok) throw new Error('turn failed');
    const b = buildRequest(res.story, settings, 'I wait and listen.');
    if (!b.ok) throw new Error(b.reason);
    expect(prefixHash(b.body)).toBe(prefixHash(a.body));
    expect('tools' in b.body).toBe(false);
    expect(b.body.messages[0]).toEqual(a.body.messages[0]);
    const prior = a.body.messages.slice(0, -1);
    expect(b.body.messages.slice(0, prior.length)).toEqual(prior);
    const d = firstDiff(a.body, b.body);
    expect(d).toMatch(new RegExp(`^messages\\[${prior.length}\\]`));
    expect(firstDiff(a.body, a.body)).toBe('identical');
    expect(firstDiff(a.body, { ...a.body, model: 'm2' })).toBe('model');
  });
});

describe('one narration generation per action', () => {
  it('sends one tool-free request, commits its prose and ignores a provider call response', async () => {
    const s = createSampleStory();
    const bodies: ChatBody[] = [];
    const t: Transport = async (body) => {
      bodies.push(body);
      return { ...reply('The rope holds.', { prompt_tokens: 140, completion_tokens: 10, cost: 0.003 }), toolCalls: [{ id: 'c1', type: 'function', function: { name: 'roll_dice', arguments: '{}' } }] } as GenerateOk;
    };
    const res = await runTurn(s, settings, 'I climb.', t);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(bodies.length).toBe(1);
    expect('tools' in bodies[0]!).toBe(false);
    expect('tool_choice' in bodies[0]!).toBe(false);
    expect(bodies[0]!.messages.every((m) => m.role !== ('tool' as string))).toBe(true);
    expect(res.turn.narration).toBe('The rope holds.');
    expect(res.turn.toolEvents).toEqual([]);
    expect(res.turn.exchange).toEqual([]);
    expect(res.turn.rounds.length).toBe(1);
    expect(res.turn.usage?.cost).toBeCloseTo(0.003);
  });
  it('an empty or whitespace response is an error, not another round', async () => {
    let n = 0;
    const res = await runTurn(createSampleStory(), settings, 'go', async () => {
      n++;
      return reply('   ');
    });
    expect(res.ok).toBe(false);
    expect(n).toBe(1);
  });
  it('abort commits nothing', async () => {
    const s = createSampleStory();
    const snapshot = JSON.stringify(s);
    const res = await runTurn(s, settings, 'go', async () => ({ aborted: true }));
    expect(res).toMatchObject({ ok: false, aborted: true });
    expect(JSON.stringify(s)).toBe(snapshot);
  });
});

describe('undo', () => {
  it('restores the pre-turn snapshot', async () => {
    const s = createSampleStory();
    const res = await runTurn(s, settings, 'I attack the shadow near the lantern.', makeScriptedTransport('I attack the shadow near the lantern.', 1));
    if (!res.ok) throw new Error('turn failed');
    expect(res.story.turns.length).toBe(s.turns.length + 1);
    expect(canUndo(res.story)).toBe(true);
    const back = undoLast(res.story)!;
    expect(back.turns.length).toBe(s.turns.length);
    expect(back.cast).toEqual(s.cast);
  });
});

describe('usage', () => {
  it('passes provider cost and cache numbers through, unknown stays null', () => {
    const u = normalizeUsage({ prompt_tokens: 10, completion_tokens: 2, cost: 0.5, prompt_tokens_details: { cached_tokens: 8 } }, {});
    expect(u?.cost).toBe(0.5);
    expect(u?.cacheReadTokens).toBe(8);
    expect(normalizeUsage({ prompt_tokens: 10 }, {})?.cost).toBeNull();
    expect(normalizeUsage(null, null)).toBeNull();
    expect(normalizeUsage({ prompt_tokens: 3 }, null)?.promptTokens).toBe(3);
  });
});

describe('media magic bytes', () => {
  it('identifies images by bytes only', () => {
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toEqual({ ok: true, type: 'image/png' });
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ ok: true, type: 'image/jpeg' });
    expect(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toEqual({ ok: true, type: 'image/webp' });
    expect(sniffImage(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toEqual({ ok: true, type: 'image/gif' });
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')).ok).toBe(false);
    expect(sniffImage(new Uint8Array()).ok).toBe(false);
  });
});

async function listen(s: Server): Promise<number> {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return (s.address() as AddressInfo).port;
}

async function withProxy(handler: (body: string, res: ServerResponse) => void, fn: (app: number, up: number) => Promise<void>, distDir = 'dist') {
  const up = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => handler(Buffer.concat(chunks).toString(), res));
  });
  const app = createApp({ upstreamTimeoutMs: 5000, distDir });
  const upPort = await listen(up);
  const appPort = await listen(app);
  try {
    await fn(appPort, upPort);
  } finally {
    up.closeAllConnections();
    app.closeAllConnections();
    up.close();
    app.close();
  }
}

const post = (port: number, payload: unknown) =>
  fetch(`http://127.0.0.1:${port}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify(payload),
  });

describe('proxy transport (mocked T1)', () => {
  const okBody = { model: 'm1', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], include_usage: true };
  it('forwards a narration request verbatim and passes usage.cost, with no toolCalls in the reply', async () => {
    let seen = '';
    await withProxy(
      (b, res) => {
        seen = b;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ model: 'm1', choices: [{ message: { content: 'Prose.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 4, cost: 0.0042 } }));
      },
      async (app, up) => {
        const j = (await (await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body: okBody })).json()) as Record<string, any>;
        expect(j.ok).toBe(true);
        expect(seen).toBe(JSON.stringify(okBody));
        expect(j.content).toBe('Prose.');
        expect(j.toolCalls).toBeUndefined();
        expect(j.usage.cost).toBe(0.0042);
      },
    );
  });
  it('rejects malformed or unoffered tool fields before contacting the provider', async () => {
    let hits = 0;
    const tool = { type: 'function', function: { name: 'x', description: 'd', parameters: { type: 'object' } } };
    const bad = [
      { ...okBody, tools: Array(33).fill(tool) },
      { ...okBody, tool_choice: 'auto' },
      { ...okBody, parallel_tool_calls: true },
      { ...okBody, messages: [...okBody.messages, { role: 'tool', tool_call_id: 'c1', content: 'x' }] },
      { ...okBody, messages: [{ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: '{}' } }] }] },
      { ...okBody, messages: [{ role: 'user', content: 'x', extra: 1 }] },
      { ...okBody, messages: [{ role: 'user', content: null }] },
    ];
    await withProxy(
      (_b, res) => {
        hits++;
        res.end('{}');
      },
      async (app, up) => {
        for (const body of bad) {
          const r = await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body });
          expect(r.status).toBe(400);
        }
      },
    );
    expect(hits).toBe(0);
  });
  it('reports a provider reply without narration as empty_response, not a call', async () => {
    await withProxy(
      (_b, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ model: 'm1', choices: [{ message: { content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'x', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }));
      },
      async (app, up) => {
        const r = await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body: okBody });
        expect(r.status).toBe(502);
        const j = (await r.json()) as Record<string, any>;
        expect(j.ok).toBe(false);
      },
    );
  });
  it('serves a CSP that allows blob: images', async () => {
    // Independent of a real build: `check` runs tests before `vite build`.
    const dist = mkdtempSync(join(tmpdir(), 'sn-dist-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>t</title>');
    try {
      await withProxy(
        (_b, res) => res.end(),
        async (app) => {
          const r = await fetch(`http://127.0.0.1:${app}/`);
          expect(r.status).toBe(200);
          const csp = r.headers.get('content-security-policy') ?? '';
          expect(csp).toMatch(/img-src[^;]*blob:/);
          expect(csp).toContain("connect-src 'self'");
        },
        dist,
      );
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });
});
