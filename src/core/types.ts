export type SceneTime = 'dusk' | 'night' | 'dawn' | 'storm';
export type Scenery = 'harbor' | 'woods' | 'rooftops' | 'hall';
import type { MenuSettings } from './menus.ts';
export type { BuiltinMenuId, CustomMenuTemplate, MenuColorId, MenuSettings, MenuTone } from './menus.ts';

export type Engine = 'api';
/** Media id of a blob stored locally in IndexedDB. An empty string means "label only, no image". */
export type MediaRef = string;

/** Visual state only; nothing here is sent to the narrator. `time` and `scenery` drive the painted fallback. */
export interface Scene {
  time: SceneTime;
  scenery: Scenery;
  /** Label of one of `Story.backgrounds`; falls back to the procedural scenery. */
  background?: string;
  /** Label of one of `Story.foregrounds`, "@figure" for a simple unnamed figure, or "" for none. */
  foreground?: string;
  foregroundLabel?: string;
}

export interface SheetStat {
  name: string;
  base: number | string;
  modifier: number;
}
export interface InventoryItem {
  name: string;
  qty: number;
  description: string;
  equipped: boolean;
}
export interface Skill {
  name: string;
  description: string;
}
export interface Sheet {
  stats: SheetStat[];
  inventory: InventoryItem[];
  skills: Skill[];
  custom: string;
  /** Incremented once by every function call that changes this sheet. Absent means 0. */
  rev?: number;
}

// ---- Mechanics (SN-034): optional per-story sheets, dice and DM functions. Absent `Story.mechanics` means off. ----

export const SHEET_KINDS = ['protagonist', 'companion', 'npc', 'monster', 'creature'] as const;
/** `creature` is a temporary combatant/extra; only those may be deleted by the DM. */
export type SheetKind = (typeof SHEET_KINDS)[number];
/** active: in the current scene and shown in context. absent: known, out of scene (roster only). archived: retired (roster only). */
export const SHEET_STATUSES = ['active', 'absent', 'archived'] as const;
export type SheetStatus = (typeof SHEET_STATUSES)[number];

/** A number stat with `max` is a gauge (e.g. HP 7/12, clamped to 0..max); without `max` it is a counter (e.g. Gold). */
export interface MechStat {
  name: string;
  value: number | string;
  max?: number;
}
export interface MechItem {
  name: string;
  qty: number;
  equipped?: boolean;
  notes?: string;
}
/** Skills, spells, attacks, feats: anything the character can do. */
export interface MechAbility {
  name: string;
  text: string;
}
export interface MechCondition {
  name: string;
  note?: string;
}

export interface MechSheet {
  /** Stable id (`sh_…`), never reused; aliases and names resolve to it. */
  id: string;
  name: string;
  aliases: string[];
  kind: SheetKind;
  /** Explicit link to the narrative/visual cast member this sheet belongs to; at most one sheet per cast id. */
  castId: string | null;
  status: SheetStatus;
  stats: MechStat[];
  items: MechItem[];
  abilities: MechAbility[];
  conditions: MechCondition[];
  notes: string;
  /** Incremented by every confirmed change. */
  rev: number;
  createdBy: 'player' | 'dm' | 'import';
  createdAt: number;
  updatedAt: number;
}

/** Who decides that a roll happens. off: no dice. dm: DM discretion. rules: the campaign rules text. player: only when the player asks. */
export const DICE_MODES = ['off', 'dm', 'rules', 'player'] as const;
export type DiceMode = (typeof DICE_MODES)[number];

export interface MechanicsSettings {
  /** Sheets exist, are editable and travel in the narration context. */
  enabled: boolean;
  /** The DM may call functions (tools) during narration. Requires `enabled`. */
  functions: boolean;
  dice: DiceMode;
  /** How a roll with a target succeeds: total >= target (default) or total <= target. */
  target: 'atLeast' | 'atMost';
  /** Campaign rules the DM must follow (dice triggers, formulas, progression). Empty: no automatic rules. */
  rules: string;
  /** Characters of rendered sheets in the volatile context before the rest are listed as omitted. */
  contextBudget: number;
  /** Counter stat that `buy` debits when the call names no currency (default "Gold"). */
  currency: string;
  /** Optional campaign journal (situation, objectives, quests). */
  journal: boolean;
  /**
   * User overrides of the function descriptions sent in the catalogue, keyed by tool name ("roll_dice") or parameter
   * path ("roll_dice.notation", "edit_sheets.ops.op"). Missing keys use the built-in text. Visible in the inspector.
   */
  descriptions: Record<string, string>;
}

export const CUSTOM_COLUMN_TYPES = ['text', 'number', 'gauge', 'boolean'] as const;
export type CustomColumnType = (typeof CUSTOM_COLUMN_TYPES)[number];

export interface CustomColumn {
  name: string;
  type: CustomColumnType;
  min?: number;
  max?: number;
}

export type CustomCellValue = string | number | boolean;

export interface CustomTableRow {
  id: string;
  /** Sheet id for character-attached tables (`character_table`). */
  sheetId?: string;
  cells: Record<string, CustomCellValue>;
}

export const CUSTOM_STORE_KINDS = ['table', 'character_table', 'text'] as const;
export type CustomStoreKind = (typeof CUSTOM_STORE_KINDS)[number];

export interface CustomStore {
  id: string;
  name: string;
  kind: CustomStoreKind;
  description: string;
  includeInContext: boolean;
  columns?: CustomColumn[];
  keyColumn?: string;
  rows?: CustomTableRow[];
  text?: string;
  rev: number;
}

export const CUSTOM_PARAM_TYPES = ['string', 'number', 'integer', 'boolean'] as const;
export type CustomParamType = (typeof CUSTOM_PARAM_TYPES)[number];

export interface CustomFunctionParam {
  name: string;
  type: CustomParamType;
  description: string;
  required: boolean;
  enum?: string[];
}

export const CUSTOM_ACTION_KINDS = [
  'table_upsert',
  'table_add',
  'table_delete',
  'char_table_upsert',
  'char_table_add',
  'char_table_delete',
  'text_set',
  'text_append',
  'text_clear',
  'sheet_stat_set',
  'sheet_stat_add',
  'sheet_item_add',
  'sheet_item_remove',
  'sheet_condition_add',
  'sheet_condition_remove',
  'roll_dice',
] as const;
export type CustomActionKind = (typeof CUSTOM_ACTION_KINDS)[number];

export const CUSTOM_ACTION_WHEN = ['always', 'roll_pass', 'roll_fail'] as const;
export type CustomActionWhen = (typeof CUSTOM_ACTION_WHEN)[number];

export interface CustomAction {
  kind: CustomActionKind;
  /** Optional execution gate based on the most recent roll_dice action in the same function. Defaults to 'always'. */
  when?: CustomActionWhen;
  storeId?: string;
  sheet?: string;
  rowKey?: string;
  field?: string;
  cells?: Record<string, string>;
  value?: string;
  note?: string;
  target?: string;
}

export interface CustomFunctionDef {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  parameters: CustomFunctionParam[];
  actions: CustomAction[];
  replyTemplate?: string;
}

export interface Mechanics {
  settings: MechanicsSettings;
  sheets: MechSheet[];
  /** Present once the journal has been enabled; kept (inert) when it is turned off again. */
  journal?: Journal;
  /** Player-defined tables, character-attached tables, and text blocks. */
  customStores?: CustomStore[];
  /** Player-defined deterministic DM functions. */
  customFunctions?: CustomFunctionDef[];
}

