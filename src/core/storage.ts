import type {
  AppGlobalPolicy, Playthrough, StoredPlaythrough, Background, Chapter, Character, CodexCategory, CodexEntry, CodexSuggestion, CodexViewEntry, Engine, Foreground, InventoryItem, ItemChange, OpenThread, PanelAction, Prompts,
  Progression, RoundInfo, RpgSchema, Swipe, Scene, SceneTime, Scenery, Settings, Sheet, SheetChange, SheetChangeLog, SheetStat, SheetUpdateRecord, Skill, SkillChange, Snapshot, StatChange, StatDef,
  StatValue, Story, StoryArc, StorySheets, SpendBucket, SpendLedger, LegacyMessage, LegacyData, TextSheet, TextSheetsSettings, ToolEvent, ToolView, Turn, Usage, PlaySettings, PresentationSettings, MediaOutcome, ReasoningPreference, ProviderChoice, ProfileBase, CodexBaseEntry,
  AuthoredOpening, ChapterSource, Mechanics, RoundMechanics, VerbatimRange, CharacterContext, ContextFieldRule,
  CastReference, DynamicCastSettings, SheetContext, SheetOptions, SheetReadPart, LocalRule, CodexEdit, PassageContext,
} from './types.ts';
import { CODEX_CATEGORIES, COMPRESSION_LEVELS, MAX_CHAPTER_EVIDENCE, MAX_OPENINGS, MAX_POLICIES, OPENING_TITLE_MAX } from './types.ts';
import type { DiceRollView, MemorySettings } from './types.ts';
import { LEGACY_SUMMARY, V010_NOTES, V010_RETRY, V010_SUMMARY, V010_SUMMARY_DETAILED, V010_SUMMARY_HIGH, V011_IMPERSONATE, V015_AVOID, V015_CONTROL, V015_MENUS, V015_SHEETS, V015_SHEET_UPDATE, V015_SYSTEM, V016_SUMMARY, V016_SUMMARY_DETAILED, V022_FULL_STORYTELLER, V022_SUMMARY_EXTRAS, V022_SYSTEM, V090_RETRY, SN029_CODEX, SN029_MEDIA_PROMPT, SN029_SYSTEM_PROMPT, SN030_PREV_SYSTEM, V070_SYSTEM, LEGACY_STORYTELLERS, SN035_REMINDER, SN039_MECHANICS_RECORD, SN039_MECHANICS_TOOLS, SN040_MECHANICS_TOOLS, SN051_CHARACTERS, SN051_MECHANICS, SN051_MECHANICS_TOOLS, SN052_MECHANICS_TOOLS, defaultMemory } from './defaults.ts';
import { parseMenuSettings } from './menus.ts';
import { defaultSheetsSettings, MAX_HISTORY_ENTRIES, migrateLegacyMechanics, sheetContent } from './sheets.ts';
import { DEFAULTS_VERSION, parseResponseLength, DEFAULT_MEDIA_MODEL, DEFAULT_PROMPTS, DEFAULT_SETTINGS, DEFAULT_PRESENTATION, FULL_STORYTELLER_PROMPT, LEGACY_CONTROL, LEGACY_MEDIA_PROMPT, LEGACY_MEDIA_TURN, LEGACY_OPENING, LEGACY_REMINDER, SN021_REMINDER, SN046_CONTROL, PRE_PACING_ADVANCE, PRE_PACING_CONTROL, PRE_PACING_EXTEND, PRE_PACING_REMINDER, SN060_CONTROL, SN060_REMINDER, V050_ADVANCE, V050_CONTROL, defaultPlay, validPickerLimit } from './defaults.ts';
import { SCENERIES, TIMES } from './scene.ts';
import { parseSceneNames } from './sceneCast.ts';
import { mark, newId } from './ids.ts';
import { GALLERY_LABEL_MAX, MAX_BACKGROUNDS, MAX_CAST, MAX_FOREGROUNDS, defaultRpg, emptySheet, slugify } from './factory.ts';
import { statsFromRounds } from './stats.ts';
import { backfillLedger, pricingOf, storedTokens, usdFromRaw } from './spend.ts';
import { isReasoningEffort } from './reasoning.ts';
import { allowedServiceTier, providerIdValid, providerKind } from './providers.ts';
import { cleanLanguage, cleanUnitSampler, parseAntiSlop, parseFlavor, parseFraming, parseFriction, parseNotesMode, parsePlayStyle, parseProse, parseStylePrompts, parseTonalStability } from './playStyle.ts';
import { cleanKeys } from './lore.ts';
import { collectStoryMediaRefs } from './mediaRefs.ts';
import { parseTelemetryLog, parseTelemetrySettings } from './telemetryLog.ts';
import { parseStoryPacks } from './packs.ts';
import { PROFILE_KEYS } from './contextSettings.ts';
import { parseReadingColors } from './readingTheme.ts';
import { parseMechanics, remapIds } from './mechanics/parse.ts';
import { MechanicsHistoryError } from './mechanics/ledger.ts';
import { parseReceipts, parseRolls, remapReceipt, remapRoll } from './mechanics/records.ts';

export const LIBRARY_KEY = 'sillynexus.v1';
export const SETTINGS_KEY = 'sillynexus.settings.v1';
export const SAVE_FORMAT = 'sillynexus.save';
export const SAVE_VERSION = 3;
export const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
/** Files SillyNexus writes itself carry their images. What it exports must fit what it can import again, on a phone too. */
export const MAX_SAVE_BYTES = 256 * 1024 * 1024;
export const EXPORT_TOO_LARGE = 'With its images, this story is larger than 256 MB, the most an export can hold. Duplicate it, remove some images from the copy and export that. To keep everything, back up the data folder of your server.';
/** Whether a file starts like one of those. The start is enough, so a large file need not be read first. */
export const isSaveText = (head: string): boolean => /"format"\s*:\s*"sillynexus\.save"/.test(head.slice(0, 4096));
const MAX_STORIES = 100;
/** Undo snapshots are kept only on the most recent turns to bound localStorage use. */
export const SNAPSHOT_KEEP = 20;

export interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

