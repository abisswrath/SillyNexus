import type { Character, PassageContext, SceneCast, Story, TextSheet } from './types.ts';
import { MAX_CAST } from './factory.ts';
import { fold } from './lines.ts';
import type { MentionKey } from './lore.ts';
import { notesOn, sceneCastLine } from './notes.ts';
import { profileMode } from './contextSettings.ts';
import { shortName } from './shortNames.ts';

interface Identity {
  character?: Character;
  sheets: TextSheet[];
  names: string[];
  /** What brings them into a passage: their names and aliases, and the short name when it is theirs alone. */
  keys: MentionKey[];
}

/** One identity per character, even if both the sheet and the profile declare the same alias. */
export function characterDirectory(cast: readonly Character[], sheets: readonly TextSheet[]) {
  const people: Identity[] = cast.map(character => ({ character, sheets: [], names: [character.name, ...(character.context?.aliases ?? [])], keys: [] }));
  const byCast = new Map(cast.map((c, i) => [c.id, people[i]!]));
  const bySheet = new Map<string, Identity>();
  for (const sheet of sheets) {
    let person = sheet.castId ? byCast.get(sheet.castId) : undefined;
    if (!sheet.castId) {
      const name = fold(sheet.name);
      const matches = cast.filter(c => sheet.isProtagonist ? c.isPlayer :
        [c.name, ...(c.context?.aliases ?? [])].some(n => fold(n) === name));
      if (matches.length === 1) person = byCast.get(matches[0]!.id);
    }
    if (!person) {
      person = { sheets: [], names: [], keys: [] };
      people.push(person);
    }
    person.sheets.push(sheet);
    person.names.push(sheet.name, ...sheet.aliases);
    bySheet.set(sheet.id, person);
  }

  const index = new Map<string, Identity | null>();
  const add = (person: Identity, name: string) => {
    const key = fold(name);
    if (key) index.set(key, index.has(key) && index.get(key) !== person ? null : person);
  };
  const short = new Map<Identity, ReturnType<typeof shortName>>();
  for (const person of people) {
    const name = person.character?.name ?? person.sheets[0]!.name;
    const first = name.trim().split(/\s+/)[0];
    short.set(person, shortName(name));
    person.names = [...new Set(person.names.map(n => n.trim()).filter(Boolean))];
    for (const n of person.names) add(person, n);
    // A list of names may say "Captain" for the only captain. Running text may not.
    if (first && first.length >= 2) add(person, first);
  }
  const taken = new Set(index.keys());
  for (const [person, s] of short) if (s && !taken.has(fold(s.word))) add(person, s.word);
  const resolve = (name: string) => index.get(fold(name));
  for (const person of people) {
    const s = short.get(person);
    person.names = person.names.filter(n => resolve(n) === person);
    person.keys = [...person.names];
    if (s && resolve(s.word) === person && !person.names.some(n => fold(n) === fold(s.word))) person.keys.push(s.key);
  }
  return { people, byCast, bySheet, resolve };
}

export function storyDirectory(story: Story) {
  return characterDirectory(story.cast, story.sheets?.settings.enabled ? story.sheets.list : []);
}

export function sceneTracking(story: Story): boolean {
  return notesOn(story) && story.packs?.notes !== false;
}

/** Bound the report by the app's capacity, not by how many profiles and sheets exist today. */
export function parseSceneNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_CAST + 200) return undefined;
  const names = new Map<string, string>();
  for (const name of value) {
    if (typeof name !== 'string' || name.length > 120 || /[\p{Cc}\u2028\u2029<>]/u.test(name)) return undefined;
    const key = fold(name);
    if (!key) return undefined;
    if (!names.has(key)) names.set(key, name.trim());
  }
  return [...names.values()];
}

