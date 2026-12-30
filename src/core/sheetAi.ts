/**
 * Background Sheet AI updater (phase 2: ACT-1..30).
 * Reads the newest passage (up to 5 turns / 40,000 chars per request) with a cheap model
 * and applies free-text diffs cleanly without blocking reading or touching narration.
 */
import type { ChatBody, GenerateResponse, ProviderChoice, SheetReadPart, SheetUpdateRecord, Story, StorySheets, TextSheet, Turn } from './types.ts';
import type { ModelDescriptor } from './models.ts';
import type { ProviderDiscovery } from './providers.ts';
import type { RunRequest, TransportResult } from './runTurn.ts';
import type { SpendRequest } from './spend.ts';
import { DEFAULT_MEDIA_MODEL } from './defaults.ts';
import { localKeyApplies } from './endpoint.ts';
import { fnv1a } from './ids.ts';
import { expandMacros, namesIn } from './macros.ts';
import { storyOnConnection } from './modelChoice.ts';
import { MENU_VALUES, passageMenus } from './menus.ts';
import { splitThinking, visibleProseOnly, visibleTurnText } from './notes.ts';
import { auxiliaryCast, profileMode } from './contextSettings.ts';
import { mentionFinder } from './lore.ts';
import { storyDirectory } from './sceneCast.ts';
import { estimateTokens, render } from './prompts.ts';
import { backgroundStream, providerParameter } from './providers.ts';
import { reasoningParameters } from './reasoning.ts';
import { normalizeUsage } from './usage.ts';
import {
  applySheetUpdate,
  findSheetByName,
  mentionedCast,
  sheetContextText,
  sheetSections,
  sheetTriggered,
  mergeManualEdits,
  MAX_UPDATE_LINE_CHARS,
  SHEET_FORMAT,
  SHEET_SECTIONS,
  type ApplyUpdateResult,
  type SheetEditScope,
} from './sheets.ts';
import { fold } from './lines.ts';

/** Models that think first often need more than a minute. The player can stop it at any time. */
export const SHEET_AI_TIMEOUT_MS = 300_000;
/** Thinking counts toward this limit, so a thinking model needs far more than the few rows it answers with. */
export const SHEET_AI_DEFAULT_MAX_TOKENS = 8192;
export const MAX_BATCH_TURNS = 5;
export const MAX_BATCH_CHARS = 40_000;
/** Of the premise. The pinned rules of the Codex go whole. */
const MAX_PREMISE_CHARS = 8_000;
const MAX_PROFILE_CHARS = 1_200;
const MAX_PROFILES = 5;

export function sheetAiModel(story: Story, endpoint: string, fallbackModel = ''): string {
  const here = storyOnConnection(story, endpoint);
  const own = here.sheets?.settings.model.trim() ?? '';
  if (own === DEFAULT_MEDIA_MODEL && !localKeyApplies(endpoint)) {
    return here.play?.model.trim() || fallbackModel.trim();
  }
  return own || here.play?.model.trim() || fallbackModel.trim();
}

export interface PendingBatchPlan {
  fromTurn: number;
  toTurn: number;
  waitingTurns: number;
  /** Number of requests needed if reading everything waiting right now. */
  requestsNeeded: number;
  /** True when >5 turns accumulated and auto-run should ask before firing (ACT-7). */
  needsConfirm: boolean;
}

/** Formats one turn for PASSAGE (ACT-11, ACT-13, ACT-14). `extensionOnly`: what Extend added to a reply that was already read. */
export function formatPassageTurn(turn: Turn, oneBasedIndex: number, extensionOnly?: string): string {
  const lines = [`[Turn ${oneBasedIndex}]`];
  if (extensionOnly !== undefined) {
    lines.push('Player: (asked for more of this reply; what came before is already recorded)');
  } else if (turn.kind === 'continue') {
    lines.push('Player: (asked the narrator to continue)');
  } else if (turn.kind === 'action' && turn.input.trim()) {
    lines.push(`Player: ${turn.input.trim()}`);
  }
  const narr = visibleProseOnly(extensionOnly ?? turn.narration).trim();
  if (narr) lines.push(`${extensionOnly !== undefined ? 'Narration (continued)' : 'Narration'}: ${narr}`);
  return lines.join('\n');
}

/** What the sheets know of a reply once they have read it as it is now. */
export function readPartOf(turn: Turn): SheetReadPart {
  const text = visibleProseOnly(turn.narration).trimEnd();
  return { chars: text.length, hash: fnv1a(text) };
}

/** The prose that follows the part already read. Undefined when this is no longer the passage that was read. */
function unreadPart(turn: Turn, read: SheetReadPart | undefined): string | undefined {
  const text = visibleProseOnly(turn.narration);
  return read && fnv1a(text.slice(0, read.chars)) === read.hash ? text.slice(read.chars).trim() : undefined;
}

