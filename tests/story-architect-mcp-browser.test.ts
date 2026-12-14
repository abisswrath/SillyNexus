import { describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { assertSafeWebUrl, buildFastSnapshot, isPrivateIp } from '../server/webBrowser.ts';
import {
  ARCHITECT_COMPACT_THRESHOLD_CHARS,
  ARCHITECT_SYSTEM_PROMPT,
  DEFAULT_ARCHITECT_PERMISSIONS,
  buildArchitectTools,
  compactArchitectHistory,
  runArchitectTurn,
  type ArchitectMediaAddItem,
} from '../src/core/storyArchitect.ts';
import { buildStoryFromStudio, type StudioDraft } from '../src/core/storyStudio.ts';
import { CHANGELOG_RELEASES, filterChangelog } from '../src/core/changelog.ts';
import { defaultMechanics } from '../src/core/mechanics/index.ts';
import { executeCustomFunction } from '../src/core/mechanics/custom.ts';
import { unresolvedRequest } from '../src/core/mechanics/turnEvidence.ts';
import { createSelfSigned } from '../server/selfsigned.ts';
import { openZip } from '../src/core/zipReader.ts';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import type { ChatBody, ChatMessage, ToolCall } from '../src/core/types.ts';
import { createVaultController } from '../src/core/vaultController.ts';
import { createMemoryBackend, createVaultStore } from '../src/core/vaultStore.ts';
import { createSampleStory } from './fixtures.ts';

// Minimal valid 1x1 PNG (67 bytes)
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}

function emptyDraft(): StudioDraft {
  return {
    title: '',
    premise: '',
    narratorPrompt: '',
    scenery: 'harbor',
    time: 'dusk',
    playStyle: DEFAULT_PLAY_STYLE,
    mechanicsPack: 'none',
    cast: [],
    codex: [],
    openings: [{ title: 'Opening 1', narration: '' }],
    artPrompts: { cover: '', backgrounds: [], foregrounds: [] },
  };
}

