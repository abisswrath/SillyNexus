import type { ErrorObject } from 'ajv';
import validateStoryDocument from './storyValidator.generated.js';
import { authoredOpening } from './factory.ts';
import { initialPickerModel, defaultMemory, DEFAULT_PROMPTS } from './defaults.ts';
import type { ArtworkRole } from './artwork.ts';
import { isSaveText, MAX_IMPORT_BYTES, parseSave, parseStory } from './storage.ts';
import type { MediaExport } from './storage.ts';
import { EXPANSION_PACK_IDS } from './types.ts';
import type { PlayStyle, Story, StoryPacks } from './types.ts';
import { parseStoryPacks, toggleStoryPack } from './packs.ts';
import { checkedSheetEntry, labelOf, MAX_UPDATE_LINE_CHARS, sheetRuleKey } from './sheets.ts';
import { isSheetSection } from './sheetRecords.ts';
import { packageBaseOf } from './storyUpdate.ts';
import { SCENERIES, TIMES } from './scene.ts';
import { BUILTIN_MENU_MAP, MAX_TEMPLATE_USE_CHARS, parseMenuHeader, type BuiltinMenuId } from './menus.ts';
import { CARD_AVATAR, cardToStoryDocument, parseCard } from './characterCard.ts';
import { otherJson, otherText } from './otherFiles.ts';

export const STORY_FORMAT = 'sillynexus.story';
/** Current authoring version. Version 2 (and v1, upgraded to 2) stays importable with its previous behaviour. */
export const STORY_FORMAT_VERSION = 3;
const LEGACY_FORMAT_VERSION = 2;

export type StoryImportResult =
  | { ok: true; stories: Story[]; media: MediaExport[]; warnings: string[] }
  | { ok: false; reason: string; errors: string[] };

const MAX_ERRORS = 25;
export const IMAGES_NEED_PACKAGE = (n: number): string =>
  `This story references ${n} image${n === 1 ? '' : 's'}; import the .zip package that contains them.`;
const V1_PLACEHOLDERS =
  'This v1 story file has image placeholders. Placeholders are no longer imported; use a version 2 or 3 .zip package that contains the images.';

export interface ImagePath {
  at: string;
  path: string;
  kind: ArtworkRole;
}