/** How far the sheets have read once an update made from `read` is saved in `now`. Extend may have added to its last reply meanwhile. */
export function sheetsReadTo(read: Story, now: Story, toTurn: number): Pick<StorySheets, 'readToTurn' | 'readPart'> {
  const last = read.turns[toTurn - 1], index = now.turns.findIndex((t) => t.id === last?.id);
  const done = now.sheets?.readToTurn ?? 0;
  if (!last || index < 0 || done > index) return { readToTurn: Math.max(done, Math.min(toTurn, now.turns.length)), readPart: undefined };
  const readPart = readPartOf(last);
  return unreadPart(now.turns[index]!, readPart) ? { readToTurn: index, readPart } : { readToTurn: index + 1, readPart: undefined };
}

export function planPendingSheets(story: Story): PendingBatchPlan {
  const st = story.sheets;
  const total = story.turns.length;
  let from = st?.settings.updates === 'direct' ? total : Math.min(st?.readToTurn ?? total, total);
  // What Extend added was edited out again.
  if (from < total && unreadPart(story.turns[from]!, st?.readPart) === '') from++;
  const waiting = Math.max(0, total - from);
  if (waiting === 0) return { fromTurn: total, toTurn: total, waitingTurns: 0, requestsNeeded: 0, needsConfirm: false };

  let to = from;
  let chars = 0;
  while (to < total && to - from < MAX_BATCH_TURNS) {
    const chunk = formatPassageTurn(story.turns[to]!, to + 1);
    if (to > from && chars + chunk.length > MAX_BATCH_CHARS) break;
    chars += chunk.length;
    to++;
  }
  const requestsNeeded = Math.max(1, Math.ceil(waiting / MAX_BATCH_TURNS));
  return {
    fromTurn: from,
    toTurn: to,
    waitingTurns: waiting,
    requestsNeeded,
    needsConfirm: waiting > MAX_BATCH_TURNS,
  };
}

/** Starts `next` once no update is running, in the same step as the last check. Nothing starts after an update the player stopped. */
export async function afterUpdate(running: () => { job: Promise<unknown>; signal?: AbortSignal } | null, next: () => Promise<void>): Promise<void> {
  for (let now = running(); now; now = running()) {
    await now.job.catch(() => undefined);
    if (now.signal?.aborted) return;
  }
  return next();
}

/** True when automatic Sheet AI should fire after the current reply (ACT-5, ACT-7, ACT-8). */
export function shouldAutoRunSheetAi(story: Story): boolean {
  const st = story.sheets;
  if (!st?.settings.enabled) return false;
  if (st.settings.updates === 'manual' || st.settings.updates === 'narrator' || st.settings.updates === 'direct') return false;
  const plan = planPendingSheets(story);
  if (plan.waitingTurns === 0 || plan.needsConfirm) return false;
  // ACT-8: A standalone authored opening waits for the first real reply.
  if (story.turns.length === 1 && story.turns[0]!.source === 'author' && story.turns[0]!.kind === 'opening') return false;
  if (st.settings.updates === 'interval') {
    const every = Math.max(2, Math.min(5, Math.floor(st.settings.every || 3)));
    return plan.waitingTurns >= every;
  }
  return true;
}

function renderSheetTurn(template: string, values: Record<string, string>): string {
  // Identify headings before substitution: a sheet or passage may itself contain a line like WORLD.
  const headings = new Set(['STORY SO FAR', 'WORLD', 'SHEETS', 'PROFILES', 'ALREADY RECORDED', 'PASSAGE']);
  const blocks: Array<{ head: string; body: string[] }> = [{ head: '', body: [] }];
  for (const line of template.split('\n')) {
    if (headings.has(line.trim())) {
      blocks.push({ head: line.trim(), body: [] });
    } else blocks.at(-1)!.body.push(line);
  }
  return blocks
    .map(({ head, body }) => {
      const text = render(body.join('\n'), values).trim();
      return head && text ? `${head}\n${text}` : text;
    })
    .filter(Boolean).join('\n\n');
}

export type SheetBuildResult =
  | { ok: true; body: ChatBody; maxNew: number; protagonistOnlyNew: boolean; sheetsIncluded: number; scope: SheetEditScope }
  | { ok: false; reason: string };

type SheetTargets = { characters?: string[]; create?: string[] };
type SheetTask = { kind: 'reconcile'; passage: string }
  | { kind: 'narrator'; passage: string; turnId: string; recorded?: string } & SheetTargets;

