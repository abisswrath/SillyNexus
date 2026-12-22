import { MAX_CAST, newCharacter } from './factory.ts';
import { newId } from './ids.ts';
import { createProtectedPreset } from './protectedPreset.ts';
import { defaultStorySheets, sheetContent } from './sheets.ts';
import type { Character, Snapshot, Story, TextSheet } from './types.ts';

export const PROTAGONIST_LIMITS = { name: 120, role: 200, appearance: 2000, personality: 2000, notes: 4000 } as const;
export const PROTAGONIST_FIELDS = ['name', 'role', 'appearance', 'personality', 'notes'] as const;
export type ProtagonistFieldKey = (typeof PROTAGONIST_FIELDS)[number];
export type ProtagonistFieldSource = 'saved' | 'story' | 'merge';
export type ProtagonistMergeMode = 'replace' | 'reconcile';
export type ProtagonistProfile = Pick<Character, keyof typeof PROTAGONIST_LIMITS> & { sheet?: string };

export interface ProtagonistReconcileOptions {
  /** 'replace' (default) overwrites the story protagonist; 'reconcile' keeps per-field choices & archives story details in notes for this story only. */
  mode?: ProtagonistMergeMode;
  fields?: Partial<Record<ProtagonistFieldKey, ProtagonistFieldSource>>;
  /** When true (default in reconcile mode), stores original story protagonist fields that were replaced inside `notes` for this story only. */
  archiveOriginalInNotes?: boolean;
  /** When true (default in reconcile mode), keeps the story protagonist's old name as an alias on the character sheet. */
  keepOldNameAsAlias?: boolean;
  /** Which sheet text to keep when reconciling a story that already has a protagonist sheet ('story' keeps the story's stats under the new name). */
  sheetSource?: 'saved' | 'story';
  /** Explicit per-story profile edited by the user during import (never mutates the saved server preset). */
  override?: ProtagonistProfile;
  /** Selects which character to reconcile when an imported story has multiple `isPlayer` entries. */
  targetCastId?: string;
}

