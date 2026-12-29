import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import {
  appendTelemetryEntry,
  buildTelemetryEntry,
  levelToSlider,
  sliderToLevel,
  summarizeTelemetry,
  telemetryToJsonl,
  telemetryToMarkdown,
} from '../src/core/telemetryLog.ts';
import { parseStory } from '../src/core/storage.ts';
import { createVault } from '../src/core/vaultCrypto.ts';
import { serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import type { RunRequest } from '../src/core/runTurn.ts';
import { createSampleStory } from './fixtures.ts';

function sampleRequest(promptTokens: number, cacheReadTokens: number, completionTokens: number, cost: number): RunRequest {
  return {
    purpose: 'narration',
    body: {
      model: 'z-ai/glm-5.3',
      provider: 'deepinfra-flex',
      service_tier: 'flex',
      messages: [
        { role: 'system', content: 'SECRET SYSTEM PROMPT' },
        { role: 'user', content: 'Open the hidden vault door.' },
      ],
    },
    response: {
      ok: true,
      model: 'z-ai/glm-5.3',
      content: 'The heavy bronze door swings inward.',
      reasoning: 'Check if protagonist has key.',
      finishReason: 'stop',
      requestId: 'req_123',
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        cost,
        prompt_tokens_details: { cached_tokens: cacheReadTokens },
        completion_tokens_details: { reasoning_tokens: 40 },
      },
      providerExtras: { x_nanogpt_pricing: { currency: 'USD', cost } },
      request: { url: 'https://nano-gpt.com/api/v1/chat/completions', body: '{}' },
    },
  };
}