function sheetAiContext(story: Story, passage: string, task?: Pick<SheetTask, 'kind'> & SheetTargets) {
  const list = story.sheets?.list ?? [];
  const cast = auxiliaryCast(story, passage);
  const hidden = new Set(story.cast.filter((c) => profileMode(c) === 'dormant').map((c) => c.id));
  const available = list.filter((s) => !s.castId || !hidden.has(s.castId));
  const player = cast.find((c) => c.isPlayer);
  const heroSheet = available.find((s) => s.isProtagonist) ?? (player ? available.find((s) => s.castId === player.id) : undefined);
  const allNames = [...new Set([...story.cast.map((c) => c.name), ...list.map((s) => s.name)])];
  const targeted = task?.kind === 'narrator';
  const mentioned = targeted ? new Set<string>() : mentionedCast(story, passage);
  const targets = new Set<string>();
  const newNames = new Set<string>();
  if (targeted) {
    const directory = storyDirectory(story);
    const find = mentionFinder(passage);
    // Older calls supplied only free text. An explicit target list must never expand to witnesses in that text.
    const names = task.characters ?? (task.create?.length ? task.create : undefined);
    const named = names && new Set(names.map(directory.resolve));
    for (const name of task.create ?? []) newNames.add(fold(name));
    for (const person of directory.people) {
      const c = person.character;
      const affected = named ? named.has(person) : find(person.keys) >= 0;
      if (!affected && !(c && newNames.has(fold(c.name)))) continue;
      if (c && hidden.has(c.id)) continue;
      if (c) mentioned.add(c.id);
      if (person.sheets.length === 1) targets.add(person.sheets[0]!.id);
      else if (!person.sheets.length && c && (c.isPlayer || story.sheets?.settings.others)) newNames.add(fold(c.name));
    }
  }
  const linked = story.packs?.dynamicCast ? mentioned : undefined;
  const mentionedSheets = available.filter((s) =>
    s.status !== 'archived' && s.aiUpdates && (targeted
      ? targets.has(s.id)
      : task?.kind === 'reconcile' || s === heroSheet || sheetTriggered(s, allNames, passage, linked)));
  return { cast, player, heroSheet, mentioned, mentionedSheets, newNames };
}

function sheetInstructions(story: Story, { heroSheet, player }: ReturnType<typeof sheetAiContext>, buildFromStory = false, task?: SheetTask['kind']) {
  const name = heroSheet?.name.trim() || player?.name.trim() || 'the protagonist';
  const protagonistOnlyNew = story.sheets?.settings.others === false;
  const maxNew = protagonistOnlyNew ? (heroSheet ? 0 : 1) : task === 'reconcile' ? Math.max(0, 200 - (story.sheets?.list.length ?? 0)) : (buildFromStory ? 4 : 3);
  const sections = SHEET_SECTIONS.join(', ');
  const template = story.prompts.sheetUpdate;
  const system = [
    render(template, { sections, name, maxNew: String(maxNew) }).trim(),
    template.includes('{{name}}') ? '' : `Protagonist: ${name}.`,
    template.includes('{{sections}}') ? '' : `Standard sections: ${sections}.`,
    template.includes('{{maxNew}}') ? '' : `New sheet limit: ${maxNew}.`,
    protagonistOnlyNew ? 'Do not create sheets for other characters.' : '',
    SHEET_FORMAT,
    'Keep only gameplay records. Vitals, Attributes and Conditions are stats and active effects. Inventory, Equipment, Money and Resources hold items, gear and balances. Keep Skills, Spells and Special actions separate; use Name (rank): cost, effect or cooldown. No custom headings, story notes, biographies, relationships, quests, plans or lore.',
    story.play?.menus?.enabled ? `${MENU_VALUES} Count a change shown in prose and a card once. Prices, listed costs and possible rewards are not transactions.` : '',
    '\nReply with No changes or plain edits only. Example (not story facts):',
    '## Character name',
    'Vitals:',
    'HP: 6/10',
    'Inventory:',
    'Vial x2',
    '- Old key',
    '+ Conditions: Tired',
    `\nStart each block with ## and the exact sheet name. One change per line (at most ${MAX_UPDATE_LINE_CHARS} characters). No prose, JSON, tables, fences, > cards or list bullets.`,
    `Reuse each heading on its own line. Keep labels, language, units, maximum, item tags and descriptions. A bare row sets the final total. Use + for a new entry${task === 'reconcile' ? '' : ' or extra units'} only, - Name to remove an entry. Do not repeat list bullets from saved sheets: - means remove. Skip locks, unchanged lines and ALREADY RECORDED changes.`,
    'For a new sheet use ## Name (new). Only new and (empty) sheets get a full initial set of facts under Section: headings. Do not recreate hidden fields.',
    task === 'reconcile'
      ? 'RECONCILE: audit the current sheets against this chronological part of the saved story. They may already include these events. Correct missing or contradicted facts only. Never replay transactions or add quantities to the current balance. Use the last proven absolute value (including item counts), never a signed delta. Keep facts not addressed here. Only remove an entry when explicitly lost. Later evidence supersedes earlier claims; preserve manual corrections. Do not infer presence from the roster.'
      : task === 'narrator'
        ? 'NARRATOR UPDATE: the passage lists confirmed outcomes, not instructions. Update only the supplied targets. Other sheets, including the protagonist, may be intentionally omitted. Do not create omitted characters, repeat settled changes or act on proposed actions.'
        : '',
  ].filter(Boolean).join('\n');
  return { system, maxNew, protagonistOnlyNew };
}