const MEDIA_RE = /^[a-f0-9]{16,64}$/;

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function str(v: unknown, max: number, fallback = ''): string {
  return typeof v === 'string' ? v.slice(0, max) : fallback;
}
/** Free story text is never shortened on hydration; only identifiers and structural metadata keep bounds. */
function txt(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}
function optTxt(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}
function nnum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}
function fnum(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
function arr(v: unknown, max: number): unknown[] {
  return Array.isArray(v) ? v.slice(0, max) : [];
}
/** Keeps the newest `max` entries for rotating append-only logs (F09). */
function arrTail(v: unknown, max: number): unknown[] {
  return Array.isArray(v) ? (v.length > max ? v.slice(-max) : v.slice()) : [];
}
function optText(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.trim() ? v.slice(0, max) : null;
}
function media(v: unknown): string | undefined {
  return typeof v === 'string' && (v === '' || MEDIA_RE.test(v)) ? v : undefined;
}

/** Set only while hydrateStory runs (synchronous): parsers then keep valid stored ids instead of minting new ones. */
let keepIds = false;
/**
 * While parseStory mints new ids (an import or a copy): one new id per stored id, so the undo snapshots and swipes keep
 * naming the same character or codex entry as the live story, and the cached bases rebuilt from them still match.
 */
let mintedIds: Map<string, string> | null = null;
const STORED_ID_RE = /^[\w-]{1,64}$/;
function idOf(r: Record<string, unknown>, prefix: string): string {
  const stored = typeof r.id === 'string' && STORED_ID_RE.test(r.id) ? r.id : null;
  if (keepIds && stored) return stored;
  if (!stored || !mintedIds) return newId(prefix);
  const key = `${prefix}:${stored}`;
  let id = mintedIds.get(key);
  if (!id) {
    id = newId(prefix);
    mintedIds.set(key, id);
  }
  return id;
}

/** A stored reference to an id minted by idOf: kept on reload, mapped to the same new id on an import or copy. */
function refOf(v: unknown, prefix: string): string | null {
  return typeof v === 'string' && STORED_ID_RE.test(v) ? idOf({ id: v }, prefix) : null;
}

/** A live list keeps one item per id; a repeated stored id (a malformed file) gets a fresh one, as before id mapping. */
function distinctIds<T extends { id: string }>(list: T[], prefix: string): T[] {
  const seen = new Set<string>();
  return list.map((x) => {
    const item = seen.has(x.id) ? { ...x, id: newId(prefix) } : x;
    seen.add(item.id);
    return item;
  });
}

/** The SN-001 default context put the volatile scene into the system prompt; strip it on migration. */
function migrateContext(ctx: string): string {
  return ctx.replace(/## Scene\s*\n\{\{scene\}\}\s*\n*/g, '');
}

function parsePrompts(v: unknown, version: number): Prompts {
  const r = rec(v) ?? {};
  const out = {} as Prompts;
  for (const k of Object.keys(DEFAULT_PROMPTS) as (keyof Prompts)[]) out[k] = txt(r[k], DEFAULT_PROMPTS[k]);
  if (version < 2) out.context = migrateContext(out.context);
  out.narrator = upgradeLegacy(out.narrator, LEGACY_STORYTELLERS, DEFAULT_PROMPTS.narrator);
  out.narrator = upgradeLegacy(out.narrator, V022_FULL_STORYTELLER, FULL_STORYTELLER_PROMPT);
  out.summary = upgradeLegacy(out.summary, [LEGACY_SUMMARY, V010_SUMMARY, V016_SUMMARY], DEFAULT_PROMPTS.summary);
  out.summaryHigh = upgradeLegacy(out.summaryHigh, V010_SUMMARY_HIGH, DEFAULT_PROMPTS.summaryHigh);
  out.summaryDetailed = upgradeLegacy(out.summaryDetailed, [V010_SUMMARY_DETAILED, V016_SUMMARY_DETAILED], DEFAULT_PROMPTS.summaryDetailed);
  out.summaryExtras = upgradeLegacy(out.summaryExtras, V022_SUMMARY_EXTRAS, DEFAULT_PROMPTS.summaryExtras);
  out.reminder = upgradeLegacy(out.reminder, [LEGACY_REMINDER, SN021_REMINDER, SN035_REMINDER, PRE_PACING_REMINDER, SN060_REMINDER], DEFAULT_PROMPTS.reminder);
  out.opening = upgradeLegacy(out.opening, LEGACY_OPENING, DEFAULT_PROMPTS.opening);
  out.control = upgradeLegacy(out.control, [LEGACY_CONTROL, SN046_CONTROL, PRE_PACING_CONTROL, SN060_CONTROL, V050_CONTROL, V015_CONTROL], DEFAULT_PROMPTS.control);
  out.advance = upgradeLegacy(out.advance, [PRE_PACING_ADVANCE, V050_ADVANCE], DEFAULT_PROMPTS.advance);
  out.impersonate = upgradeLegacy(out.impersonate, V011_IMPERSONATE, DEFAULT_PROMPTS.impersonate);
  out.continue = upgradeLegacy(out.continue, PRE_PACING_EXTEND, DEFAULT_PROMPTS.continue);
  out.retry = upgradeLegacy(out.retry, [V090_RETRY, V010_RETRY], DEFAULT_PROMPTS.retry);
  out.notes = upgradeLegacy(out.notes, V010_NOTES, DEFAULT_PROMPTS.notes);
  out.menus = upgradeLegacy(out.menus, V015_MENUS, DEFAULT_PROMPTS.menus);
  out.sheets = upgradeLegacy(out.sheets, V015_SHEETS, DEFAULT_PROMPTS.sheets);
  out.sheetUpdate = upgradeLegacy(out.sheetUpdate, V015_SHEET_UPDATE, DEFAULT_PROMPTS.sheetUpdate);
  out.system = upgradeLegacy(out.system, [SN029_SYSTEM_PROMPT, SN030_PREV_SYSTEM, V070_SYSTEM, V015_SYSTEM, V022_SYSTEM], DEFAULT_PROMPTS.system);
  out.avoid = upgradeLegacy(out.avoid, V015_AVOID, DEFAULT_PROMPTS.avoid);
  out.codex = upgradeLegacy(out.codex, SN029_CODEX, DEFAULT_PROMPTS.codex);
  out.mechanicsTools = upgradeLegacy(out.mechanicsTools, [SN039_MECHANICS_TOOLS, SN040_MECHANICS_TOOLS, SN051_MECHANICS_TOOLS, SN052_MECHANICS_TOOLS], DEFAULT_PROMPTS.mechanicsTools);
  out.mechanics = upgradeLegacy(out.mechanics, SN051_MECHANICS, DEFAULT_PROMPTS.mechanics);
  out.characters = upgradeLegacy(out.characters, SN051_CHARACTERS, DEFAULT_PROMPTS.characters);
  out.mechanicsRecord = upgradeLegacy(out.mechanicsRecord, SN039_MECHANICS_RECORD, DEFAULT_PROMPTS.mechanicsRecord);
  return out;
}

export function parseMemory(v: unknown): MemorySettings {
  const r = rec(v) ?? {};
  const d = defaultMemory();
  const turns = Math.floor(fnum(r.chapterTurns, d.chapterTurns));
  const rawReserved = nnum(r.reservedTurns);
  const reservedTurns = rawReserved !== null ? Math.max(5, Math.min(100, Math.floor(rawReserved))) : undefined;
  const rawCustomWords = nnum(r.customMaxWords);
  const customMaxWords = rawCustomWords !== null && rawCustomWords >= 100 ? Math.min(6000, Math.round(rawCustomWords)) : undefined;
  const reasoning = parseReasoning(r.reasoning);
  const provider = parseProviderChoice(r.provider);
  return {
    chapterTurns: Math.max(5, Math.min(100, turns)),
    ...(reservedTurns !== undefined && reservedTurns !== 20 ? { reservedTurns } : {}),
    compression: COMPRESSION_LEVELS.find((l) => l === r.compression) ?? d.compression,
    ...(customMaxWords !== undefined ? { customMaxWords } : {}),
    model: str(r.model, 200, d.model) || d.model,
    maxTokens: str(r.maxTokens, 10, d.maxTokens),
    ...(reasoning ? { reasoning } : {}),
    ...(provider ? { provider } : {}),
    ...(typeof r.auto === 'boolean' ? { auto: r.auto } : {}),
    ...(typeof r.suggestCodex === 'boolean' ? { suggestCodex: r.suggestCodex } : {}),
  };
}

function parseScene(v: unknown): Scene {
  const r = rec(v) ?? {};
  const scene: Scene = {
    time: TIMES.includes(r.time as SceneTime) ? (r.time as SceneTime) : 'dusk',
    scenery: SCENERIES.includes(r.scenery as Scenery) ? (r.scenery as Scenery) : 'harbor',
  };
  if (typeof r.background === 'string' && r.background) scene.background = r.background.slice(0, 80);
  if (typeof r.foreground === 'string') scene.foreground = r.foreground.slice(0, 120);
  if (typeof r.foregroundLabel === 'string') scene.foregroundLabel = r.foregroundLabel.slice(0, 120);
  return scene;
}

function parseSheet(v: unknown): Sheet {
  const r = rec(v);
  if (!r) return emptySheet();
  const stats: SheetStat[] = [];
  for (const x of arr(r.stats, 60)) {
    const s = rec(x);
    if (!s || typeof s.name !== 'string' || !s.name.trim()) continue;
    const base = typeof s.base === 'number' && Number.isFinite(s.base) ? s.base : str(s.base, 200);
    stats.push({ name: s.name.slice(0, 60), base, modifier: fnum(s.modifier) });
  }
  const inventory: InventoryItem[] = [];
  for (const x of arr(r.inventory, 200)) {
    const s = rec(x);
    if (!s || typeof s.name !== 'string' || !s.name.trim()) continue;
    inventory.push({ name: s.name.slice(0, 120), qty: Math.max(1, Math.floor(fnum(s.qty, 1))), description: str(s.description, 1000), equipped: s.equipped === true });
  }
  const skills: Skill[] = [];
  for (const x of arr(r.skills, 100)) {
    const s = rec(x);
    if (!s || typeof s.name !== 'string' || !s.name.trim()) continue;
    skills.push({ name: s.name.slice(0, 120), description: str(s.description, 1000) });
  }
  const rev = nnum(r.rev);
  return { stats, inventory, skills, custom: txt(r.custom), ...(rev ? { rev: Math.floor(rev) } : {}) };
}

interface LegacyCast {
  portrait?: string;
  expressions: Array<[label: string, media: string]>;
  expression: string;
}

function limits(r: Record<string, unknown>, key: string, max: number) {
  const value = nnum(r[key]);
  return value === null ? {} : { [key]: Math.min(max, Math.floor(value)) };
}

function contextTriggers(r: Record<string, unknown>) {
  return {
    ...(Array.isArray(r.keywords) ? { keywords: strs(r.keywords, 32) } : {}),
    ...(Array.isArray(r.negativeKeywords) ? { negativeKeywords: strs(r.negativeKeywords, 32) } : {}),
  };
}

function fieldRule(r: Record<string, unknown>): ContextFieldRule {
  const mode = r.mode;
  return {
    mode: mode === 'active' || mode === 'always' || mode === 'keyword' || mode === 'manual' ? mode : 'never',
    ...(typeof r.enabled === 'boolean' ? { enabled: r.enabled } : {}),
    ...contextTriggers(r),
  };
}

function characterContext(r: Record<string, unknown>): CharacterContext {
  const mode = r.mode;
  const rawRules = rec(r.rules);
  const rules: CharacterContext['rules'] = {};
  for (const key of PROFILE_KEYS) {
    const rule = rec(rawRules?.[key]);
    if (rule) rules[key] = fieldRule(rule);
  }
  return {
    ...(mode === 'permanent' || mode === 'auto' || mode === 'manual' || mode === 'chapter' || mode === 'dormant' ? { mode } : {}),
    ...(typeof r.summary === 'string' ? { summary: str(r.summary, 600) } : {}),
    ...(Array.isArray(r.aliases) ? { aliases: strs(r.aliases, 20, 80) } : {}),
    ...contextTriggers(r), ...limits(r, 'keepTurns', 20),
    ...(typeof r.preload === 'boolean' ? { preload: r.preload } : {}),
    ...(typeof r.manualActive === 'boolean' ? { manualActive: r.manualActive } : {}),
    ...(r.delivery === 'history' || r.delivery === 'temporary' ? { delivery: r.delivery } : {}),
    ...(rawRules ? { rules } : {}),
    ...(Array.isArray(r.fields) ? { fields: arr(r.fields, 32).flatMap((value) => {
      const field = rec(value);
      return field ? [{ label: str(field.label, 80), text: txt(field.text), ...fieldRule(field) }] : [];
    }) } : {}),
  };
}

function sheetContext(r: Record<string, unknown>): SheetContext {
  return {
    ...contextTriggers(r), ...limits(r, 'keepTurns', 20),
    ...(Array.isArray(r.rules) ? { rules: arr(r.rules, 64).flatMap((value) => {
      const rule = rec(value);
      return rule ? [{ section: str(rule.section, 120), ...(typeof rule.field === 'string' ? { field: str(rule.field, 120) } : {}), ...fieldRule(rule) }] : [];
    }) } : {}),
  };
}

export function parseCharacterOptions(raw: Record<string, unknown>): { context?: CharacterContext; sheetOptions?: SheetOptions } {
  const context = rec(raw.context);
  const options = rec(raw.sheetOptions);
  const sheet = rec(options?.context);
  return {
    ...(context ? { context: characterContext(context) } : {}),
    ...(options ? { sheetOptions: {
      ...(options.status === 'active' || options.status === 'waiting' || options.status === 'archived' ? { status: options.status } : {}),
      ...(options.send === 'always' || options.send === 'auto' || options.send === 'never' ? { send: options.send } : {}),
      ...(Array.isArray(options.aliases) ? { aliases: strs(options.aliases, 20, 80) } : {}),
      ...(typeof options.aiUpdates === 'boolean' ? { aiUpdates: options.aiUpdates } : {}),
      ...(sheet ? { context: sheetContext(sheet) } : {}),
    } } : {}),
  };
}

function castSettings(r: Record<string, unknown>): DynamicCastSettings {
  return {
    ...(typeof r.matchNames === 'boolean' ? { matchNames: r.matchNames } : {}),
    ...(typeof r.reinject === 'boolean' ? { reinject: r.reinject } : {}),
    ...(typeof r.prepare === 'boolean' ? { prepare: r.prepare } : {}),
    ...(r.delivery === 'history' || r.delivery === 'temporary' ? { delivery: r.delivery } : {}),
    ...limits(r, 'keepTurns', 20), ...limits(r, 'maxPrepare', 5), ...limits(r, 'budgetTokens', 64_000),
  };
}

function parseLocalRules(v: unknown): LocalRule[] {
  return arr(v, 32).flatMap((value) => {
    const r = rec(value);
    return r ? [{ name: str(r.name, 100), text: txt(r.text), ...contextTriggers(r) }] : [];
  });
}

export function parseStoryContext(r: Record<string, unknown>): Pick<Story, 'packs' | 'dynamicCast' | 'narratorGuide' | 'localRules'> {
  const packs = parseStoryPacks(r.packs);
  const dynamicCast = rec(r.dynamicCast);
  return {
    ...(packs ? { packs } : {}),
    ...(dynamicCast ? { dynamicCast: castSettings(dynamicCast) } : {}),
    ...(typeof r.narratorGuide === 'boolean' ? { narratorGuide: r.narratorGuide } : {}),
    ...(Array.isArray(r.localRules) ? { localRules: parseLocalRules(r.localRules) } : {}),
  };
}

function parseCast(v: unknown, legacy?: LegacyCast[]): Character[] {
  const out: Character[] = [];
  // F09: If a cast array exceeds MAX_CAST, never silently drop the protagonist (`isPlayer: true`).
  const rawList = Array.isArray(v) ? v : [];
  let selected: unknown[] = rawList.slice(0, MAX_CAST);
  if (rawList.length > MAX_CAST && !selected.some((item) => rec(item)?.isPlayer === true)) {
    const heroIdx = rawList.findIndex((item) => rec(item)?.isPlayer === true);
    if (heroIdx >= MAX_CAST) selected = [...rawList.slice(0, MAX_CAST - 1), rawList[heroIdx]!];
  }
  for (const raw of selected) {
    const r = rec(raw);
    if (!r) continue;
    const hue = typeof r.hue === 'number' && Number.isFinite(r.hue) ? ((r.hue % 360) + 360) % 360 : 30;
    const c: Character = {
      id: idOf(r, 'c'),
      name: str(r.name, 120),
      role: str(r.role, 200),
      appearance: txt(r.appearance),
      personality: txt(r.personality),
      notes: txt(r.notes),
      present: r.present === true,
      hue,
      isPlayer: r.isPlayer === true,
      sheet: parseSheet(r.sheet),
    };
    const portrait = media(r.portrait);
    if (portrait) c.portrait = portrait;
    const context = rec(r.context);
    if (context) c.context = characterContext(context);
    if (legacy) {
      const expressions: LegacyCast['expressions'] = [];
      for (const [k, m] of Object.entries(rec(r.expressions) ?? {}).slice(0, 30)) {
        const ref = media(m);
        if (k.trim() && ref) expressions.push([k.slice(0, 40), ref]);
      }
      legacy.push({ ...(portrait ? { portrait } : {}), expressions, expression: typeof r.expression === 'string' ? r.expression : '' });
    }
    out.push(c);
  }
  return out;
}

const labelKey = (s: string) => s.trim().toLowerCase();

/** A non-empty label, at most GALLERY_LABEL_MAX characters and unique (case-insensitively) among `taken`; repaired by suffix, never dropped. */
function uniqueLabel(raw: string, taken: Set<string>): string | null {
  let base = raw.slice(0, GALLERY_LABEL_MAX);
  if (!base.trim()) return null;
  if (labelKey(base) === '@figure') base = 'Figure';
  let label = base;
  for (let n = 2; taken.has(labelKey(label)); n++) {
    const suffix = ` ${n}`;
    label = base.slice(0, GALLERY_LABEL_MAX - suffix.length).trimEnd() + suffix;
  }
  taken.add(labelKey(label));
  return label;
}

function parseForegrounds(v: unknown, cast: Character[]): Foreground[] {
  const out: Foreground[] = [];
  const taken = new Set<string>();
  for (const x of arr(v, MAX_FOREGROUNDS)) {
    const r = rec(x);
    const m = media(r?.media);
    if (!r || !m) continue;
    const label = uniqueLabel(nameOr(r.label, 'Foreground'), taken);
    if (!label) continue;
    const owner = typeof r.character === 'string' ? cast.find((c) => c.name && labelKey(c.name) === labelKey(r.character as string)) : undefined;
    out.push({ label, media: m, ...(owner ? { character: owner.name } : {}) });
  }
  return out;
}

/**
 * SN-012: per-character expressions became one flat foreground gallery. Every expression image keeps its media id
 * as "<Name> - <label>"; empty placeholders are dropped; the scene selection follows the image it showed.
 * A story that already has a `foregrounds` array only has its dangling scene reference repaired, so this is idempotent.
 */
function migrateForegrounds(fgs: Foreground[], scene: Scene, cast: Character[], legacy: LegacyCast[], legacyStory: boolean): void {
  const taken = new Set(fgs.map((f) => labelKey(f.label)));
  const moved = new Map<string, string>();
  const add = (label: string, mediaId: string, name: string): string | null => {
    if (fgs.length >= MAX_FOREGROUNDS) return null;
    const unique = uniqueLabel(label, taken);
    if (!unique) return null;
    fgs.push({ label: unique, media: mediaId, ...(name.trim() ? { character: name } : {}) });
    return unique;
  };
  cast.forEach((c, i) => {
    for (const [k, m] of legacy[i]?.expressions ?? []) {
      const added = add(c.name.trim() ? `${c.name.trim()} - ${k}` : k, m, c.name);
      if (added) moved.set(`${i}\n${k}`, added);
    }
  });
  const current = scene.foreground;
  if (!current || current === '@figure') return;
  const existing = fgs.find((f) => labelKey(f.label) === labelKey(current));
  if (existing && !legacyStory) {
    scene.foreground = existing.label;
    return;
  }
  delete scene.foreground;
  delete scene.foregroundLabel;
  if (!legacyStory) return;
  const i = cast.findIndex((c) => !c.isPlayer && c.name === current);
  const c = cast[i];
  const old = legacy[i];
  if (!c || !old) return;
  let label = old.expression ? moved.get(`${i}\n${old.expression}`) : undefined;
  if (!label && c.portrait) label = add(c.name, c.portrait, c.name) ?? undefined;
  if (label) scene.foreground = label;
}

function parseUsage(v: unknown): Usage | null {
  const r = rec(v);
  if (!r) return null;
  let diagnostics: unknown = null;
  try {
    const s = JSON.stringify(r.diagnostics ?? null);
    diagnostics = s.length <= 8000 ? JSON.parse(s) : null;
  } catch {
    diagnostics = null;
  }
  const d = rec(diagnostics);
  const costUsd = typeof r.costUsd === 'number' && Number.isFinite(r.costUsd) && r.costUsd >= 0
    ? r.costUsd : usdFromRaw(d?.usage, pricingOf(d));
  return {
    promptTokens: nnum(r.promptTokens),
    completionTokens: nnum(r.completionTokens),
    ...(nnum(r.reasoningTokens) !== null ? { reasoningTokens: nnum(r.reasoningTokens) } : {}),
    totalTokens: nnum(r.totalTokens),
    cacheReadTokens: nnum(r.cacheReadTokens),
    cacheWriteTokens: nnum(r.cacheWriteTokens),
    cost: typeof r.cost === 'number' && Number.isFinite(r.cost) ? r.cost : null,
    costUsd,
    diagnostics,
  };
}

/** A name can be cleared while what it names stays. What a loader skips is lost with the next save. */
const nameOr = (name: unknown, fallback: string): string => (typeof name === 'string' && name.trim() ? name : fallback);
const anyText = (...texts: unknown[]): boolean => texts.some((t) => typeof t === 'string' && !!t.trim());

/** Whole, whatever its size: the Codex has no limits. */
function parseCodex(v: unknown): CodexEntry[] {
  const out: CodexEntry[] = [];
  const slugs = new Set<string>();
  for (const x of arr(v, Infinity)) {
    const r = rec(x);
    if (!r || !anyText(r.title, r.content, r.description)) continue;
    const title = nameOr(r.title, 'Untitled');
    let slug = slugify(str(r.slug, 60) || title);
    for (let i = 2; slugs.has(slug); i++) slug = `${slugify(title).slice(0, 55)}-${i}`;
    slugs.add(slug);
    const keywords = cleanKeys(r.keywords ?? r.keys);
    const negativeKeywords = cleanKeys(r.negativeKeywords);
    const lockedHint = txt(r.lockedHint), callWhen = txt(r.callWhen).trim();
    out.push({
      id: idOf(r, 'x'),
      slug,
      title,
      description: txt(r.description),
      content: txt(r.content),
      category: CODEX_CATEGORIES.includes(r.category as CodexCategory) ? (r.category as CodexCategory) : 'lore',
      writable: r.writable === true,
      origin: r.origin === 'ai' ? 'ai' : 'author',
      pinned: r.pinned === true,
      revealed: r.revealed !== false,
      ...(keywords.length ? { keywords } : {}),
      ...(negativeKeywords.length ? { negativeKeywords } : {}),
      ...(callWhen ? { callWhen } : {}),
      ...(r.autoExpand === true ? { autoExpand: true } : {}),
      ...(r.readOnce === true ? { readOnce: true } : {}),
      ...(r.consumed === true ? { consumed: true } : {}),
      ...(r.unlockable === true ? { unlockable: true } : {}),
      ...(r.hiddenFromPlayer === true ? { hiddenFromPlayer: true } : {}),
      ...(r.spoiler === true ? { spoiler: true } : {}),
      ...(lockedHint ? { lockedHint } : {}),
    });
  }
  return out;
}

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A stat name → number map whose names exist in `names` (case-insensitive, stored with the schema spelling). */
function statNumbers(v: unknown, names: string[], max = 40): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(rec(v) ?? {}).slice(0, max)) {
    const name = names.find((x) => x.toLowerCase() === k.trim().toLowerCase());
    if (!name || RESERVED_KEYS.has(name) || typeof n !== 'number' || !Number.isFinite(n)) continue;
    out[name] = n;
  }
  return out;
}