describe('per-story telemetry & message logging', () => {
  it('preserves full call/result links on reload and excludes Sheet AI from narrator cache ratios', () => {
    const story = createSampleStory();
    const initial = sampleRequest(1000, 800, 50, 0.001);
    const clerk = { ...sampleRequest(10000, 0, 30, 0.002), purpose: 'sheets' as const };
    const final = sampleRequest(2000, 1000, 100, 0.003);
    const call = { id: 'lookup', type: 'function' as const, function: { name: 'read_codex', arguments: '{"slug":"harbor"}' } };
    final.body.messages.push({ role: 'assistant', content: '', tool_calls: [call] }, { role: 'tool', content: 'Private lore', tool_call_id: call.id });
    const opts = { label: 'Turn', kind: 'action', requests: [initial, clerk, final], wallMs: 1000, prefixHash: null, firstDiff: null };
    story.telemetryLog = [buildTelemetryEntry({ ...opts, level: 'full' })];
    const entries = parseStory(JSON.parse(JSON.stringify(story)))!.telemetryLog!;
    expect(entries[0]).toMatchObject({ cacheHitPct: 60, costUsd: 0.006, promptTokens: 13000, tokensPerSec: 150 });
    expect(entries[0]!.rounds[2]!.messages?.slice(-2)).toEqual(final.body.messages.slice(-2));
    expect(summarizeTelemetry(entries)).toMatchObject({ avgCacheHitPct: 60, requests: 3 });
    expect(JSON.stringify(buildTelemetryEntry({ ...opts, level: 'metrics' }))).not.toMatch(/Private lore|harbor/);
  });

  it('maps slider 0/1/2 cleanly to off/metrics/full', () => {
    expect([sliderToLevel(0), sliderToLevel(1), sliderToLevel(2)]).toEqual(['off', 'metrics', 'full']);
    expect([levelToSlider('off'), levelToSlider('metrics'), levelToSlider('full')]).toEqual([0, 1, 2]);
  });

  it('records strictly metrics with zero story prose at level=metrics', () => {
    const entry = buildTelemetryEntry({
      label: 'Turn',
      kind: 'action',
      level: 'metrics',
      turnId: 't_1',
      input: 'Open the hidden vault door.',
      narration: 'The heavy bronze door swings inward.',
      requests: [sampleRequest(2000, 1600, 200, 0.0025)],
      wallMs: 2000,
      prefixHash: 'abcd1234',
      firstDiff: 'messages[3] (added)',
    });
    expect(entry.cacheHitPct).toBe(80);
    expect(entry.tokensPerSec).toBe(100);
    expect(entry.costUsd).toBe(0.0025);
    expect(entry.rounds[0]).toMatchObject({ provider: 'deepinfra-flex', serviceTier: 'flex', cacheHitPct: 80 });
    expect(entry.input).toBeUndefined();
    expect(entry.narration).toBeUndefined();
    expect(entry.rounds[0]?.messages).toBeUndefined();
    expect(entry.rounds[0]?.content).toBeUndefined();
    expect(JSON.stringify(entry)).not.toContain('SECRET SYSTEM PROMPT');
    expect(JSON.stringify(entry)).not.toContain('bronze door');
  });

  it('records full prompts/replies at level=full, summarizes cache & prefix stability, and round-trips through storage', () => {
    let story = createSampleStory();
    story.telemetry = { level: 'full', persistToDisk: false, maxEntries: 50 };
    const e1 = buildTelemetryEntry({
      label: 'Turn',
      kind: 'action',
      level: 'full',
      input: 'Open the hidden vault door.',
      narration: 'The heavy bronze door swings inward.',
      requests: [sampleRequest(1000, 0, 150, 0.001)],
      wallMs: 1500,
      prefixHash: 'aaaa1111',
      firstDiff: 'nothing sent yet',
    });
    const e2 = buildTelemetryEntry({
      label: 'Continue',
      kind: 'continue',
      level: 'full',
      input: '[Continue]',
      narration: 'You step across the threshold.',
      requests: [sampleRequest(1500, 1200, 200, 0.0012)],
      wallMs: 2000,
      prefixHash: 'aaaa1111',
      firstDiff: 'messages[3] (added)',
    });
    story = appendTelemetryEntry(appendTelemetryEntry(story, e1), e2);
    const parsed = parseStory(JSON.parse(JSON.stringify(story)))!;
    expect(parsed.telemetry).toEqual({ level: 'full', persistToDisk: false, maxEntries: 50 });
    expect(parsed.telemetryLog).toHaveLength(2);
    expect(parsed.telemetryLog![0]?.rounds[0]?.messages?.[0]?.content).toBe('SECRET SYSTEM PROMPT');

    const sum = summarizeTelemetry(parsed.telemetryLog!);
    expect(sum.entries).toBe(2);
    expect(sum.prefixChanges).toBe(0);
    expect(sum.avgCacheHitPct).toBe(48); // 1200 / 2500
    expect(sum.totalCostUsd).toBeCloseTo(0.0022, 6);

    const jsonl = telemetryToJsonl(parsed.telemetryLog!);
    expect(jsonl.trim().split('\n')).toHaveLength(2);
    const md = telemetryToMarkdown(parsed, parsed.telemetryLog!);
    expect(md).toContain('# Telemetry Report');
    expect(md).toContain('Weighted cache hit:** 48%');
    expect(md).toContain('Prefix hash changes:** 0');
    expect(md).toContain('Full Message Transcripts');
  });

  it('persists opt-in JSONL logs on the server, scrubs secrets, downloads and clears cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sn-telemetry-'));
    const app = createApp({ dataDir: dir, serverApiKey: 'sk-super-secret-token-9999' });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    try {
      const post = await fetch(`${base}/api/telemetry/s_test1`, {
        method: 'POST',
        headers: { origin: base, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'tel_1', note: 'leaked sk-super-secret-token-9999 here', cacheHitPct: 85 }),
      });
      expect(post.status).toBe(200);

      const get = await fetch(`${base}/api/telemetry/s_test1`, { headers: { origin: base } });
      expect(get.status).toBe(200);
      const body = await get.text();
      expect(body).toContain('"cacheHitPct":85');
      expect(body).toContain('[redacted]');
      expect(body).not.toContain('sk-super-secret-token-9999');

      const del = await fetch(`${base}/api/telemetry/s_test1`, { method: 'DELETE', headers: { origin: base } });
      expect(del.status).toBe(200);
      const after = await fetch(`${base}/api/telemetry/s_test1`, { headers: { origin: base } });
      expect(after.status).toBe(404);
    } finally {
      app.closeAllConnections();
      await new Promise<void>((resolve) => app.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('deletes the log with its story, but not while the story is still there without a password', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sn-telemetry-'));
    const app = createApp({ dataDir: dir });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    const send = async (method: string, path: string, body?: string) =>
      (await fetch(base + path, { method, headers: { origin: base, 'content-type': 'application/json' }, body })).status;
    try {
      const story = { ...createSampleStory(false), id: 's_kept' };
      expect(await send('PUT', '/api/plain-stories/s_kept', JSON.stringify({ story }))).toBe(200);
      expect(await send('POST', '/api/telemetry/s_kept', '{"turn":1}')).toBe(200);
      // Taking the password off a story stores it without one, and then deletes the encrypted copy.
      const sealed = await createVault({ id: 's_kept', title: 'Kept', createdAt: 1, updatedAt: 2 }, JSON.stringify(story), [], 'bruma-cobre-lince-vapor', false);
      expect(await send('PUT', '/api/library/s_kept', serializeEnvelope(sealed.envelope))).toBe(200);
      expect(await send('DELETE', '/api/library/s_kept')).toBe(200);
      expect(await send('GET', '/api/telemetry/s_kept')).toBe(200);
      expect(await send('DELETE', '/api/plain-stories/s_kept')).toBe(200);
      expect(await send('GET', '/api/telemetry/s_kept')).toBe(404);
    } finally {
      app.closeAllConnections();
      await new Promise<void>((resolve) => app.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('caps in-story full message payloads to newest 20 entries while keeping numerical metrics for older turns', () => {
    let story = createSampleStory();
    story.telemetry = { level: 'full', persistToDisk: false, maxEntries: 40 };
    for (let i = 0; i < 25; i++) {
      const e = buildTelemetryEntry({
        label: `Turn ${i + 1}`,
        kind: 'action',
        level: 'full',
        input: `Prompt ${i}`,
        narration: `Reply ${i}`,
        requests: [sampleRequest(1000 + i, 800, 150, 0.001)],
        wallMs: 1200,
        prefixHash: 'aaaa1111',
        firstDiff: 'messages[3]',
      });
      story = appendTelemetryEntry(story, e);
    }
    expect(story.telemetryLog).toHaveLength(25);
    // Oldest 5 entries are slimmed to metrics while retaining exact token/cost/cache numbers
    for (let i = 0; i < 5; i++) {
      expect(story.telemetryLog![i]?.level).toBe('metrics');
      expect(story.telemetryLog![i]?.rounds[0]?.messages).toBeUndefined();
      expect(story.telemetryLog![i]?.promptTokens).toBe(1000 + i);
    }
    // Newest 20 entries keep full payloads
    for (let i = 5; i < 25; i++) {
      expect(story.telemetryLog![i]?.level).toBe('full');
      expect(story.telemetryLog![i]?.rounds[0]?.messages).toBeDefined();
    }
  });
});