export const QUEST_STATUSES = ['active', 'done', 'failed', 'dropped'] as const;
export type QuestStatus = (typeof QUEST_STATUSES)[number];
export interface JournalQuest {
  id: string;
  title: string;
  status: QuestStatus;
  progress: string;
}
/** Bounded current campaign state, not a transcript. */
export interface Journal {
  situation: string;
  objectives: string[];
  quests: JournalQuest[];
  rev: number;
}

/** One confirmed dice roll. The app compares total with target; the DM interprets degrees, criticals and consequences. */
export interface DiceResult {
  check: string;
  notation: string;
  /** Every die face rolled, in order. */
  faces: number[];
  /** Faces counted after keep-highest/lowest, when used. */
  kept?: number[];
  modifier: number;
  total: number;
  target: number | null;
  /** Null when there is no target. */
  success: boolean | null;
  margin: number | null;
  sheetId?: string | null;
}

export interface SheetFieldChange {
  /** e.g. "HP", "item:Rope", "ability:Fireball", "condition:Poisoned", "status", "notes". */
  field: string;
  before: string | null;
  after: string | null;
  clamped?: boolean;
}
export interface SheetChangeSet {
  sheetId: string;
  name: string;
  created?: boolean;
  deleted?: boolean;
  changes: SheetFieldChange[];
}

export const MECH_TOOLS = ['roll_dice', 'create_sheet', 'edit_sheets', 'read_sheet', 'update_journal'] as const;
export type MechToolName = (typeof MECH_TOOLS)[number];
export const NARRATOR_TOOLS = ['roll_dice', 'read_codex', 'update_codex', 'sheet_ai', 'update_sheets', 'create_character_sheet', 'read_character_sheet'] as const;

/** Durable, lossless record of one DM function call in one version of a turn. Player rolls live in `Turn.playerRolls`. */
export interface MechReceipt {
  /** Sequence within the version: "1", "2", … Stable across Extend and reload. A new turn starts at "1". */
  id: string;
  /** A `MechToolName` when offered; any other provider-supplied name is kept verbatim with code `unknown_function`. */
  tool: string;
  /** Provider call id (diagnostic only; never used for identity). */
  callId: string | null;
  /** Request round within its loop (1-based). */
  round: number;
  /** Raw arguments exactly as received. */
  args: string;
  ok: boolean;
  /** Error code when !ok; 'duplicate' when an identical call was already applied in this version. */
  code?: string;
  /** Absent on legacy receipts. A malformed request is not an event or a refusal in the fiction. */
  failureKind?: 'request' | 'constraint';
  /** What the function answered. The request may add a reminder about how to finish the passage. */
  result: string;
  /** Human-readable confirmed lines for the reader, chapters and the inspector. */
  lines: string[];
  rolls?: DiceResult[];
  changes?: SheetChangeSet[];
  duplicateOf?: string;
  /** Canonical identity within a version. An explicitly numbered second identical action can be replayed safely. */
  key: string;
}

export type CastMode = 'permanent' | 'auto' | 'chapter' | 'manual' | 'dormant';
export type ContextDelivery = 'history' | 'temporary';
export type ProfileKey = 'role' | 'appearance' | 'personality' | 'notes';

export interface ContextTriggers {
  keywords?: string[];
  negativeKeywords?: string[];
}

export interface ContextFieldRule extends ContextTriggers {
  mode: 'always' | 'active' | 'keyword' | 'manual' | 'never';
  /** Manual inclusion, independent of the character's physical presence. */
  enabled?: boolean;
}

export interface ProfileField extends ContextFieldRule {
  label: string;
  text: string;
}

export interface CharacterContext extends ContextTriggers {
  mode?: CastMode;
  summary?: string;
  aliases?: string[];
  keepTurns?: number;
  preload?: boolean;
  manualActive?: boolean;
  delivery?: ContextDelivery;
  rules?: Partial<Record<ProfileKey, ContextFieldRule>>;
  fields?: ProfileField[];
}

export interface DynamicCastSettings {
  matchNames?: boolean;
  reinject?: boolean;
  keepTurns?: number;
  prepare?: boolean;
  maxPrepare?: number;
  /** Approximate tokens for new automatic details per request. Zero removes this limit. */
  budgetTokens?: number;
  delivery?: ContextDelivery;
}

/** A reference, not a copy of the character's potentially large or subsequently edited profile. */
export interface CastReference {
  castId: string;
  signature: string;
}

export interface LocalRule extends ContextTriggers {
  name: string;
  text: string;
}

export interface Character {
  id: string;
  name: string;
  role: string;
  appearance: string;
  personality: string;
  notes: string;
  context?: CharacterContext;
  present: boolean;
  hue: number;
  /** The protagonist ("you"). Never drawn as a stand-in. */
  isPlayer: boolean;
  sheet: Sheet;
  portrait?: MediaRef;
}

/** How a stat capped by another stat reacts when that maximum changes. */
export const MAX_POLICIES = ['keepValue', 'keepDeficit', 'refill'] as const;
export type MaxPolicy = (typeof MAX_POLICIES)[number];

/** A derived value: `base` plus each coefficient times the base of the named stat, rounded down. */
export interface StatFormula {
  base: number;
  per: Record<string, number>;
}

/** The price of raising a stat by one point with `buy`: `amount` of `stat`. */
export interface StatCost {
  stat: string;
  amount: number;
}

export interface StatDef {
  name: string;
  kind: 'number' | 'text';
  /** A number, or the name of another stat that caps this one. */
  max?: string;
  default: string;
  /** Lower bound for number stats. Absent: 0 when `max` names a stat, otherwise none. */
  min?: number;
  /** Only meaningful when `max` names another stat. Absent means keepValue. */
  onMaxChange?: MaxPolicy;
  /** The app computes this stat; functions may change only its modifier. */
  formula?: StatFormula;
  cost?: StatCost;
}

/** Automatic levelling from experience. */
export interface Progression {
  /** Number stat holding the level. Functions cannot change it directly. */
  level: string;
  /** Number stat holding experience. */
  xp: string;
  /** XP needed to advance from level L: xpBase + xpPerLevel × L (ignored when xpTable is set). */
  xpBase: number;
  xpPerLevel: number;
  /** XP needed to advance from level 1, 2, 3…; the last value repeats. */
  xpTable?: number[];
  /** spend: each level uses up its XP and the rest carries over. total: XP accumulates and thresholds add up. */
  xpMode: 'spend' | 'total';
  maxLevel?: number;
  /** Added to these stats for every level gained. */
  gains: Record<string, number>;
}

export interface RpgSchema {
  enabled: boolean;
  stats: StatDef[];
  progression?: Progression;
}

export const CODEX_CATEGORIES = [
  'lore', 'character', 'location', 'faction', 'item', 'event', 'rule', 'record', 'quest', 'achievement', 'creature', 'ability',
] as const;
export type CodexCategory = (typeof CODEX_CATEGORIES)[number];
export interface CodexEntry {
  id: string;
  slug: string;
  title: string;
  description: string;
  content: string;
  category: CodexCategory;
  writable: boolean;
  origin: 'author' | 'ai';
  pinned: boolean;
  revealed: boolean;
  /**
   * Trigger words. An unpinned entry with keywords joins the message that mentions one of them (the player's text or
   * the latest reply) and stays in that turn's history; it is sent again only after that turn leaves the context.
   */
  keywords?: string[];
  /** Negative trigger words: if any matches the scan text, the entry is blocked from triggering. */
  negativeKeywords?: string[];
  /** Public to the narrator when tools are enabled; the entry body stays out until requested. */
  callWhen?: string;
  /** When triggered, surface as an expanded reveal card for dramatic letters, clues or trackers. */
  autoExpand?: boolean;
  /** One-shot entry: triggers only the first time in a story, then marks itself consumed. */
  readOnce?: boolean;
  /** True once a `readOnce` entry has been triggered in this story. */
  consumed?: boolean;
  /** Locked as "???" in the player codex browser until discovered/triggered. */
  unlockable?: boolean;
  /** AI-only entry: players see only the title (and optional teaser hint) in Browse mode, never the content. */
  hiddenFromPlayer?: boolean;
  /** Content sits behind a tap-to-reveal spoiler warning in the player codex browser. */
  spoiler?: boolean;
  /** Optional one-line riddle/rumor shown on locked or hidden rows; never sent to the AI. */
  lockedHint?: string;
}