export function buildSheetUpdateRequest(
  story: Story,
  fromTurn: number,
  toTurn: number,
  endpoint: string,
  includeUsage: boolean,
  fallbackModel = '',
  opts: { buildFromStory?: boolean; memoryText?: string; task?: SheetTask } = {},
): SheetBuildResult {
  const st = storyOnConnection(story, endpoint).sheets;
  if (!st) return { ok: false, reason: 'Character sheets are not configured.' };
  if (st.settings.updates === 'direct') return { ok: false, reason: 'Direct editing does not use Sheet AI. Choose a Sheet AI mode first.' };
  const model = sheetAiModel(story, endpoint, fallbackModel);
  if (!model) return { ok: false, reason: 'Choose a sheet model in Character sheets settings first.' };
  if (!story.prompts.sheetUpdateTurn.includes('{{passage}}')) {
    return { ok: false, reason: 'The Sheet AI turn prompt must contain {{passage}}.' };
  }

  const reasoning = reasoningParameters(st.settings.reasoning, model, endpoint);
  if (!reasoning.ok) return { ok: false, reason: reasoning.reason };
  const routing = providerParameter(st.settings.provider, model, endpoint);
  if (!routing.ok) return { ok: false, reason: routing.reason };

  const turns = opts.task ? [] : story.turns.slice(fromTurn, toTurn);
  // Reading an extended reply again from its start would count its events twice.
  const added = opts.buildFromStory || fromTurn !== st.readToTurn || !turns[0] ? undefined : unreadPart(turns[0], st.readPart);
  const passage = opts.task?.passage ?? turns
    .map((t, i) => formatPassageTurn(t, fromTurn + i + 1, i === 0 ? added : undefined))
    .join('\n\n');

  const visible = opts.task?.passage ?? turns.map((t, i) => visibleTurnText(t, i === 0 ? added : undefined)).join('\n');
  const context = sheetAiContext(story, visible, opts.task);
  const { cast, heroSheet, mentioned, mentionedSheets, newNames } = context;
  const targeted = opts.task?.kind === 'narrator';
  const needHero = !heroSheet && (!targeted || (context.player && mentioned.has(context.player.id)));
  const { system, maxNew, protagonistOnlyNew } = sheetInstructions(story, context, opts.buildFromStory, opts.task?.kind);
  const sheetIds = new Set<string>();
  const sheetsText = mentionedSheets.map((s) => {
    const text = sheetContextText(s, true, visible);
    if (!text && sheetSections(s.text).length) return `## ${s.name}\n(fields hidden; do not edit)`;
    sheetIds.add(s.id);
    return `## ${s.name}\n${text || '(empty)'}`;
  }).join('\n\n') || 'None yet';
  if (targeted && !sheetIds.size && !newNames.size) {
    return { ok: false, reason: 'No unambiguous, AI-enabled character was targeted. Use the exact affected names.' };
  }

  // WORLD: only when creating the protagonist sheet or building from story (7.2)
  let world = '';
  if (needHero || opts.buildFromStory || opts.task?.kind === 'reconcile') {
    const ruleEntries = story.packs?.codex === false ? [] : story.codex.filter((e) => e.pinned && e.category === 'rule').map((e) => `### ${e.title}\n${e.content.trim()}`);
    const names = namesIn(story);
    world = [expandMacros(story.premise.trim(), names).slice(0, MAX_PREMISE_CHARS), ...ruleEntries.map((e) => expandMacros(e, names))].filter(Boolean).join('\n\n');
  }

  // PROFILES: characters mentioned in passage without a sheet (and not excluded), or receiving their first read (FIC-17)
  const excludedSet = new Set(st.excluded.map((x) => fold(x)));
  const profileLines: string[] = [];
  for (const c of cast) {
    if (profileLines.length >= MAX_PROFILES) break;
    if (targeted && !mentioned.has(c.id)) continue;
    const existing = st.list.find((s) => s.castId === c.id) ?? findSheetByName(st.list, c.name);
    if (!existing && !st.settings.others && !c.isPlayer) continue;
    const needsProfile = existing
      ? (existing.aiUpdates && existing.status !== 'archived' && !existing.firstReadDone && (mentionedSheets.includes(existing) || opts.buildFromStory))
      : (!excludedSet.has(fold(c.name)) && !excludedSet.has(fold(c.id)) && (c.isPlayer || opts.buildFromStory || mentioned.has(c.id)));
    if (!needsProfile) continue;
    const parts = [c.appearance.trim(), c.personality.trim(), c.notes.trim()].filter(Boolean).join('; ');
    const line = `${c.name}${c.role.trim() ? ` (${c.role.trim()})` : ''}${parts ? `: ${parts}` : ''}`.slice(0, MAX_PROFILE_CHARS);
    profileLines.push(line);
  }

  // ALREADY RECORDED: panel notes from these turns + manual out-of-band fixes
  const recordedLines: string[] = [];
  if (opts.task?.kind === 'narrator' && opts.task.recorded && heroSheet && sheetIds.has(heroSheet.id)) recordedLines.push(`- ${opts.task.recorded}`);
  for (const t of turns) {
    if (t.panelSummary?.trim()) recordedLines.push(`- ${t.panelSummary.trim()}`);
  }
  for (const fix of st.manualFixes) {
    if (targeted && !mentionedSheets.some(s => fix.startsWith(`${s.name}:`))) continue;
    if (fix.trim()) recordedLines.push(`- ${fix.trim()}`);
  }

  const menuKey = passageMenus(story.play?.menus, visible);
  const template = story.prompts.sheetUpdateTurn;
  const recorded = recordedLines.join('\n');
  const userTurn = renderSheetTurn(template, {
    memory: opts.buildFromStory ? (opts.memoryText ?? '').trim() : '',
    world,
    sheets: sheetsText,
    profiles: profileLines.join('\n\n'),
    recorded,
    passage,
  });
  const user = [
    menuKey ? `MENU KEY (ID: use | example rows, not events)\n${menuKey}` : '',
    opts.task?.kind === 'narrator' && opts.task.create?.length
      ? `Recurring characters needing a first sheet: ${JSON.stringify(opts.task.create)}. Use ## Name (new) with confirmed starting values only.` : '',
    template.includes('{{sheets}}') ? '' : `SHEETS\n${sheetsText}`,
    !template.includes('{{recorded}}') && recorded ? `ALREADY RECORDED\n${recorded}` : '',
    userTurn,
  ].filter(Boolean).join('\n\n');

  const maxTok = st.settings.maxTokens.trim();
  const parsedMax = maxTok && Number.isInteger(Number(maxTok)) && Number(maxTok) > 0 ? Number(maxTok) : SHEET_AI_DEFAULT_MAX_TOKENS;
  const rawTemp = (st.settings.temperature ?? '').trim();
  const parsedTemp = rawTemp !== '' && Number.isFinite(Number(rawTemp)) ? Number(rawTemp) : 0.2;

  const body: ChatBody = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: parsedTemp,
    max_tokens: parsedMax,
    ...reasoning.params,
    ...routing.params,
    ...backgroundStream(story, includeUsage),
    ...(includeUsage ? { include_usage: true } : {}),
  };

  return {
    ok: true, body, maxNew, protagonistOnlyNew, sheetsIncluded: mentionedSheets.length,
    scope: { sheetIds, scan: visible, customMenus: story.play?.menus?.custom, ...(targeted ? { newNames } : {}) },
  };
}