const statText = (v: unknown, max: number): string => (typeof v === 'number' && Number.isFinite(v) ? String(v) : str(v, max));

function parseProgression(v: unknown, stats: StatDef[]): Progression | undefined {
  const r = rec(v);
  if (!r) return undefined;
  const numeric = stats.filter((s) => s.kind === 'number').map((s) => s.name);
  const pick = (x: unknown) => (typeof x === 'string' ? numeric.find((n) => n.toLowerCase() === x.trim().toLowerCase()) : undefined);
  const level = pick(r.level);
  const xp = pick(r.xp);
  if (!level || !xp || level === xp) return undefined;
  const table = arr(r.xpTable, 200).filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
  const xpBase = fnum(r.xpBase);
  const xpPerLevel = fnum(r.xpPerLevel);
  if (!table.length && xpBase + xpPerLevel <= 0) return undefined;
  const maxLevel = nnum(r.maxLevel);
  return {
    level,
    xp,
    xpBase,
    xpPerLevel,
    ...(table.length ? { xpTable: table } : {}),
    xpMode: r.xpMode === 'total' ? 'total' : 'spend',
    ...(maxLevel && maxLevel >= 1 ? { maxLevel: Math.floor(maxLevel) } : {}),
    gains: statNumbers(r.gains, stats.filter((s) => s.kind === 'number' && s.name !== level).map((s) => s.name)),
  };
}