/** Only values changed by this reply, not another copy of the whole Codex in each snapshot. */
export interface CodexEdit {
  id: string;
  before: { content?: string; revealed: boolean; consumed: boolean };
  after: { content?: string; revealed: boolean; consumed: boolean };
}

export interface Chapter {
  id: string;
  /** Stable chapter number (1, 2, 3...) that never renumbers when an earlier chapter is deleted (RES-27). */
  number?: number;
  title: string;
  summary: string;
  /** Turn indexes (inclusive from, exclusive to) the chapter replaces. */
  fromTurn: number;
  toTurn: number;
  frozenAt: number;
  /** Set on chapters the app packaged itself. */
  level?: CompressionLevel;
  model?: string;
  usage?: Usage | null;
  /** True when the user split this chapter out of an arc so it won't auto-join again (RES-8, RES-28). */
  noAutoJoin?: boolean;
  /** SN-034: the turn versions and receipts this summary was written from. */
  provenance?: ChapterSource[];
  /** Bounded factual record from the selected versions, independent of the model-written summary. */
  mechanicsEvidence?: string;
}

/** Five consecutive chapters merged into one higher-level summary (RES-8..13). Original chapters stay preserved inside. */
export interface StoryArc {
  id: string;
  number: number;
  title: string;
  summary: string;
  fromTurn: number;
  toTurn: number;
  chapters: Chapter[];
  createdAt: number;
  model?: string;
  usage?: Usage | null;
}

/** A middle range whose chapter summary was deleted so its turns go verbatim in chronological order (RES-31..32). */
export interface VerbatimRange {
  id: string;
  fromTurn: number;
  toTurn: number;
}

/** Uncompressed open plot thread tracked across chapters (RES-20..24). */
export interface OpenThread {
  id: string;
  /** Stable display number (T1, T2...). */
  num: number;
  text: string;
  status: 'open' | 'closed';
  openedInChapter?: string | null;
  closedInChapter?: string | null;
  userTouched?: boolean;
  createdAt: number;
}

/** Codex suggestion proposed by the chapter summarizer with zero extra requests (LOR-1..7). */
export interface CodexSuggestion {
  id: string;
  chapterId: string;
  chapterLabel: string;
  category: Exclude<CodexCategory, 'character'>;
  title: string;
  keywords: string[];
  content: string;
  createdAt: number;
}

export type TextSheetStatus = 'waiting' | 'active' | 'archived';
export type SheetSendMode = 'auto' | 'always' | 'never';
export type SheetOrigin = 'ai' | 'user' | 'imported' | 'converted';
export type SheetFrequency = 'every' | 'interval' | 'manual' | 'narrator' | 'direct';

export interface SheetFieldRule extends ContextFieldRule {
  section: string;
  /** A line label inside the section. Omit for the entire section. */
  field?: string;
}

export interface SheetContext extends ContextTriggers {
  keepTurns?: number;
  rules?: SheetFieldRule[];
}

export interface SheetOptions {
  aliases?: string[];
  status?: TextSheetStatus;
  send?: SheetSendMode;
  aiUpdates?: boolean;
  context?: SheetContext;
}

export const SHEET_GROUPS = {
  stats: ['Vitals', 'Attributes', 'Conditions'],
  inventory: ['Inventory', 'Equipment', 'Money', 'Resources'],
  abilities: ['Skills', 'Spells', 'Special actions'],
} as const;
export type SheetGroup = keyof typeof SHEET_GROUPS;
export type SheetSectionName = (typeof SHEET_GROUPS)[SheetGroup][number];
export interface SheetEntry {
  section: SheetSectionName;
  name: string;
  value?: string;
  max?: string;
  quantity?: number;
  tag?: string;
  detail?: string;
  /** Inventory only: marked "to sell" in the protagonist panel. */
  forSale?: boolean;
  locked?: boolean;
}

export interface TextSheet {
  id: string;
  name: string;
  aliases: string[];
  castId: string | null;
  isProtagonist?: boolean;
  /** Lossless v3 interchange, including unfiled text from earlier versions. */
  text: string;
  /** Playable fields, rebuilt from the same edit as text. Older saves and compact snapshots omit them. */
  records?: Record<SheetGroup, SheetEntry[]>;
  status: TextSheetStatus;
  send: SheetSendMode;
  context?: SheetContext;
  aiUpdates: boolean;
  origin: SheetOrigin;
  firstReadDone?: boolean;
  updatedAt: number;
}

export interface SheetChangeLog {
  id: string;
  at: number;
  turnId?: string;
  sheetId: string;
  sheetName: string;
  by: 'ai' | 'panel' | 'user';
  result: 'added' | 'changed' | 'removed' | 'created' | 'reconciled' | 'moved' | 'locked' | 'unchanged' | 'not applied' | 'nothing to remove';
  before?: string;
  after?: string;
  section?: string;
  why?: string;
  undone?: boolean;
}

export type SheetUpdateStatus = 'pending' | 'updating' | 'updated' | 'no_changes' | 'failed' | 'review';

export interface SheetUpdateRecord {
  status: SheetUpdateStatus;
  changes: SheetChangeLog[];
  rejected: Array<{ line: string; why: string }>;
  proposed?: TextSheet[];
  /** Baseline sheets before this review proposal was generated, for 3-way reconciliation on Apply (F03). */
  baseSheets?: TextSheet[];
  sheets?: TextSheet[];
  error?: string;
  rawResponse?: string;
  usage?: Usage | null;
  model?: string;
}

export type PanelAction =
  | { id: string; type: 'point'; name: string; by: 1 | -1 }
  | { id: string; type: 'equip'; item: string; slot: string }
  | { id: string; type: 'unequip'; item: string }
  | { id: string; type: 'sell'; item: string; on: boolean }
  | { id: string; type: 'drop'; item: string };

export interface TextSheetsSettings {
  enabled: boolean;
  updates: SheetFrequency;
  every: number;
  model: string;
  temperature?: string;
  maxTokens: string;
  provider?: ProviderChoice;
  reasoning?: ReasoningPreference;
  others: boolean;
  narrate: boolean;
}

/** The start of a passage, known by its length and hash: an edit or a new version of the reply no longer matches it. */
export interface SheetReadPart {
  chars: number;
  hash: string;
}

export interface StorySheets {
  settings: TextSheetsSettings;
  list: TextSheet[];
  excluded: string[];
  readToTurn: number;
  /** The turn at `readToTurn` was read before Extend added to it. Only what follows this part is new. */
  readPart?: SheetReadPart;
  history: SheetChangeLog[];
  pendingActions: PanelAction[];
  manualFixes: string[];
  convertedNotice?: { customFunctions?: string[]; editedPrompts?: string[] } | null;
}