function fitLimit(text: string, limit: number): string {
  const clean = text.trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

function combineField(savedVal: string, storyVal: string, limit: number, sep: string): string {
  const a = savedVal.trim();
  const b = storyVal.trim();
  if (!a) return fitLimit(b, limit);
  if (!b) return fitLimit(a, limit);
  if (a.toLowerCase() === b.toLowerCase()) return fitLimit(a, limit);
  return fitLimit(`${a}${sep}${b}`, limit);
}

/** Recommended defaults when merging a saved server protagonist into a story that already defines its own protagonist. */
export function defaultReconcileFields(
  storyPlayer: Pick<Character, ProtagonistFieldKey>,
  saved: ProtagonistProfile,
): Record<ProtagonistFieldKey, ProtagonistFieldSource> {
  return {
    name: 'saved',
    role: storyPlayer.role.trim() ? 'story' : 'saved',
    appearance: saved.appearance.trim() ? 'saved' : 'story',
    personality: saved.personality.trim() ? 'saved' : 'story',
    notes: 'merge',
  };
}

/**
 * Builds the merged protagonist profile for a single imported story without modifying the saved server preset.
 * Any replaced story details (original name, role, appearance, personality, notes) can be preserved in `notes`
 * under a `[Story original protagonist]` block so story-specific lore stays intact for that story only.
 */
export function buildReconciledProtagonist(
  storyPlayer: Pick<Character, ProtagonistFieldKey>,
  savedInput: ProtagonistProfile,
  opts: Omit<ProtagonistReconcileOptions, 'mode' | 'override' | 'targetCastId'> = {},
): ProtagonistProfile {
  const saved = profileOf(savedInput);
  const defaults = defaultReconcileFields(storyPlayer, saved);
  const pick = (key: ProtagonistFieldKey): ProtagonistFieldSource => opts.fields?.[key] ?? defaults[key];
  const resolve = (key: ProtagonistFieldKey, sep: string): string => {
    const src = pick(key);
    const sv = saved[key].trim();
    const st = (storyPlayer[key] ?? '').trim();
    if (src === 'saved') return fitLimit(sv || (key === 'name' ? st : ''), PROTAGONIST_LIMITS[key]);
    if (src === 'story') return fitLimit(st || sv, PROTAGONIST_LIMITS[key]);
    return combineField(sv, st, PROTAGONIST_LIMITS[key], sep);
  };

  const name = resolve('name', ' / ') || saved.name;
  const role = resolve('role', ' · ');
  const appearance = resolve('appearance', '\n\n');
  const personality = resolve('personality', '\n\n');
  let notes = resolve('notes', '\n\n');

  if (opts.archiveOriginalInNotes !== false) {
    const archived: string[] = [];
    const stName = storyPlayer.name.trim();
    if (stName && stName.toLowerCase() !== name.toLowerCase()) archived.push(`Original name: ${stName}`);
    const stRole = storyPlayer.role.trim();
    if (stRole && !role.toLowerCase().includes(stRole.toLowerCase())) archived.push(`Original role: ${stRole}`);
    const stApp = storyPlayer.appearance.trim();
    if (stApp && !appearance.toLowerCase().includes(stApp.toLowerCase())) archived.push(`Original appearance: ${stApp}`);
    const stPers = storyPlayer.personality.trim();
    if (stPers && !personality.toLowerCase().includes(stPers.toLowerCase())) archived.push(`Original personality: ${stPers}`);
    const stNotes = storyPlayer.notes.trim();
    if (stNotes && !notes.toLowerCase().includes(stNotes.toLowerCase())) archived.push(`Original notes: ${stNotes}`);

    if (archived.length > 0) {
      const block = `[Story original protagonist]\n${archived.join('\n')}`;
      notes = combineField(notes, block, PROTAGONIST_LIMITS.notes, '\n\n');
    }
  }

  return {
    name,
    role,
    appearance,
    personality,
    notes,
    ...(saved.sheet ? { sheet: saved.sheet } : {}),
  };
}

function profileOf(value: unknown): ProtagonistProfile {
  if (!value || typeof value !== 'object') throw new Error('Invalid protagonist profile.');
  const field = (key: keyof typeof PROTAGONIST_LIMITS) => {
    const raw: unknown = Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
    if (typeof raw !== 'string' || raw.length > PROTAGONIST_LIMITS[key]) throw new Error(`Invalid protagonist ${key}.`);
    return raw.trim();
  };
  const name = field('name');
  if (!name) throw new Error('Give the protagonist a name.');
  const rawSheet: unknown = Object.hasOwn(value, 'sheet') ? Reflect.get(value, 'sheet') : undefined;
  const sheet = typeof rawSheet === 'string' && rawSheet.trim() ? rawSheet.trim() : undefined;
  return { name, role: field('role'), appearance: field('appearance'), personality: field('personality'), notes: field('notes'), ...(sheet ? { sheet } : {}) };
}
export const protagonistPreset = createProtectedPreset<ProtagonistProfile>({
  id: 'saved-protagonist', title: 'Saved protagonist', storageKey: 'sillynexus.savedProtagonist.v1',
  pack: value => JSON.stringify(profileOf(value)),
  unpack(text) {
    let value: unknown;
    try { value = JSON.parse(text); } catch (e) { if (e instanceof SyntaxError) throw new Error('The saved protagonist is damaged.'); throw e; }
    return profileOf(value);
  },
});

/** Applying is an explicit copy, not a relationship between a campaign and the saved preset. */
export function applyProtagonist(story: Story, value: ProtagonistProfile, options?: ProtagonistReconcileOptions): Story {
  const savedProfile = profileOf(value);
  const mode: ProtagonistMergeMode = options?.mode ?? 'replace';
  const targetPlayer = (options?.targetCastId ? story.cast.find(c => c.id === options.targetCastId) : undefined)
    ?? story.cast.find(c => c.isPlayer);

  const profile = options?.override
    ? profileOf(options.override)
    : (mode === 'reconcile' && targetPlayer
        ? buildReconciledProtagonist(targetPlayer, savedProfile, options)
        : savedProfile);

  const { sheet: profileSheet, ...castFields } = profile;
  const template = newCharacter({ ...castFields, ...(targetPlayer ? { id: targetPlayer.id } : {}), isPlayer: true, present: true });
  const resolveMulti = !!options?.targetCastId;
  const castFor = (cast: Character[]): Character[] => {
    const target = cast.find(c => c.id === template.id);
    if (!resolveMulti && cast.some(c => c.isPlayer && c.id !== template.id)) {
      throw new Error('This story has conflicting protagonists. Choose one in the source or import without the saved protagonist.');
    }
    if (cast.some(c => c.id !== template.id && c.name.trim().toLowerCase() === profile.name.toLowerCase())) {
      throw new Error('Another cast member already uses this name. Rename the saved protagonist or import without it.');
    }
    if (!target && cast.length >= MAX_CAST) throw new Error('The cast is full. Free a cast slot or import without the saved protagonist.');
    if (!target) return [...cast.map(c => (resolveMulti ? { ...c, isPlayer: false } : c)), { ...template }];
    return cast.map(c => {
      if (c.id === target.id) return { ...c, ...castFields, isPlayer: true };
      return resolveMulti && c.isPlayer ? { ...c, isPlayer: false } : c;
    });
  };
  // Readable saved-game imports may already contain undo/alternative states. Keep their IDs, media,
  // sheet links and presence, including in an opening whose saved presence differs from the current one.
  const cast = castFor(story.cast);
  const playerNow = cast.find((c) => c.isPlayer);
  const oldName = targetPlayer?.name.trim() ?? '';
  const keepAlias = mode === 'reconcile' && options?.keepOldNameAsAlias !== false && !!oldName && oldName.toLowerCase() !== profile.name.toLowerCase();
  const addAlias = (aliases: string[]): string[] => {
    if (!keepAlias) return aliases;
    return aliases.some((a) => a.trim().toLowerCase() === oldName.toLowerCase()) ? aliases : [...aliases, oldName];
  };
  const findProtagonistSheetIdx = (list: readonly TextSheet[]): number => {
    if (playerNow) {
      const byCast = list.findIndex((s) => s.castId === playerNow.id);
      if (byCast >= 0) return byCast;
    }
    return list.findIndex((s) => s.isProtagonist);
  };
  const clearNonTargetFlag = (s: TextSheet): TextSheet => {
    if (!resolveMulti || !s.isProtagonist) return s;
    const { isProtagonist: _ip, ...rest } = s;
    return rest;
  };
  const reconcileSheetList = (list: readonly TextSheet[], replaceText?: string): TextSheet[] => {
    const idx = findProtagonistSheetIdx(list);
    return list.map((s, i) => (i === idx
      ? {
          ...s,
          name: profile.name,
          aliases: addAlias(s.aliases),
          ...(replaceText !== undefined ? sheetContent(replaceText) : {}),
          status: 'active' as const,
          isProtagonist: true,
          castId: playerNow?.id ?? s.castId,
        }
      : clearNonTargetFlag(s)));
  };

  const snapshot = (s: Snapshot): Snapshot => ({
    ...s,
    cast: castFor(s.cast),
    ...(s.sheets ? { sheets: reconcileSheetList(s.sheets) } : {}),
  });
  const attached: Story = { ...story, cast, turns: story.turns.map(t => ({
    ...t,
    ...(t.snapshot ? { snapshot: snapshot(t.snapshot) } : {}),
    ...(t.preReplySheets ? { preReplySheets: reconcileSheetList(t.preReplySheets) } : {}),
    ...(t.swipes ? { swipes: t.swipes.map(v => v.after ? { ...v, after: snapshot(v.after) } : v) } : {}),
  })) };

  const existingSheets = attached.sheets;
  const existingIdx = existingSheets ? findProtagonistSheetIdx(existingSheets.list) : -1;
  const preferStorySheet = mode === 'reconcile' && existingIdx >= 0 && options?.sheetSource !== 'saved';

  if (existingSheets && existingIdx >= 0 && (preferStorySheet || !profileSheet)) {
    // Keep the story's sheet (either by reconcile choice or because the saved protagonist has no sheet),
    // while reconciling its protagonist name, alias, cast link, and multi-protagonist flags.
    attached.sheets = { ...existingSheets, list: reconcileSheetList(existingSheets.list) };
  } else if (profileSheet) {
    // IMP-10: Saved protagonist sheet is copied as active.
    const st = attached.sheets ?? defaultStorySheets(false);
    const nextList = existingIdx >= 0
      ? reconcileSheetList(st.list, profileSheet)
      : [
          { id: newId('sh'), name: profile.name, aliases: addAlias([]), castId: playerNow?.id ?? null, isProtagonist: true, ...sheetContent(profileSheet), status: 'active' as const, send: 'auto' as const, aiUpdates: true, origin: 'imported' as const, updatedAt: Date.now() },
          ...st.list.map(clearNonTargetFlag),
        ];
    attached.sheets = { ...st, list: nextList };
  } else if (existingSheets && resolveMulti) {
    attached.sheets = { ...existingSheets, list: existingSheets.list.map(clearNonTargetFlag) };
  }
  // A new copy must not send the old protagonist from the source campaign's cached profile list.
  delete attached.profileBase;
  return attached;
}