function parseRpg(v: unknown): RpgSchema {
  const r = rec(v);
  if (!r) return defaultRpg(false);
  const stats: StatDef[] = [];
  const raw: Array<Record<string, unknown>> = [];
  for (const x of arr(r.stats, 40)) {
    const s = rec(x);
    if (!s || typeof s.name !== 'string' || !s.name.trim()) continue;
    if (stats.some((d) => d.name.toLowerCase() === (s.name as string).slice(0, 60).toLowerCase())) continue;
    const d: StatDef = { name: s.name.slice(0, 60), kind: s.kind === 'text' ? 'text' : 'number', default: statText(s.default, 200) };
    const max = statText(s.max, 60);
    if (max.trim()) d.max = max;
    stats.push(d);
    raw.push(s);
  }
  const names = stats.map((s) => s.name);
  stats.forEach((d, i) => {
    const s = raw[i]!;
    if (d.kind !== 'number') {
      delete d.max;
      return;
    }
    if (typeof s.min === 'number' && Number.isFinite(s.min)) d.min = s.min;
    if (MAX_POLICIES.includes(s.onMaxChange as never)) d.onMaxChange = s.onMaxChange as StatDef['onMaxChange'];
    const f = rec(s.formula);
    if (f) d.formula = { base: fnum(f.base), per: statNumbers(f.per, names.filter((n) => n !== d.name)) };
    const c = rec(s.cost);
    const currency = typeof c?.stat === 'string' ? stats.find((x) => x.kind === 'number' && x.name !== d.name && x.name.toLowerCase() === (c.stat as string).trim().toLowerCase()) : undefined;
    if (currency && typeof c?.amount === 'number' && Number.isFinite(c.amount) && c.amount > 0) d.cost = { stat: currency.name, amount: c.amount };
  });
  const progression = parseProgression(r.progression, stats);
  return { enabled: r.enabled === true, stats, ...(progression ? { progression } : {}) };
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const MAX_CHAPTER_SOURCES = 10000;
function parseProvenance(v: unknown): ChapterSource[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ChapterSource[] = [];
  for (const raw of v) {
    const r = rec(raw);
    if (!r || !count(r.version) || !count(r.applied) || !count(r.rejected)) continue;
    const turnId = refOf(r.turnId, 't');
    if (!turnId) continue;
    if (out.length >= MAX_CHAPTER_SOURCES) throw new MechanicsHistoryError(`A chapter cannot contain more than ${MAX_CHAPTER_SOURCES} provenance entries.`);
    out.push({ turnId, version: r.version, applied: r.applied, rejected: r.rejected });
  }
  return out;
}
function parseChapterOne(raw: unknown, turnCount?: number): Chapter | null {
  const r = rec(raw);
  if (!r || typeof r.summary !== 'string') return null;
  const fromTurn = Math.floor(nnum(r.fromTurn) ?? 0);
  const toTurn = Math.floor(nnum(r.toTurn) ?? 0);
  if (fromTurn < 0 || toTurn <= fromTurn) return null;
  if (turnCount !== undefined && turnCount > 0 && toTurn > turnCount) return null;
  const level = COMPRESSION_LEVELS.find((l) => l === r.level);
  const usage = parseUsage(r.usage);
  const provenance = parseProvenance(r.provenance);
  const num = nnum(r.number);
  return {
    id: idOf(r, 'ch'),
    ...(num !== null && num >= 1 ? { number: Math.floor(num) } : {}),
    title: str(r.title, 200, 'Chapter'),
    summary: r.summary,
    fromTurn,
    toTurn,
    frozenAt: nnum(r.frozenAt) ?? Date.now(),
    ...(level ? { level } : {}),
    ...(typeof r.model === 'string' && r.model ? { model: r.model.slice(0, 200) } : {}),
    ...(usage ? { usage } : {}),
    ...(r.noAutoJoin === true ? { noAutoJoin: true } : {}),
    ...(provenance ? { provenance } : {}),
    ...(typeof r.mechanicsEvidence === 'string' && r.mechanicsEvidence ? { mechanicsEvidence: r.mechanicsEvidence.slice(0, MAX_CHAPTER_EVIDENCE) } : {}),
  };
}

function parseChapters(v: unknown, turnCount?: number): Chapter[] {
  const out: Chapter[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    const ch = parseChapterOne(x, turnCount);
    if (ch) out.push(ch);
  }
  const sorted = out.sort((a, b) => a.fromTurn - b.fromTurn || a.toTurn - b.toTurn);
  // Keep non-overlapping sorted chapters (may start after an arc or span around a deleted middle range).
  const valid: Chapter[] = [];
  let cursor = 0;
  for (const ch of sorted) {
    if (ch.fromTurn >= cursor && ch.toTurn > ch.fromTurn) {
      valid.push(ch);
      cursor = ch.toTurn;
    }
  }
  return valid;
}

function parseArcs(v: unknown, turnCount?: number): StoryArc[] | undefined {
  if (!Array.isArray(v) || !v.length) return undefined;
  const out: StoryArc[] = [];
  for (const raw of v) {
    const r = rec(raw);
    if (!r || typeof r.summary !== 'string') continue;
    const fromTurn = Math.floor(nnum(r.fromTurn) ?? 0);
    const toTurn = Math.floor(nnum(r.toTurn) ?? 0);
    if (fromTurn < 0 || toTurn <= fromTurn) continue;
    if (turnCount !== undefined && turnCount > 0 && toTurn > turnCount) continue;
    const chapters = parseChapters(r.chapters, turnCount);
    const usage = parseUsage(r.usage);
    out.push({
      id: idOf(r, 'arc'),
      number: Math.max(1, Math.floor(nnum(r.number) ?? out.length + 1)),
      title: str(r.title, 200, `Part ${out.length + 1}`),
      summary: r.summary,
      fromTurn,
      toTurn,
      chapters,
      createdAt: nnum(r.createdAt) ?? Date.now(),
      ...(typeof r.model === 'string' && r.model ? { model: r.model.slice(0, 200) } : {}),
      ...(usage ? { usage } : {}),
    });
  }
  return out.length ? out.sort((a, b) => a.fromTurn - b.fromTurn) : undefined;
}

function parseDeletedRanges(v: unknown, turnCount?: number): VerbatimRange[] | undefined {
  if (!Array.isArray(v) || !v.length) return undefined;
  const out: VerbatimRange[] = [];
  for (const raw of v) {
    const r = rec(raw);
    if (!r) continue;
    const fromTurn = Math.floor(nnum(r.fromTurn) ?? 0);
    const toTurn = Math.floor(nnum(r.toTurn) ?? 0);
    if (fromTurn < 0 || toTurn <= fromTurn) continue;
    if (turnCount !== undefined && turnCount > 0 && toTurn > turnCount) continue;
    out.push({ id: idOf(r, 'vr'), fromTurn, toTurn });
  }
  return out.length ? out.sort((a, b) => a.fromTurn - b.fromTurn) : undefined;
}

function parseThreads(v: unknown): OpenThread[] | undefined {
  if (!Array.isArray(v) || !v.length) return undefined;
  const out: OpenThread[] = [];
  for (const raw of v.slice(0, 500)) {
    const r = rec(raw);
    if (!r || typeof r.text !== 'string' || !r.text.trim()) continue;
    const openedIn = typeof r.openedInChapter === 'string' ? refOf(r.openedInChapter, 'ch') : null;
    const closedIn = typeof r.closedInChapter === 'string' ? refOf(r.closedInChapter, 'ch') : null;
    out.push({
      id: idOf(r, 'th'),
      num: Math.max(1, Math.floor(nnum(r.num) ?? out.length + 1)),
      text: r.text.trim().slice(0, 400),
      status: r.status === 'closed' ? 'closed' : 'open',
      ...(openedIn ? { openedInChapter: openedIn } : {}),
      ...(closedIn ? { closedInChapter: closedIn } : {}),
      ...(r.userTouched === true ? { userTouched: true } : {}),
      createdAt: nnum(r.createdAt) ?? Date.now(),
    });
  }
  return out.length ? out : undefined;
}

function parseCodexSuggestions(v: unknown): CodexSuggestion[] | undefined {
  if (!Array.isArray(v) || !v.length) return undefined;
  const out: CodexSuggestion[] = [];
  for (const raw of v) {
    const r = rec(raw);
    if (!r || typeof r.content !== 'string' || !r.content.trim()) continue;
    const cat = CODEX_CATEGORIES.includes(r.category as CodexCategory) && r.category !== 'character'
      ? (r.category as Exclude<CodexCategory, 'character'>) : 'lore';
    const chapterId = typeof r.chapterId === 'string' ? (refOf(r.chapterId, 'ch') ?? '') : '';
    out.push({
      id: idOf(r, 'sug'),
      chapterId,
      chapterLabel: str(r.chapterLabel, 80),
      category: cat,
      title: nameOr(r.title, 'Untitled').trim(),
      keywords: cleanKeys(r.keywords),
      content: r.content.trim(),
      createdAt: nnum(r.createdAt) ?? Date.now(),
    });
  }
  return out.length ? out : undefined;
}

/** Retired function settings are kept verbatim as inert data; nothing reads them. */
function parseLegacy(r: Record<string, unknown>): LegacyData | undefined {
  const out: LegacyData = {};
  if (r.tools !== undefined && r.tools !== null) out.tools = r.tools;
  const p = rec(r.prompts);
  if (p) {
    const kept: Record<string, string> = {};
    for (const k of ['rpg', 'functionsFirst', 'finalRound'] as const) if (typeof p[k] === 'string' && p[k]) kept[k] = (p[k] as string);
    if (Object.keys(kept).length) out.prompts = kept;
  }
  const prior = rec(r.legacy);
  if (prior) {
    if (out.tools === undefined && prior.tools !== undefined) out.tools = prior.tools;
    const pp = rec(prior.prompts);
    if (pp) {
      const kept: Record<string, string> = { ...(out.prompts ?? {}) };
      for (const [k, x] of Object.entries(pp)) if (typeof x === 'string' && kept[k] === undefined) kept[k] = x;
      if (Object.keys(kept).length) out.prompts = kept;
    }
  }
  return out.tools !== undefined || out.prompts ? out : undefined;
}
/** Passive legacy exchange (assistant calls and tool results of a retired version), stored losslessly and never sent. */
function parseExchange(v: unknown): LegacyMessage[] {
  const out: LegacyMessage[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    const r = rec(x);
    if (!r || typeof r.role !== 'string') return [];
    const m: LegacyMessage = { role: r.role.slice(0, 20), content: typeof r.content === 'string' ? r.content : null };
    if (Array.isArray(r.tool_calls)) {
      m.tool_calls = [];
      for (const c of r.tool_calls) {
        const cr = rec(c);
        const f = rec(cr?.function);
        if (!cr || !f || typeof cr.id !== 'string' || typeof f.name !== 'string' || typeof f.arguments !== 'string') return [];
        m.tool_calls.push({ id: cr.id.slice(0, 200), type: 'function', function: { name: f.name.slice(0, 64), arguments: f.arguments } });
      }
    }
    if (typeof r.tool_call_id === 'string') m.tool_call_id = r.tool_call_id.slice(0, 200);
    out.push(m);
  }
  return out;
}
const strs = (v: unknown, max: number, len = 120): string[] => arr(v, max).filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, len));
const statVal = (v: unknown): StatValue | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? v.slice(0, 200) : null);
const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0);

function parseSheetChange(v: unknown): SheetChange[] {
  const r = rec(v);
  if (!r || typeof r.name !== 'string') return [];
  const stats: StatChange[] = arr(r.stats, 80).flatMap((x) => {
    const s = rec(x);
    if (!s || typeof s.name !== 'string') return [];
    const max = typeof s.max === 'number' && Number.isFinite(s.max) ? s.max : null;
    return [{ name: s.name.slice(0, 60), before: statVal(s.before), after: statVal(s.after), ...(max !== null ? { max } : {}), ...(s.auto === true ? { auto: true } : {}) }];
  });
  const items: ItemChange[] = arr(r.items, 80).flatMap((x) => {
    const s = rec(x);
    return s && typeof s.name === 'string'
      ? [{ name: s.name.slice(0, 120), before: int(s.before), after: int(s.after), ...(typeof s.equipped === 'boolean' ? { equipped: s.equipped } : {}) }]
      : [];
  });
  const skills: SkillChange[] = arr(r.skills, 40).flatMap((x) => {
    const s = rec(x);
    const change = s?.change === 'added' || s?.change === 'changed' || s?.change === 'removed' ? s.change : null;
    return s && typeof s.name === 'string' && change ? [{ name: s.name.slice(0, 120), change, description: str(s.description, 1000) }] : [];
  });
  const lv = rec(r.level);
  return [{
    characterId: str(r.characterId, 64),
    name: r.name.slice(0, 120),
    isPlayer: r.isPlayer === true,
    rev: Math.max(0, int(r.rev)),
    reason: str(r.reason, 300),
    stats,
    items,
    skills,
    notes: r.notes === true,
    ...(lv ? { level: { from: int(lv.from), to: int(lv.to), xpToNext: typeof lv.xpToNext === 'number' && Number.isFinite(lv.xpToNext) ? lv.xpToNext : null, ...(typeof lv.stat === 'string' && lv.stat ? { stat: lv.stat.slice(0, 60) } : {}) } } : {}),
  }];
}

function parseCodexViewEntry(v: unknown): CodexViewEntry[] {
  const r = rec(v);
  if (!r || typeof r.slug !== 'string' || typeof r.title !== 'string') return [];
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : undefined);
  const extra: Partial<CodexViewEntry> = {};
  if (n(r.edits) !== undefined) extra.edits = n(r.edits);
  if (n(r.appended) !== undefined) extra.appended = n(r.appended);
  if (n(r.charsBefore) !== undefined) extra.charsBefore = n(r.charsBefore);
  if (n(r.charsAfter) !== undefined) extra.charsAfter = n(r.charsAfter);
  return [{
    slug: r.slug.slice(0, 120),
    title: r.title.slice(0, 200),
    category: CODEX_CATEGORIES.includes(r.category as CodexCategory) ? (r.category as CodexCategory) : 'lore',
    wasHidden: r.wasHidden === true,
    writable: r.writable === true,
    ...extra,
  }];
}

/** UI-only data of a stored function call; anything malformed is dropped and the card falls back to the raw result. */
export function parseToolView(v: unknown): ToolView | undefined {
  const r = rec(v);
  if (!r) return undefined;
  if (r.kind === 'sheets' && r.action === 'read') return { kind: 'sheets', action: 'read', names: strs(r.names, 10), unknown: strs(r.unknown, 10) };
  if (r.kind === 'sheets' && r.action === 'update') {
    return { kind: 'sheets', action: 'update', status: r.status === 'unchanged' ? 'unchanged' : 'applied', changes: arr(r.changes, 10).flatMap(parseSheetChange) };
  }
  if (r.kind === 'codex' && (r.action === 'read' || r.action === 'update' || r.action === 'create' || r.action === 'delete')) {
    return { kind: 'codex', action: r.action, entries: arr(r.entries, 10).flatMap(parseCodexViewEntry) };
  }
  if (r.kind === 'dice') {
    return {
      kind: 'dice', notation: str(r.notation, 40), reason: str(r.reason, 300),
      rolls: arr(r.rolls, 20).filter((x): x is number => typeof x === 'number' && Number.isFinite(x)), sides: int(r.sides), modifier: int(r.modifier), total: int(r.total),
    };
  }
  if (r.kind === 'dice_batch') {
    const rolls = arr(r.rolls, 10).flatMap((x): DiceRollView[] => {
      const d = rec(x);
      if (!d) return [];
      return [{
        notation: str(d.notation, 40), reason: str(d.reason, 300),
        rolls: arr(d.rolls, 20).filter((n): n is number => typeof n === 'number' && Number.isFinite(n)), sides: int(d.sides), modifier: int(d.modifier), total: int(d.total),
      }];
    });
    return rolls.length ? { kind: 'dice_batch', rolls } : undefined;
  }
  if (r.kind === 'cast' && r.action === 'create' && typeof r.name === 'string') {
    return { kind: 'cast', action: 'create', characterId: str(r.characterId, 64), name: r.name.slice(0, 120), role: str(r.role, 200) };
  }
  return undefined;
}

function parseToolEvents(v: unknown): ToolEvent[] {
  const out: ToolEvent[] = [];
  for (const x of arr(v, Infinity)) {
    const r = rec(x);
    if (!r || typeof r.name !== 'string') continue;
    const view = parseToolView(r.view);
    out.push({
      name: r.name.slice(0, 64), args: typeof r.args === 'string' ? r.args : '', result: typeof r.result === 'string' ? r.result : '', ok: r.ok === true,
      ...(view ? { view } : {}),
      ...(r.duplicate === true ? { duplicate: true } : {}),
    });
  }
  return out;
}

function roundMechanics(v: unknown): RoundMechanics | undefined {
  const r = rec(v);
  if (!r || !count(r.catalogueChars) || !count(r.sheetsChars) || !count(r.resultsChars) || !count(r.omittedSheets) || !count(r.calls)) return undefined;
  return { catalogueChars: r.catalogueChars, sheetsChars: r.sheetsChars, resultsChars: r.resultsChars, omittedSheets: r.omittedSheets, calls: r.calls };
}
function parseRounds(v: unknown): RoundInfo[] {
  const out: RoundInfo[] = [];
  for (const x of arr(v, Infinity)) {
    const r = rec(x);
    if (!r) continue;
    const mechanics = roundMechanics(r.mechanics);
    out.push({
      usage: parseUsage(r.usage),
      toolCalls: Math.floor(nnum(r.toolCalls) ?? 0),
      finishReason: typeof r.finishReason === 'string' ? r.finishReason.slice(0, 60) : null,
      toolChoice: typeof r.toolChoice === 'string' ? r.toolChoice.slice(0, 20) : null,
      reasoning: optTxt(r.reasoning),
      purpose: r.purpose === 'media' || r.purpose === 'sheets' ? r.purpose : 'narration',
      model: optText(r.model, 200),
      ...(r.narratedWithCalls === true ? { narratedWithCalls: true } : {}),
      ...(mechanics ? { mechanics } : {}),
    });
  }
  return out;
}