export const MAX_CHAPTER_EVIDENCE = 3000;

export interface ChapterSource {
  turnId: string;
  /** Active alternative index when frozen (0 when the turn has no alternatives). */
  version: number;
  /** Count of applied and rejected receipts the summary saw. */
  applied: number;
  rejected: number;
}

export type CompressionLevel = 'high' | 'medium' | 'detailed';
export const COMPRESSION_LEVELS: readonly CompressionLevel[] = ['high', 'medium', 'detailed'];

export interface MemorySettings {
  /** Turns per chapter, 5–100. The newest `reservedTurns` (default 20) are never packaged. */
  chapterTurns: number;
  /** Turns always kept word-for-word at the end of live history (5–100; default 20). */
  reservedTurns?: number;
  compression: CompressionLevel;
  /** Optional explicit word budget per chapter (100–6000), overriding the compression level's default ratio. */
  customMaxWords?: number;
  model: string;
  reasoning?: ReasoningPreference;
  maxTokens: string;
  /** Upstream provider for summaries; never inherited from the narrator. Absent means Auto. */
  provider?: ProviderChoice;
  /** RES-1..7: Automatic background summaries vs manual Package now. Existing stories default to false; new stories true. */
  auto?: boolean;
  /** LOR-7: Ask chapter summarizer for codex suggestions (default true). */
  suggestCodex?: boolean;
}

export interface Prompts {
  /** Universal storytelling principles and instruction priority; first in the system message. */
  system: string;
  /** The Storyteller prompt: style, pacing and presentation. */
  narrator: string;
  /** Phrases, words and patterns the narrator avoids; cached system section after the Storyteller prompt. */
  avoid: string;
  context: string;
  turn: string;
  opening: string;
  /** Pinned reference entries the user chose to keep in context. Variable: {{pinned}}. */
  codex: string;
  memory: string;
  state: string;
  summary: string;
  summaryHigh: string;
  summaryDetailed: string;
  control: string;
  reminder: string;
  /** Cached system section listing every character's profile. Variable: {{profiles}}. */
  characters: string;
  /** Director's one-turn instruction for the composer Continue action. */
  advance: string;
  /** Composer Impersonate action: asks the model for 3 editable protagonist action suggestions. */
  impersonate: string;
  /** Older stories use this key for the inline Extend action. */
  continue: string;
  /** Retry+: sent after the reply it rewrites. Variables: {{guidance}}, {{functions}}. */
  retry: string;
  /** Cached system section that asks for the narrator's private notes, when they are on. */
  notes: string;
  /** End of the newest user message when notes are on. Variable: {{notes}}. */
  notesTurn: string;
  /** Cached system section enabling game-style menus, when on. Variable: {{templates}}. */
  menus: string;
  /** Cached system section explaining text character sheets, when on (FIC-31). */
  sheets: string;
  /** Newest user message block carrying in-scene text sheets (FIC-29). Variable: {{sheets}}. */
  sheetsTurn: string;
  /** Appended to user message when panel changes are narrated (PAN-12). Variables: {{name}} {{changes}}. */
  panelNarrated: string;
  /** Appended to user message when panel changes are already settled (PAN-12). Variables: {{name}} {{changes}}. */
  panelSettled: string;
  /** System instructions for the background Sheet AI (ACT-7.2). Variables: {{sections}} {{name}} {{maxNew}}. */
  sheetUpdate: string;
  /** User message template for the background Sheet AI (ACT-7.2). */
  sheetUpdateTurn: string;
  /** Extra sections appended to chapter summary request (title, threads, lore) (RES-9.4). */
  summaryExtras: string;
  /** Merges 5 chapters into one Part/Arc summary (RES-9.4). */
  summaryArc: string;
  /** User direction appended when rewriting a summary (RES-9.7). */
  summaryGuidance: string;
  /** SN-034 system section when sheets are enabled. Variables: {{rules}}. */
  mechanics: string;
  /** SN-034 system section when DM functions are enabled. Variable: {{dice}}. */
  mechanicsTools: string;
  /** SN-034 dice-mode instructions inserted as {{dice}}. */
  diceDm: string;
  diceRules: string;
  dicePlayer: string;
  /** SN-034 volatile tail block. Variables: {{sheets}}, {{others}}, {{journal}}. */
  mechanicsState: string;
  /** SN-034 instruction appended when the function-round limit is reached. */
  mechanicsFinal: string;
  /** SN-034 player rolls made in the app, appended after the newest input. Variable: {{rolls}}. */
  mechanicsRolls: string;
  /** SN-034 per-turn mechanics given to the chapter summary. Variables: {{applied}}, {{rejected}}. */
  mechanicsRecord: string;
}

export interface MediaPickerSettings {
  enabled: boolean;
  /** Empty means use the narration model. */
  model: string;
  prompt: string;
  turnTemplate: string;
  /** Output-token cap for the picker request only. Absent means 4096. */
  maxOutputTokens?: number;
  /** Fixed NanoGPT provider for the picker model. Absent means Auto. */
  provider?: ProviderChoice;
}

export const SERVICE_TIERS = ['flex', 'priority', 'fast', 'ultrafast'] as const;
export type ServiceTier = (typeof SERVICE_TIERS)[number];
export const isServiceTier = (v: unknown): v is ServiceTier => SERVICE_TIERS.some(tier => tier === v);

/** Bound to one model and connection. A null id requests a service tier without pinning a host. */
export interface ProviderChoice {
  id: string | null;
  name: string;
  model: string;
  endpoint: string;
  serviceTier?: ServiceTier;
}

/** Paragraphs per reply: a preset, "auto" (the model fits each reply to the moment) or the user's own range ("3-6"). */
export type ResponseLength = 'auto' | 'short' | 'medium' | 'long' | `${number}-${number}`;
/** How the narrator frames the creative task (affects assistant bias, friction, and register). */
export type NarrativeFraming = 'fiction' | 'simulation' | 'novel' | 'roleplay' | 'unframed';
/** Anti-slop strength: 0 (off), 1 (light positive craft), 2 (balanced), 3 (strict). */
export type AntiSlopLevel = 0 | 1 | 2 | 3;
/** Prose vocabulary and sentence complexity: 0 (easy & plain), 1 (direct & grounded), 2 (natural/model default), 3 (literary & vivid). */
export type ProseClarity = 0 | 1 | 2 | 3;
/** Narrative delivery flavor layered on top of prose clarity. */
export type NarrativeFlavor = 'neutral' | 'expressive' | 'cinematic' | 'gritty';
/** World friction / resistance level: 0 (forgiving), 1 (balanced), 2 (high friction), 3 (harsh). */
export type WorldFriction = 0 | 1 | 2 | 3;
/** Tonal drift control: adaptive (default), lighthearted (anti-melodrama), or steady (sustained tension). */
export type TonalStability = 'adaptive' | 'lighthearted' | 'steady';
/** Director's private planning placement: after reply (<notes>) or before + after (<plan> + <notes>). */
export type NotesMode = 'after' | 'plan';
/** Option-specific key for overriding the built-in prompt text of any Play style slider, selector or switch. */
export type StylePromptKey =
  | `framing:${NarrativeFraming}`
  | `antiSlop:${AntiSlopLevel}`
  | `prose:${ProseClarity}`
  | `flavor:${NarrativeFlavor}`
  | `friction:${WorldFriction}`
  | `tonal:${TonalStability}`
  | 'earnedRomance'
  | 'profilesAsFloor'
  | 'conciseReasoning'
  | 'minimalReminder'
  | 'compactCore';