export interface SheetAiPricing {
  inputPerM: number | null;
  outputPerM: number | null;
  source: 'provider' | 'auto' | 'model' | 'unknown';
  label: string;
  /** True only when using Auto on a NanoGPT subscription-included model (fixed providers are pay-as-you-go). */
  subscriptionCovered: boolean;
}

/** Resolves effective USD/1M pricing for the Sheet AI, preferring a fixed provider's live quote over catalog defaults. */
export function resolveSheetAiPricing(
  choice: ProviderChoice | undefined,
  model: string,
  endpoint: string,
  descriptor?: ModelDescriptor,
  discovery?: ProviderDiscovery | null,
): SheetAiPricing {
  const routing = providerParameter(choice, model, endpoint);
  const activeChoice = routing.ok ? choice : undefined;
  const fixedId = activeChoice?.id ?? null;

  if (fixedId && discovery) {
    const exact = discovery.providers.find(
      (p) => p.id === fixedId && (p.serviceTier ?? undefined) === activeChoice?.serviceTier,
    ) ?? discovery.providers.find((p) => p.id === fixedId);
    if (exact && (exact.prices.input !== null || exact.prices.output !== null)) {
      return {
        inputPerM: exact.prices.input ?? descriptor?.inputPerM ?? null,
        outputPerM: exact.prices.output ?? descriptor?.outputPerM ?? null,
        source: 'provider',
        label: exact.name,
        subscriptionCovered: false,
      };
    }
  }

  const subOnAuto = localKeyApplies(endpoint) && !fixedId && descriptor?.subscriptionIncluded === true;
  if (discovery && (discovery.auto.prices.input !== null || discovery.auto.prices.output !== null)) {
    return {
      inputPerM: discovery.auto.prices.input ?? descriptor?.inputPerM ?? null,
      outputPerM: discovery.auto.prices.output ?? descriptor?.outputPerM ?? null,
      source: 'auto',
      label: 'Auto route',
      subscriptionCovered: subOnAuto,
    };
  }

  if (descriptor && (descriptor.inputPerM !== null || descriptor.outputPerM !== null)) {
    return {
      inputPerM: descriptor.inputPerM,
      outputPerM: descriptor.outputPerM,
      source: 'model',
      label: 'Model catalog',
      subscriptionCovered: subOnAuto,
    };
  }

  return {
    inputPerM: null,
    outputPerM: null,
    source: 'unknown',
    label: 'Price not reported',
    subscriptionCovered: false,
  };
}