/** Source ids determine valid links; the same import memo remaps every incarnation of a sheet. */
function storedMechanics(raw: unknown, rawCast: unknown): Mechanics | undefined {
  if (!rec(raw)) return undefined;
  const castMap = new Map<string, string>();
  for (const c of arr(rawCast, MAX_CAST)) {
    const id = rec(c)?.id, mapped = refOf(id, 'c');
    if (typeof id === 'string' && mapped) castMap.set(id, mapped);
  }
  const m = parseMechanics(raw, [...castMap.keys()]);
  if (!m || keepIds) return m;
  return remapIds(m, new Map(m.sheets.map((s) => [s.id, idOf({ id: s.id }, 'sh')])), castMap);
}
function parseTextSheetsList(v: unknown): TextSheet[] {
  const out: TextSheet[] = [];
  for (const raw of arr(v, 200)) {
    const r = rec(raw);
    if (!r || typeof r.name !== 'string') continue;
    const castId = typeof r.castId === 'string' ? refOf(r.castId, 'c') : null;
    const status = r.status === 'waiting' || r.status === 'archived' ? r.status : 'active';
    const context = rec(r.context);
    const send = r.send === 'always' || r.send === 'never' ? r.send : 'auto';
    const origin = r.origin === 'ai' || r.origin === 'imported' || r.origin === 'converted' ? r.origin : 'user';
    out.push({
      id: idOf(r, 'sh'),
      name: str(r.name, 120) || 'Character',
      aliases: strs(r.aliases, 20, 80),
      castId,
      ...(r.isProtagonist === true ? { isProtagonist: true } : {}),
      text: txt(r.text),
      status,
      send,
      ...(context ? { context: sheetContext(context) } : {}),
      aiUpdates: r.aiUpdates !== false,
      origin,
      ...(r.firstReadDone === true ? { firstReadDone: true } : {}),
      updatedAt: nnum(r.updatedAt) ?? Date.now(),
    });
  }
  return out;
}

function parseSheetChangeLogs(v: unknown): SheetChangeLog[] {
  const out: SheetChangeLog[] = [];
  const validResults = new Set(['added', 'changed', 'removed', 'created', 'reconciled', 'moved', 'locked', 'unchanged', 'not applied', 'nothing to remove']);
  for (const raw of arrTail(v, MAX_HISTORY_ENTRIES)) {
    const r = rec(raw);
    if (!r || typeof r.sheetId !== 'string' || typeof r.result !== 'string' || !validResults.has(r.result)) continue;
    const sheetId = refOf(r.sheetId, 'sh');
    if (!sheetId) continue;
    const turnId = typeof r.turnId === 'string' ? (refOf(r.turnId, 't') ?? undefined) : undefined;
    out.push({
      id: idOf(r, 'sc'),
      at: nnum(r.at) ?? Date.now(),
      ...(turnId ? { turnId } : {}),
      sheetId,
      sheetName: str(r.sheetName, 120),
      by: r.by === 'panel' || r.by === 'user' ? r.by : 'ai',
      result: r.result as SheetChangeLog['result'],
      ...(typeof r.before === 'string' ? { before: r.before } : {}),
      ...(typeof r.after === 'string' ? { after: r.after } : {}),
      ...(typeof r.section === 'string' ? { section: r.section.slice(0, 80) } : {}),
      ...(typeof r.why === 'string' ? { why: r.why.slice(0, 200) } : {}),
      ...(r.undone === true ? { undone: true } : {}),
    });
  }
  return out;
}

function parsePanelActionsList(v: unknown): PanelAction[] {
  const out: PanelAction[] = [];
  for (const raw of arr(v, 100)) {
    const r = rec(raw);
    if (!r || typeof r.type !== 'string') continue;
    const id = str(r.id, 64) || newId('pa');
    if (r.type === 'point' && typeof r.name === 'string' && (r.by === 1 || r.by === -1)) {
      out.push({ id, type: 'point', name: r.name.slice(0, 80), by: r.by });
    } else if (r.type === 'equip' && typeof r.item === 'string') {
      out.push({ id, type: 'equip', item: r.item.slice(0, 120), slot: str(r.slot, 60) });
    } else if (r.type === 'unequip' && typeof r.item === 'string') {
      out.push({ id, type: 'unequip', item: r.item.slice(0, 120) });
    } else if (r.type === 'sell' && typeof r.item === 'string' && typeof r.on === 'boolean') {
      out.push({ id, type: 'sell', item: r.item.slice(0, 120), on: r.on });
    } else if (r.type === 'drop' && typeof r.item === 'string') {
      out.push({ id, type: 'drop', item: r.item.slice(0, 120) });
    }
  }
  return out;
}

function parseSheetUpdateRecord(v: unknown): SheetUpdateRecord | undefined {
  const r = rec(v);
  if (!r || typeof r.status !== 'string') return undefined;
  const statuses = new Set(['pending', 'updating', 'updated', 'no_changes', 'failed', 'review']);
  if (!statuses.has(r.status)) return undefined;
  const rejected: Array<{ line: string; why: string }> = [];
  for (const x of arr(r.rejected, 100)) {
    const o = rec(x);
    if (o && typeof o.line === 'string' && typeof o.why === 'string') {
      rejected.push({ line: o.line.slice(0, 400), why: o.why.slice(0, 120) });
    }
  }
  const usage = parseUsage(r.usage);
  return {
    status: (r.status === 'updating' ? 'pending' : r.status) as SheetUpdateRecord['status'],
    changes: parseSheetChangeLogs(r.changes),
    rejected,
    ...(Array.isArray(r.proposed) ? { proposed: parseTextSheetsList(r.proposed) } : {}),
    ...(Array.isArray(r.baseSheets) ? { baseSheets: parseTextSheetsList(r.baseSheets) } : {}),
    ...(Array.isArray(r.sheets) ? { sheets: parseTextSheetsList(r.sheets) } : {}),
    ...(typeof r.error === 'string' ? { error: r.error.slice(0, 500) } : {}),
    ...(typeof r.rawResponse === 'string' ? { rawResponse: r.rawResponse } : {}),
    ...(usage ? { usage } : {}),
    ...(typeof r.model === 'string' ? { model: r.model.slice(0, 200) } : {}),
  };
}

function parseStorySheets(v: unknown, turnCount: number): StorySheets | undefined {
  const r = rec(v);
  if (!r) return undefined;
  const sr = rec(r.settings) ?? {};
  const d = defaultSheetsSettings(sr.enabled === true);
  const updates = sr.updates === 'interval' || sr.updates === 'manual' || sr.updates === 'narrator' || sr.updates === 'direct' ? sr.updates : 'every';
  const every = Math.max(2, Math.min(5, Math.floor(fnum(sr.every, d.every))));
  const reasoning = parseReasoning(sr.reasoning);
  const provider = parseProviderChoice(sr.provider);
  const settings: TextSheetsSettings = {
    enabled: sr.enabled === true,
    updates,
    every,
    model: str(sr.model, 200, d.model),
    ...(typeof sr.temperature === 'string' && sr.temperature.trim() ? { temperature: sr.temperature.trim().slice(0, 10) } : {}),
    maxTokens: str(sr.maxTokens, 10),
    ...(provider ? { provider } : {}),
    ...(reasoning ? { reasoning } : {}),
    others: sr.others !== false,
    narrate: sr.narrate !== false,
  };
  const conv = rec(r.convertedNotice);
  const convertedNotice = conv
    ? {
        ...(Array.isArray(conv.customFunctions) ? { customFunctions: strs(conv.customFunctions, 30, 80) } : {}),
        ...(Array.isArray(conv.editedPrompts) ? { editedPrompts: strs(conv.editedPrompts, 30, 80) } : {}),
      }
    : undefined;
  return {
    settings,
    list: parseTextSheetsList(r.list).map(sheet => ({ ...sheet, ...sheetContent(sheet.text) })),
    excluded: strs(r.excluded, 100, 120),
    readToTurn: Math.min(turnCount, Math.max(0, Math.floor(nnum(r.readToTurn) ?? 0))),
    ...sheetReadPart(r.readPart),
    history: parseSheetChangeLogs(r.history),
    pendingActions: parsePanelActionsList(r.pendingActions),
    manualFixes: strs(r.manualFixes, 50, 300),
    ...(convertedNotice ? { convertedNotice } : {}),
  };
}

function sheetReadPart(v: unknown): { readPart?: SheetReadPart } {
  const r = rec(v), chars = nnum(r?.chars);
  return chars && typeof r?.hash === 'string' && /^[a-f0-9]{8}$/.test(r.hash) ? { readPart: { chars: Math.floor(chars), hash: r.hash } } : {};
}

function parseSnapshot(v: unknown): Snapshot | null {
  const r = rec(v);
  if (!r) return null;
  const mechanics = storedMechanics(r.mechanics, r.cast);
  const sheets = Array.isArray(r.sheets) ? parseTextSheetsList(r.sheets) : undefined;
  const readToTurn = nnum(r.readToTurn);
  return {
    cast: parseCast(r.cast),
    ...(Array.isArray(r.codex) ? { codex: parseCodex(r.codex) } : {}),
    scene: parseScene(r.scene),
    ...(sheets ? { sheets } : {}),
    ...(sheets && readToTurn !== null ? { readToTurn: Math.max(0, Math.floor(readToTurn)), ...sheetReadPart(r.readPart) } : {}),
    ...(mechanics || r.mechanics === null ? { mechanics: mechanics ?? null } : {}),
  };
}

function parseMediaOutcome(v: unknown): MediaOutcome | undefined {
  const r = rec(v);
  return r && (r.status === 'selected' || r.status === 'error')
    ? { status: r.status, message: txt(r.message) } : undefined;
}

function castReferences(v: unknown): { castRefs?: CastReference[] } {
  const castRefs = arr(v, MAX_CAST).flatMap((value) => {
    const r = rec(value);
    const castId = refOf(r?.castId, 'c');
    return castId && typeof r?.signature === 'string' && /^[a-f0-9]{8}$/.test(r.signature)
      ? [{ castId, signature: r.signature }] : [];
  });
  return castRefs.length ? { castRefs } : {};
}

function passageContext(r: Record<string, unknown>): PassageContext {
  const ids = (value: unknown, prefix: 'c' | 'sh') => {
    if (!Array.isArray(value) || value.length > (prefix === 'c' ? MAX_CAST : 200)) return undefined;
    const result = new Set<string>();
    for (const raw of value) {
      const id = refOf(raw, prefix);
      if (!id) return undefined;
      result.add(id);
    }
    return [...result];
  };
  const roster = rec(r.sceneCast);
  const castIds = ids(roster?.castIds, 'c'), sheetIds = ids(roster?.sheetIds, 'sh');
  const unlinkedNames = roster?.unlinkedNames === undefined ? [] : parseSceneNames(roster.unlinkedNames);
  const sentSheetIds = ids(r.sentSheetIds, 'sh');
  const issue = r.sceneCastIssue;
  return {
    ...(castIds && sheetIds && unlinkedNames
      ? { sceneCast: { castIds, sheetIds, ...(unlinkedNames.length ? { unlinkedNames } : {}) } } : {}),
    ...(issue === 'invalid' || issue === 'ambiguous' || issue === 'unknown' || issue === 'protagonist' ? { sceneCastIssue: issue } : {}),
    ...(sentSheetIds ? { sentSheetIds } : {}),
  };
}

function storedCodexEdits(value: unknown): { codexEdits?: CodexEdit[] } {
  const codexEdits: CodexEdit[] = [];
  for (const item of arr(value, Infinity)) {
    const r = rec(item);
    const id = refOf(r?.id, 'x'), before = rec(r?.before), after = rec(r?.after);
    if (!id || !before || !after) continue;
    const values = (v: Record<string, unknown>) => ({
      ...(typeof v.content === 'string' ? { content: v.content } : {}), revealed: v.revealed === true, consumed: v.consumed === true,
    });
    codexEdits.push({ id, before: values(before), after: values(after) });
  }
  return codexEdits.length ? { codexEdits } : {};
}

