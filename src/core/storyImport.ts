import type { ErrorObject } from 'ajv';
import validateStoryDocument from './storyValidator.generated.js';
import { authoredOpening } from './factory.ts';
import { initialPickerModel } from './defaults.ts';
import type { ArtworkRole } from './artwork.ts';
import { MAX_IMPORT_BYTES, parseSave, parseStory } from './storage.ts';
import type { MediaExport } from './storage.ts';
import type { PlayStyle, Story } from './types.ts';
import { SCENERIES, TIMES } from './scene.ts';
import { BUILTIN_MENU_MAP, parseMenuHeader, type BuiltinMenuId } from './menus.ts';
import { CARD_AVATAR, cardToStoryDocument, parseCard } from './characterCard.ts';

export const STORY_FORMAT = 'sillynexus.story';
export const STORY_FORMAT_VERSION = 2;

export type StoryImportResult =
  | { ok: true; stories: Story[]; media: MediaExport[]; warnings: string[] }
  | { ok: false; reason: string; errors: string[] };

const MAX_ERRORS = 25;
export const IMAGES_NEED_PACKAGE = (n: number): string =>
  `This story references ${n} image${n === 1 ? '' : 's'}; import the .zip package that contains them.`;
const V1_PLACEHOLDERS =
  'This v1 story file has image placeholders. Placeholders are no longer imported; use a version 2 .zip package that contains the images.';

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
  sheetUpdateTurn: ['passage'],
};
const MEDIA_VARS: Record<string, PromptVarSpec[]> = {
  prompt: ['foregroundOptions', 'backgroundOptions'],
  turnTemplate: ['currentBackground', 'currentForeground', 'narration'],
};

function checkTemplate(where: string, template: unknown, vars: PromptVarSpec[], warnings: string[]): void {
  if (typeof template !== 'string') return;
  if (template.trim() === '') return void warnings.push(`${where} is empty, so nothing is sent for it; omit it to keep the default.`);
  const miss = vars
    .filter((v) => (typeof v === 'string' ? !template.includes(`{{${v}}}`) : !v.some((alt) => template.includes(`{{${alt}}}`))))
    .map((v) => `{{${typeof v === 'string' ? v : v[0]}}}`);
  if (miss.length) warnings.push(`${where} has no ${miss.join(', ')}; that content will not reach the model.`);
}

function sameName(list: string[], wanted: string): string | undefined {
  return list.find((x) => keyOf(x) === keyOf(wanted));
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

function semanticChecks(story: Record<string, unknown>, requireCovers: boolean): Semantic {
  const errors: string[] = [];
  const warnings: string[] = [];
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
  if (story.opening !== undefined && story.turns !== undefined) {
    errors.push('story: use either "opening" or "turns", not both (put the opening as the first turn with kind "opening")');
  }
  if (story.openings !== undefined && (story.opening !== undefined || story.turns !== undefined)) {
    errors.push('story.openings: choose only one of "openings", "opening" or "turns".');
  }
  const cast = Array.isArray(story.cast) ? (story.cast as Record<string, unknown>[]) : [];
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
  if (typeof text !== 'string' || text.length > MAX_IMPORT_BYTES) {
    return { ok: false, reason: 'File is larger than 64 MB.', errors: ['file: exceeds 64 MB'] };
  }
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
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
    return { ok: false, reason: 'Not a SillyNexus story file.', errors: ['format: must be "sillynexus.story"'] };
  }
  if (data.version !== 1 && data.version !== STORY_FORMAT_VERSION) {
    return { ok: false, reason: 'Unsupported story format version.', errors: ['version: must be 1 or 2'] };
  }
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
    data = { ...data, version: STORY_FORMAT_VERSION, story: upgraded };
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
  const sem = semanticChecks(story, !legacy && !converted);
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
  const textSheets: Array<{ castId: string; name: string; isPlayer: boolean; present: boolean; text: string }> = [];
  if (Array.isArray(story.cast)) {
    raw.cast = (story.cast as Record<string, unknown>[]).map((c, i) => {
      const { cover, coverPrompt: _p, sheet: rawSheet, ...rest } = c;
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
        model: initialPickerModel(endpoint),
        maxTokens: '4096',
        others: playSheets?.others !== false,
        narrate: playSheets?.narrate !== false,
      },
      list: textSheets.map((ts, idx) => ({
        id: `sh_${idx}`,
        name: ts.name,
        aliases: [],
        castId: ts.castId,
        ...(ts.isPlayer ? { isProtagonist: true } : {}),
        text: ts.text,
        status: ts.isPlayer || ts.present ? 'active' : 'waiting',
        send: 'auto',
        aiUpdates: true,
        origin: 'imported',
        updatedAt: Date.now(),
      })),
      excluded: [],
      readToTurn: 0,
      history: [],
      pendingActions: [],
      manualFixes: [],
    };
  }
  const authoredMemory = isRecord(story.memory) ? story.memory : {};
  raw.memory = { auto: true, suggestCodex: true, ...authoredMemory };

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
  return { ok: true, stories: [parsed], media: [], warnings: [...(converted?.warnings ?? []), ...(retired ? [retired] : []), ...sem.warnings] };
}