export type StylePromptOverrides = Partial<Record<StylePromptKey, string>>;

export interface FateRoll {
  roll: number;
  sides: 20;
  tier: 'critical_fail' | 'fail' | 'mixed' | 'success' | 'critical_success';
  label: string;
  cue: string;
}

export interface PlaySettings {
  model: string;
  temperature: string;
  /** Optional Top-P nucleus sampling override (0..1); blank leaves unset. */
  topP?: string;
  /** Optional Min-P sampling override (0..1); blank leaves unset; omitted on strict endpoints like api.openai.com. */
  minP?: string;
  maxTokens: string;
  perspective: 'first' | 'second' | 'third';
  protagonistControl: 'directed' | 'free' | 'player' | 'own';
  /** Independent Continue behavior: 'protagonist' (default, legacy behavior) or 'world' (only NPCs/world act on Continue). */
  continueControl?: 'protagonist' | 'world';
  /** Narration tense; absent means present (stories saved before play styles). */
  tense?: 'present' | 'past';
  responseLength: ResponseLength;
  /** Language the story is written in ("Spanish (Spain)"); absent or empty leaves it to the model. */
  language?: string;
  /** Narrative framing for the system prompt; absent defaults to 'fiction' (uncensored collaborative fiction). */
  framing?: NarrativeFraming;
  /** Anti-slop slider level (0–3); absent defaults to 2 (balanced) unless prompts.avoid is customized. */
  antiSlop?: AntiSlopLevel;
  /** Prose clarity / vocabulary level (0–3); absent defaults to 2 (natural / model default). */
  prose?: ProseClarity;
  /** Narrative flavor; absent defaults to 'neutral' (story-led). */
  flavor?: NarrativeFlavor;
  /** World friction slider (0–3); absent defaults to 1 (balanced). */
  friction?: WorldFriction;
  /** Slow-burn / earned attraction + conditional explicit intimacy only once intimacy begins. */
  earnedRomance?: boolean;
  /** Tonal stability control; absent defaults to 'adaptive'. */
  tonalStability?: TonalStability;
  /** Treat character profiles as a starting floor rather than a repetitive script. */
  profilesAsFloor?: boolean;
  /** Instruct reasoning models to keep internal thinking brief/bulleted and never draft prose inside reasoning. */
  conciseReasoning?: boolean;
  /** Replace the verbose post-history reminder with a compact budget line for models prone to over-checking. */
  minimalReminder?: boolean;
  /** Use the compact ~290-token System prompt core instead of the full verbose default (ignored when System prompt is customized). */
  compactCore?: boolean;
  /** Notes placement when Notes pack is enabled: 'after' (default) or 'plan' (pre-prose <plan> + post-prose <notes>). */
  notesMode?: NotesMode;
  /** Show the quick Fate Roll (d20) toggle directly in the composer toolbar for risky actions. */
  fateRoll?: boolean;
  /** Optional per-option text overrides for Play style sliders, selectors and craft/reasoning switches. */
  stylePrompts?: StylePromptOverrides;
  media: MediaPickerSettings;
  streaming?: boolean;
  /** The narrator keeps private notes between replies. Absent (stories from before notes) means off. */
  notes?: boolean;
  /** Game-style menus (`> [template] Title`). Absent (stories from before 0.11) means off. */
  menus?: MenuSettings;
  reasoning?: ReasoningPreference;
  /**
   * Fixed NanoGPT provider for narration. Undefined: a story that inherits the model uses the Settings provider.
   * Null: Auto for this story. An object: this story's own choice.
   */
  provider?: ProviderChoice | null;
}

export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
export interface ReasoningPreference {
  mode: 'default' | 'off' | 'on';
  effort: Exclude<ReasoningEffort, 'none'> | '';
  /** Bind this capability snapshot to the model and endpoint where it was selected. */
  model: string;
  endpoint: string;
  supported: boolean | null;
  efforts: ReasoningEffort[] | null;
}

export interface PresentationSettings {
  reveal: boolean;
  wordsPerMinute: number;
  autoScroll: boolean;
  sendOnEnter: boolean;
  expandReasoning: boolean;
  fontSize: number;
  backgroundOpacity: number;
  /** Opacity (0-100) of the dark layer behind the narration on phones, where the scene shows through it. */
  phoneTextBackdrop: number;
  /** Size (60-100, percent of the narration font) of replies or parts marked compact with `<t>`. */
  compactTextScale: number;
  /** Shrink oversized uploads (long side 1600px) before they are stored. Per device. */
  optimizeImages: boolean;
  /** Visual layout: classic split 'reader' or immersive full-bleed 'theater' (still 1 background + 1 foreground). */
  layout?: 'reader' | 'theater';
  /** Compact Focus Mode header: collapses telemetry cells into one clean pill. */
  focusHeader?: boolean;
  /** Show compact protagonist vitals HUD bar when Sheets are enabled. */
  showHud?: boolean;
  /** Show dollar cost & account balance indicators in the header, library bar and turn footers (default true; turn off for local models). */
  showCost?: boolean;
  /** Show prompt context tokens & cache hit % in the reader header (default true; independent from showCost). */
  showContextMeter?: boolean;
  /** Optional reading palette preset and custom narration/dialogue/thought colors (stored per device). */
  readingColors?: ReadingColors;
  /** Scroll previous messages above the fold while a new reply generates so scene changes stand out clearly (scrolling up still shows history). */
  clearStageOnGenerate?: boolean;
  /** Opacity (0-100) of the sheer backdrop behind narration on both desktop and mobile so scene artwork stays clearly visible (default 52). */
  narrationBackdrop?: number;
}

export type ReadingThemePreset = 'classic' | 'ember' | 'moonlight' | 'monochrome';

export interface ReadingColors {
  preset: ReadingThemePreset;
  narration?: string;
  dialogue?: string;
  thoughts?: string;
  bold?: string;
  backdropTint?: string;
}

export const EXPANSION_PACK_IDS = [
  'memory',
  'codex',
  'dynamicCast',
  'sheets',
  'menus',
  'theatre',
  'notes',
  'functions',
  'narratorTools',
  'impersonate',
] as const;

export type ExpansionPackId = (typeof EXPANSION_PACK_IDS)[number];

/** Per-story toggles for optional Expansion Packs. Absent keys fall back to the legacy feature state. */
export type StoryPacks = Partial<Record<ExpansionPackId, boolean>>;

export interface Usage {
  promptTokens: number | null;
  completionTokens: number | null;
  /** Part of completionTokens spent on reasoning, when the provider reports it. */
  reasoningTokens?: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /** Raw provider-reported `usage.cost`; its currency is in the diagnostics. */
  cost: number | null;
  /** Cost in US dollars, only when the provider reported USD (see usdOf). Null means unknown, never 0. */
  costUsd: number | null;
  diagnostics: unknown;
}