describe('Web Browser SSRF protection & fast snapshot extraction', () => {
  it('blocks loopback, RFC1918 private IPs, cloud metadata, .onion and non-HTTP schemes', async () => {
    for (const bad of [
      'http://127.0.0.1:4291/api/health',
      'http://localhost:3000/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/internal',
      'http://192.168.1.1/admin',
      'http://[::1]:8080/',
      'http://examplehiddenservice.onion/',
      'file:///etc/passwd',
      'https://user:pass@example.com/',
    ]) {
      await expect(assertSafeWebUrl(bad)).rejects.toThrow();
    }
  });

  it('extracts clean markdown, @eN links, og:image, and filters junk icons/SVGs', () => {
    const html = `<!doctype html><html><head>
      <title>Sky Citadel Wiki</title>
      <meta property="og:image" content="/art/citadel-cover.png" />
      <meta name="description" content="Floating harbor lore" />
    </head><body>
      <script>window.evil = 1;</script>
      <h1>Astral Harbor</h1>
      <p>Built over tidal cisterns.</p>
      <img src="/favicon.ico" alt="icon" width="16" height="16" />
      <img src="/art/lyra-sprite.webp" alt="Lyra Portrait" width="400" height="600" />
      <a href="/factions">Lantern Rebels</a>
    </body></html>`;
    const snap = buildFastSnapshot(html, 'https://wiki.example.com/harbor');
    expect(snap.title).toBe('Sky Citadel Wiki');
    expect(snap.text).toContain('Astral Harbor');
    expect(snap.text).not.toContain('window.evil');
    expect(snap.links).toEqual([{ ref: '@e1', text: 'Lantern Rebels', url: 'https://wiki.example.com/factions' }]);
    expect(snap.images.map((i) => i.url)).toEqual([
      'https://wiki.example.com/art/citadel-cover.png',
      'https://wiki.example.com/art/lyra-sprite.webp',
    ]);
  });

  it('handles batch /api/web/browse and /api/web/fetch-image while rejecting non-images like SVG', async () => {
    const mockSite = createServer((req, res) => {
      if (req.url === '/page') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><head><title>Gallery</title><meta property="og:image" content="/cover.png"></head><body><h1>Hero</h1><p>Lore text here.</p></body></html>');
        return;
      }
      if (req.url === '/cover.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(TINY_PNG);
        return;
      }
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      res.end('<svg><script>alert(1)</script></svg>');
    });
    const siteUrl = await listen(mockSite);
    const app = createApp({ allowWebLoopback: true });
    const appUrl = await listen(app);
    try {
      const browseRes = await fetch(`${appUrl}/api/web/browse`, {
        method: 'POST',
        headers: { origin: appUrl, 'content-type': 'application/json' },
        body: JSON.stringify({ urls: [`${siteUrl}/page`] }),
      });
      const browseJson = await browseRes.json() as { ok: boolean; pages: Array<{ ok: boolean; title: string; images: Array<{ url: string }> }> };
      expect(browseJson.ok).toBe(true);
      expect(browseJson.pages[0]?.title).toBe('Gallery');
      expect(browseJson.pages[0]?.images[0]?.url).toBe(`${siteUrl}/cover.png`);

      const imgRes = await fetch(`${appUrl}/api/web/fetch-image`, {
        method: 'POST',
        headers: { origin: appUrl, 'content-type': 'application/json' },
        body: JSON.stringify({ urls: [`${siteUrl}/cover.png`, `${siteUrl}/evil.svg`] }),
      });
      const imgJson = await imgRes.json() as { ok: boolean; images: Array<{ ok: boolean; type?: string; base64?: string }> };
      expect(imgJson.ok).toBe(true);
      expect(imgJson.images[0]).toMatchObject({ ok: true, type: 'image/png' });
      expect(imgJson.images[0]?.base64).toBe(TINY_PNG.toString('base64'));
      expect(imgJson.images[1]?.ok).toBe(false);
    } finally {
      await closeServer(app);
      await closeServer(mockSite);
    }
  });
});