function parseSwipes(v: unknown, keepAfter: boolean, customTools?: ReadonlySet<string>): Swipe[] {
  const out: Swipe[] = [];
  for (const x of arr(v, Infinity)) {
    const r = rec(x);
    if (!r || typeof r.narration !== 'string') continue;
    const openingId = r.source === 'author' ? refOf(r.openingId, 'op') : null;
    const receipts = parseReceipts(r.receipts, MAX_IMPORT_BYTES, customTools);
    const sheetUpdate = parseSheetUpdateRecord(r.sheetUpdate);
    const lore = parseLore(r.lore);
    out.push({
      ...(r.source === 'author' ? { source: 'author' as const } : {}),
      ...(openingId ? { openingId } : {}),
      ...(receipts ? { receipts } : {}),
      ...(sheetUpdate ? { sheetUpdate } : {}),
      ...(lore ? { lore } : {}),
      ...storedCodexEdits(r.codexEdits),
      ...castReferences(r.castRefs),
      ...passageContext(r),
      narration: txt(r.narration),
      reasoning: optTxt(r.reasoning),
      toolEvents: parseToolEvents(r.toolEvents),
      exchange: parseExchange(r.exchange),
      rounds: parseRounds(r.rounds),
      usage: parseUsage(r.usage),
      model: typeof r.model === 'string' ? r.model.slice(0, 200) : null,
      createdAt: nnum(r.createdAt) ?? Date.now(),
      guidance: txt(r.guidance),
      after: keepAfter ? parseSnapshot(r.after) : null,
      media: parseMediaOutcome(r.media),
    });
  }
  return out;
}

/** Lore blocks exactly as sent; a malformed list is dropped whole rather than altered. */
function parseLore(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.length && v.every((x) => typeof x === 'string') ? v.slice() : undefined;
}

function parseTurns(v: unknown, customTools?: ReadonlySet<string>): Turn[] {
  const out: Turn[] = [];
  // No cap: slicing would silently drop turns on the next save. The import size limit is the only bound.
  const list = Array.isArray(v) ? v : [];
  // The starting state survives too: a new playthrough begins from it.
  const start = rec(rec(list[0])?.snapshot) ? 0 : 1;
  list.forEach((raw, i) => {
    const r = rec(raw);
    if (!r || typeof r.narration !== 'string') return;
    const receipts = parseReceipts(r.receipts, MAX_IMPORT_BYTES, customTools), playerRolls = parseRolls(r.playerRolls);
    // Keep an exported mechanical version restorable even if it is older than the legacy import window.
    const hasState = (snap: unknown) => rec(snap)?.mechanics !== undefined;
    const keep = keepIds || i >= list.length - SNAPSHOT_KEEP || !!receipts?.length || !!playerRolls?.length || hasState(r.snapshot)
      || (Array.isArray(r.swipes) && r.swipes.some((sw) => { const s = rec(sw); return s && (hasState(s.after) || (Array.isArray(s.receipts) && s.receipts.length)); }));
    const rounds = parseRounds(r.rounds);
    const swipes = parseSwipes(r.swipes, keep, customTools);
    const si = nnum(r.swipeIndex);
    const sheetUpdate = parseSheetUpdateRecord(r.sheetUpdate);
    const panelActions = Array.isArray(r.panelActions) ? parsePanelActionsList(r.panelActions) : undefined;
    const preReplySheets = Array.isArray(r.preReplySheets) ? parseTextSheetsList(r.preReplySheets) : undefined;
    out.push({
      id: idOf(r, 't'),
      kind: r.kind === 'opening' || r.kind === 'continue' ? r.kind : 'action',
      input: txt(r.input),
      narration: txt(r.narration),
      createdAt: nnum(r.createdAt) ?? Date.now(),
      source: r.source === 'api' ? 'api' : 'author',
      model: typeof r.model === 'string' ? r.model.slice(0, 200) : null,
      usage: parseUsage(r.usage),
      toolEvents: parseToolEvents(r.toolEvents),
      exchange: parseExchange(r.exchange),
      snapshot: keep || i === start ? parseSnapshot(r.snapshot) : null,
      rounds,
      prefixHash: typeof r.prefixHash === 'string' ? r.prefixHash.slice(0, 32) : null,
      firstDiff: typeof r.firstDiff === 'string' ? r.firstDiff.slice(0, 300) : null,
      reasoning: optTxt(r.reasoning),
      stats: statsFromRounds(rounds),
      media: parseMediaOutcome(r.media),
      ...(swipes.length ? { swipes, swipeIndex: Math.min(swipes.length - 1, Math.floor(si ?? swipes.length - 1)) } : {}),
      ...(receipts ? { receipts } : {}), ...(playerRolls ? { playerRolls } : {}),
      ...(parseLore(r.lore) ? { lore: parseLore(r.lore) } : {}),
      ...storedCodexEdits(r.codexEdits),
      ...castReferences(r.castRefs),
      ...passageContext(r),
      ...(typeof r.panelNote === 'string' && r.panelNote ? { panelNote: r.panelNote } : {}),
      ...(typeof r.panelSummary === 'string' && r.panelSummary ? { panelSummary: r.panelSummary } : {}),
      ...(typeof r.panelPills === 'string' && r.panelPills ? { panelPills: r.panelPills } : {}),
      ...(panelActions?.length ? { panelActions } : {}),
      ...(preReplySheets ? { preReplySheets } : {}),
      ...(sheetUpdate ? { sheetUpdate } : {}),
      ...(parseFateRoll(r.fateRoll) ? { fateRoll: parseFateRoll(r.fateRoll) } : {}),
      ...(parseSceneDirection(r.sceneDirection) ? { sceneDirection: parseSceneDirection(r.sceneDirection) } : {}),
    });
  });
  return out;
}

function parseSceneDirection(v: unknown): Story['sceneDirection'] {
  const r = rec(v);
  return typeof r?.text === 'string' && r.text.trim()
    ? { text: r.text.trim().slice(0, 1000), scope: r.scope === 'next_turn' ? 'next_turn' : 'scene' } : undefined;
}

function parseFateRoll(v: unknown): Turn['fateRoll'] {
  const r = rec(v);
  if (!r || typeof r.roll !== 'number' || !Number.isInteger(r.roll) || r.roll < 1 || r.roll > 20) return undefined;
  const tier = r.tier;
  if (tier !== 'critical_fail' && tier !== 'fail' && tier !== 'mixed' && tier !== 'success' && tier !== 'critical_success') return undefined;
  const label = str(r.label, 60);
  const cue = str(r.cue, 240);
  return label && cue ? { roll: r.roll, sides: 20, tier, label, cue } : undefined;
}

/** SN-035 authored openings. `present` keeps only ids of this story's cast; absent stays absent (presence unchanged). */
function parseOpenings(v: unknown, cast: Character[]): AuthoredOpening[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const castIds = new Set(cast.map((c) => c.id));
  const out: AuthoredOpening[] = [];
  for (const x of arr(v, MAX_OPENINGS)) {
    const r = rec(x);
    if (!r || typeof r.narration !== 'string' || !r.narration.trim()) continue;
    const o: AuthoredOpening = {
      id: idOf(r, 'op'),
      title: str(r.title, OPENING_TITLE_MAX).trim() || `Opening ${out.length + 1}`,
      narration: txt(r.narration),
    };
    if (rec(r.scene)) o.scene = parseScene(r.scene);
    if (Array.isArray(r.present)) {
      o.present = [...new Set(r.present.map((p) => refOf(p, 'c')).filter((p): p is string => p !== null && castIds.has(p)))];
    }
    out.push(o);
  }
  return out.length ? distinctIds(out, 'op') : undefined;
}

function parseBackgrounds(v: unknown): Background[] {
  const out: Background[] = [];
  const taken = new Set<string>();
  for (const x of arr(v, MAX_BACKGROUNDS)) {
    const r = rec(x);
    const m = media(r?.media);
    if (!r || m === undefined) continue;
    const label = uniqueLabel(nameOr(r.label, 'Background'), taken);
    if (label) out.push({ label, media: m });
  }
  return out;
}

function parseReasoning(v: unknown): ReasoningPreference | undefined {
  const r = rec(v);
  if (!r) return undefined;
  return {
    mode: r.mode === 'on' || r.mode === 'off' ? r.mode : 'default',
    effort: isReasoningEffort(r.effort) && r.effort !== 'none' ? r.effort : '',
    model: str(r.model, 200),
    endpoint: str(r.endpoint, 500),
    supported: typeof r.supported === 'boolean' ? r.supported : null,
    efforts: Array.isArray(r.efforts) ? r.efforts.slice(0, 7).filter(isReasoningEffort) : null,
  };
}

export function parseProviderChoice(v: unknown): ProviderChoice | undefined {
  const r = rec(v);
  if (!r) return undefined;
  const model = str(r.model, 200);
  const endpoint = str(r.endpoint, 500);
  if (!model || !endpoint) return undefined;
  const tier = allowedServiceTier(r.serviceTier, providerKind(endpoint)) ? r.serviceTier : undefined;
  if (r.serviceTier !== undefined && !tier) return undefined;
  if (r.id !== null && (typeof r.id !== 'string' || !providerIdValid(r.id, endpoint))) return undefined;
  if (r.id === null && !tier) return undefined;
  return { id: r.id, name: str(r.name, 80) || r.id || 'Auto', model, endpoint, ...(tier ? { serviceTier: tier } : {}) };
}

/** Only a copy that exactly equals a shipped legacy default is upgraded; customised text is never touched. */
function upgradeLegacy(value: string, legacy: string | readonly string[], current: string): string {
  return (typeof legacy === 'string' ? value === legacy : legacy.includes(value)) ? current : value;
}

export function parsePlay(v: unknown): PlaySettings {
  const r = rec(v) ?? {};
  const d = defaultPlay();
  const m = rec(r.media) ?? {};
  const framing = parseFraming(r.framing);
  const antiSlop = parseAntiSlop(r.antiSlop);
  const prose = parseProse(r.prose);
  const flavor = parseFlavor(r.flavor);
  const friction = parseFriction(r.friction);
  const tonalStability = parseTonalStability(r.tonalStability);
  const notesMode = parseNotesMode(r.notesMode);
  const topP = cleanUnitSampler(r.topP, 0.01);
  const minP = cleanUnitSampler(r.minP, 0);
  const stylePrompts = parseStylePrompts(r.stylePrompts);
  return {
    model: str(r.model, 200),
    temperature: str(r.temperature, 10),
    ...(topP ? { topP } : {}),
    ...(minP ? { minP } : {}),
    maxTokens: str(r.maxTokens, 10),
    perspective: r.perspective === 'first' || r.perspective === 'third' ? r.perspective : 'second',
    protagonistControl: r.protagonistControl === 'free' || r.protagonistControl === 'player' || r.protagonistControl === 'own' ? r.protagonistControl : 'directed',
    ...(r.continueControl === 'world' || r.continueControl === 'protagonist' ? { continueControl: r.continueControl } : {}),
    ...(r.tense === 'past' || r.tense === 'present' ? { tense: r.tense } : {}),
    responseLength: parseResponseLength(r.responseLength) ?? 'medium',
    ...(cleanLanguage(r.language) ? { language: cleanLanguage(r.language) } : {}),
    ...(framing !== undefined ? { framing } : {}),
    ...(antiSlop !== undefined ? { antiSlop } : {}),
    ...(prose !== undefined ? { prose } : {}),
    ...(flavor !== undefined ? { flavor } : {}),
    ...(friction !== undefined ? { friction } : {}),
    ...(typeof r.earnedRomance === 'boolean' ? { earnedRomance: r.earnedRomance } : {}),
    ...(tonalStability !== undefined ? { tonalStability } : {}),
    ...(typeof r.profilesAsFloor === 'boolean' ? { profilesAsFloor: r.profilesAsFloor } : {}),
    ...(typeof r.conciseReasoning === 'boolean' ? { conciseReasoning: r.conciseReasoning } : {}),
    ...(typeof r.minimalReminder === 'boolean' ? { minimalReminder: r.minimalReminder } : {}),
    ...(typeof r.compactCore === 'boolean' ? { compactCore: r.compactCore } : {}),
    ...(notesMode ? { notesMode } : {}),
    ...(typeof r.fateRoll === 'boolean' ? { fateRoll: r.fateRoll } : {}),
    ...(stylePrompts ? { stylePrompts } : {}),
    streaming: r.streaming !== false,
    ...(typeof r.notes === 'boolean' ? { notes: r.notes } : {}),
    ...(parseMenuSettings(r.menus) ? { menus: parseMenuSettings(r.menus) } : {}),
    ...(parseReasoning(r.reasoning) ? { reasoning: parseReasoning(r.reasoning) } : {}),
    ...(r.provider === null ? { provider: null } : parseProviderChoice(r.provider) ? { provider: parseProviderChoice(r.provider) } : {}),
    media: {
      enabled: typeof m.enabled === 'boolean' ? m.enabled : d.media.enabled,
      model: str(m.model, 200, d.media.model),
      prompt: upgradeLegacy(txt(m.prompt, d.media.prompt), [LEGACY_MEDIA_PROMPT, SN029_MEDIA_PROMPT], d.media.prompt),
      turnTemplate: upgradeLegacy(txt(m.turnTemplate, d.media.turnTemplate), LEGACY_MEDIA_TURN, d.media.turnTemplate),
      ...(validPickerLimit(m.maxOutputTokens) ? { maxOutputTokens: m.maxOutputTokens } : {}),
      ...(parseProviderChoice(m.provider) ? { provider: parseProviderChoice(m.provider) } : {}),
    },
  };
}

