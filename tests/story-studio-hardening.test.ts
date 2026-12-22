import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer as createHttp } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { RateLimiter } from '../server/auth.ts';
import { writeEnvKeys } from '../server/envfile.ts';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { STUDIO_BLUEPRINTS, buildStoryFromStudio, buildStudioRequest, parseStudioDraft } from '../src/core/storyStudio.ts';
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
});