/** Passive record of a message exchanged by the retired function mechanism. Stored for lossless round-trips, never sent. */
export interface LegacyMessage {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

/** Inert saved data of the retired function mechanism, kept so old stories export without loss. */
export interface LegacyData {
  tools?: unknown;
  prompts?: Record<string, string>;
}

/** Passive record of a function call made by a retired version. Displayed nowhere and never replayed. */
export interface ToolEvent {
  name: string;
  args: string;
  /** Exactly what the model received. */
  result: string;
  ok: boolean;
  /** UI-only description of what happened; never sent to the model. Absent on events saved before SN-027. */
  view?: ToolView;
  /** An identical successful call earlier in the same turn; nothing was applied again. */
  duplicate?: boolean;
}

export type StatValue = number | string;
export interface StatChange {
  name: string;
  before: StatValue | null;
  after: StatValue | null;
  /** The stat's maximum after the change, when it has one. */
  max?: number | null;
  /** Changed by a story rule (formula, level-up, maximum policy, cost), not requested directly. */
  auto?: boolean;
}
export interface ItemChange {
  name: string;
  before: number;
  after: number;
  /** Present when the call changed whether it is equipped. */
  equipped?: boolean;
}
export interface SkillChange {
  name: string;
  change: 'added' | 'changed' | 'removed';
  description: string;
}
export interface SheetChange {
  characterId: string;
  name: string;
  isPlayer: boolean;
  rev: number;
  reason: string;
  stats: StatChange[];
  items: ItemChange[];
  skills: SkillChange[];
  /** The free-text notes changed. */
  notes: boolean;
  level?: { from: number; to: number; xpToNext: number | null; /** The progression's level stat (absent in older events). */ stat?: string };
}
export interface CodexViewEntry {
  slug: string;
  title: string;
  category: CodexCategory;
  /** The entry was hidden from the index before this call; its title can be a spoiler. */
  wasHidden: boolean;
  writable: boolean;
  edits?: number;
  /** Characters added at the end by `append`. */
  appended?: number;
  charsBefore?: number;
  charsAfter?: number;
}
export interface DiceRollView {
  notation: string;
  reason: string;
  rolls: number[];
  sides: number;
  modifier: number;
  total: number;
}
/** Structured description of a function call for the reader's cards. */
export type ToolView =
  | { kind: 'sheets'; action: 'update'; status: 'applied' | 'unchanged'; changes: SheetChange[] }
  | { kind: 'sheets'; action: 'read'; names: string[]; unknown: string[] }
  | { kind: 'codex'; action: 'read' | 'update' | 'create' | 'delete'; entries: CodexViewEntry[] }
  | { kind: 'dice'; notation: string; reason: string; rolls: number[]; sides: number; modifier: number; total: number }
  | { kind: 'dice_batch'; rolls: DiceRollView[] }
  | { kind: 'cast'; action: 'create'; characterId: string; name: string; role: string };

export interface RoundInfo {
  usage: Usage | null;
  toolCalls?: number;
  finishReason: string | null;
  toolChoice?: string | null;
  /** Reasoning text the provider returned for this round, if any. Only passed back within the same turn's function rounds. */
  reasoning?: string | null;
  purpose?: 'narration' | 'media' | 'sheets';
  model?: string | null;
  /** The provider mixed prose with tool calls. New narration runs never execute such calls. */
  narratedWithCalls?: boolean;
  /** SN-034 size accounting of this request, in characters (tokens come from `usage`). */
  mechanics?: RoundMechanics;
}

export interface RoundMechanics {
  /** JSON length of the `tools` array sent (0 when none). */
  catalogueChars: number;
  /** Rendered sheets/roster/journal block in the newest user message. */
  sheetsChars: number;
  /** Tool result messages sent in this request (results of earlier rounds of the same loop). */
  resultsChars: number;
  /** Active sheets listed as omitted for the context budget. */
  omittedSheets: number;
  /** Function calls the model returned in this round. */
  calls: number;
}

export interface MediaOutcome {
  status: 'selected' | 'error';
  message: string;
}

/** Aggregated, provider-reported numbers for one turn across all its rounds. Null = unknown. */
export interface TurnStats {
  rounds: number;
  toolCalls: number;
  /** Prompt tokens of the last round (the context size actually sent). */
  contextTokens: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  /** Reasoning part of the narration rounds' completion tokens, when every round reported it. */
  reasoningTokens?: number | null;
  cachedTokens: number | null;
  /** cachedTokens / promptTokens across all rounds, 0..1. */
  cacheRatio: number | null;
  cost: number | null;
  costUsd: number | null;
}

/** A complete NPC roster. Standalone sheets have no cast ID. An explicit empty roster is meaningful. */
export interface SceneCast {
  castIds: string[];
  sheetIds: string[];
  /** Present NPCs without a profile or sheet yet. Never create either just to record presence. */
  unlinkedNames?: string[];
}

export interface PassageContext {
  /** Only completed replies that actually reported a valid roster set this. */
  sceneCast?: SceneCast;
  sceneCastIssue?: 'invalid' | 'unknown' | 'ambiguous' | 'protagonist';
  /** Narrator input, not the roster reported at the end of the reply. */
  sentSheetIds?: string[];
}

/** An alternative narration for the same turn (retry / retry+). */
export interface Swipe extends PassageContext {
  narration: string;
  reasoning: string | null;
  toolEvents: ToolEvent[];
  exchange: LegacyMessage[];
  rounds: RoundInfo[];
  usage: Usage | null;
  model: string | null;
  createdAt: number;
  /** Extra guidance used for a retry+ (empty for a plain retry). */
  guidance: string;
  /** State after this swipe's tool calls, so switching swipes restores the right world. */
  after: Snapshot | null;
  media?: MediaOutcome;
  /** SN-034 mechanics receipts of this alternative, applied and rejected, in order. */
  receipts?: MechReceipt[];
  codexEdits?: CodexEdit[];
  /** SN-035: 'author' for an authored opening (mirrored into Turn.source); absent means generated. */
  source?: 'author';
  /** SN-035: the `Story.openings` entry this authored alternative shows. */
  openingId?: string;
  /** Sheet AI result belonging to this alternative (FIC-36, ACT-31). */
  sheetUpdate?: SheetUpdateRecord;
  /** Keyword-lore blocks sent with this specific alternative (F08). */
  lore?: string[];
  castRefs?: CastReference[];
}

export interface Snapshot {
  cast: Character[];
  /** Legacy mechanics only. Modern replies record individual changes in codexEdits. */
  codex?: CodexEntry[];
  scene: Scene;
  /** Text character sheets prior to this turn (FIC-37). */
  sheets?: TextSheet[];
  /** How far those sheets had read. An update saved later is undone with them, so its replies are read again. Absent before 0.22.0. */
  readToTurn?: number;
  readPart?: SheetReadPart;
  /** Legacy mechanics snapshot; kept inertly on old saves. */
  mechanics?: Mechanics | null;
}

export interface Turn extends PassageContext {
  id: string;
  kind: 'action' | 'opening' | 'continue';
  /** On a Continue turn this is the captured director instruction, not player dialogue. */
  input: string;
  narration: string;
  createdAt: number;
  source: 'api' | 'author';
  model: string | null;
  usage: Usage | null;
  toolEvents: ToolEvent[];
  /** Assistant tool_calls and tool messages exchanged before the narration, compacted for later history (no reasoning or interim text). */
  exchange: LegacyMessage[];
  snapshot: Snapshot | null;
  rounds: RoundInfo[];
  prefixHash: string | null;
  /** Where this turn's first request first differed from the previous request (human readable). */
  firstDiff: string | null;
  /** Concatenated reasoning of all rounds, if the provider returned any. */
  reasoning?: string | null;
  stats?: TurnStats | null;
  /** All generated alternatives; the active one is mirrored into the fields above. */
  swipes?: Swipe[];
  swipeIndex?: number;
  media?: MediaOutcome;
  /** Function receipts of the active alternative, including read-only legacy outcomes. */
  receipts?: MechReceipt[];
  codexEdits?: CodexEdit[];
  /** SN-034 legacy player rolls (read-only on old turns). */
  playerRolls?: DiceResult[];
  /** Keyword-lore blocks sent with this turn's input, exactly as sent (see core/lore.ts). */
  lore?: string[];
  castRefs?: CastReference[];
  /** Exact panel note frozen into this turn's user message forever for cache stability (PAN-17). */
  panelNote?: string;
  /** Human-readable summary of panel changes for Sheet AI ALREADY RECORDED (ACT-13). */
  panelSummary?: string;
  /** Concise visual pill line rendered under the user bubble (PAN-18). */
  panelPills?: string;
  /** Original panel actions submitted with this turn (restored on failure/stop, PAN-21). */
  panelActions?: PanelAction[];
  /** Text sheets after applying panel actions and before narration (Retry/Delete-reply baseline, 7.7). */
  preReplySheets?: TextSheet[];
  /** Background Sheet AI update record of the active alternative (FIC-36). */
  sheetUpdate?: SheetUpdateRecord;
  /** Optional local RNG Fate Roll attached to this turn for risky actions (never written as dice numbers into prose). */
  fateRoll?: FateRoll;
  /** The "next reply only" direction this turn consumed, so Retry repeats it and Undo gives it back. */
  sceneDirection?: SceneDirection;
}

export interface Background {
  label: string;
  media: MediaRef;
}

/** A foreground keeps its native canvas and transparency. character optionally links it to a non-player cast member by exact name. */
export interface Foreground {
  label: string;
  media: MediaRef;
  character?: string;
}

export type GalleryKind = 'cover' | 'background' | 'portrait' | 'foreground';

export interface SpendBucket { usd: number; requests: number; unknown: number }
export interface SpendLedger {
  since: number;
  backfilled: boolean;
  narration: SpendBucket;
  media: SpendBucket;
  summary: SpendBucket;
  /** Sheet AI requests (AJU-5). Absent on saves prior to 0.11.0 (treated as zero). */
  sheets?: SpendBucket;
  /** Sent to and received from providers, as they reported it. Always present after loading. */
  tokens?: number;
}

export type StoryLogLevel = 'off' | 'metrics' | 'full';

export interface StoryTelemetrySettings {
  level: StoryLogLevel;
  /** Opt-in persistence of JSONL entries to local server disk (`data/telemetry/<storyId>.jsonl`). Default false. */
  persistToDisk: boolean;
  /** Ring buffer cap stored inside the story (default 200). */
  maxEntries?: number;
}

export interface TelemetryRoundEntry {
  round: number;
  purpose: 'narration' | 'media' | 'summary' | 'sheets' | 'impersonate';
  model: string;
  provider?: string | null;
  serviceTier?: string | null;
  ok: boolean;
  finishReason?: string | null;
  error?: string;
  requestId?: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  cacheHitPct: number | null;
  costUsd: number | null;
  toolCalls?: Array<{ name: string; ok?: boolean }>;
  /** Populated only when logging level is `'full'`. */
  messages?: ChatMessage[];
  tools?: string[];
  toolsChars?: number;
  reasoning?: string | null;
  content?: string;
  receipts?: Array<{ id: string; tool: string; ok: boolean; code?: string; lines: string[] }>;
}

export interface TelemetryEntry {
  id: string;
  at: number;
  turnId?: string;
  label: string;
  kind: string;
  level: Exclude<StoryLogLevel, 'off'>;
  wallMs: number;
  prefixHash: string | null;
  firstDiff: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  cacheHitPct: number | null;
  costUsd: number | null;
  tokensPerSec: number | null;
  rounds: TelemetryRoundEntry[];
  /** Populated only when logging level is `'full'`. */
  input?: string;
  narration?: string;
}

/** A story's copy of the app global policy; `updatedAt` is the saved version it came from. */
export interface AppGlobalPolicy {
  text: string;
  updatedAt: number;
}

/** Temporary per-scene direction note injected in the volatile tail (never alters cached system prefix). */
export interface SceneDirection {
  text: string;
  /** 'next_turn' auto-clears after one completed reply; 'scene' persists until manually cleared. */
  scope: 'next_turn' | 'scene';
}

/** One run of a story. */
export interface Playthrough { id: string; name: string; createdAt: number }

/** A run that is not open: everything it owns, compressed. The fields beside `data` are only for lists and image upkeep. */
export interface StoredPlaythrough extends Playthrough {
  updatedAt: number;
  turns: number;
  /** When its last reply was written. Absent when nobody played it. */
  playedAt?: number;
  /** Start of its last reply. */
  last: string;
  /**
   * Every image it uses, so none is swept while the run is closed. `data` names images by their position in this list,
   * so code that gives images new ids only has to rewrite the list. Its order and length must not change.
   */
  media: string[];
  /** Base64 of the folded, gzipped story, without what all runs share. See playthroughs.ts. */
  data: string;
}

export interface Story {
  id: string;
  title: string;
  engine: Engine;
  premise: string;
  prompts: Prompts;
  /** Optional. Sent verbatim as the last text of the system message. Left out of readable exports and never accepted from imports. */
  app_global_policy?: AppGlobalPolicy;
  scene: Scene;
  cast: Character[];
  turns: Turn[];
  codex: CodexEntry[];
  rpg: RpgSchema;
  chapters: Chapter[];
  /** Chapter packaging settings; filled with defaults on load. */
  memory?: MemorySettings;
  /** Inert data of the retired function mechanism (tool settings and customized removed prompts), kept so old stories export losslessly. Never sent to a provider. */
  legacy?: LegacyData;
  backgrounds: Background[];
  /** One flat story-wide gallery of portrait foregrounds. A foreground may be linked to a cast member. */
  foregrounds: Foreground[];
  /** Story cover shown on library cards. */
  cover?: MediaRef;
  play?: PlaySettings;
  /** Everything spent on this story, recorded as requests finish. Missing on stories saved before SN-018. */
  spend?: SpendLedger;
  /** Legacy cached profile list. Never used to build requests. */
  profileBase?: ProfileBase[];
  /**
   * The pinned codex entries at the first generated turn or the last chapter freeze. Requests show their current text;
   * this only tells which of them have been unpinned or deleted since.
   */
  codexBase?: CodexBaseEntry[];
  /** Last authored templates, separate from both the live state and the narrator's cache. */
  packageBase?: {
    sheets: { id: string; text: string }[];
    codex: { id: string; signature: string; definition?: string; slug?: string; fields?: Record<string, string> }[];
    fields?: Record<string, string>;
    /** Names, images and memories as that package supplied them, so a rename, replacement or deletion is recognised as the player's. */
    cast?: { id: string; name: string }[];
    media?: Record<string, string>;
    coreMemories?: string[];
  };
  /** Free-text character sheets tracked by the optional Sheet AI (phases 2 and 3). */
  sheets?: StorySheets;
  /** Per-story Expansion Pack toggles. */
  packs?: StoryPacks;
  dynamicCast?: DynamicCastSettings;
  narratorGuide?: boolean;
  /** Declarative narrative guidance, never executable code or a model tool. */
  localRules?: LocalRule[];
  /** Optional temporary scene direction injected into the volatile tail of the newest user message. */
  sceneDirection?: SceneDirection;
  /** Higher-level 5-chapter Arcs (Parts) keeping original chapters inside (RES-8..13). */
  arcs?: StoryArc[];
  /** Middle turn ranges whose chapter summary was deleted and now go verbatim in memory (RES-31..32). */
  deletedRanges?: VerbatimRange[];
  /** Uncompressed open/closed plot threads tracked across chapters (RES-20..24). */
  threads?: OpenThread[];
  /** Pinned core memories that survive chapter and Part compression intact (at most 16 short lines). */
  coreMemories?: string[];
  /** Pending codex suggestions proposed by the chapter summarizer (LOR-1..7). */
  codexSuggestions?: CodexSuggestion[];
  /** Titles of codex suggestions the user ignored so the summarizer does not propose them again (LOR-5). */
  ignoredSuggestions?: string[];
  /** Legacy SN-034 mechanics data kept inertly after conversion (RET-13). Never executed. */
  mechanics?: Mechanics;
  /**
   * SN-035 creator-written starting points (at most MAX_OPENINGS), offered while the story has no turns. Choosing one
   * creates the opening turn with every opening as an alternative, without a model call. Kept after the choice, so the
   * chooser returns if the opening turn is removed.
   */
  openings?: AuthoredOpening[];
  /** Optional per-story telemetry & message logging settings (off by default). */
  telemetry?: StoryTelemetrySettings;
  /** Bounded per-story telemetry log (stays encrypted inside encrypted vaults). */
  telemetryLog?: TelemetryEntry[];
  /** The open run. Absent until the story has had more than one, or its name was changed. */
  playthrough?: Playthrough;
  /** The runs that are not open. */
  playthroughs?: StoredPlaythrough[];
  createdAt: number;
  updatedAt: number;
}

export const MAX_OPENINGS = 20;
export const OPENING_TITLE_MAX = 80;

/** SN-035: one authored first scenario and its first message. */
export interface AuthoredOpening {
  /** `op_…`; alternatives name it in `Swipe.openingId`. */
  id: string;
  /** Shown in the chooser, never sent to the model. */
  title: string;
  /** The first narration, 1..100000 chars. */
  narration: string;
  /** Scene applied when this opening is active; absent keeps the story's scene. */
  scene?: Scene;
  /** Cast ids present when this opening is active (everyone else absent); absent keeps presence unchanged. */
  present?: string[];
}

export interface CodexBaseEntry {
  id: string;
  slug: string;
  title: string;
  /** The index line, when the entry was revealed. */
  line: string | null;
  /** The full pinned block, when the entry was pinned. */
  pinned: string | null;
}

export interface ProfileBase {
  id: string;
  name: string;
  role: string;
  appearance: string;
  personality: string;
  notes: string;
  isPlayer: boolean;
}

export interface Settings {
  preset: 'nanogpt' | 'openrouter' | 'opencode' | 'custom';
  baseUrl: string;
  model: string;
  temperature: string;
  topP?: string;
  minP?: string;
  maxTokens: string;
  historyLimit: number;
  motion: 'system' | 'reduced' | 'full';
  includeUsage: boolean;
  presentation?: PresentationSettings;
  /** Default narration provider for stories that inherit `model`. */
  provider?: ProviderChoice;
  /** Default narration reasoning, with the same scope as `provider`. */
  reasoning?: ReasoningPreference;
  /** The default last chosen on each service, by address, so going back to one does not mean choosing again. */
  choices?: Record<string, Pick<Settings, 'model' | 'provider' | 'reasoning'>>;
  /** Which built-in defaults this settings object has adopted. */
  defaultsVersion?: number;
  /** How new stories are played, and the default for package fields a story package leaves out. */
  playStyle?: PlayStyle;
  /** Default protection for new and imported stories: false (default) saves without passwords; true preselects password/Master Vault encryption. */
  encryptByDefault?: boolean;
}

/** The part of PlaySettings that describes how the user likes to narrate and play. */
export type PlayStyle = Pick<
  PlaySettings,
  | 'perspective'
  | 'protagonistControl'
  | 'responseLength'
  | 'language'
  | 'framing'
  | 'antiSlop'
  | 'prose'
  | 'flavor'
  | 'friction'
  | 'earnedRomance'
  | 'tonalStability'
  | 'profilesAsFloor'
  | 'conciseReasoning'
  | 'minimalReminder'
  | 'compactCore'
  | 'stylePrompts'
> & { tense: 'present' | 'past' };

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export interface ToolSchema {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/**
 * Messages sent to a provider. Plain text unless SN-034 DM functions are on: then, within the current turn only, an
 * assistant message may carry `tool_calls` (content exactly as received, possibly "") plus that round's reasoning,
 * followed by one `tool` message per call. Earlier turns are always plain narration; reasoning never crosses turns.
 */
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[]; reasoning?: string; reasoning_content?: string; reasoning_details?: unknown[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** OpenRouter routing object; `require_parameters` is set whenever tools are sent. */
export interface OpenRouterProvider {
  only?: [string];
  allow_fallbacks?: false;
  require_parameters?: true;
}

export interface ChatBody {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  top_p?: number;
  min_p?: number;
  max_tokens?: number;
  include_usage?: boolean;
  stream?: boolean;
  stream_options?: { include_usage: boolean };
  reasoning?: { enabled?: boolean; effort?: ReasoningEffort };
  reasoning_effort?: ReasoningEffort;
  /** NanoGPT provider id, or OpenRouter's strict routing object. Present only when the user fixed a provider. */
  provider?: string | OpenRouterProvider;
  service_tier?: ServiceTier;
  /** SN-034 function catalogue; identical bytes on every request of a story while its settings are unchanged. */
  tools?: ToolSchema[];
  /**
   * Sent as "auto" with `tools`, except for routes that reject it (see providers.ts tool quirks). 'none' ends or skips the
   * function phase without changing the cached tool list.
   */
  tool_choice?: 'auto' | 'none';
  /** Stable per-story session key for OpenRouter sticky routing / Z.AI KV-cache affinity. */
  session_id?: string;
  /** Stable per-story prompt-cache routing key for OpenAI / compatible endpoints. */
  prompt_cache_key?: string;
}

export interface GenerateOk {
  ok: true;
  content: string;
  usage: unknown;
  providerExtras: Record<string, unknown>;
  requestId: string | null;
  model: string | null;
  finishReason: string | null;
  /** Readable reasoning for display and history on this device. May be bounded. */
  reasoning?: string | null;
  /** Exact plain reasoning when needed to resume the same tool turn but longer than the display copy. */
  replayReasoning?: string;
  /** Preserve the provider's native field name on tool continuations. */
  reasoningField?: 'reasoning_content';
  /** SN-034: complete tool calls assembled from the response (stream indexes or message), in order. */
  toolCalls?: ToolCall[];
  /** SN-034: OpenRouter reasoning_details exactly as received, for same-turn replay only. */
  reasoningDetails?: unknown[] | null;
  request: { url: string; body: string };
}

/** Spend evidence seen before a request failed or was aborted (usage frame, SSE price), so it is never lost. */
export type GenerationAccounting = Pick<GenerateOk, 'usage' | 'providerExtras'>;

export interface GenerateErr {
  ok: false;
  error: { code: string; message: string; upstreamStatus?: number; detail?: string; requestId?: string };
  /** Usage/price already received before the failure, when any. */
  accounting?: GenerationAccounting;
}

export type GenerateResponse = GenerateOk | GenerateErr;

export interface GenerationDelta {
  content?: string;
  reasoning?: string;
  /** A named function call has begun streaming. Carries only the name: no arguments, ids or provider metadata. */
  tool?: { index: number; name: string };
}
export type GenerateFrame =
  | { type: 'start'; requestId: string | null }
  | { type: 'delta'; delta: GenerationDelta }
  /** Sent as soon as usage/price arrives, so a client abort before `result` still keeps the spend. */
  | { type: 'accounting'; accounting: GenerationAccounting }
  | { type: 'result'; response: GenerateResponse };