/** A strict list first, then the same list with loose quotes, no quotes or no brackets. */
function readSceneNames(raw: string): string[] | undefined {
  const text = raw.trim().replace(/^`+|`+$/g, '').replace(/\.$/, '').replace(/[“”„«»]/g, '"').trim();
  try {
    const value: unknown = JSON.parse(text);
    return parseSceneNames(typeof value === 'string' ? [value] : value);
  } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  const inner = /^\[(.*)\]$/.exec(text)?.[1] ?? (/[[\]{}]/.test(text) ? undefined : text);
  if (inner === undefined) return undefined;
  if (!inner.trim() || /^(?:none|nobody|no one|no npcs?|ninguno|nadie|-)$/i.test(inner.trim())) return [];
  return parseSceneNames(inner.split(/[,;]/).map(n => n.trim().replace(/^["'‘’]|["'‘’]$/g, '')).filter(Boolean));
}

function matchSceneNames(story: Story, names: string[], saved?: SceneCast) {
  const directory = storyDirectory(story);
  const castIds = new Set(saved?.castIds), sheetIds = new Set(saved?.sheetIds);
  const unlinkedNames: string[] = [];
  let issue: PassageContext['sceneCastIssue'];
  for (const name of names) {
    const person = directory.resolve(name);
    if (!person) {
      if (person === null) issue = 'ambiguous';
      unlinkedNames.push(name);
    } else if (person.character?.isPlayer || person.sheets.some(s => s.isProtagonist)) {
      continue; // Always present, so naming them says nothing. The others still count.
    } else if (person.character) castIds.add(person.character.id);
    else sheetIds.add(person.sheets[0]!.id);
  }
  const sceneCast: SceneCast = { castIds: [...castIds], sheetIds: [...sheetIds] };
  if (unlinkedNames.length) sceneCast.unlinkedNames = unlinkedNames;
  return { sceneCast, issue };
}

/** The selected versions themselves form the undo history, independent of the chat window and chapter cuts. */
export function sceneCastAt(story: Story, index = story.turns.length - 1): SceneCast | undefined {
  for (let i = index; i >= 0; i--) {
    const cast = story.turns[i]?.sceneCast;
    // Only recheck names that had no ID. A later ambiguous match stays unlinked; never guess or rewrite history.
    if (cast?.unlinkedNames?.length) return matchSceneNames(story, cast.unlinkedNames, cast).sceneCast;
    if (cast) return cast;
  }
  return undefined;
}

/** Rebuild the reminder from the selected roster, not a raw line from private notes. */
export function sceneCastNames(story: Story, cast: SceneCast): string[] {
  const names: string[] = [];
  for (const id of cast.castIds) {
    const c = story.cast.find(c => c.id === id);
    if (c && !c.isPlayer && profileMode(c) !== 'dormant') names.push(c.name);
  }
  for (const id of cast.sheetIds) {
    const s = story.sheets?.list.find(s => s.id === id);
    if (s && !s.isProtagonist && s.send !== 'never' && s.status !== 'archived') names.push(s.name);
  }
  return names.concat(cast.unlinkedNames ?? []);
}

export function presentSheetIds(story: Story, reported?: SceneCast): Set<string> | undefined {
  if (!sceneTracking(story)) return undefined;
  const cast = reported ?? sceneCastAt(story);
  if (!cast) return undefined;
  const ids = new Set(cast.sheetIds);
  const directory = storyDirectory(story);
  for (const id of cast.castIds) {
    for (const s of directory.byCast.get(id)?.sheets ?? []) ids.add(s.id);
  }
  return ids;
}

export function reportedSceneCast(story: Story, reply: string): PassageContext {
  if (!sceneTracking(story)) return {};
  const raw = sceneCastLine(reply);
  if (raw === undefined) return {};
  const names = readSceneNames(raw);
  if (!names) return { sceneCastIssue: 'invalid' };
  const { sceneCast, issue } = matchSceneNames(story, names);
  return issue ? { sceneCastIssue: issue } : { sceneCast };
}