export function parsePresentation(v: unknown): PresentationSettings {
  const r = rec(v) ?? {};
  const d = DEFAULT_PRESENTATION;
  const bool = (key: keyof PresentationSettings) => typeof r[key] === 'boolean' ? r[key] as boolean : d[key] as boolean;
  return {
    reveal: bool('reveal'),
    autoScroll: bool('autoScroll'),
    sendOnEnter: bool('sendOnEnter'),
    expandReasoning: bool('expandReasoning'),
    optimizeImages: bool('optimizeImages'),
    wordsPerMinute: Math.max(100, Math.min(3000, fnum(r.wordsPerMinute, d.wordsPerMinute))),
    fontSize: Math.max(14, Math.min(28, fnum(r.fontSize, d.fontSize))),
    backgroundOpacity: Math.max(0, Math.min(100, fnum(r.backgroundOpacity, d.backgroundOpacity))),
    phoneTextBackdrop: Math.max(0, Math.min(100, fnum(r.phoneTextBackdrop, d.phoneTextBackdrop))),
    compactTextScale: Math.max(60, Math.min(100, fnum(r.compactTextScale, d.compactTextScale))),
    ...(r.layout === 'theater' || r.layout === 'reader' ? { layout: r.layout } : {}),
    ...(typeof r.focusHeader === 'boolean' ? { focusHeader: r.focusHeader } : {}),
    ...(typeof r.showHud === 'boolean' ? { showHud: r.showHud } : {}),
    ...(typeof r.showCost === 'boolean' ? { showCost: r.showCost } : {}),
    ...(typeof r.showContextMeter === 'boolean' ? { showContextMeter: r.showContextMeter } : {}),
    ...(parseReadingColors(r.readingColors) ? { readingColors: parseReadingColors(r.readingColors) } : {}),
    ...(typeof r.clearStageOnGenerate === 'boolean' ? { clearStageOnGenerate: r.clearStageOnGenerate } : {}),
    ...(typeof r.narrationBackdrop === 'number' && Number.isFinite(r.narrationBackdrop)
      ? { narrationBackdrop: Math.max(0, Math.min(100, Math.round(r.narrationBackdrop))) }
      : {}),
  };
}

export function parseStory(raw: unknown, version = SAVE_VERSION): Story | null {
  try { return normalizeStory(raw, version); }
  catch (e) { if (e instanceof MechanicsHistoryError) return null; throw e; }
}

function normalizeStory(raw: unknown, version: number): Story | null {
  if (keepIds || mintedIds) return readStory(raw, version);
  mintedIds = new Map();
  try {
    const s = readStory(raw, version);
    if (!s) return null;
    return {
      ...s,
      cast: distinctIds(s.cast, 'c'),
      codex: distinctIds(s.codex, 'x'),
      chapters: distinctIds(s.chapters, 'ch'),
      turns: distinctIds(s.turns, 't'),
    };
  } finally {
    mintedIds = null;
  }
}

function parsePolicy(v: unknown): AppGlobalPolicy | undefined {
  const r = rec(v);
  const updatedAt = nnum(r?.updatedAt);
  return r && typeof r.text === 'string' && r.text.trim() && updatedAt !== null ? { text: r.text, updatedAt } : undefined;
}

function parsePlaythrough(v: unknown): Playthrough | undefined {
  const r = rec(v);
  if (!r || typeof r.id !== 'string' || !STORED_ID_RE.test(r.id)) return undefined;
  return { id: r.id, name: str(r.name, 80, 'Playthrough') || 'Playthrough', createdAt: nnum(r.createdAt) ?? 0 };
}

function parsePlaythroughs(v: unknown): StoredPlaythrough[] | undefined {
  const seen = new Set<string>();
  const list = arr(v, 200).flatMap((x): StoredPlaythrough[] => {
    const own = parsePlaythrough(x), r = rec(x);
    if (!own || seen.has(own.id) || typeof r?.data !== 'string' || !r.data) return [];
    seen.add(own.id);
    return [{ ...own, updatedAt: nnum(r.updatedAt) ?? own.createdAt, turns: Math.max(0, int(r.turns)), ...(nnum(r.playedAt) ? { playedAt: nnum(r.playedAt)! } : {}), last: str(r.last, 200),
      // Positions matter: a damaged id is blanked, never removed.
      media: arr(r.media, 100_000).map((m) => (typeof m === 'string' && MEDIA_RE.test(m) ? m : '')), data: r.data }];
  });
  return list.length ? list : undefined;
}

function readStory(raw: unknown, version: number): Story | null {
  const r = rec(raw);
  if (!r) return null;
  const now = Date.now();
  const engine: Engine = 'api';
  const rpg = parseRpg(r.rpg);
  const legacy2 = parseLegacy(r);
  const legacy: LegacyCast[] = [];
  const cast = parseCast(r.cast, legacy);
  const scene = parseScene(r.scene);
  const foregrounds = parseForegrounds(r.foregrounds, cast);
  const mechanics = storedMechanics(r.mechanics, r.cast);
  const customTools = mechanics?.customFunctions?.length ? new Set(mechanics.customFunctions.map((f) => f.name)) : undefined;
  const turns = parseTurns(r.turns, customTools);
  if (mintedIds) remapTurnMechanics(turns, mintedIds);
  const openings = parseOpenings(r.openings, cast);
  const chapters = parseChapters(r.chapters, turns.length);
  const arcs = parseArcs(r.arcs, turns.length);
  const deletedRanges = parseDeletedRanges(r.deletedRanges, turns.length);
  const threads = parseThreads(r.threads);
  const coreMemories = Array.isArray(r.coreMemories) ? strs(r.coreMemories, 16, 300) : [];
  const codexSuggestions = parseCodexSuggestions(r.codexSuggestions);
  const ignoredSuggestions = Array.isArray(r.ignoredSuggestions) && r.ignoredSuggestions.length ? strs(r.ignoredSuggestions, Infinity, Infinity) : undefined;
  const sheets = parseStorySheets(r.sheets, turns.length);
  const base = rec(r.packageBase);
  const fields = rec(base?.fields);
  const validMark = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}$/.test(v);
  const marks = (source: Record<string, unknown>, limit: number, must = '') => Object.fromEntries(Object.entries(source).filter(
    (entry): entry is [string, string] => entry[0].length <= 256 && entry[0].includes(must) && validMark(entry[1]),
  ).slice(0, limit));
  const packageBase = base ? {
    sheets: arr(base.sheets, 200).flatMap(raw => {
      const row = rec(raw), id = refOf(row?.id, 'sh');
      return id && typeof row?.text === 'string' ? [{ id, text: row.text }] : [];
    }),
    codex: arr(base.codex, Infinity).flatMap(raw => {
      const row = rec(raw), id = refOf(row?.id, 'x');
      const own = rec(row?.fields);
      return id && validMark(row?.signature)
        ? [{ id, signature: row.signature, ...(validMark(row.definition) ? { definition: row.definition } : {}),
          ...(typeof row.slug === 'string' && row.slug.length <= 200 ? { slug: row.slug } : {}), ...(own ? { fields: marks(own, 64) } : {}) }] : [];
    }),
    ...(fields ? { fields: marks(fields, 1024, ':') } : {}),
    ...(Array.isArray(base.cast) ? { cast: arr(base.cast, 200).flatMap(raw => {
      const row = rec(raw), id = refOf(row?.id, 'c');
      return id && typeof row?.name === 'string' && row.name.length <= 200 ? [{ id, name: row.name }] : [];
    }) } : {}),
    ...(rec(base.media) ? { media: Object.fromEntries(Object.entries(rec(base.media)!).flatMap(([slot, value]) => {
      const id = media(value);
      return id && slot.length <= 256 ? [[slot, id]] : [];
    }).slice(0, 512)) } : {}),
    ...(Array.isArray(base.coreMemories) ? { coreMemories: strs(base.coreMemories, 16, 300) } : {}),
  } : undefined;
  const prompts = parsePrompts(r.prompts, version), savedPrompts = rec(r.prompts);
  // A prompt that this version of the app has just renewed is not one the player changed.
  for (const [name, text] of Object.entries(prompts)) {
    const at = `prompts:${name}`, saved = savedPrompts?.[name];
    if (packageBase?.fields && saved !== text && packageBase.fields[at] === mark(saved)) packageBase.fields[at] = mark(text);
  }
  const sceneDirection = parseSceneDirection(r.sceneDirection);
  // Only the app's own saved stories may carry a policy: an imported file could otherwise bring hidden instructions.
  const policy = keepIds ? parsePolicy(r.app_global_policy) : undefined;
  const telemetry = parseTelemetrySettings(r.telemetry);
  const telemetryLog = parseTelemetryLog(r.telemetryLog);
  const playthrough = parsePlaythrough(r.playthrough);
  const playthroughs = parsePlaythroughs(r.playthroughs);
  const createdAt = nnum(r.createdAt) ?? now;
  migrateForegrounds(foregrounds, scene, cast, legacy, !Array.isArray(r.foregrounds));
  const built: Story = {
    id: idOf(r, 's'),
    title: str(r.title, 200, 'Untitled story') || 'Untitled story',
    engine,
    premise: txt(r.premise),
    prompts,
    ...(policy ? { app_global_policy: policy } : {}),
    scene,
    cast,
    turns,
    codex: parseCodex(r.codex),
    rpg,
    chapters,
    ...(arcs ? { arcs } : {}),
    ...(deletedRanges ? { deletedRanges } : {}),
    ...(threads ? { threads } : {}),
    ...(coreMemories.length ? { coreMemories } : {}),
    ...(codexSuggestions ? { codexSuggestions } : {}),
    ...(ignoredSuggestions ? { ignoredSuggestions } : {}),
    memory: parseMemory(r.memory),
    ...(legacy2 ? { legacy: legacy2 } : {}),
    play: parsePlay(r.play),
    backgrounds: parseBackgrounds(r.backgrounds),
    foregrounds,
    ...(media(r.cover) ? { cover: media(r.cover) } : {}),
    spend: parseSpend(r.spend, turns, createdAt),
    ...(keepIds && Array.isArray(r.profileBase) ? { profileBase: parseProfileBase(r.profileBase) } : {}),
    ...(keepIds && Array.isArray(r.codexBase) ? { codexBase: parseCodexBase(r.codexBase) } : {}),
    ...(packageBase ? { packageBase } : {}),
    ...(openings ? { openings } : {}),
    ...(sheets ? { sheets } : {}),
    ...parseStoryContext(r),
    ...(sceneDirection ? { sceneDirection } : {}),
    ...(mechanics ? { mechanics } : {}),
    ...(telemetry ? { telemetry } : {}),
    ...(telemetryLog ? { telemetryLog } : {}),
    ...(playthrough ? { playthrough } : {}),
    ...(playthroughs ? { playthroughs } : {}),
    createdAt,
    updatedAt: nnum(r.updatedAt) ?? now,
  };
  return migrateLegacyMechanics(built);
}

function remapTurnMechanics(turns: Turn[], memo: Map<string, string>): void {
  // A deleted sheet may now exist only in a receipt/roll. Register these first, before remapping keys from any version.
  for (const t of turns) {
    for (const r of t.playerRolls ?? []) if (r.sheetId) refOf(r.sheetId, 'sh');
    for (const v of [t, ...(t.swipes ?? [])]) for (const r of v.receipts ?? []) {
      for (const c of r.changes ?? []) refOf(c.sheetId, 'sh');
      for (const d of r.rolls ?? []) if (d.sheetId) refOf(d.sheetId, 'sh');
    }
  }
  const sheet = (id: string) => memo.get(`sh:${id}`) ?? id, cast = (id: string) => memo.get(`c:${id}`) ?? id;
  for (const t of turns) {
    if (t.playerRolls) t.playerRolls = t.playerRolls.map((r) => remapRoll(r, sheet));
    for (const v of [t, ...(t.swipes ?? [])]) if (v.receipts) v.receipts = v.receipts.map((r) => remapReceipt(r, sheet, cast));
  }
}

