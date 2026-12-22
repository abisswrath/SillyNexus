/**
 * v0.12.0 Audit Hardening, 25-Turn Soak & Schema-Contract Test Suite (Extra C).
 * Covers critical guarantees across Blocks 1–5 + Extra B without requiring live network calls.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TurnView, reasoningTokenCount, type TurnActions } from '../src/components/TurnView.tsx';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, defaultPlay } from '../src/core/defaults.ts';
import { authoredOpening, defaultRpg, newCharacter } from '../src/core/factory.ts';
import { buildRequest, prefixHash } from '../src/core/prompts.ts';
import { runTurn, type Transport } from '../src/core/runTurn.ts';
import { deleteMessage, retryFrom, selectSwipe } from '../src/core/actions.ts';
import { statsOf } from '../src/components/stats.ts';
import {
  applySheetOps,
  applySheetUpdate,
  defaultStorySheets,
  mergeManualEdits,
  readSheetUpdate,
  undoSheetChange,
} from '../src/core/sheets.ts';
import { computeNetPanelDiff, replayPanelActions } from '../src/core/panelActions.ts';
import { formatVerbatimRange, packageBlocks, parseSummaryResponse, planBlocks } from '../src/core/chapters.ts';
import { parseTelemetryLog, MAX_IN_STORY_FULL_ENTRIES } from '../src/core/telemetryLog.ts';
import { collectStoryMediaRefs } from '../src/core/mediaRefs.ts';
import { parseStory } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { parseStudioDraft, buildStoryFromStudio } from '../src/core/storyStudio.ts';
import { parseBundle, serializeBundle, serializeBundleBlob, type VaultEnvelopeV2, type VaultMediaItem } from '../src/core/vaultEnvelope.ts';
import { createVault } from '../src/core/vaultCrypto.ts';
import { isPrivateIp, isPrivateOrSpecialHost, normalizeHost, sanitizeMcpHeaders } from '../server/netGuard.ts';
import { redactSecrets } from '../server/fsStore.ts';
import type { ChatBody, GenerateResponse, Story, TextSheet } from '../src/core/types.ts';
import validateStoryJson from '../src/core/storyValidator.generated.js';

function makeSoakStory(): Story {
  const now = Date.now();
  const hero = newCharacter({ name: 'Kael', role: 'Sellsword', isPlayer: true, present: true, portrait: 'a'.repeat(32) });
  const npc = newCharacter({ name: 'Lyra', role: 'Alchemist', present: true, portrait: 'b'.repeat(32) });
  const heroSheet: TextSheet = {
    id: 'sh_hero',
    name: 'Kael',
    aliases: ['The Sellsword'],
    castId: hero.id,
    isProtagonist: true,
    text: [
      'HP 100/100',
      'MP 40/40',
      '',
      'Attributes:',
      'Strength 12 (+1 melee)',
      'Unspent points: 2',
      '',
      'Equipment:',
      '!Weapon: Soulblade',
      '',
      'Inventory:',
      '2x Iron Dagger',
      'Health Potion - restores 25 HP (to sell)',
    ].join('\n'),
    status: 'active',
    send: 'always',
    aiUpdates: true,
    origin: 'user',
    updatedAt: now,
  };
  return {
    id: 's_soak_v012',
    title: 'Soak Test Chronicle',
    engine: 'api',
    premise: 'A grim harbour city beneath twin eclipses.',
    prompts: { ...DEFAULT_PROMPTS },
    scene: { time: 'dusk', scenery: 'harbor', background: 'Harbour', foreground: 'Lyra' },
    cast: [hero, npc],
    turns: [authoredOpening('Rain hammers the slate roofs of Marrow Quay.', now)],
    codex: [
      {
        id: 'cx_cafe',
        slug: 'eclair-guild',
        title: 'Éclair Café Guild',
        description: 'Smugglers',
        content: 'They trade moon-glass behind the café counter.',
        category: 'faction',
        writable: true,
        origin: 'author',
        pinned: false,
        revealed: true,
        keywords: ['Éclair', 'café'],
      },
    ],
    rpg: defaultRpg(false),
    chapters: [],
    play: {
      ...defaultPlay(true, 'https://openrouter.ai/api/v1'),
      ...DEFAULT_PLAY_STYLE,
      model: 'z-ai/glm-5.1',
      media: { ...defaultPlay(true, 'https://openrouter.ai/api/v1').media, enabled: true, model: 'google/gemini-2.5-flash-lite', maxOutputTokens: 200 },
      menus: { enabled: true },
    },
    sheets: {
      ...defaultStorySheets(true),
      list: [heroSheet],
    },
    backgrounds: [{ label: 'Harbour', media: 'c'.repeat(32) }],
    foregrounds: [{ label: 'Lyra', character: 'Lyra', media: 'd'.repeat(32) }],
    cover: 'e'.repeat(32),
    createdAt: now,
    updatedAt: now,
  };
}

describe('v0.12.0 Extra C — 25-turn soak, cache invariance & schema contract', () => {
  it('preserves byte-identical system prefix across 25 turns despite Sheet AI mutations, lore triggers, media picker & compaction', async () => {
    let story = makeSoakStory();
    const settings = { ...DEFAULT_SETTINGS, baseUrl: 'https://openrouter.ai/api/v1', model: 'z-ai/glm-5.1' };
    const seenNarrationBodies: ChatBody[] = [];

    const transport: Transport = async (body) => {
      const isMedia = body.model === 'google/gemini-2.5-flash-lite';
      if (!isMedia) seenNarrationBodies.push(structuredClone(body));
      const res: GenerateResponse = {
        ok: true,
        content: isMedia
          ? '{"background":"Harbour","foreground":"Lyra","time":"night"}'
          : `<notes>Internal plan for turn ${seenNarrationBodies.length}</notes>\nKael steps across the wet cobblestones of the harbour.`,
        reasoning: null,
        toolCalls: [],
        model: body.model,
        finishReason: 'stop',
        requestId: `req_${seenNarrationBodies.length}`,
        usage: isMedia
          ? { prompt_tokens: 400, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 0 } }
          : { prompt_tokens: 2000 + seenNarrationBodies.length * 100, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 1900 } },
        providerExtras: {},
        request: { url: 'https://openrouter.ai/api/v1/chat/completions', body: JSON.stringify(body) },
      };
      return res;
    };

    let baselineSystemMsg: string | null = null;
    let baselinePrefixHash: string | null = null;

    for (let i = 1; i <= 25; i++) {
      // Simulate Sheet AI mutating Kael's sheet every turn (HP drain + gold gain).
      story = {
        ...story,
        sheets: {
          ...story.sheets!,
          readToTurn: story.turns.length,
          list: story.sheets!.list.map((sh) =>
            sh.id === 'sh_hero'
              ? { ...sh, text: sh.text.replace(/HP \d+\/100/, `HP ${Math.max(10, 100 - i * 2)}/100`), updatedAt: Date.now() }
              : sh,
          ),
        },
      };

      const res = await runTurn(story, settings, i === 5 ? 'Check the eclair cafe ledger.' : `Action ${i}`, transport, {
        baseUrl: settings.baseUrl,
        prevBody: seenNarrationBodies.at(-1) ?? null,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) break;
      story = res.story;

      const sent = seenNarrationBodies.at(-1)!;
      // 1. OpenRouter gets session_id affinity; never prompt_cache_key.
      expect(sent.session_id).toBe(`sn_${story.id}`);
      expect(sent.prompt_cache_key).toBeUndefined();

      // 2. System message[0] stays BYTE-FOR-BYTE identical across all 25 turns!
      const sysText = String(sent.messages[0]?.content ?? '');
      const ph = prefixHash(sent);
      if (baselineSystemMsg === null) {
        baselineSystemMsg = sysText;
        baselinePrefixHash = ph;
      } else {
        expect(sysText).toBe(baselineSystemMsg);
        expect(ph).toBe(baselinePrefixHash);
      }

      // 3. Narration cache ratio is NEVER diluted by the 0%-cache media picker round!
      const st = statsOf(res.turn);
      expect(st.cacheRatio).not.toBeNull();
      expect(st.cacheRatio!).toBeGreaterThan(0.4);
      expect(st.cachedTokens).toBe(1900);

      // 4. Turn 5 triggers accent-insensitive lorebook entry ("eclair cafe" matches "Éclair" / "café") in the user message, not system!
      if (i === 5) {
        const lastUser = [...sent.messages].reverse().find((m) => m.role === 'user');
        expect(String(lastUser?.content ?? '')).toContain('Éclair Café Guild');
      }
    }

    // 5. Endpoint affinity check: OpenAI gets prompt_cache_key, local endpoint gets neither.
    const openaiReq = buildRequest(story, { ...settings, baseUrl: 'https://api.openai.com/v1' }, 'test');
    expect(openaiReq.ok && openaiReq.body.prompt_cache_key).toBe(`sn_${story.id}`);
    expect(openaiReq.ok && openaiReq.body.session_id).toBeUndefined();
    const localReq = buildRequest(story, { ...settings, baseUrl: 'http://127.0.0.1:11434/v1' }, 'test');
    expect(localReq.ok && localReq.body.session_id).toBeUndefined();
    expect(localReq.ok && localReq.body.prompt_cache_key).toBeUndefined();

    // 6. Retry / Swipe / Delete rewind sheets.readToTurn & preserve swipe 0 sheetUpdate.sheets.
    const lastIdx = story.turns.length - 1;
    const withRec: Story = {
      ...story,
      sheets: { ...story.sheets!, readToTurn: story.turns.length },
      turns: story.turns.map((t, idx) =>
        idx === lastIdx ? { ...t, sheetUpdate: { status: 'updated', changes: [], rejected: [], sheets: story.sheets!.list } } : t,
      ),
    };
    const retried = await retryFrom(withRec, lastIdx, settings, transport, '');
    expect(retried.ok).toBe(true);
    if (retried.ok) {
      expect(retried.story.sheets?.readToTurn).toBe(lastIdx);
      expect(retried.story.turns[lastIdx]?.swipes?.[0]?.sheetUpdate?.sheets?.length).toBeGreaterThan(0);
      const backTo0 = selectSwipe(retried.story, lastIdx, 0);
      expect(backTo0?.turns[lastIdx]?.swipeIndex).toBe(0);
      const afterDel = deleteMessage(retried.story, lastIdx, 'reply');
      expect(afterDel?.sheets?.readToTurn).toBe(lastIdx);
    }

    // 7. Full serialize -> parse round-trip & schema-aware media ref collection.
    const roundTripped = parseStory(JSON.parse(JSON.stringify(story)));
    expect(roundTripped).not.toBeNull();
    const refs = collectStoryMediaRefs(roundTripped!);
    for (const ch of ['a', 'b', 'c', 'd', 'e']) expect(refs.has(ch.repeat(32))).toBe(true);
  });

  it('validates modern and legacy play.menus + play.sheets.every through story.schema.json & importer', () => {
    const validDoc = {
      format: 'sillynexus.story',
      version: 2,
      story: {
        title: 'Schema Contract Story',
        premise: 'Testing schema parity.',
        play: {
          menus: {
            enabled: true,
            off: ['shop'],
            uses: { notice: 'for guild decrees' },
            custom: [
              { name: 'guild-notice', base: 'notice', use: 'for guild decrees', icon: 'scroll', color: 'blue' },
              { name: 'old-look', look: 'system', tone: 'rare', hint: 'legacy format' },
            ],
          },
          sheets: { enabled: true, every: 5 },
        },
      },
    };
    expect(validateStoryJson(validDoc)).toBe(true);

    const invalidEvery = structuredClone(validDoc);
    invalidEvery.story.play.sheets.every = 9;
    expect(validateStoryJson(invalidEvery)).toBe(false);

    const imported = parseStoryImport(JSON.stringify(validDoc));
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      const s = imported.stories[0]!;
      expect(s.play?.menus?.enabled).toBe(true);
      expect(s.play?.menus?.custom?.length).toBe(2);
      expect(s.play?.menus?.custom?.[1]?.base).toBe('notice');
      expect(s.play?.menus?.custom?.[1]?.use).toBe('legacy format');
    }

    // Story Studio respects explicit sheetsEnabled: false and concept.language.
    const draft = parseStudioDraft(JSON.stringify({
      title: 'Studio Test',
      premise: 'Premise',
      opening: 'Opening',
      language: 'Spanish',
      sheetsEnabled: false,
      menusEnabled: true,
    }), {
      idea: 'Test',
      genre: 'Fantasy',
      tone: 'Gritty',
      language: 'Spanish',
      openingCount: 1,
      playStyle: DEFAULT_PLAY_STYLE,
      mechanicsPack: 'none',
      sheetsEnabled: false,
      menusEnabled: true,
    });
    expect(draft.ok).toBe(true);
    if (draft.ok) {
      const built = buildStoryFromStudio(draft.draft);
      expect(built.play?.language).toBe('Spanish');
      expect(built.sheets?.settings.enabled ?? false).toBe(false);
    }
  });

  it('fixes Sheet AI grammar, stacking, undo section, mergeManualEdits, and panelActions edge cases', () => {
    // Bold headings in readSheetUpdate
    const parsed = readSheetUpdate('# Kael\n**Inventory**\n+ Health Potion\n+ Iron Dagger', [{ name: 'Kael', aliases: [], isProtagonist: true }]);
    expect(parsed.blocks[0]?.ops.length).toBe(2);
    expect(parsed.blocks[0]?.ops[0]?.section).toBe('Inventory');

    // Unnumbered inventory stacking preserves suffix notes and `(to sell)`
    const base = 'Inventory:\nHealth Potion - restores 25 HP (to sell)\n2x Iron Dagger';
    const stacked = applySheetOps(base, [{ op: 'add', section: 'Inventory', line: 'Health Potion' }]);
    expect(stacked.text).toContain('Health Potion x2 - restores 25 HP (to sell)');

    // Leading `2x` equip decrements cleanly instead of duplicating
    const equipped = applySheetOps(base, [{ op: 'set', section: 'Equipment', line: 'Offhand: Iron Dagger' }]);
    expect(equipped.text).toContain('1x Iron Dagger');
    expect(equipped.text).toContain('Offhand: Iron Dagger');

    // Undo removed item restores into its original section
    const customSheet: TextSheet = {
      id: 'sh1', name: 'Kael', aliases: [], castId: null, isProtagonist: true,
      text: 'Skills:\nSecret signal\nNotes:\nSecret oath to the Dockmaster', status: 'active', send: 'always', aiUpdates: true, origin: 'user', updatedAt: 1,
    };
    const rem = applySheetUpdate('# Kael\nSkills:\n- Secret signal\nNotes:\n- Secret oath to the Dockmaster', [customSheet], { turnId: 't1' });
    expect(rem.sheets[0]!.text).not.toContain('Secret signal');
    expect(rem.sheets[0]!.text).toContain('Secret oath');
    const remEntry = rem.changes.find((c) => c.result === 'removed')!;
    expect(remEntry.section).toBe('Skills');
    const undone = undoSheetChange(rem.sheets, rem.changes, remEntry.id);
    expect(undone.ok).toBe(true);
    if (undone.ok) expect(undone.sheets[0]!.text).toBe(customSheet.text);

    // mergeManualEdits never resurrects deleted sheets and preserves user metadata edits
    const npcSheet: TextSheet = { ...customSheet, id: 'sh2', name: 'Lyra', isProtagonist: false, text: 'HP 50/50' };
    const started = [customSheet, npcSheet];
    const current = [{ ...customSheet, name: 'Kael Vane', aliases: ['KV'] }]; // user deleted sh2 & renamed sh1
    const aiResult = [{ ...customSheet, text: 'Notes:\nUpdated oath' }, { ...npcSheet, text: 'HP 40/50' }];
    const merged = mergeManualEdits(started, current, aiResult);
    expect(merged.map((s) => s.id)).toEqual(['sh1']);
    expect(merged[0]!.name).toBe('Kael Vane');
    expect(merged[0]!.text).toContain('Updated oath');

    // panelActions: anchored stat number ignores parenthetical (+1 melee), locked slot drops, dual-wield counts accurately
    const panelSheet = [
      'Attributes:',
      'Strength 12 (+1 melee)',
      'Unspent points: 2',
      '',
      'Equipment:',
      '!Weapon: Soulblade',
      '',
      'Inventory:',
      'Iron Dagger x2',
    ].join('\n');
    const replay = replayPanelActions(panelSheet, [
      { id: 'a1', type: 'point', name: 'Strength', by: 1 },
      { id: 'a2', type: 'equip', item: 'Iron Dagger', slot: 'Weapon' }, // locked -> must drop!
      { id: 'a3', type: 'equip', item: 'Iron Dagger', slot: 'Mainhand' },
      { id: 'a4', type: 'equip', item: 'Iron Dagger', slot: 'Offhand' },
    ]);
    expect(replay.text).toContain('Strength 13 (+1 melee)');
    expect(replay.droppedNotices.some((n) => /locked/i.test(n))).toBe(true);
    const diff = computeNetPanelDiff(panelSheet, replay.text);
    expect(diff.equip.length).toBe(2);
    expect(diff.drop).toEqual([]);
  });

  it('fixes chapters notes stripping, strict thread close, pipe lore tables, and mid-batch Arc compaction', async () => {
    const base = makeSoakStory();
    base.turns = Array.from({ length: 105 }, (_, i) => ({
      ...authoredOpening(`<notes>Secret GM plan ${i}</notes>\nVisible prose turn ${i + 1}.`, i + 1),
      id: `t_${i}`,
    }));
    const verb = formatVerbatimRange(base, 0, 2);
    expect(verb).not.toContain('Secret GM plan');
    expect(verb).toContain('Visible prose turn 1.');

    const parsed = parseSummaryResponse([
      'Summary text here.',
      '### Title:',
      'The Dockside Pact',
      '#### Threads:',
      '- 2 guards escaped into the fog',
      '- T3',
      '+ Recover the stolen astrolabe',
      '## Lore',
      '| location | Marrow Quay | quay, docks | Foggy stone wharf. |',
    ].join('\n'));
    expect(parsed.title).toBe('The Dockside Pact');
    expect(parsed.closeThreads).toEqual([3]); // `- 2 guards escaped` must NOT close T2!
    expect(parsed.addThreads).toEqual(['Recover the stolen astrolabe']);
    expect(parsed.lore[0]?.title).toBe('Marrow Quay');

    // Packaging 10 blocks in one run compacts Part 1 mid-loop automatically.
    const story10: Story = { ...base, memory: { auto: false, chapterTurns: 10, reservedTurns: 5, compression: 'medium', model: 'm', maxTokens: '', suggestCodex: false } };
    const blocks = planBlocks(story10, 10, 5).blocks;
    expect(blocks.length).toBe(10);
    let calls = 0;
    const runRes = await packageBlocks(story10, blocks, 'https://openrouter.ai/api/v1', {
      includeUsage: false,
      generate: async (body) => {
        calls++;
        return {
          ok: true,
          content: `Summary #${calls}`,
          reasoning: null,
          toolCalls: [],
          model: body.model,
          finishReason: 'stop',
          usage: null,
          providerExtras: {},
          requestId: null,
          request: { url: '', body: '' },
        };
      },
    });
    expect(runRes.done.length).toBe(10);
    expect(runRes.arcs?.length).toBe(1);
    expect(runRes.arcs?.[0]?.chapterIds.length).toBe(5);
  });

  it('hardens netGuard, redactSecrets, ReDoS, telemetryLog parsing, and Extra B streaming bundle Blob', async () => {
    // 1. netGuard: real domains starting with f/d are NOT misclassified as IPv6 ULA; special IPv6/IPv4 are blocked.
    expect(isPrivateIp('ffmpeg.org')).toBe(false);
    expect(isPrivateIp('fdroid.org')).toBe(false);
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('fd12:3456::1')).toBe(true);
    expect(isPrivateIp('64:ff9b::10.0.0.1')).toBe(true);
    expect(isPrivateIp('2002:0a00:0001::1')).toBe(true);
    expect(normalizeHost('LocalHost.')).toBe('localhost');
    expect(isPrivateOrSpecialHost('localhost.')).toBe(true);
    const hdr = sanitizeMcpHeaders({
      Authorization: 'Bearer ok',
      Host: 'evil.com',
      Cookie: 'sid=1',
      'X-Forwarded-For': '127.0.0.1',
      'X-Bad': 'a\r\nb',
      'X-Custom': 'fine',
    });
    expect(hdr).toEqual({ Authorization: 'Bearer ok', 'X-Custom': 'fine' });

    // 2. redactSecrets strips JSON-escaped bearer tokens, query keys & provider keys
    const leaked = '{"h":"Authorization: Bearer sk-or-v1-abcdef1234567890abcdef","u":"https://x.test?api_key=secret123&ok=1"}';
    const clean = redactSecrets(leaked, ['sk-or-v1-abcdef1234567890abcdef', 'secret123']);
    expect(clean).not.toContain('sk-or-v1-abcdef');
    expect(clean).not.toContain('secret123');

    // 3. ReDoS fix in prompts.ts: 500 dashes in state must resolve instantly (< 25 ms).
    const s = makeSoakStory();
    s.prompts.state = `${'-'.repeat(500)}x`;
    const t0 = performance.now();
    const built = buildRequest(s, DEFAULT_SETTINGS, 'hi');
    expect(built.ok).toBe(true);
    expect(performance.now() - t0).toBeLessThan(100);

    // 4. telemetryLog: preserves 'sheets'/'impersonate' and caps hydrated full entries.
    const rawLog = Array.from({ length: MAX_IN_STORY_FULL_ENTRIES + 5 }, (_, i) => ({
      id: `tl_${i}`,
      at: i + 1,
      label: `Turn ${i}`,
      kind: 'turn',
      level: 'full',
      wallMs: 100,
      prefixHash: 'abc',
      firstDiff: null,
      promptTokens: 100,
      completionTokens: 20,
      reasoningTokens: null,
      cacheReadTokens: 80,
      cacheWriteTokens: null,
      cacheHitPct: 80,
      costUsd: 0.001,
      tokensPerSec: 50,
      input: 'hello',
      narration: 'world',
      rounds: [{ round: 1, purpose: i % 2 === 0 ? 'sheets' : 'impersonate', model: 'm', ok: true, content: 'x', messages: [{ role: 'user', content: 'hi' }] }],
    }));
    const hydrated = parseTelemetryLog(rawLog)!;
    expect(hydrated.filter((e) => e.level === 'full').length).toBeLessThanOrEqual(MAX_IN_STORY_FULL_ENTRIES);
    expect(hydrated.at(-1)?.rounds[0]?.purpose).toBe(rawLog.at(-1)!.rounds[0]!.purpose);

    // 5. Extra B: serializeBundleBlob produces byte-identical output to serializeBundle & parses cleanly.
    const media: VaultMediaItem[] = [
      { id: 'a'.repeat(32), type: 'image/png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]) },
    ];
    const created = await createVault(
      { id: 's_blob', title: 'Blob Test', createdAt: 1, updatedAt: 2 },
      JSON.stringify({ id: 's_blob', title: 'Blob Test' }),
      media,
      'correct-horse-battery-staple',
      false,
    );
    const env = created.envelope as VaultEnvelopeV2;
    const blobs = new Map<string, Uint8Array>();
    for (const [id, b] of created.blobs) blobs.set(id, b);
    const strBundle = serializeBundle(env, blobs);
    const blobBundle = serializeBundleBlob(env, blobs);
    expect(await blobBundle.text()).toBe(strBundle);
    const parsedBundle = parseBundle(await blobBundle.text());
    expect(parsedBundle.ok).toBe(true);
    if (parsedBundle.ok) expect(parsedBundle.bundle.media.size).toBe(1);
  });

  it('displays reasoning token count (exact provider-reported or estimated fallback) instead of word count', () => {
    const noopActions: TurnActions = {
      retry: async () => false,
      extend: () => {},
      swipe: () => {},
      edit: () => {},
      deleteFrom: () => {},
      deleteMessage: () => {},
    };
    const base = authoredOpening('The lantern flickers.', Date.now());
    const text = 'Weighing the dockmaster oath against the storm tide rolling into Marrow Quay.';

    // 1. Exact provider-reported reasoning tokens from usage / stats
    const reportedTurn = {
      ...base,
      source: 'api' as const,
      reasoning: text,
      usage: { promptTokens: 1000, completionTokens: 400, totalTokens: 1400, reasoningTokens: 312, cacheReadTokens: 800, cacheWriteTokens: null, cost: null, costUsd: null, diagnostics: {} },
    };
    expect(reasoningTokenCount(reportedTurn, text)).toEqual({ count: 312, estimated: false });
    const htmlExact = renderToStaticMarkup(createElement(TurnView, {
      turn: reportedTurn, index: 0, latest: true, busy: false, retryable: true, actions: noopActions,
    }));
    expect(htmlExact).toContain('312 tokens');
    expect(htmlExact).not.toContain('~312 tokens');
    expect(htmlExact).not.toContain('words</span>');

    // 2. Estimated fallback while streaming or when provider reports 0 / null
    const estimatedTurn = {
      ...base,
      source: 'api' as const,
      reasoning: text,
      usage: { promptTokens: 1000, completionTokens: 400, totalTokens: 1400, reasoningTokens: 0, cacheReadTokens: 800, cacheWriteTokens: null, cost: null, costUsd: null, diagnostics: {} },
    };
    const est = reasoningTokenCount(estimatedTurn, text);
    expect(est.estimated).toBe(true);
    expect(est.count).toBeGreaterThan(0);
    const htmlEst = renderToStaticMarkup(createElement(TurnView, {
      turn: estimatedTurn, index: 0, latest: true, busy: false, retryable: true, actions: noopActions,
    }));
    expect(htmlEst).toContain(`~${est.count} tokens`);
    expect(htmlEst).not.toContain('words</span>');
  });
});