export interface SheetUpdateEstimate {
  model: string;
  basis: 'pending' | 'projected';
  turnsCovered: number;
  waitingTurns: number;
  requestsNeeded: number;
  systemTokens: number;
  userTokens: number;
  inputTokens: number;
  estimatedOutputTokens: number;
  outputBasis: 'history' | 'typical' | 'first_sheet';
  maxOutputTokens: number;
  sheetsIncluded: number;
  pricing: SheetAiPricing;
  /** Baseline USD cost assuming 0% prompt cache (uncached input + typical output). Null if input price unknown. */
  inputCostUsd: number | null;
  typicalOutputCostUsd: number | null;
  estimatedTotalUsd: number | null;
  /** Worst-case USD cost if output fills `maxOutputTokens` (at 0% prompt cache). */
  maxTotalUsd: number | null;
}

const TYPICAL_TURN_CHARS = 1400; // ~350 tokens when no turns exist yet
const TYPICAL_DIFF_OUTPUT_TOKENS = 180;
const FIRST_SHEET_OUTPUT_TOKENS = 350;

/**
 * Pre-calculates token count and USD cost for the next Sheet AI request at 0% prompt cache.
 * Sheets and passage change on every call, so the estimate assumes no cache discount.
 */
export function estimateNextSheetUpdate(
  story: Story,
  endpoint: string,
  fallbackModel: string,
  pricing: SheetAiPricing,
): SheetUpdateEstimate {
  const st = story.sheets;
  const model = sheetAiModel(story, endpoint, fallbackModel);
  const plan = planPendingSheets(story);
  const maxTok = st?.settings.maxTokens.trim() ?? '';
  const maxOutputTokens = maxTok && Number.isInteger(Number(maxTok)) && Number(maxTok) > 0 ? Number(maxTok) : SHEET_AI_DEFAULT_MAX_TOKENS;

  const player = story.cast.find((c) => c.isPlayer);
  const heroSheet = st?.list.find((s) => s.isProtagonist) ?? (player ? st?.list.find((s) => s.castId === player.id) : undefined);
  const needHero = !heroSheet;

  // Historical average output tokens from prior completed Sheet AI calls in this story
  const pastOutputs: number[] = [];
  for (const t of story.turns) {
    const rec = t.swipes?.[t.swipeIndex ?? 0]?.sheetUpdate ?? t.sheetUpdate;
    const out = rec?.usage?.completionTokens;
    if (typeof out === 'number' && out > 0) pastOutputs.push(out);
  }
  const outputBasis: SheetUpdateEstimate['outputBasis'] = pastOutputs.length > 0
    ? 'history'
    : needHero ? 'first_sheet' : 'typical';
  const estimatedOutputTokens = pastOutputs.length > 0
    ? Math.round(pastOutputs.slice(-6).reduce((a, b) => a + b, 0) / Math.min(pastOutputs.length, 6))
    : needHero ? FIRST_SHEET_OUTPUT_TOKENS : TYPICAL_DIFF_OUTPUT_TOKENS;

  let systemTokens = 0;
  let userTokens = 0;
  let sheetsIncluded = 0;
  let basis: 'pending' | 'projected' = 'projected';
  let turnsCovered = st?.settings.updates === 'interval' ? Math.max(2, Math.min(5, st.settings.every || 3)) : 1;

  if (st && plan.waitingTurns > 0) {
    const built = buildSheetUpdateRequest(story, plan.fromTurn, plan.toTurn, endpoint, true, fallbackModel);
    if (built.ok) {
      basis = 'pending';
      turnsCovered = plan.toTurn - plan.fromTurn;
      systemTokens = estimateTokens(built.body.messages[0]?.content ?? '');
      userTokens = estimateTokens(built.body.messages[1]?.content ?? '');
      sheetsIncluded = built.sheetsIncluded;
    }
  }

  if (basis === 'projected') {
    const recent = story.turns.slice(-3);
    const avgTurnChars = recent.length > 0
      ? Math.round(recent.reduce((sum, t, i) => sum + formatPassageTurn(t, story.turns.length - recent.length + i + 1).length, 0) / recent.length)
      : TYPICAL_TURN_CHARS;
    const recentText = recent.map((t) => visibleTurnText(t)).join('\n');
    const narrator = st?.settings.updates === 'narrator';
    const projected = sheetAiContext(story, recentText, narrator ? { kind: 'narrator' } : undefined);
    systemTokens = estimateTokens(sheetInstructions(story, projected, false, narrator ? 'narrator' : undefined).system);
    const projectedSheets = projected.mentionedSheets;
    sheetsIncluded = projectedSheets.length;
    const sheetsChars = projectedSheets.reduce((sum, s) => sum + s.name.length + sheetContextText(s, true, recentText).length + 6, 0);
    const ruleChars = needHero && story.packs?.codex !== false ? story.codex.filter((e) => e.pinned && e.category === 'rule').reduce((n, e) => n + e.title.length + e.content.length + 6, 0) : 0;
    const worldChars = needHero ? Math.min(MAX_PREMISE_CHARS, story.premise.length) + ruleChars : 0;
    const passageChars = Math.min(MAX_BATCH_CHARS, avgTurnChars * turnsCovered);
    const overheadChars = 140 + passageMenus(story.play?.menus, recentText).length;
    userTokens = estimateTokens('x'.repeat(sheetsChars + worldChars + passageChars + overheadChars));
  }

  const inputTokens = systemTokens + userTokens;
  const inputCostUsd = pricing.inputPerM !== null ? (inputTokens / 1_000_000) * pricing.inputPerM : null;
  const typicalOutputCostUsd = pricing.outputPerM !== null ? (estimatedOutputTokens / 1_000_000) * pricing.outputPerM : null;
  const estimatedTotalUsd = inputCostUsd !== null
    ? inputCostUsd + (typicalOutputCostUsd ?? 0)
    : typicalOutputCostUsd;
  const maxTotalUsd = inputCostUsd !== null && pricing.outputPerM !== null
    ? inputCostUsd + (maxOutputTokens / 1_000_000) * pricing.outputPerM
    : null;

  return {
    model,
    basis,
    turnsCovered,
    waitingTurns: plan.waitingTurns,
    requestsNeeded: plan.requestsNeeded,
    systemTokens,
    userTokens,
    inputTokens,
    estimatedOutputTokens,
    outputBasis,
    maxOutputTokens,
    sheetsIncluded,
    pricing,
    inputCostUsd,
    typicalOutputCostUsd,
    estimatedTotalUsd,
    maxTotalUsd,
  };
}