/** Every image path a v2 document references, with its JSON location. */
export function collectImagePaths(data: unknown): ImagePath[] {
  const out: ImagePath[] = [];
  const story = isRecord(data) && isRecord(data.story) ? data.story : {};
  const add = (kind: ArtworkRole, at: string, v: unknown) => {
    if (typeof v === 'string' && v !== '') out.push({ kind, at, path: v });
  };
  add('cover', 'story.cover', story.cover);
  if (Array.isArray(story.cast)) story.cast.forEach((c, i) => isRecord(c) && add('character', `story.cast.${i}.cover`, c.cover));
  for (const key of ['backgrounds', 'foregrounds']) {
    const list = story[key];
    if (Array.isArray(list)) list.forEach((g, i) => isRecord(g) && add(key === 'backgrounds' ? 'background' : 'foreground', `story.${key}.${i}.image`, g.image));
  }
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Describes a schema error by path and requirement only; the offending value is never echoed. */
function describe(e: ErrorObject): string {
  const at = e.instancePath ? e.instancePath.replace(/^\//, '').replace(/\//g, '.') : '(root)';
  const p = e.params as Record<string, unknown>;
  switch (e.keyword) {
    case 'additionalProperties':
      return `${at}: unsupported field "${String(p.additionalProperty).slice(0, 40)}"`;
    case 'required':
      return `${at}: missing required field "${String(p.missingProperty)}"`;
    case 'type':
      return `${at}: must be of type ${String(p.type)}`;
    case 'enum':
    case 'const':
      return `${at}: value is not one of the supported choices`;
    case 'maxLength':
    case 'maxItems':
    case 'maxProperties':
      return `${at}: exceeds the limit of ${String(p.limit)} (${e.keyword})`;
    case 'minLength':
    case 'minItems':
      return `${at}: below the minimum of ${String(p.limit)} (${e.keyword})`;
    case 'minimum':
    case 'maximum':
      return `${at}: must be ${e.keyword === 'minimum' ? '>=' : '<='} ${String(p.limit)}`;
    case 'pattern':
      return p.pattern === '\\S' ? `${at}: must not be blank` : `${at}: does not match the expected format`;
    case 'uniqueItems':
      return `${at}: must not contain duplicates`;
    case 'propertyNames':
      return `${at}: a key is empty, too long or reserved`;
    case 'not':
      return `${at}: reserved or unsupported value`;
    default:
      return `${at}: invalid (${e.keyword})`;
  }
}

function keyOf(s: string): string {
  return s.trim().toLowerCase();
}

function dupes(values: string[]): boolean {
  const seen = new Set<string>();
  for (const v of values) {
    const k = keyOf(v);
    if (seen.has(k)) return true;
    seen.add(k);
  }
  return false;
}

interface Semantic {
  errors: string[];
  warnings: string[];
}

/** Placeholders each overridable template needs so its content reaches the model. */
type PromptVarSpec = string | readonly string[];
const PROMPT_VARS: Record<string, PromptVarSpec[]> = {
  context: ['title', 'premise'],
  characters: ['profiles'],
  control: ['perspective', 'protagonistControl', 'responseLength'],
  state: ['codex'],
  codex: ['pinned'],
  memory: ['chapters'],
  summary: ['turns', 'fromTurn', 'toTurn', 'maxWords', ['earlierMemory', 'previousChapter']],
  summaryHigh: ['turns', 'fromTurn', 'toTurn', 'maxWords', ['earlierMemory', 'previousChapter']],
  summaryDetailed: ['turns', 'fromTurn', 'toTurn', 'maxWords', ['earlierMemory', 'previousChapter']],
  summaryExtras: ['threads', 'maxLore', 'knownLore'],
  summaryArc: ['chapters', 'fromTurn', 'toTurn', 'maxWords'],
  summaryGuidance: ['guidance'],
  retry: ['guidance'],
  notesTurn: ['notes'],
  menus: ['templates'],
  sheetsTurn: ['sheets'],
  panelNarrated: ['name', 'changes'],
  panelSettled: ['name', 'changes'],
  sheetUpdate: ['sections', 'name', 'maxNew'],
  sheetUpdateTurn: ['passage', 'sheets', 'recorded'],
};
const MEDIA_VARS: Record<string, PromptVarSpec[]> = {
  prompt: ['foregroundOptions', 'backgroundOptions'],
  turnTemplate: ['currentBackground', 'currentForeground', 'narration'],
};

function checkTemplate(where: string, template: unknown, vars: PromptVarSpec[], warnings: string[]): void {
  if (typeof template !== 'string') return;
  if (where === 'story.prompts.sheetUpdateTurn' && !template.includes('{{passage}}')) {
    return void warnings.push(`${where} needs {{passage}} before Sheet AI can run.`);
  }
  const sheetOrMenu = ['story.prompts.menus', 'story.prompts.sheets', 'story.prompts.sheetUpdate', 'story.prompts.sheetUpdateTurn'].includes(where);
  if (!template.trim() && sheetOrMenu) return void warnings.push(`${where} is empty. Only the built-in format guidance remains; omit it to keep the default instructions.`);
  if (template.trim() === '') return void warnings.push(`${where} is empty, so nothing is sent for it; omit it to keep the default.`);
  const miss = vars
    .filter((v) => (typeof v === 'string' ? !template.includes(`{{${v}}}`) : !v.some((alt) => template.includes(`{{${alt}}}`))))
    .map((v) => `{{${typeof v === 'string' ? v : v[0]}}}`);
  if (miss.length) {
    const fallback = sheetOrMenu || where === 'story.prompts.sheetsTurn';
    warnings.push(`${where} has no ${miss.join(', ')}; ${fallback ? 'the app supplies the missing data separately when available' : 'that content will not reach the model'}.`);
  }
}

function sameName(list: string[], wanted: string): string | undefined {
  return list.find((x) => keyOf(x) === keyOf(wanted));
}

const CODEX_V3_KEYS = ['negativeKeywords', 'autoExpand', 'readOnce', 'unlockable', 'hiddenFromPlayer', 'spoiler', 'lockedHint', 'callWhen'] as const;

/** Every field that exists only in version 3 documents, as JSON locations. Version 2 files using them are refused. */
function versionThreeFields(story: Record<string, unknown>): string[] {
  const out: string[] = [];
  const within = (at: string, value: unknown, keys: readonly string[]) => {
    if (isRecord(value)) for (const key of keys) if (key in value) out.push(`${at}.${key}`);
  };
  within('story', story, ['packs', 'dynamicCast', 'narratorGuide', 'localRules', 'writing', 'coreMemories']);
  within('story.memory', story.memory, ['model', 'maxTokens']);
  const play = isRecord(story.play) ? story.play : {};
  within('story.play', play, [
    'continueControl', 'framing', 'antiSlop', 'prose', 'flavor',
    'friction', 'earnedRomance', 'tonalStability', 'profilesAsFloor',
    'conciseReasoning', 'minimalReminder', 'compactCore', 'notesMode', 'fateRoll', 'topP', 'minP', 'stylePrompts',
  ]);
  within('story.play.sheets', play.sheets, ['model', 'temperature', 'maxTokens']);
  if (isRecord(play.sheets) && (play.sheets.updates === 'narrator' || play.sheets.updates === 'direct')) out.push('story.play.sheets.updates');
  within('story.play.media', play.media, ['maxOutputTokens']);
  if (Array.isArray(story.cast)) story.cast.forEach((c, i) => within(`story.cast.${i}`, c, ['context', 'sheetOptions', 'sheetRecords']));
  if (Array.isArray(story.codex)) {
    story.codex.forEach((e, i) => {
      within(`story.codex.${i}`, e, CODEX_V3_KEYS);
      if (isRecord(e) && e.category === 'achievement') out.push(`story.codex.${i}.category`);
    });
  }
  return out;
}

interface WritingPart {
  mode: 'append' | 'replace';
  text: string;
}

/** Authored writing parts and the prompt each one changes. Only these two prompts can be customized this way. */
const WRITING_TARGETS = [
  { key: 'system', prompt: 'system', label: 'System prompt' },
  { key: 'storyteller', prompt: 'narrator', label: 'Storyteller prompt' },
] as const;

function writingPart(value: unknown): WritingPart | null {
  if (!isRecord(value) || typeof value.text !== 'string') return null;
  const mode = value.mode;
  return mode === 'append' || mode === 'replace' ? { mode, text: value.text } : null;
}

/** Subjects the app already controls with its own settings, so writing text about them is likely to conflict. */
const APP_MANAGED =
  /(?:first|second|third)[- ]person|(?:primera|segunda|tercera) persona|\b(?:present|past) tense\b|perspectiv[ae]|protagonist control|control (?:del )?protagonista|response length|párrafos?|\bparagraphs?\b|<\/?notes>|\bmenus?\b|menús?|\bsheets?\b|\bfichas?\b|\bfunctions?\b|\bfunci[oó]n(?:es)?\b|\btool calls?\b|\bdice\b|narrator guide|dynamic cast|prepare:/gi;

function recordList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** Convert explicit records once, after schema validation and before the normal sheet import. */
function startingRecords(character: Record<string, unknown>, path: string, errors: string[]) {
  if (character.sheetRecords === undefined) return;
  if (character.sheet !== undefined) {
    errors.push(`${path}: use either sheetRecords or sheet, not both.`);
    return;
  }
  const fields = new Set<string>();
  const sections = new Map<string, string[]>();
  recordList(character.sheetRecords).forEach((r, i) => {
    const at = `${path}.sheetRecords.${i}`;
    const section = r.section;
    if (typeof section !== 'string' || !isSheetSection(section) || typeof r.name !== 'string') {
      errors.push(`${at}: invalid section or name.`);
      return;
    }
    try {
      const line = checkedSheetEntry({
        section, name: r.name,
        ...(r.value !== undefined ? { value: String(r.value) } : {}),
        ...(r.max !== undefined ? { max: String(r.max) } : {}),
        ...(section === 'Inventory' || typeof r.quantity === 'number' ? { quantity: Number(r.quantity ?? 1) } : {}),
        ...(typeof r.tag === 'string' ? { tag: r.tag } : {}),
        ...(typeof r.detail === 'string' ? { detail: r.detail } : {}),
        ...(r.locked === true ? { locked: true } : {}),
      });
      const key = `${section}\n${labelOf(line)}`;
      if (fields.has(key)) { errors.push(`${at}: duplicate field in this section.`); return; }
      fields.add(key);
      const rows = sections.get(section) ?? [];
      rows.push(line);
      sections.set(section, rows);
    } catch (error) {
      errors.push(`${at}: ${error instanceof Error ? error.message : 'Invalid sheet record.'}`);
    }
  });
  character.sheet = [...sections].map(([section, rows]) => `${section}:\n${rows.join('\n')}`).join('\n');
}

/** Checks that only exist in version 3: pack switches, Dynamic Cast, sheet options, local rules and writing. */
function versionThreeChecks(story: Record<string, unknown>, errors: string[], warnings: string[]): void {
  const cast = recordList(story.cast);
  const checkRule = (at: string, rule: unknown) => {
    if (isRecord(rule) && rule.mode === 'keyword' && !(Array.isArray(rule.keywords) && rule.keywords.length)) {
      warnings.push(`${at}: a keyword field without any keywords will never be sent.`);
    }
  };
  cast.forEach((c, i) => {
    startingRecords(c, `story.cast.${i}`, errors);
    if (c.sheetOptions !== undefined && (typeof c.sheet !== 'string' || !c.sheet.trim())) {
      errors.push(`story.cast.${i}.sheetOptions: requires a non-blank "sheet" on the same character`);
    }
    const context = isRecord(c.context) ? c.context : {};
    const fields = recordList(context.fields);
    if (dupes(fields.map((f) => String(f.label)))) errors.push(`story.cast.${i}.context.fields: duplicate labels (case-insensitive)`);
    fields.forEach((f, j) => checkRule(`story.cast.${i}.context.fields.${j}`, f));
    if (isRecord(context.rules)) for (const [k, rule] of Object.entries(context.rules)) checkRule(`story.cast.${i}.context.rules.${k}`, rule);
    if (isRecord(c.sheetOptions) && isRecord(c.sheetOptions.context)) {
      const seen = new Set<string>();
      recordList(c.sheetOptions.context.rules).forEach((rule, j) => {
        const at = `story.cast.${i}.sheetOptions.context.rules.${j}`;
        checkRule(at, rule);
        const section = String(rule.section).trim().replace(/:+$/, '').trim();
        if (section.length > 40) {
          warnings.push(`${at}.section: exceeds 40 characters; free-text sheet "Heading:" lines are recognized only up to 40 characters before ":".`);
        }
        const key = sheetRuleKey(String(rule.section), String(rule.field ?? ''));
        if (seen.has(key)) errors.push(`${at}: duplicate rule for the same section or line`);
        seen.add(key);
      });
    }
  });
  const rules = recordList(story.localRules);
  if (dupes(rules.map((r) => String(r.name)))) errors.push('story.localRules: duplicate names (case-insensitive)');

  const prompts = isRecord(story.prompts) ? story.prompts : {};
  const writing = isRecord(story.writing) ? story.writing : {};
  for (const { key, prompt, label } of WRITING_TARGETS) {
    const part = writingPart(writing[key]);
    if (part && prompts[prompt] !== undefined) {
      errors.push(`story.writing.${key}: conflicts with story.prompts.${prompt}; customize the ${label} through only one of them`);
    }
    if (part?.mode === 'replace') {
      warnings.push(`story.writing.${key} replaces the whole default ${label}, not play mode or pack instructions. Use "append" to keep the original writing block.`);
    }
    const text = part?.text ?? prompts[prompt];
    if (typeof text !== 'string' || text === DEFAULT_PROMPTS[prompt]) continue;
    const terms = [...new Set([...text.matchAll(APP_MANAGED)].map((m) => m[0].toLowerCase()))].slice(0, 5);
    if (terms.length) {
      const path = part ? `story.writing.${key}` : `story.prompts.${prompt}`;
      warnings.push(`${path} mentions ${terms.map((t) => `"${t}"`).join(', ')}. Check for conflicts with play settings and enabled packs before importing.`);
    }
  }

  const packs = parseStoryPacks(story.packs) ?? {};
  const play = isRecord(story.play) ? story.play : {};
  const media = isRecord(play.media) ? play.media : {};
  const menus = isRecord(play.menus) ? play.menus : {};
  const sheets = isRecord(play.sheets) ? play.sheets : {};
  if (packs.narratorTools) warnings.push('Narrator Tools enables dice and, with Codex on, lookups and LIVE edits. Calls can cost extra.');
  if (sheets.updates === 'narrator') warnings.push('On-demand Sheet AI needs a tool-capable narrator and can add a paid request.');
  if (sheets.updates === 'direct') warnings.push('Direct edits require a tool-capable narrator. A batch adds a narrator round trip, not a Sheet AI request.');
  if (Array.isArray(story.codex) && story.codex.some(e => isRecord(e) && typeof e.callWhen === 'string' && e.callWhen.trim()) && (!packs.narratorTools || packs.codex === false)) {
    warnings.push('Codex callWhen cues stay inactive until both Codex and Narrator Tools are enabled.');
  }
  const memory = isRecord(story.memory) ? story.memory : {};
  const conflict = (id: keyof StoryPacks, at: string, value: unknown) => {
    if (typeof value === 'boolean' && packs[id] !== undefined && packs[id] !== value) {
      warnings.push(`story.packs.${id} conflicts with ${at}; the pack choice is used and the other settings are kept, not deleted.`);
    }
  };
  conflict('menus', 'story.play.menus.enabled', menus.enabled);
  conflict('theatre', 'story.play.media.enabled', media.enabled);
  conflict('notes', 'story.play.notes', play.notes);
  conflict('sheets', 'story.play.sheets.enabled', sheets.enabled);
  if (packs.memory === false && memory.auto === true) warnings.push('story.packs.memory conflicts with story.memory.auto; the pack choice is used and the memory settings are kept.');
  if (packs.sheets === false && cast.some((c) => typeof c.sheet === 'string' && c.sheet.trim())) {
    warnings.push('story.packs.sheets is false: cast sheets are imported but stay switched off until the Sheets pack is turned on.');
  }

  const dynamic = packs.dynamicCast !== false;
  if (!dynamic && (story.dynamicCast !== undefined || cast.some((c) => c.context !== undefined))) {
    warnings.push('story.packs.dynamicCast is false: Dynamic Cast settings are saved but inactive. Base profiles retain privacy restrictions and extra fields stay dormant.');
  }
  const dc = isRecord(story.dynamicCast) ? story.dynamicCast : {};
  const notesOn = packs.notes ?? (typeof play.notes === 'boolean' ? play.notes : true);
  if (dynamic && dc.prepare !== false && dc.maxPrepare !== 0 && !notesOn) {
    warnings.push('story.dynamicCast.prepare needs the narrator notes ("Prepare: Name" in the last <notes>); notes are off, so nothing will be prepared.');
  }
  if (rules.length && packs.functions !== true) {
    warnings.push('story.localRules are saved but sent only while the Functions pack is on (story.packs.functions).');
  }
}

interface OpeningInput {
  title: string;
  narration: string;
  scene?: Record<string, unknown>;
  present?: string[];
}

/** Only called after schema validation. */
function openingsOf(story: Record<string, unknown>): OpeningInput[] {
  return Array.isArray(story.openings) ? story.openings as OpeningInput[] : [];
}

function semanticChecks(story: Record<string, unknown>, requireCovers: boolean, isV3: boolean): Semantic {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (isV3) versionThreeChecks(story, errors, warnings);
  else errors.push(...versionThreeFields(story).map((at) => `${at}: requires "version": ${STORY_FORMAT_VERSION}`));
  const prompts = isRecord(story.prompts) ? story.prompts : {};
  if (typeof prompts.turn === 'string' && !prompts.turn.includes('{{input}}')) {
    errors.push('story.prompts.turn: an overridden turn prompt must contain {{input}}');
  }
  for (const [key, value] of Object.entries(prompts)) {
    if (key !== 'turn') checkTemplate(`story.prompts.${key}`, value, PROMPT_VARS[key] ?? [], warnings);
  }
  const play = isRecord(story.play) ? story.play : {};
  const media = isRecord(play.media) ? play.media : {};
  for (const [key, vars] of Object.entries(MEDIA_VARS)) checkTemplate(`story.play.media.${key}`, media[key], vars, warnings);
  const menus = isRecord(play.menus) ? play.menus : {};
  if (isRecord(menus.uses)) {
    for (const [id, text] of Object.entries(menus.uses)) {
      if (typeof text === 'string' && text.trim().length > MAX_TEMPLATE_USE_CHARS) {
        warnings.push(`story.play.menus.uses.${id}: exceeds ${MAX_TEMPLATE_USE_CHARS} characters; shortened to ${MAX_TEMPLATE_USE_CHARS} characters at runtime.`);
      }
    }
  }
  if (Array.isArray(menus.custom)) {
    menus.custom.forEach((item, i) => {
      if (isRecord(item) && typeof item.use === 'string' && item.use.trim().length > MAX_TEMPLATE_USE_CHARS) {
        warnings.push(`story.play.menus.custom.${i}.use: exceeds ${MAX_TEMPLATE_USE_CHARS} characters; shortened to ${MAX_TEMPLATE_USE_CHARS} characters at runtime.`);
      }
    });
  }
  if (story.opening !== undefined && story.turns !== undefined) {
    errors.push('story: use either "opening" or "turns", not both (put the opening as the first turn with kind "opening")');
  }
  if (story.openings !== undefined && (story.opening !== undefined || story.turns !== undefined)) {
    errors.push('story.openings: choose only one of "openings", "opening" or "turns".');
  }
  const cast = Array.isArray(story.cast) ? (story.cast as Record<string, unknown>[]) : [];
  cast.forEach((c, i) => {
    if (typeof c.sheet !== 'string' || !c.sheet.trim()) return;
    const aiUpdates = isRecord(c.sheetOptions) ? c.sheetOptions.aiUpdates !== false : true;
    if (aiUpdates && c.sheet.split(/\r?\n/).some((line) => line.trim().length > MAX_UPDATE_LINE_CHARS)) {
      warnings.push(`story.cast.${i}.sheet: has a line longer than ${MAX_UPDATE_LINE_CHARS} characters; Sheet AI rejects edits over ${MAX_UPDATE_LINE_CHARS} characters and cannot update that line.`);
    }
  });
  const castNames = cast.map((c) => String(c.name));
  if (dupes(castNames)) errors.push('story.cast: duplicate character names (case-insensitive)');
  const backgrounds = Array.isArray(story.backgrounds) ? (story.backgrounds as Record<string, unknown>[]) : [];
  const foregrounds = Array.isArray(story.foregrounds) ? (story.foregrounds as Record<string, unknown>[]) : [];
  if (dupes(backgrounds.map((b) => String(b.label)))) errors.push('story.backgrounds: duplicate labels (case-insensitive)');
  if (dupes(foregrounds.map((b) => String(b.label)))) errors.push('story.foregrounds: duplicate labels (case-insensitive)');
  const nonPlayer = cast.filter((c) => c.isPlayer !== true).map((c) => String(c.name));
  foregrounds.forEach((f, i) => {
    if (typeof f.character === 'string' && !sameName(nonPlayer, f.character)) {
      errors.push(`story.foregrounds.${i}.character: must be the name of a non-player character in story.cast`);
    }
  });
  if (requireCovers) {
    cast.forEach((c, i) => {
      if (c.isPlayer !== true && (typeof c.cover !== 'string' || c.cover === '')) {
        errors.push(`story.cast.${i}.cover: required for every character except the protagonist`);
      }
    });
  }
  const checkScene = (scene: Record<string, unknown>, at: string) => {
    if (typeof scene.background === 'string' && scene.background !== '' && !sameName(backgrounds.map((b) => String(b.label)), scene.background)) {
      errors.push(`${at}.background: must be the label of one of story.backgrounds`);
    }
    if (typeof scene.foreground === 'string' && scene.foreground !== '' && !sameName(foregrounds.map((b) => String(b.label)), scene.foreground)) {
      errors.push(`${at}.foreground: must be the label of one of story.foregrounds`);
    }
    const sceneWords: Array<[string, string[]]> = [['time', TIMES], ['scenery', SCENERIES]];
    const unknownWords = sceneWords.filter(([k, known]) => typeof scene[k] === 'string' && scene[k] !== '' && !known.includes(scene[k] as string));
    if (unknownWords.length) {
      warnings.push(
        `${at}.${unknownWords.map(([k]) => k).join(' and ')}: not a painted-sky word (time: ${TIMES.join(', ')}; scenery: ${SCENERIES.join(', ')}). ` +
          'The fallback sky is used when no background image is shown; omit them if you provide backgrounds.',
      );
    }
  };
  if (isRecord(story.scene)) checkScene(story.scene, 'story.scene');
  openingsOf(story).forEach((o, i) => {
    if (o.scene) checkScene(o.scene, `story.openings.${i}.scene`);
    o.present?.forEach((name, j) => {
      if (!sameName(castNames, name)) errors.push(`story.openings.${i}.present.${j}: must be the name of a character in story.cast`);
    });
  });
  const players = cast.filter((c) => c.isPlayer === true).length;
  if (players > 1) warnings.push('More than one character is marked isPlayer.');
  if (cast.length > 0 && players === 0) warnings.push('No character is marked isPlayer; choose the protagonist after import.');
  return { errors, warnings };
}

/**
 * Fields SillyNexus no longer has (SN-027): world state, relationships, the scene situation and location, and their
 * function groups. They are removed before validation so older packages still import; one warning names them.
 */
const RETIRED_VARS = /\{\{(?:scene|world|relationships)\}\}/g;

interface RetiredInput {
  rpg?: unknown;
  tools?: unknown;
  prompts: Record<string, unknown>;
  sheets: Map<number, unknown>;
}

/** Retired input is removed from the authored document, then restored inertly into the saved story (never executed). */
function stripRetired(data: Record<string, unknown>): { warning: string | null; saved: RetiredInput } {
  const saved: RetiredInput = { prompts: {}, sheets: new Map() };
  const story = isRecord(data.story) ? { ...data.story } : null;
  if (!story) return { warning: null, saved };
  if ('rpg' in story) saved.rpg = story.rpg;
  if ('tools' in story) saved.tools = story.tools;
  if (isRecord(story.prompts)) {
    for (const key of ['rpg', 'functionsFirst', 'finalRound']) if (key in story.prompts) saved.prompts[key] = story.prompts[key];
  }
  if (Array.isArray(story.cast)) story.cast.forEach((c, i) => { if (isRecord(c) && 'sheet' in c && typeof c.sheet !== 'string') saved.sheets.set(i, c.sheet); });
  const gone: string[] = [];
  // Authored templates carry no mechanics (SN-030). Saves keep such records inert; see parseSave/parseLegacy.
  for (const key of ['rpg', 'tools']) {
    if (key in story) {
      delete story[key];
      gone.push(key);
    }
  }
  if (Array.isArray(story.cast)) {
    let sheets = false;
    story.cast = story.cast.map((c) => {
      if (!isRecord(c) || !('sheet' in c) || typeof c.sheet === 'string') return c;
      sheets = true;
      const { sheet: _s, ...rest } = c;
      return rest;
    });
    if (sheets) gone.push('cast[].sheet');
  }
  // Packages written for the development builds named codex trigger words `keys`.
  if (Array.isArray(story.codex)) {
    story.codex = story.codex.map((e) => {
      if (!isRecord(e) || !('keys' in e) || 'keywords' in e) return e;
      const { keys, ...rest } = e;
      return { ...rest, keywords: keys };
    });
  }
  if (isRecord(story.prompts)) {
    const prompts = { ...story.prompts };
    for (const key of ['rpg', 'functionsFirst', 'finalRound']) {
      if (key in prompts) {
        delete prompts[key];
        gone.push(`prompts.${key}`);
      }
    }
    story.prompts = prompts;
  }
  for (const key of ['world', 'relationships']) {
    if (key in story) {
      delete story[key];
      gone.push(key);
    }
  }
  if (isRecord(story.scene)) {
    const scene = { ...story.scene };
    for (const key of ['situation', 'location']) {
      if (key in scene) {
        delete scene[key];
        gone.push(`scene.${key}`);
      }
    }
    story.scene = scene;
  }
  // Placeholders the app no longer fills would otherwise reach the model as literal text.
  if (isRecord(story.prompts)) {
    const prompts = { ...story.prompts };
    for (const key of ['context', 'state']) {
      const value = prompts[key];
      if (typeof value !== 'string') continue;
      const found = [...new Set([...value.matchAll(RETIRED_VARS)].map((m) => m[0]))];
      if (!found.length) continue;
      prompts[key] = value.replace(RETIRED_VARS, '');
      gone.push(`${found.join(', ')} in prompts.${key}`);
    }
    story.prompts = prompts;
  }
  data.story = story;
  const warning = gone.length
    ? `Ignored fields SillyNexus no longer uses: ${gone.join(', ')}. They are kept inert in the saved story. Put anything the narrator must know in the premise, the opening, character profiles or the codex.`
    : null;
  return { warning, saved };
}

/** Rewrites validated references to the exact spelling the app compares against. */
function normalizeReferences(story: Record<string, unknown>, raw: Record<string, unknown>, castIds: ReadonlyMap<string, string>): void {
  const backgrounds = Array.isArray(story.backgrounds) ? (story.backgrounds as Record<string, unknown>[]) : [];
  const foregrounds = Array.isArray(story.foregrounds) ? (story.foregrounds as Record<string, unknown>[]) : [];
  const normalizeScene = (input: Record<string, unknown>) => {
    const scene = { ...input };
    if (typeof scene.background === 'string' && scene.background) {
      scene.background = sameName(backgrounds.map((b) => String(b.label)), scene.background) ?? scene.background;
    }
    if (typeof scene.foreground === 'string' && scene.foreground) {
      scene.foreground = sameName(foregrounds.map((f) => String(f.label)), scene.foreground) ?? scene.foreground;
    }
    return scene;
  };
  if (isRecord(story.scene)) raw.scene = normalizeScene(story.scene);
  if (story.openings !== undefined) {
    raw.openings = openingsOf(story).map((o) => ({
      ...o,
      ...(o.scene && { scene: normalizeScene(o.scene) }),
      ...(o.present && { present: o.present.map((name) => castIds.get(keyOf(name))!) }),
    }));
  }
}

/**
 * Parses an authored story. `images` maps each package path to its vault media id and is supplied only by the
 * package importer; without it a story that references images is refused.
 */
export function parseStoryImport(text: string, images?: ReadonlyMap<string, string>, endpoint?: string, style?: PlayStyle): StoryImportResult {
  // One of our own exports has its own, larger limit.
  if (typeof text !== 'string' || (text.length > MAX_IMPORT_BYTES && !isSaveText(text))) {
    return { ok: false, reason: 'File is larger than 64 MB.', errors: ['file: exceeds 64 MB'] };
  }
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    const other = otherText(text);
    if (other) return { ok: false, reason: other, errors: [] };
    return { ok: false, reason: 'File is not valid JSON.', errors: ['file: not valid JSON (check for markdown fences, comments or trailing commas)'] };
  }
  if (!isRecord(data)) return { ok: false, reason: 'Not a SillyNexus story file.', errors: ['(root): must be a JSON object'] };

  if (data.format === 'sillynexus.save') {
    const r = parseSave(text);
    return r.ok ? { ok: true, stories: r.stories, media: r.media, warnings: [] } : { ok: false, reason: r.reason, errors: [r.reason] };
  }
  // A SillyTavern character card (V1-V3) becomes a story document and takes the same checks.
  const card = parseCard(data);
  const converted = card ? cardToStoryDocument(card, !!images?.get(CARD_AVATAR)) : null;
  if (converted) data = converted.doc;
  if (!isRecord(data)) return { ok: false, reason: 'Not a SillyNexus story file.', errors: ['(root): must be a JSON object'] };
  if (data.format !== STORY_FORMAT) {
    const other = otherJson(data);
    if (other) return { ok: false, reason: other, errors: [] };
    return { ok: false, reason: 'Not a SillyNexus story file.', errors: ['format: must be "sillynexus.story"'] };
  }
  if (data.version !== 1 && data.version !== LEGACY_FORMAT_VERSION && data.version !== STORY_FORMAT_VERSION) {
    return { ok: false, reason: 'Unsupported story format version.', errors: ['version: must be 1, 2 or 3'] };
  }
  const isV3 = data.version === STORY_FORMAT_VERSION;
  const legacy = data.version === 1;
  if (legacy) {
    const old = isRecord(data.story) ? data.story : {};
    const oldCast = Array.isArray(old.cast) ? old.cast : [];
    const hasImages =
      (Array.isArray(old.backgrounds) && old.backgrounds.length > 0) ||
      oldCast.some((c) => isRecord(c) && isRecord(c.expressions) && Object.keys(c.expressions).length > 0);
    if (hasImages) return { ok: false, reason: V1_PLACEHOLDERS, errors: [V1_PLACEHOLDERS] };
    const upgraded: Record<string, unknown> = { ...old };
    delete upgraded.backgrounds;
    if (Array.isArray(old.cast)) {
      upgraded.cast = oldCast.map((c) => {
        if (!isRecord(c)) return c;
        const { expressions: _e, expression: _x, ...rest } = c;
        return rest;
      });
    }
    data = { ...data, version: LEGACY_FORMAT_VERSION, story: upgraded };
  }
  const needed = collectImagePaths(data);
  if (needed.length > 0 && !images) {
    return { ok: false, reason: IMAGES_NEED_PACKAGE(needed.length), errors: [IMAGES_NEED_PACKAGE(needed.length)] };
  }
  const { warning: retired, saved } = stripRetired(data as Record<string, unknown>);

  const validate = validateStoryDocument;
  if (!validate(data)) {
    const errors = [...new Set((validate.errors ?? []).map(describe))].slice(0, MAX_ERRORS);
    return { ok: false, reason: 'The story file does not match the authoring schema.', errors };
  }

  const story = (data as Record<string, unknown>).story as Record<string, unknown>;
  // A card without its picture (plain JSON) has no portrait to require.
  const sem = semanticChecks(story, !legacy && !converted, isV3);
  if (sem.errors.length) return { ok: false, reason: 'The story file has inconsistent content.', errors: sem.errors.slice(0, MAX_ERRORS) };

  const raw: Record<string, unknown> = { ...story };
  const play = isRecord(story.play) ? story.play : {};
  const media = isRecord(play.media) ? play.media : {};
  const rawPlay: Record<string, unknown> = { ...play };
  if (endpoint && media.model === undefined) rawPlay.media = { ...media, model: initialPickerModel(endpoint) };
  const rawMenus = isRecord(play.menus) ? { ...play.menus } : undefined;
  if (rawMenus && Array.isArray(rawMenus.custom)) {
    rawMenus.custom = rawMenus.custom.map((item) => {
      if (!isRecord(item) || (typeof item.use === 'string' && item.use.trim())) return item;
      if (typeof item.look !== 'string' || !item.look.trim()) return item;
      const look = item.look.trim().toLowerCase();
      const hint = typeof item.hint === 'string' ? item.hint.trim() : '';
      const base = BUILTIN_MENU_MAP.has(look as BuiltinMenuId)
        ? look
        : (parseMenuHeader(`[${look}]`)?.base ?? 'generic');
      return {
        name: item.name,
        use: hint || look,
        base,
        icon: typeof item.icon === 'string' ? item.icon : 'scroll',
        color: typeof item.color === 'string' ? item.color : 'violet',
      };
    });
  }
  // An imported story is a new one: it starts with the narrator's notes and game-style menus, like those created here.
  // Play-style fields the package leaves out follow the player's own default style.
  raw.play = {
    ...(style ? Object.fromEntries(Object.entries(style).filter(([k]) => play[k] === undefined)) : {}),
    notes: true,
    ...rawPlay,
    menus: { enabled: true, ...(rawMenus ?? {}) },
  };
  delete raw.opening;
  const ref = (v: unknown): string => (typeof v === 'string' && v !== '' ? (images?.get(v) ?? '') : '');
  delete raw.coverPrompt;
  raw.cover = ref(story.cover);
  raw.backgrounds = (Array.isArray(story.backgrounds) ? (story.backgrounds as Record<string, unknown>[]) : []).map((b) => ({
    label: b.label,
    media: ref(b.image),
  }));
  const castNames = (Array.isArray(story.cast) ? (story.cast as Record<string, unknown>[]) : []).map((c) => String(c.name));
  raw.foregrounds = (Array.isArray(story.foregrounds) ? (story.foregrounds as Record<string, unknown>[]) : []).map((f) => ({
    label: f.label,
    media: ref(f.image),
    ...(typeof f.character === 'string' ? { character: sameName(castNames, f.character) ?? f.character } : {}),
  }));
  const castIds = new Map<string, string>();
  const textSheets: Array<{ castId: string; name: string; isPlayer: boolean; present: boolean; text: string; options: Record<string, unknown> }> = [];
  if (Array.isArray(story.cast)) {
    raw.cast = (story.cast as Record<string, unknown>[]).map((c, i) => {
      const { cover, coverPrompt: _p, sheet: rawSheet, sheetRecords: _rows, sheetOptions, ...rest } = c;
      // parseStory remints these temporary ids along with the references in openings[].present.
      const id = `cast_${i}`;
      castIds.set(keyOf(String(c.name)), id);
      if (typeof rawSheet === 'string' && rawSheet.trim()) {
        textSheets.push({
          castId: id,
          name: String(c.name).trim(),
          isPlayer: c.isPlayer === true,
          present: c.present === true,
          text: rawSheet.trim(),
          options: isRecord(sheetOptions) ? sheetOptions : {},
        });
      }
      return { ...rest, id, portrait: ref(cover) };
    });
  }
  normalizeReferences(story, raw, castIds);
  if (story.opening !== undefined) raw.turns = [authoredOpening(story.opening as string)];
  if (saved.rpg !== undefined) raw.rpg = saved.rpg;
  if (saved.tools !== undefined) raw.tools = saved.tools;
  if (Object.keys(saved.prompts).length) raw.prompts = { ...(isRecord(raw.prompts) ? raw.prompts : {}), ...saved.prompts };
  if (saved.sheets.size && Array.isArray(raw.cast)) raw.cast = raw.cast.map((c, i) => (saved.sheets.has(i) && isRecord(c) ? { ...c, sheet: saved.sheets.get(i) } : c));

  // IMP-1..4: Convert authored play.sheets + cast[].sheet strings into TextSheets and default auto memory for new imports.
  const playSheets = isRecord(play.sheets) ? play.sheets : null;
  if (textSheets.length > 0 || playSheets) {
    raw.sheets = {
      settings: {
        enabled: playSheets?.enabled === true || (playSheets?.enabled !== false && textSheets.length > 0),
        updates: playSheets?.updates ?? 'every',
        every: playSheets?.every ?? 3,
        model: typeof playSheets?.model === 'string' ? playSheets.model.trim() : initialPickerModel(endpoint),
        ...(typeof playSheets?.temperature === 'string' && playSheets.temperature.trim() ? { temperature: playSheets.temperature.trim() } : {}),
        maxTokens: typeof playSheets?.maxTokens === 'string' ? playSheets.maxTokens.trim() : '',
        others: playSheets?.others !== false,
        narrate: playSheets?.narrate !== false,
      },
      list: textSheets.map((ts, idx) => {
        const o = ts.options;
        const status = o.status === 'active' || o.status === 'waiting' || o.status === 'archived' ? o.status : ts.isPlayer || ts.present ? 'active' : 'waiting';
        return {
          id: `sh_${idx}`,
          name: ts.name,
          aliases: Array.isArray(o.aliases) ? o.aliases : [],
          castId: ts.castId,
          ...(ts.isPlayer ? { isProtagonist: true } : {}),
          text: ts.text,
          status,
          send: o.send === 'always' || o.send === 'never' ? o.send : 'auto',
          ...(isRecord(o.context) ? { context: o.context } : {}),
          aiUpdates: o.aiUpdates !== false,
          origin: 'imported',
          updatedAt: Date.now(),
        };
      }),
      excluded: [],
      readToTurn: 0,
      history: [],
      pendingActions: [],
      manualFixes: [],
    };
  }
  const authoredMemory = isRecord(story.memory) ? story.memory : {};
  raw.memory = { auto: true, suggestCodex: true, ...authoredMemory };

  // Version 3: writing text becomes only the System and Storyteller prompts; everything else follows the defaults.
  delete raw.writing;
  delete raw.packs;
  const writing = isRecord(story.writing) ? story.writing : {};
  const writtenPrompts: Record<string, unknown> = { ...(isRecord(raw.prompts) ? raw.prompts : {}) };
  for (const { key, prompt } of WRITING_TARGETS) {
    const part = writingPart(writing[key]);
    if (part) writtenPrompts[prompt] = part.mode === 'append' ? `${DEFAULT_PROMPTS[prompt]}\n\n${part.text.trim()}` : part.text.trim();
  }
  if (isV3) {
    raw.prompts = writtenPrompts;
    raw.narratorGuide = typeof story.narratorGuide === 'boolean' ? story.narratorGuide : true;
  }
  const packs: StoryPacks = { ...(isV3 ? { dynamicCast: true } : {}), ...parseStoryPacks(story.packs) };

  const parsed = parseStory(raw, 3);
  if (!parsed) return { ok: false, reason: 'The story could not be built.', errors: ['story: malformed'] };
  // Remap temporary cast_N sheet links to parsed cast IDs.
  if (parsed.sheets?.list.length) {
    const idByName = new Map(parsed.cast.map((c) => [keyOf(c.name), c.id]));
    parsed.sheets = {
      ...parsed.sheets,
      list: parsed.sheets.list.map((sh) => ({ ...sh, castId: idByName.get(keyOf(sh.name)) ?? sh.castId })),
    };
  }
  // Authored function settings are kept only as inert legacy data (see parseStory); nothing executes them.
  const result = Object.keys(packs).length ? applyPacks(parsed, packs, endpoint) : parsed;
  result.packageBase = packageBaseOf(result);
  return { ok: true, stories: [result], media: [], warnings: [...(converted?.warnings ?? []), ...(retired ? [retired] : []), ...sem.warnings] };
}

/**
 * Applies the authored pack switches through the same function the app uses, so each pack's underlying setting follows it
 * and no stored data is dropped. Only authored switches (and Dynamic Cast, on by default in version 3) are written;
 * every other pack keeps deriving its state from the story. An authored manual memory schedule stays manual.
 */
function applyPacks(story: Story, packs: StoryPacks, endpoint?: string): Story {
  const manualMemory = story.memory?.auto === false;
  let next = story;
  for (const id of EXPANSION_PACK_IDS) {
    const on = packs[id];
    if (on !== undefined) next = toggleStoryPack(next, id, on, endpoint);
  }
  if (manualMemory && packs.memory === true) next = { ...next, memory: { ...(next.memory ?? defaultMemory()), auto: false } };
  return { ...next, packs };
}