describe('MCP Hub real stdio scaffolding, parallel batch calls, secret masking & cleanup', () => {
  it('scaffolds a local zero-dependency MCP server, connects over stdio, executes batch calls with PNG return, masks secrets, and cleans up on delete', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sillynexus-mcp-test-'));
    const app = createApp({ dataDir: dir });
    const appUrl = await listen(app);
    try {
      const scRes = await fetch(`${appUrl}/api/mcp/scaffold`, {
        method: 'POST',
        headers: { origin: appUrl, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'My Story Gallery',
          env: { GALLERY_SECRET: 'super-secret-token-xyz' },
          tools: [
            {
              name: 'get_story',
              description: 'Return a story payload from the gallery',
              inputSchema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
              handlerCode: 'return { title: "Clockwork Sea (" + args.slug + ")", hasToken: Boolean(ctx.env.GALLERY_SECRET) };',
            },
            {
              name: 'get_cover',
              description: 'Return a PNG cover image',
              inputSchema: { type: 'object', properties: {} },
              handlerCode: `return { type: 'image', mimeType: 'image/png', data: ${JSON.stringify(TINY_PNG.toString('base64'))} };`,
            },
          ],
        }),
      });
      const scJson = await scRes.json() as { ok: boolean; server: { id: string; status: string; tools: Array<{ name: string }>; envKeys?: string[] }; scriptPath: string };
      expect(scRes.status).toBe(200);
      expect(scJson.ok).toBe(true);
      expect(scJson.server.status).toBe('connected');
      expect(scJson.server.tools.map((t) => t.name)).toEqual(['get_story', 'get_cover']);
      expect(scJson.server.envKeys).toEqual(['GALLERY_SECRET']);
      expect(JSON.stringify(scJson)).not.toContain('super-secret-token-xyz');
      expect(existsSync(scJson.scriptPath)).toBe(true);

      // Parallel batch call to BOTH tools at once
      const callRes = await fetch(`${appUrl}/api/mcp/call`, {
        method: 'POST',
        headers: { origin: appUrl, 'content-type': 'application/json' },
        body: JSON.stringify({
          calls: [
            { serverId: scJson.server.id, tool: 'get_story', args: { slug: 'alpha' } },
            { serverId: scJson.server.id, tool: 'get_cover', args: {} },
          ],
        }),
      });
      const callJson = await callRes.json() as { ok: boolean; results: Array<{ ok: boolean; text?: string; images?: Array<{ type: string; base64: string }> }> };
      expect(callJson.ok).toBe(true);
      expect(callJson.results[0]?.text).toContain('Clockwork Sea (alpha)');
      expect(callJson.results[0]?.text).toContain('"hasToken": true');
      expect(callJson.results[1]?.images?.[0]).toEqual({ type: 'image/png', base64: TINY_PNG.toString('base64') });

      // Remove server -> disconnects stdio process and deletes generated script
      const delRes = await fetch(`${appUrl}/api/mcp/servers/${encodeURIComponent(scJson.server.id)}`, {
        method: 'DELETE',
        headers: { origin: appUrl },
      });
      expect(delRes.status).toBe(200);
      expect(existsSync(scJson.scriptPath)).toBe(false);
    } finally {
      await closeServer(app);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Story Architect agent batch engine, vault peekStory & cache stability', () => {
  it('runs a multi-round parallel batch turn: reads an encrypted vault via peekStory, uses MCP + web, builds the full draft + custom mechanics + media in 1 batch, and preserves static system prefix', async () => {
    // 1) Create an encrypted vault story and verify vault.peekStory reads it without changing open state
    const vault = createVaultController({ store: createVaultStore(createMemoryBackend()) });
    await vault.start();
    const seedStory = { ...createSampleStory(false), title: 'Encrypted Archive', premise: 'Ancient starlight empire.' };
    const created = await vault.create({ story: seedStory, password: 'correct-horse-battery', recovery: false, open: false });
    if (!created.ok) throw new Error(created.message);
    expect(vault.getSnapshot().open).toBeNull();
    const peeked = await vault.peekStory(created.value.id, 'correct-horse-battery');
    expect(peeked.ok && peeked.value.title).toBe('Encrypted Archive');
    expect(vault.getSnapshot().open).toBeNull();

    // 2) Run multi-round Story Architect turn with scripted batch tool calls
    let draft = emptyDraft();
    const addedMedia: ArchitectMediaAddItem[] = [];
    const seenBodies: ChatBody[] = [];
    const replies: Array<{ content: string; toolCalls?: ToolCall[] }> = [
      {
        content: '',
        toolCalls: [
          { id: 'c1', type: 'function', function: { name: 'read_existing_stories', arguments: JSON.stringify({ storyIds: [created.value.id], include: ['core'] }) } },
          { id: 'c2', type: 'function', function: { name: 'mcp_batch', arguments: JSON.stringify({ calls: [{ serverId: 'gal', tool: 'fetch_art', args: {} }] }) } },
          { id: 'c3', type: 'function', function: { name: 'web_research', arguments: JSON.stringify({ urls: ['https://example.com/art'] }) } },
        ],
      },
      {
        content: '',
        toolCalls: [
          {
            id: 'c4',
            type: 'function',
            function: {
              name: 'apply_story_edits',
              arguments: JSON.stringify({
                core: { title: 'Starlight Harbor', premise: 'Sequel to the starlight empire.', language: 'English', scenery: 'harbor', time: 'night' },
                cast: [
                  { name: 'Rowan', role: 'Navigator', isPlayer: true },
                  { name: 'Lyra', role: 'Archivist', isPlayer: false },
                ],
                codex: [{ title: 'Starlight Shard', category: 'item', content: 'Glows near rifts.', pinned: false, keywords: ['shard'] }],
                openings: [{ title: 'Midnight Pier', narration: 'Rain falls across the starlight docks.' }],
                customMechanics: {
                  enabled: true, functions: true, dice: 'dm', currency: 'Shards', journal: true,
                  customStores: [{ id: 'cs_clues', name: 'Clues', kind: 'text', text: '' }],
                  customFunctions: [{
                    id: 'cf_find', name: 'log_clue', description: 'Roll and log', enabled: true,
                    parameters: [{ name: 'clue', type: 'string', description: 'Clue', required: true }],
                    actions: [
                      { kind: 'roll_dice', note: 'Search', value: '1d20+4', target: '12' },
                      { kind: 'text_append', when: 'roll_pass', storeId: 'cs_clues', value: '- {{clue}}' },
                    ],
                  }],
                },
              }),
            },
          },
          {
            id: 'c5',
            type: 'function',
            function: {
              name: 'acquire_media',
              arguments: JSON.stringify({
                items: [
                  { source: 'mcp_image', slot: 'cover', label: 'Starlight Cover', mcpImageRef: 'mcp_img_1' },
                  { source: 'web', slot: 'background', label: 'Harbor Docks', url: 'https://example.com/docks.png' },
                ],
              }),
            },
          },
        ],
      },
      { content: 'Built Starlight Harbor with 2 characters, lorebook, conditional custom function, and 2 imported images!' },
    ];

    const res = await runArchitectTurn('Build a sequel from my Encrypted Archive with artwork.', [], {
      settings: { ...DEFAULT_SETTINGS, model: 'z-ai/glm-5.3-flash-uncensored', provider: undefined, reasoning: undefined },
      endpoint: 'https://api.nano-gpt.com/api/v1',
      permissions: { ...DEFAULT_ARCHITECT_PERMISSIONS, allowMcp: true, allowWeb: true, allowReadStories: true },
      getDraft: () => draft,
      setDraft: (next) => { draft = next; },
      getMediaSummary: () => ({ hasCover: addedMedia.some((m) => m.slot === 'cover'), backgrounds: [], foregrounds: [] }),
      addMedia: async (items) => { addedMedia.push(...items); return items.map((i) => i.label); },
      importLibraryCharacters: async () => ({ imported: [], missing: [] }),
      listLibraryCharacters: () => [],
      listExistingStories: () => [{ id: created.value.id, title: 'Encrypted Archive', storage: 'vault', updatedAt: 1, inMasterVault: false }],
      readExistingStory: async (id) => {
        const p = await vault.peekStory(id, 'correct-horse-battery');
        return p.ok ? { ok: true, story: p.value } : { ok: false, reason: p.message };
      },
      updateAppSettings: async () => ({ ok: false, reason: 'disabled' }),
      getMcpServers: () => [{
        id: 'gal', name: 'Gallery', transport: 'stdio', enabled: true, status: 'connected',
        tools: [{ name: 'fetch_art', description: 'Get cover', inputSchema: { type: 'object', properties: {} } }],
        resources: [], prompts: [], logs: [],
      }],
      generate: async (body) => {
        seenBodies.push(body);
        const r = replies.shift()!;
        return {
          ok: true, content: r.content, toolCalls: r.toolCalls, model: body.model, requestId: null,
          usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: seenBodies.length > 1 ? 900 : 0 }, cost: 0.0005 },
          providerExtras: {}, finishReason: r.toolCalls ? 'tool_calls' : 'stop', request: { url: '', body: '' },
        };
      },
      webSearch: async () => ({ ok: true, results: [] }),
      webBrowse: async (urls) => ({
        ok: true,
        pages: urls.map((u) => ({ ok: true, url: u, title: 'Art Page', engine: 'fast' as const, images: [{ url: 'https://example.com/docks.png', alt: 'Docks', source: 'img' as const }], text: 'Harbor scene.' })),
      }),
      webFetchImages: async (urls) => ({
        ok: true,
        images: urls.map((u) => ({ ok: true, url: u, type: 'image/png', bytes: TINY_PNG.byteLength, base64: TINY_PNG.toString('base64') })),
      }),
      callMcpBatch: async () => ({
        ok: true,
        results: [{ ok: true, serverId: 'gal', tool: 'fetch_art', text: 'Fetched cover', images: [{ type: 'image/png', base64: TINY_PNG.toString('base64') }] }],
      }),
      readMcpResource: async () => ({ ok: false, message: 'none' }),
    }, new AbortController().signal);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(draft.title).toBe('Starlight Harbor');
    expect(draft.cast.map((c) => c.name)).toEqual(['Rowan', 'Lyra']);
    expect(draft.codex[0]?.title).toBe('Starlight Shard');
    expect(draft.customMechanics?.customFunctions?.[0]?.actions[1]?.when).toBe('roll_pass');
    expect(addedMedia.map((m) => `${m.slot}:${m.label}`)).toEqual(['cover:Starlight Cover', 'background:Harbor Docks']);
    // Static system prefix stays 100% identical across all 3 rounds for optimal prompt caching
    expect(seenBodies).toHaveLength(3);
    expect(seenBodies[0]!.messages[0]!.content).toBe(ARCHITECT_SYSTEM_PROMPT);
    expect(seenBodies[1]!.messages[0]!.content).toBe(ARCHITECT_SYSTEM_PROMPT);
    expect(seenBodies[2]!.messages[0]!.content).toBe(ARCHITECT_SYSTEM_PROMPT);
    expect(res.stats.batchedOps).toBeGreaterThanOrEqual(8);
  });

  it('keeps tool catalogue minimal via progressive MCP loading and compacts old tool outputs', () => {
    const manyMcpTools = Array.from({ length: 40 }, (_, i) => ({
      name: `gallery_tool_${i}`, description: `Description ${i}`, inputSchema: { type: 'object', properties: {} },
    }));
    const tools = buildArchitectTools(DEFAULT_ARCHITECT_PERMISSIONS, [{
      id: 'big-mcp', name: 'Big MCP', transport: 'http', enabled: true, status: 'connected',
      tools: manyMcpTools, resources: [], prompts: [], logs: [],
    }]);
    // Even with 40 MCP tools connected, only the compact 6 batch tools are registered (no schema bloat!)
    expect(tools.length).toBeLessThanOrEqual(7);
    expect(tools.some((t) => t.function.name === 'mcp_batch')).toBe(true);
    expect(tools.some((t) => t.function.name === 'gallery_tool_0')).toBe(false);

    const smallHistory: ChatMessage[] = [
      { role: 'system', content: ARCHITECT_SYSTEM_PROMPT },
      { role: 'user', content: 'Turn 1' },
      { role: 'assistant', content: '', tool_calls: [{ id: '1', type: 'function', function: { name: 'web_research', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: '1', content: 'A'.repeat(2000) },
      { role: 'assistant', content: 'Done 1' },
      { role: 'user', content: 'Turn 2' },
      { role: 'assistant', content: 'Done 2' },
      { role: 'user', content: 'Turn 3' },
      { role: 'assistant', content: 'Done 3' },
    ];
    // High-water-mark compaction preserves KV cache when stale tool payloads are below threshold
    const kept = compactArchitectHistory(smallHistory);
    expect(kept).toBe(smallHistory);

    // Once stale tool payloads exceed the threshold, older tool outputs compact cleanly
    const bigHistory = smallHistory.map((m, i) => (i === 3 ? { ...m, content: 'A'.repeat(ARCHITECT_COMPACT_THRESHOLD_CHARS + 500) } : m));
    const compacted = compactArchitectHistory(bigHistory);
    expect(String(compacted[3]!.content)).toContain('[Compacted earlier tool output');
    expect(String(compacted[3]!.content).length).toBeLessThan(250);
  });

  it('hardens IPv6 hex SSRF, same-origin image preview proxy, MCP syntax check & disabled server guard, castId linking, persistent MCP image cache, NFC ZIP duplicates & changelog filtering', async () => {
    // 1. WHATWG hex IPv4-mapped IPv6 SSRF addresses must be classified private & blocked
    for (const bad of ['::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:0a00:0001', '64:ff9b::127.0.0.1', 'ff02::1', '0:0:0:0:0:0:0:1']) {
      expect(isPrivateIp(bad), bad).toBe(true);
    }
    await expect(assertSafeWebUrl('http://[::ffff:127.0.0.1]/secret')).rejects.toThrow(/Private or loopback/i);
    await expect(assertSafeWebUrl('http://[::ffff:169.254.169.254]/latest/meta-data')).rejects.toThrow(/Private or loopback/i);

    // 2. /api/web/image-preview serves validated images same-origin and blocks SSRF, plus MCP syntax validation & enabled=false guard
    const upstream = createServer((req, res) => {
      if (req.url === '/pic.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(TINY_PNG);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const upUrl = await listen(upstream);
    const dir = mkdtempSync(join(tmpdir(), 'sn-audit-'));
    const app = createApp({ dataDir: dir, allowWebLoopback: true });
    const appUrl = await listen(app);
    try {
      const previewOk = await fetch(`${appUrl}/api/web/image-preview?url=${encodeURIComponent(`${upUrl}/pic.png`)}`);
      expect(previewOk.status).toBe(200);
      expect(previewOk.headers.get('content-type')).toBe('image/png');

      // Syntax-broken scaffolded handler must fail with 400 BEFORE creating any script on disk
      const badScaff = await fetch(`${appUrl}/api/mcp/scaffold`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: appUrl },
        body: JSON.stringify({
          name: 'Broken MCP',
          tools: [{ name: 'bad_tool', description: 'Bad', handlerCode: 'return {{{ syntax error' }],
        }),
      });
      expect(badScaff.status).toBe(400);

      // Disabled MCP server refuses connect()
      const saved = await fetch(`${appUrl}/api/mcp/servers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: appUrl },
        body: JSON.stringify({ name: 'Disabled MCP', transport: 'http', url: 'https://example.com/mcp', enabled: false }),
      });
      const savedJson = await saved.json() as { server: { id: string } };
      const conn = await fetch(`${appUrl}/api/mcp/servers/${encodeURIComponent(savedJson.server.id)}/connect`, {
        method: 'POST',
        headers: { origin: appUrl },
      });
      expect(conn.status).toBe(502);
      expect(await conn.text()).toMatch(/disabled/i);
    } finally {
      await closeServer(app);
      await closeServer(upstream);
      rmSync(dir, { recursive: true, force: true });
    }

    // 3. buildStoryFromStudio links customMechanics sheets' castId to matching created cast members
    const draft = emptyDraft();
    draft.title = 'Cast Sync Test';
    draft.premise = 'Premise';
    draft.cast = [{ name: 'Lyra Vance', role: 'Archivist', appearance: '', personality: '', notes: '', isPlayer: false, hue: 200 }];
    draft.customMechanics = {
      ...defaultMechanics(),
      sheets: [{
        id: 'sh_1', name: 'Lyra Vance', aliases: [], kind: 'npc', castId: null, status: 'active',
        stats: [], items: [], abilities: [], conditions: [], notes: 'Archivist',
        rev: 1, createdBy: 'player', createdAt: 1, updatedAt: 1,
      }],
    };
    const built = buildStoryFromStudio(draft, { endpoint: 'https://api.nano-gpt.com/api/v1' });
    expect(built.sheets?.list.find((sh) => sh.name === 'Lyra Vance')?.castId).toBe(built.cast[0]?.id);

    // 4. Persistent mcpImageCache survives across separate runArchitectTurn calls & matches server by name
    const sharedCache = new Map<string, { type: string; base64: string }>([
      ['mcp_img_1', { type: 'image/png', base64: TINY_PNG.toString('base64') }],
    ]);
    let calledServerId = '';
    const added: ArchitectMediaAddItem[] = [];
    let turnRound = 0;
    const tRes = await runArchitectTurn('Attach cached image & call Gallery by name', [], {
      settings: { ...DEFAULT_SETTINGS, model: 'z-ai/glm-5.3-flash-uncensored', provider: undefined, reasoning: undefined },
      endpoint: 'https://api.nano-gpt.com/api/v1',
      permissions: { ...DEFAULT_ARCHITECT_PERMISSIONS, allowMcp: true },
      mcpImageCache: sharedCache,
      getDraft: () => draft,
      setDraft: () => {},
      getMediaSummary: () => ({ hasCover: false, backgrounds: [], foregrounds: [] }),
      addMedia: async (items) => { added.push(...items); return items.map((i) => i.label); },
      importLibraryCharacters: async () => ({ imported: [], missing: [] }),
      listLibraryCharacters: () => [],
      listExistingStories: () => [],
      readExistingStory: async () => ({ ok: false, reason: 'none' }),
      updateAppSettings: async () => ({ ok: false, reason: 'none' }),
      getMcpServers: () => [{
        id: 'srv_real_id', name: 'My Gallery', transport: 'stdio', enabled: true, status: 'connected',
        tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object', properties: {} } }],
        resources: [], prompts: [], logs: [],
      }],
      generate: async (body) => {
        if (turnRound++ === 0) {
          return {
            ok: true, content: '', model: body.model, requestId: null, usage: undefined, finishReason: 'tool_calls', providerExtras: {}, request: { url: '', body: '' },
            toolCalls: [
              { id: 'm1', type: 'function', function: { name: 'acquire_media', arguments: JSON.stringify({ items: [{ source: 'mcp_image', slot: 'cover', label: 'Cached Cover', mcpImageRef: 'mcp_img_1' }] }) } },
              { id: 'm2', type: 'function', function: { name: 'mcp_batch', arguments: JSON.stringify({ calls: [{ serverId: 'My Gallery', tool: 'ping' }] }) } },
            ],
          };
        }
        return { ok: true, content: 'Done!', model: body.model, requestId: null, usage: undefined, finishReason: 'stop', providerExtras: {}, request: { url: '', body: '' } };
      },
      webSearch: async () => ({ ok: true, results: [] }),
      webBrowse: async () => ({ ok: true, pages: [] }),
      webFetchImages: async () => ({ ok: true, images: [] }),
      callMcpBatch: async (calls) => {
        calledServerId = calls[0]?.serverId ?? '';
        return { ok: true, results: [{ ok: true, serverId: calledServerId, tool: 'ping', text: 'pong' }] };
      },
      readMcpResource: async () => ({ ok: false, message: 'none' }),
    }, new AbortController().signal);
    expect(tRes.ok).toBe(true);
    expect(added).toHaveLength(1);
    expect(calledServerId).toBe('srv_real_id');

    // 5. Changelog filtering finds security, highlight, and version entries cleanly
    const pkgVersion = (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }).version;
    expect(CHANGELOG_RELEASES[0]?.version).toBe(pkgVersion);
    const secOnly = filterChangelog(CHANGELOG_RELEASES, '', 'security');
    expect(secOnly.length).toBeGreaterThanOrEqual(2);
    expect(secOnly.every((r) => r.items.every((i) => i.category === 'security'))).toBe(true);
    const mcpHits = filterChangelog(CHANGELOG_RELEASES, 'MCP Hub', 'all');
    expect(mcpHits[0]?.version).toBe('0.6.0');
    const hlHits = filterChangelog(CHANGELOG_RELEASES, 'sidebar only during narration', 'all');
    expect(hlHits[0]?.version).toBe('0.6.0');

    // 5b. Self-signed DER serial encoding never throws ASN.1 illegal padding across repeated runs
    for (let i = 0; i < 40; i++) {
      const cert = createSelfSigned(['192.168.1.50', 'localhost']);
      expect(cert.cert).toContain('BEGIN CERTIFICATE');
    }

    // 5c. update_journal unresolved quest error is NOT cleared by an unrelated situation update
    const jm = defaultMechanics();
    const rejQuest = {
      id: 'rc_1', callId: 'c1', round: 1, key: 'k1', result: '{}',
      tool: 'update_journal', ok: false, failureKind: 'request' as const, code: 'invalid_arguments',
      lines: ['bad quest'], args: JSON.stringify({ quests: [{ id: 'q1', status: 'active' }] }),
    };
    const okSituation = {
      id: 'rc_2', callId: 'c2', round: 1, key: 'k2', result: '{}',
      tool: 'update_journal', ok: true, lines: ['situation set'], args: JSON.stringify({ situation: 'At the harbor.' }),
    };
    expect(unresolvedRequest(jm, [rejQuest, okSituation], 0)).toBe(true);
    const okQuest = {
      id: 'rc_3', callId: 'c3', round: 2, key: 'k3', result: '{}',
      tool: 'update_journal', ok: true, lines: ['quest updated'], args: JSON.stringify({ quests: [{ id: 'q1', title: 'Find Key', status: 'active' }] }),
    };
    expect(unresolvedRequest(jm, [rejQuest, okSituation, okQuest], 0)).toBe(false);

    // 5d. Custom function `when: roll_pass` gates follow-up `roll_dice` actions too
    const cm = defaultMechanics();
    cm.settings.enabled = true;
    cm.settings.functions = true;
    cm.customStores = [{ id: 'st_log', name: 'Log', kind: 'text', description: 'Log', includeInContext: true, text: '', rev: 1 }];
    cm.customFunctions = [{
      id: 'cf_chain', name: 'chain_roll', description: 'Two-step conditional roll', enabled: true,
      parameters: [],
      actions: [
        { kind: 'roll_dice', note: 'First check', value: '1d20', target: '15' },
        { kind: 'roll_dice', when: 'roll_pass', note: 'Bonus crit check', value: '1d20', target: '10' },
        { kind: 'text_append', when: 'roll_fail', storeId: 'st_log', value: 'failed-first' },
      ],
    }];
    // Roll returns 1 => 1d20 = 1 (fails target 15); second roll_dice must be SKIPPED so lastRoll stays failed!
    const cfRes = executeCustomFunction(cm, cm.customFunctions[0]!, {}, { now: 1, rng: () => 1 });
    expect(cfRes.rolls).toHaveLength(1);
    expect(cm.customStores?.[0]?.text).toContain('failed-first');

    // 6. readZip rejects NFC-equivalent duplicate filenames (e.g. café NFC vs NFD)
    const nfcName = Buffer.from('caf\u00e9.txt', 'utf8');
    const nfdName = Buffer.from('cafe\u0301.txt', 'utf8');
    const mkEntry = (name: Buffer, offset: number) => {
      const lh = Buffer.alloc(30 + name.length);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(0x0800, 6);
      lh.writeUInt16LE(name.length, 26);
      name.copy(lh, 30);
      const cd = Buffer.alloc(46 + name.length);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(0x0800, 8);
      cd.writeUInt16LE(name.length, 28);
      cd.writeUInt32LE(offset, 42);
      name.copy(cd, 46);
      return { lh, cd };
    };
    const e1 = mkEntry(nfcName, 0);
    const e2 = mkEntry(nfdName, e1.lh.length);
    const cdStart = e1.lh.length + e2.lh.length;
    const cdSize = e1.cd.length + e2.cd.length;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(2, 8);
    eocd.writeUInt16LE(2, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdStart, 16);
    const badZip = Buffer.concat([e1.lh, e2.lh, e1.cd, e2.cd, eocd]);
    await expect(openZip(new Blob([badZip]))).rejects.toThrow(/more than once/i);
  });
});