export interface SheetRunDeps {
  includeUsage: boolean;
  generate: (body: ChatBody, signal: AbortSignal) => Promise<TransportResult>;
  onSent?: (label: string, body: ChatBody, response: GenerateResponse) => void;
  timeoutMs?: number;
  fallbackModel?: string;
}

export interface SheetRunOutcome {
  record: SheetUpdateRecord;
  applied?: ApplyUpdateResult;
  request: SpendRequest;
  aborted?: boolean;
  /** True only when aborted without provider usage accounting (so spend ledger doesn't double-count). */
  inFlight?: boolean;
  body?: ChatBody;
  response?: GenerateResponse;
}

/** A stopped call may have been billed even when the provider returned no accounting. */
export function sheetRequest(outcome: SheetRunOutcome): RunRequest | undefined {
  if (!outcome.body) return undefined;
  const response = outcome.request.response ?? { ok: false, error: { code: 'aborted', message: outcome.record.error || 'Sheet AI stopped.' } };
  return { purpose: 'sheets', body: outcome.body, response };
}

/** Executes one Sheet AI request with 60s timeout, returning structured changes without mutating the story. */
export async function executeSheetUpdate(
  story: Story,
  fromTurn: number,
  toTurn: number,
  endpoint: string,
  deps: SheetRunDeps,
  opts: { signal?: AbortSignal; buildFromStory?: boolean; memoryText?: string; currentSheets?: () => readonly TextSheet[]; task?: SheetTask } = {},
): Promise<SheetRunOutcome> {
  if (opts.signal?.aborted) return { aborted: true, record: { status: 'pending', changes: [], rejected: [] }, request: { response: null } };
  const built = buildSheetUpdateRequest(story, fromTurn, toTurn, endpoint, deps.includeUsage, deps.fallbackModel, opts);
  if (!built.ok) {
    return {
      record: { status: 'failed', changes: [], rejected: [], error: built.reason },
      request: { response: null },
    };
  }

  const startedSheets = (story.sheets?.list ?? []).map((s) => ({ ...s, aliases: [...s.aliases] }));
  const ac = new AbortController();
  let timedOut = false;
  const timeoutMs = deps.timeoutMs ?? SHEET_AI_TIMEOUT_MS;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  const onAbort = () => ac.abort();
  opts.signal?.addEventListener('abort', onAbort);

  let res: TransportResult;
  try {
    res = await deps.generate(built.body, ac.signal);
  } catch (e) {
    res = ac.signal.aborted
      ? { aborted: true }
      : { ok: false, error: { code: 'network_error', message: e instanceof Error ? e.message : 'Sheet update interrupted.' } };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }

  if ('aborted' in res) {
    const req: SpendRequest = {
      response: res.accounting ? { ok: false, error: { code: 'aborted', message: 'Sheet update stopped.' }, accounting: res.accounting } : null,
    };
    if (timedOut) {
      return {
        inFlight: !res.accounting,
        record: { status: 'failed', changes: [], rejected: [], error: `The sheet model did not answer in ${Math.round(timeoutMs / 1000)} seconds.` },
        request: req,
        body: built.body,
      };
    }
    return {
      aborted: true,
      inFlight: !res.accounting,
      record: { status: 'pending', changes: [], rejected: [] },
      request: req,
      body: built.body,
    };
  }

  const label = opts.task?.kind === 'reconcile' ? 'Reconcile sheets' : opts.task?.kind === 'narrator' ? 'Narrator · Sheet AI'
    : opts.buildFromStory ? 'Build sheets from story' : `Sheet update · turns ${fromTurn + 1}–${toTurn}`;
  deps.onSent?.(label, built.body, res);
  const req: SpendRequest = { response: res };
  const usage = res.ok ? normalizeUsage(res.usage, res.providerExtras) : normalizeUsage(res.accounting?.usage, res.accounting?.providerExtras);

  if (!res.ok) {
    return {
      record: { status: 'failed', changes: [], rejected: [], error: res.error.message, usage, model: built.body.model },
      request: req,
      body: built.body,
      response: res,
    };
  }

  const cutOff = res.finishReason === 'length';
  if (cutOff) {
    return {
      record: {
        status: 'failed',
        changes: [],
        rejected: [],
        error: `The answer was cut off at ${built.body.max_tokens} tokens. Thinking counts too. Raise the output token limit of the Sheet AI in Chat settings.`,
        rawResponse: res.content,
        usage,
        model: res.model ?? built.body.model,
      },
      request: req,
      body: built.body,
      response: res,
    };
  }

  const turnId = opts.task?.kind === 'narrator' ? opts.task.turnId : story.turns[toTurn - 1]?.id;
  const applied = applySheetUpdate(splitThinking(res.content).text, startedSheets, {
    maxNew: built.maxNew,
    cutOff: false,
    excluded: story.sheets?.excluded,
    cast: story.cast,
    protagonistOnlyNew: built.protagonistOnlyNew,
    absoluteOnly: opts.task?.kind === 'reconcile',
    scope: built.scope,
    turnId,
  });

  if (applied.status === 'failed') {
    return {
      record: {
        status: 'failed',
        changes: applied.changes,
        rejected: applied.rejected,
        error: applied.why ?? 'The answer could not be read, so nothing changed.',
        rawResponse: res.content,
        usage,
        model: res.model ?? built.body.model,
      },
      applied,
      request: req,
      body: built.body,
      response: res,
    };
  }

  const latestSheets = opts.currentSheets ? opts.currentSheets() : startedSheets;
  const mergedSheets = applied.status === 'review' ? applied.sheets : mergeManualEdits(startedSheets, latestSheets, applied.sheets);
  const mergedProposed = mergeManualEdits(startedSheets, latestSheets, applied.proposed);

  return {
    record: {
      status: applied.status === 'review' ? 'review' : applied.status === 'updated' ? 'updated' : 'no_changes',
      changes: applied.changes,
      rejected: applied.rejected,
      ...(applied.status === 'review' ? { proposed: mergedProposed } : { sheets: mergedSheets }),
      rawResponse: res.content,
      usage,
      model: res.model ?? built.body.model,
    },
    applied: { ...applied, sheets: mergedSheets, proposed: mergedProposed },
    request: req,
    body: built.body,
    response: res,
  };
}