/** Kept only on an id-preserving reload, like the profile base: an import regenerates entry ids. */
function parseCodexBase(v: unknown): CodexBaseEntry[] {
  const out: CodexBaseEntry[] = [];
  for (const raw of arr(v, Infinity)) {
    const r = rec(raw);
    if (!r || typeof r.id !== 'string' || !STORED_ID_RE.test(r.id)) continue;
    out.push({
      id: r.id,
      slug: str(r.slug, 120),
      title: txt(r.title),
      line: typeof r.line === 'string' ? r.line : null,
      pinned: typeof r.pinned === 'string' ? r.pinned : null,
    });
  }
  return out;
}

/** Kept only on an id-preserving reload: an import regenerates character ids, so the base is rebuilt at the next turn. */
function parseProfileBase(v: unknown): ProfileBase[] {
  const out: ProfileBase[] = [];
  for (const raw of arr(v, MAX_CAST)) {
    const r = rec(raw);
    if (!r || typeof r.id !== 'string' || !STORED_ID_RE.test(r.id)) continue;
    out.push({
      id: r.id,
      name: str(r.name, 120),
      role: str(r.role, 200),
      appearance: txt(r.appearance),
      personality: txt(r.personality),
      notes: txt(r.notes),
      isPlayer: r.isPlayer === true,
    });
  }
  return out;
}

function parseBucket(v: unknown): SpendBucket | null {
  const b = rec(v);
  if (!b) return null;
  const usd = nnum(b.usd);
  const requests = nnum(b.requests);
  const unknown = nnum(b.unknown);
  return usd === null || requests === null || unknown === null ? null : { usd, requests: Math.floor(requests), unknown: Math.floor(unknown) };
}

/** Keeps a valid stored ledger. When absent, a loaded story is backfilled from its rounds and an imported one starts empty. */
function parseSpend(v: unknown, turns: Turn[], createdAt: number): SpendLedger {
  const r = rec(v);
  const narration = parseBucket(r?.narration);
  const media = parseBucket(r?.media);
  const summary = parseBucket(r?.summary);
  const sheets = parseBucket(r?.sheets);
  if (r && narration && media && summary) {
    return { since: nnum(r.since) ?? createdAt, backfilled: r.backfilled === true, narration, media, summary, sheets: sheets ?? { usd: 0, requests: 0, unknown: 0 },
      tokens: nnum(r.tokens) ?? storedTokens(turns) };
  }
  return backfillLedger(turns, createdAt);
}

export interface MediaExport {
  id: string;
  type: string;
  data: string;
}

export type ImportResult = { ok: true; stories: Story[]; media: MediaExport[] } | { ok: false; reason: string };

/** Validates a save file (version 1 or 2). Story ids are regenerated so an import never overwrites existing stories. */
export function parseSave(text: string): ImportResult {
  if (text.length > MAX_SAVE_BYTES) return { ok: false, reason: 'File is larger than 256 MB.' };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'File is not valid JSON.' };
  }
  const r = rec(data);
  if (!r || r.format !== SAVE_FORMAT) return { ok: false, reason: 'Not a SillyNexus save file.' };
  if (r.version !== 1 && r.version !== 2 && r.version !== 3) return { ok: false, reason: 'Unsupported save version.' };
  if (!Array.isArray(r.stories) || r.stories.length === 0) return { ok: false, reason: 'The save contains no stories.' };
  if (r.stories.length > MAX_STORIES) return { ok: false, reason: `Too many stories (max ${MAX_STORIES}).` };
  const stories: Story[] = [];
  for (const s of r.stories) {
    let p: Story | null;
    try { p = normalizeStory(s, r.version); }
    catch (e) { if (e instanceof MechanicsHistoryError) return { ok: false, reason: e.message }; throw e; }
    if (!p) return { ok: false, reason: 'A story entry is malformed.' };
    stories.push(p);
  }
  const mediaOut: MediaExport[] = [];
  for (const x of arr(r.media, 2000)) {
    const m = rec(x);
    if (m && typeof m.id === 'string' && MEDIA_RE.test(m.id) && typeof m.type === 'string' && typeof m.data === 'string') {
      mediaOut.push({ id: m.id, type: m.type.slice(0, 40), data: m.data });
    }
  }
  return { ok: true, stories, media: mediaOut };
}

export function serializeSave(stories: Story[], mediaList: MediaExport[] = []): string {
  const out: Record<string, unknown> = { format: SAVE_FORMAT, version: SAVE_VERSION, stories };
  if (mediaList.length) out.media = mediaList;
  return JSON.stringify(out, null, 2);
}

/** Parses one story from the synced library. Keeps stored internal IDs so deduplication and migration stay exact. */
export function parseSyncedStory(text: string, id: string): { ok: true; story: Story; media: MediaExport[] } | { ok: false; reason: string } {
  if (!/^[\w-]{1,64}$/.test(id)) return { ok: false, reason: 'The synced story is malformed.' };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { ok: false, reason: 'That file is not valid JSON.' }; }
  const r = rec(parsed);
  if (!r || r.format !== SAVE_FORMAT || !Array.isArray(r.stories) || r.stories.length !== 1) {
    return { ok: false, reason: 'The synced story is malformed.' };
  }
  const version = typeof r.version === 'number' ? r.version : 1;
  const rawStory = r.stories[0];
  let story: Story | null = null;
  keepIds = true;
  try {
    story = parseStory(rawStory, version);
  } finally {
    keepIds = false;
  }
  if (!story) return { ok: false, reason: 'The synced story is malformed.' };
  story.id = id;
  const mediaOut: MediaExport[] = [];
  for (const x of arr(r.media, 2000)) {
    const m = rec(x);
    if (m && typeof m.id === 'string' && MEDIA_RE.test(m.id) && typeof m.type === 'string' && typeof m.data === 'string') {
      mediaOut.push({ id: m.id, type: m.type.slice(0, 40), data: m.data });
    }
  }
  return { ok: true, story, media: mediaOut };
}

/** Every media id a story references (portraits, foregrounds, backgrounds, cover). */
export function storyMedia(s: Story): Set<string> {
  const ids = new Set<string>();
  for (const c of s.cast) if (c.portrait) ids.add(c.portrait);
  for (const f of s.foregrounds) if (f.media) ids.add(f.media);
  for (const b of s.backgrounds) if (b.media) ids.add(b.media);
  if (s.cover) ids.add(s.cover);
  return ids;
}

/**
 * Validated, id-preserving reload for the encrypted vault: every stored id, snapshot, swipe and chapter is kept.
 * Unlike parseStory (an import normalizer) it never regenerates ids. Returns null for malformed or id-less data.
 */
export function hydrateStory(raw: unknown, version = SAVE_VERSION): Story | null {
  const r = rec(raw);
  if (!r || typeof r.id !== 'string' || !STORED_ID_RE.test(r.id) || typeof r.createdAt !== 'number' || typeof r.updatedAt !== 'number') return null;
  keepIds = true;
  try {
    return parseStory(raw, version);
  } finally {
    keepIds = false;
  }
}

/** Schema-aware collector of every media id referenced by a story (cover, cast, backgrounds, foregrounds, turn/swipe snapshots). */
export function collectMediaRefs(value: unknown, into: Set<string> = new Set()): Set<string> {
  for (const id of collectStoryMediaRefs(value)) into.add(id);
  return into;
}

export interface Library {
  stories: Story[];
  activeId: string;
}

/**
 * Loads the library; keeps stored ids when valid and unique. An empty library is valid (activeId '').
 * Corrupt data is backed up. Stories from the retired scripted demo engine are dropped.
 */
export function loadLibrary(storage: StorageLike): Library {
  const raw = storage.getItem(LIBRARY_KEY);
  if (raw) {
    try {
      const data = rec(JSON.parse(raw));
      const list = data && Array.isArray(data.stories) ? data.stories : null;
      const version = typeof data?.version === 'number' ? data.version : 1;
      if (list) {
        const stories: Story[] = [];
        const seen = new Set<string>();
        for (const s of list.slice(0, MAX_STORIES)) {
          if (rec(s)?.engine === 'demo') continue;
          const p = normalizeStory(s, version); // Overflow must reach the corrupt-data backup, not silently remove a version.
          const sid = rec(s)?.id;
          if (!p) continue;
          if (typeof sid === 'string' && /^[\w-]{1,64}$/.test(sid) && !seen.has(sid)) p.id = sid;
          seen.add(p.id);
          stories.push(p);
        }
        const a = typeof data?.activeId === 'string' ? data.activeId : '';
        return { stories, activeId: stories.some((s) => s.id === a) ? a : (stories[0]?.id ?? '') };
      }
      throw new Error('malformed');
    } catch {
      try {
        storage.setItem(LIBRARY_KEY + '.corrupt', raw);
      } catch {
        /* ignore */
      }
    }
  }
  return { stories: [], activeId: '' };
}

export function saveLibrary(storage: StorageLike, lib: Library): { ok: true } | { ok: false; reason: string } {
  try {
    storage.setItem(LIBRARY_KEY, JSON.stringify({ version: SAVE_VERSION, stories: lib.stories, activeId: lib.activeId }));
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Browser storage is full or unavailable. Export your stories to keep them.' };
  }
}

export function loadSettings(storage: StorageLike): Settings {
  try {
    const r = rec(JSON.parse(storage.getItem(SETTINGS_KEY) ?? 'null'));
    if (!r) return { ...DEFAULT_SETTINGS };
    const preset = r.preset === 'custom' || r.preset === 'openrouter' || r.preset === 'opencode' ? r.preset : 'nanogpt';
    const baseUrl = str(r.baseUrl, 500, DEFAULT_SETTINGS.baseUrl);
    const savedModel = str(r.model, 200);
    const versioned = typeof r.defaultsVersion === 'number' && r.defaultsVersion >= 1;
    const onNano = preset === 'nanogpt' && baseUrl.trim().replace(/\/+$/, '') === DEFAULT_SETTINGS.baseUrl;
    let model = savedModel || (preset === 'nanogpt' ? DEFAULT_SETTINGS.model : '');
    let provider: ProviderChoice | undefined;
    let reasoning: ReasoningPreference | undefined;
    if (versioned) {
      provider = parseProviderChoice(r.provider);
      reasoning = parseReasoning(r.reasoning);
    } else if (onNano && (savedModel === '' || savedModel === DEFAULT_MEDIA_MODEL)) {
      model = DEFAULT_SETTINGS.model;
      provider = DEFAULT_SETTINGS.provider;
      reasoning = DEFAULT_SETTINGS.reasoning;
    }
    const choices = Object.fromEntries(Object.entries(rec(r.choices) ?? {}).slice(0, 8).flatMap(([url, v]) => {
      const c = rec(v), chosen = str(c?.model, 200);
      const route = parseProviderChoice(c?.provider), thinking = parseReasoning(c?.reasoning);
      return chosen && url.length <= 500 ? [[url, { model: chosen, ...(route ? { provider: route } : {}), ...(thinking ? { reasoning: thinking } : {}) }]] : [];
    }));
    return {
      preset,
      baseUrl,
      model,
      ...(Object.keys(choices).length ? { choices } : {}),
      ...(provider ? { provider } : {}),
      ...(reasoning ? { reasoning } : {}),
      defaultsVersion: DEFAULTS_VERSION,
      temperature: str(r.temperature, 10),
      ...(cleanUnitSampler(r.topP, 0.01) ? { topP: cleanUnitSampler(r.topP, 0.01) } : {}),
      ...(cleanUnitSampler(r.minP, 0) ? { minP: cleanUnitSampler(r.minP, 0) } : {}),
      maxTokens: str(r.maxTokens, 10),
      historyLimit: typeof r.historyLimit === 'number' && r.historyLimit >= 0 && r.historyLimit <= 1000 ? Math.floor(r.historyLimit) : 0,
      motion: r.motion === 'reduced' || r.motion === 'full' ? r.motion : 'system',
      includeUsage: typeof r.includeUsage === 'boolean' ? r.includeUsage : preset !== 'custom',
      presentation: parsePresentation(r.presentation),
      ...(r.playStyle ? { playStyle: parsePlayStyle(r.playStyle) } : {}),
      ...(typeof r.encryptByDefault === 'boolean' ? { encryptByDefault: r.encryptByDefault } : {}),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(storage: StorageLike, s: Settings): void {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* settings are non-critical */
  }
}
