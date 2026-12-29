import { EXPANSION_PACK_IDS, type Character, type CodexEntry, type SheetUpdateRecord, type Snapshot, type Story, type TextSheet } from './types.ts';
import { MAX_BACKGROUNDS, MAX_CAST, MAX_FOREGROUNDS, snapshotSheets } from './factory.ts';
import { fnv1a, newId } from './ids.ts';
import { defaultStorySheets, mergeManualEdits, sheetContent } from './sheets.ts';
import { fold } from './lines.ts';
import { expandMacros, namesIn } from './macros.ts';
import { resolveStoryPacks, toggleStoryPack } from './packs.ts';
import { PROMPT_LABELS } from './defaults.ts';

const key = (s: string) => s.trim().toLowerCase();
const mark = (value: unknown) => fnv1a(JSON.stringify(value));

/** Parts of a story the player can keep when nothing records what the last package said. */
export const UPDATE_GROUPS = ['writing', 'characters', 'rules', 'codex', 'settings', 'images'] as const;
export type UpdateGroup = (typeof UPDATE_GROUPS)[number];

function codexBase({ id, content, revealed: _revealed, consumed: _consumed, ...definition }: CodexEntry) {
  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(definition)) if (name !== 'slug' && value !== undefined) fields[name] = mark(value);
  return { id, slug: definition.slug, signature: fnv1a(content), definition: mark(definition), fields };
}

function packageMedia(story: Story): Record<string, string> {
  const media: Record<string, string> = {};
  if (story.cover) media.cover = story.cover;
  for (const c of story.cast) if (c.portrait) media[`portrait:${key(c.name)}`] = c.portrait;
  for (const b of story.backgrounds) if (b.media) media[`background:${key(b.label)}`] = b.media;
  for (const f of story.foregrounds) if (f.media) media[`foreground:${key(f.label)}`] = f.media;
  return media;
}

/** Compare each field against the last edition, not the result of merging it with a player's edits. */
function templateFields(story: Story, packageNames?: ReadonlyMap<string, string>) {
  const fields: Record<string, string> = {};
  const remember = (section: string, values?: object) => {
    for (const [name, value] of Object.entries(values ?? {})) {
      if (value === undefined || ['provider', 'reasoning', 'model', 'media'].includes(name)) continue;
      fields[`${section}:${name}`] = mark(value);
    }
  };
  remember('story', { title: story.title, premise: story.premise, narratorGuide: story.narratorGuide, dynamicCast: story.dynamicCast });
  remember('prompts', story.prompts);
  remember('play', story.play);
  remember('media', story.play?.media);
  remember('memory', story.memory);
  remember('sheets', story.sheets?.settings);
  remember('packs', resolveStoryPacks(story));
  for (const { id, name, role, appearance, personality, notes, context, hue } of story.cast) {
    remember(`cast:${key(packageNames?.get(id) ?? name)}`, { role, appearance, personality, notes, context, hue });
  }
  for (const rule of story.localRules ?? []) fields[`rule:${key(rule.name)}`] = fnv1a(JSON.stringify(rule));
  return fields;
}

export function packageBaseOf(story: Story): NonNullable<Story['packageBase']> {
  return {
    sheets: (story.sheets?.list ?? []).map(s => ({ id: s.id, text: s.text })),
    codex: story.codex.map(codexBase),
    fields: templateFields(story),
    cast: story.cast.map(({ id, name }) => ({ id, name })),
    media: packageMedia(story),
    coreMemories: [...(story.coreMemories ?? [])],
  };
}

/**
 * Fills in {{user}} in what a new story shows before its first turn: the premise and the opening. Profiles, the Codex and, until there
 * is a named protagonist, the openings to choose from keep it, because they get the name when they are used.
 */
export function writeNames(story: Story): Story {
  const [first, ...more] = story.turns;
  if (more.length || (first && (first.kind !== 'opening' || first.source !== 'author'))) return story;
  const names = namesIn(story);
  const put = (text: string) => expandMacros(text, names);
  const premise = put(story.premise);
  const base = story.packageBase;
  return {
    ...story, premise,
    ...(first ? { turns: [{ ...first, narration: put(first.narration) }] } : {}),
    ...(names.user && story.openings ? { openings: story.openings.map(o => ({ ...o, narration: put(o.narration) })) } : {}),
    // Remembered with the same words, or the next edition would take them for the player's own.
    ...(base?.fields && base.fields['story:premise'] === mark(story.premise)
      ? { packageBase: { ...base, fields: { ...base.fields, 'story:premise': mark(premise) } } } : {}),
  };
}

export interface StoryUpdatePlan {
  story: Story;
  addedCast: string[];
  protectedSheets: string[];
  protectedRecords: string[];
  /** Differences whose origin is unknown. They follow the package unless the player keeps the group. */
  unknown: Partial<Record<UpdateGroup, string[]>>;
  warnings: string[];
}

function unique<T>(values: T[], get: (value: T) => string, kind: string) {
  const table = new Map<string, T>();
  for (const value of values) {
    const id = key(get(value));
    if (!id || table.has(id)) throw new Error(`Resolve the missing or duplicate ${kind} "${get(value)}" before updating.`);
    table.set(id, value);
  }
  return table;
}

function mergeGallery<T extends { label: string; media?: string }>(current: T[], incoming: T[], limit: number, art: (label: string, mine?: string, theirs?: string) => string | undefined): T[] {
  const rows = new Map(current.map(x => [key(x.label), x]));
  for (const x of incoming) {
    const old = rows.get(key(x.label));
    rows.set(key(x.label), old ? { ...x, label: old.label, media: art(old.label, old.media, x.media) } : x);
  }
  if (rows.size > limit) throw new Error(`The merged gallery exceeds ${limit} entries. Remove unused artwork first.`);
  return [...rows.values()];
}

/** Overlay authored definitions only. A separately imported story has fresh IDs and is never a save-state replacement. */
export function planStoryUpdate(current: Story, edition: Story, keep: ReadonlySet<UpdateGroup> = new Set()): StoryUpdatePlan {
  // The premise of a story has the names filled in, so an edition is compared the same way.
  const incoming: Story = { ...edition, premise: expandMacros(edition.premise, namesIn(current)) };
  const warnings: string[] = [];
  const addedCast: string[] = [], protectedSheets: string[] = [], protectedRecords: string[] = [];
  if (current.turns.some(t => t.sheetUpdate?.status === 'review')) throw new Error('Apply or discard pending sheet reviews before updating.');
  const base = current.packageBase?.fields;
  const baseCast = current.packageBase?.cast;
  const baseMedia = current.packageBase?.media;
  const local = templateFields(current, new Map(baseCast?.map(c => [c.id, c.name])));
  const revision = templateFields(incoming);
  const unknown = new Map<UpdateGroup, Set<string>>();
  /** Nothing records whether the player wrote this. Say so and let them decide, never replace it unannounced. */
  const undecided = (group: UpdateGroup, label: string) => {
    unknown.set(group, (unknown.get(group) ?? new Set()).add(label));
    return keep.has(group);
  };
  const changed = (path: string, group: UpdateGroup, label: string) => {
    if (local[path] === revision[path]) return false;
    // Titles were not recorded before 0.19.
    if (base && (base[path] !== undefined || path !== 'story:title')) return local[path] !== base[path];
    return local[path] !== undefined && undecided(group, label);
  };
  const spaced = (name: string) => name.replace(/([A-Z])/g, ' $1').replace(/^./, s => s.toUpperCase());
  function mergeFields<T extends object>(section: string, old: T, next: T, group: UpdateGroup, label?: string): T {
    const result = { ...next };
    const kept: string[] = [];
    for (const name of Object.keys({ ...old, ...next }) as (keyof T & string)[]) {
      const path = `${section}:${name}`;
      const title = label ?? (section === 'prompts' ? PROMPT_LABELS[name as keyof typeof PROMPT_LABELS]?.label : undefined) ?? spaced(name);
      if (!changed(path, group, title)) continue;
      if (old[name] === undefined) delete result[name];
      else result[name] = old[name];
      kept.push(name);
    }
    if (kept.length && base) warnings.push(`Kept your ${section} changes: ${kept.join(', ')}.`);
    return result;
  }
  const rules = unique(incoming.localRules ?? [], r => r.name, 'incoming rule name');
  // An unfinished rule has no name to match. Keep it instead of blocking the update.
  const unnamed = (current.localRules ?? []).filter(r => !r.name.trim());
  const localRules = unique((current.localRules ?? []).filter(r => r.name.trim()), r => r.name, 'rule name');
  if (base) {
    for (const name of new Set([...rules.keys(), ...localRules.keys()])) {
      if (local[`rule:${name}`] === base[`rule:${name}`]) {
        if (!rules.has(name)) warnings.push(`Removed from this edition: rule · ${name}.`);
        continue;
      }
      const rule = localRules.get(name);
      if (rule) rules.set(name, rule);
      else rules.delete(name);
      warnings.push(`Kept your ${rule ? 'edited' : 'deleted'} rule: ${rule?.name ?? name}.`);
    }
  } else {
    const extra: string[] = [];
    for (const [name, rule] of localRules) {
      if (!rules.has(name)) extra.push(rule.name);
      else if (!changed(`rule:${name}`, 'rules', rule.name)) continue;
      rules.set(name, rule);
    }
    if (extra.length) warnings.push(`Kept rules that this package does not have: ${extra.join(', ')}.`);
  }
  const art = (slot: string, label: string, mine?: string, theirs?: string) => {
    if (!mine || !theirs || mine === theirs) return theirs || mine;
    if (!baseMedia) return undecided('images', label) ? mine : theirs;
    if (mine === baseMedia[slot]) return theirs;
    warnings.push(`Kept your image: ${label}.`);
    return mine;
  };
  for (const [i, rule] of unnamed.entries()) rules.set(`\n${i}`, rule);
  if (rules.size > 32) throw new Error('The merged story exceeds 32 rules. Combine some rules before updating.');
  const castByName = unique(current.cast, c => c.name, 'character name');
  unique(incoming.cast, c => c.name, 'incoming character name');
  const player = current.cast.find(c => c.isPlayer);
  if ([current, incoming].some(s => s.cast.filter(c => c.isPlayer).length > 1)) throw new Error('Choose a single protagonist in each story before updating.');
  const castIds = new Map<string, string>();
  const cast = new Map(current.cast.map(c => [c.id, c]));
  const links: { id: string; name: string }[] = [];
  const leftOut = new Set<string>();
  for (const c of incoming.cast) {
    // The last package's record finds someone the player renamed, or notices that they were deleted.
    const known = baseCast?.find(b => key(b.name) === key(c.name));
    const named = (known && cast.get(known.id)) ?? castByName.get(key(c.name));
    if (known && !named && !c.isPlayer) {
      leftOut.add(c.id);
      links.push({ id: known.id, name: c.name });
      warnings.push(`Left out, because you deleted this character: ${c.name}.`);
      continue;
    }
    if (named && named.isPlayer !== c.isPlayer) throw new Error(`"${c.name}" changes protagonist roles. Resolve this name conflict before updating.`);
    const previous = c.isPlayer ? player : named;
    const id = previous?.id ?? c.id;
    castIds.set(c.id, id);
    if (previous && key(previous.name) !== key(c.name) && known?.id !== previous.id) {
      warnings.push(`Keeping your protagonist ${previous.name} in place of ${c.name}. References in prose are not renamed.`);
      continue;
    }
    links.push({ id, name: c.name });
    if (!previous) {
      addedCast.push(c.name);
      cast.set(id, c);
      continue;
    }
    const { context: oldContext, ...oldProfile } = previous;
    const { context: newContext, ...newProfile } = c;
    const profile: Character = base ? mergeFields(`cast:${key(c.name)}`, previous, c, 'characters', previous.name)
      : { ...mergeFields(`cast:${key(c.name)}`, oldProfile, newProfile, 'characters', previous.name), context: oldContext ?? newContext };
    cast.set(id, {
      ...profile, id, name: previous.name, present: previous.present, sheet: previous.sheet,
      portrait: art(`portrait:${key(c.name)}`, previous.name, previous.portrait, c.portrait), context: profile.context,
    });
  }
  if (cast.size > MAX_CAST) throw new Error(`The merged cast exceeds ${MAX_CAST} characters. Resolve unmatched names first.`);
  const currentCast = [...cast.values()];

  const bySlug = unique(current.codex, e => e.slug, 'Codex slug');
  const revised = unique(incoming.codex, e => e.slug, 'incoming Codex slug');
  const signatures = new Map(current.packageBase?.codex.map(r => [r.id, r]));
  const byId = new Map(current.codex.map(e => [e.id, e]));
  const lastSlug = new Map(current.packageBase?.codex.flatMap(r => r.slug ? [[key(r.slug), r] as const] : []));
  const deleted: NonNullable<Story['packageBase']>['codex'] = [];
  const referenced = new Set<string>();
  for (const t of current.turns) {
    for (const version of [t, ...(t.swipes ?? [])]) for (const edit of version.codexEdits ?? []) referenced.add(edit.id);
  }
  const codex: CodexEntry[] = current.codex.filter(entry => {
    const original = signatures.get(entry.id);
    if (revised.has(key(entry.slug)) || (original?.slug && revised.has(key(original.slug))) || !original?.definition || referenced.has(entry.id)
      || entry.origin === 'ai' || entry.consumed || (entry.unlockable && entry.revealed)) return true;
    const live = codexBase(entry);
    if (live.signature !== original.signature || live.definition !== original.definition) return true;
    warnings.push(`Removed from this edition: Codex · ${entry.title}.`);
    return false;
  });
  for (const entry of incoming.codex) {
    const known = lastSlug.get(key(entry.slug));
    const previous = (known && byId.get(known.id)) ?? bySlug.get(key(entry.slug));
    if (known && !previous) {
      deleted.push(known);
      warnings.push(`Left out, because you deleted it: Codex · ${entry.title}.`);
      continue;
    }
    const id = previous?.id ?? entry.id;
    const original = signatures.get(id);
    signatures.set(id, { ...codexBase(entry), id });
    if (!previous) { codex.push(entry); continue; }
    const live = codexBase(previous);
    const revisedMarks = codexBase(entry);
    const keepText = previous.origin === 'ai' || (original
      ? live.signature !== original.signature
      : !!base || (previous.writable && current.turns.length > 0)
        || (live.signature !== revisedMarks.signature && undecided('codex', previous.title)));
    let definition = entry;
    if (original?.fields) {
      // Pinning an entry must not cost it the package's new keywords.
      const mine: string[] = [];
      const merged: Record<string, unknown> = { ...entry };
      for (const name of new Set([...Object.keys(live.fields), ...Object.keys(original.fields)])) {
        if (live.fields[name] === original.fields[name] || live.fields[name] === revisedMarks.fields[name]) continue;
        const value = previous[name as keyof CodexEntry];
        if (value === undefined) delete merged[name];
        else merged[name] = value;
        mine.push(spaced(name));
      }
      definition = { ...merged as unknown as CodexEntry, slug: previous.slug };
      if (mine.length) warnings.push(`Kept your Codex settings: ${previous.title} (${mine.join(', ')}).`);
    } else {
      const differs = JSON.stringify(live.fields) !== JSON.stringify(revisedMarks.fields);
      if (original?.definition ? live.definition !== original.definition : !!base || (differs && undecided('codex', previous.title))) {
        definition = previous;
        if (base && differs) warnings.push(`Kept your Codex settings: ${previous.title}.`);
      }
    }
    if (keepText && previous.content !== entry.content) protectedRecords.push(previous.title);
    codex[codex.indexOf(previous)] = {
      ...definition, id, content: keepText ? previous.content : entry.content,
      revealed: previous.unlockable && definition.unlockable ? previous.revealed : definition.revealed,
      ...(previous.consumed && definition.readOnce ? { consumed: true } : {}),
      ...(previous.hiddenFromPlayer ? { hiddenFromPlayer: true } : {}),
      ...(previous.spoiler ? { spoiler: true } : {}),
    };
  }
  if (codex.length > 500) throw new Error('The merged Codex exceeds 500 entries. Resolve unmatched slugs first.');

  const st = current.sheets ?? defaultStorySheets(false);
  const templates = new Map(current.packageBase?.sheets.map(s => [s.id, s.text]));
  const nextTemplates = new Map(templates);
  const replacements = new Map<string, TextSheet>();
  const additions: TextSheet[] = [];
  const excluded = new Set(st.excluded.map(fold));
  for (const source of incoming.sheets?.list ?? []) {
    if (source.castId && leftOut.has(source.castId)) continue;
    const castId = source.castId ? castIds.get(source.castId) ?? null : null;
    const owner = castId ? cast.get(castId) : undefined;
    const name = owner?.name ?? source.name;
    const matches = st.list.filter(s => (castId && s.castId === castId) || (source.isProtagonist && s.isProtagonist)
      || key(s.name) === key(name));
    const old = matches[0];
    if (matches.length > 1 || (old && (replacements.has(old.id) || (old.castId && castId && old.castId !== castId)))) {
      throw new Error(`Ambiguous sheet match for ${name}. Check names and cast links before updating.`);
    }
    if (!old && (excluded.has(fold(name)) || (castId && excluded.has(fold(castId))))) {
      warnings.push(`Skipped excluded sheet: ${name}.`);
      continue;
    }
    const template = { ...source, id: old?.id ?? source.id, name, castId };
    nextTemplates.set(template.id, source.text);
    if (old) replacements.set(old.id, template);
    else additions.push(template);
  }
  if (st.list.length + additions.length > 200) throw new Error('The merged roster exceeds 200 sheets.');

  const mergeSheets = (list: TextSheet[]): TextSheet[] => [
    ...list.map(old => {
      const template = replacements.get(old.id);
      if (!template) return old;
      const original = templates.get(old.id);
      // A legacy playthrough has no trustworthy starting quantities. Never restore a spent item by guessing.
      const text = original === undefined
        ? (!old.text.trim() && old.aiUpdates && old.status !== 'archived' ? template.text : old.text)
        : mergeManualEdits([{ ...old, text: original }], [old], [template], true)[0]!.text;
      return {
        ...old, ...sheetContent(text), castId: old.castId ?? template.castId,
        aliases: [...new Set([...old.aliases, ...template.aliases])].slice(0, 20),
        aiUpdates: old.aiUpdates && template.aiUpdates, send: template.send === 'never' ? 'never' as const : old.send,
        context: old.context ?? template.context,
        updatedAt: text === old.text ? old.updatedAt : template.updatedAt,
      };
    }), ...additions,
  ];
  const list = mergeSheets(st.list);
  for (const [i, old] of st.list.entries()) {
    if (replacements.has(old.id) && list[i]!.text !== replacements.get(old.id)!.text) protectedSheets.push(old.name);
  }
  const incomingSettings = incoming.sheets?.settings;
  const sheetSettings = incomingSettings && current.sheets
    ? { ...mergeFields('sheets', st.settings, incomingSettings, 'settings'), model: st.settings.model, provider: st.settings.provider, reasoning: st.settings.reasoning }
    : incomingSettings ?? st.settings;
  const sheets = current.sheets || incoming.sheets ? {
    ...st, list, settings: sheetSettings, readToTurn: current.sheets ? st.readToTurn : current.turns.length,
  } : undefined;

  // A retry, swipe or rewind must not undo the author update or introduce later gameplay values.
  const snapshot = (snap: Snapshot | null): Snapshot | null => {
    if (!snap) return null;
    const previous = new Map(snap.cast.map(c => [c.id, c]));
    const updatedCast = currentCast.map((c): Character => {
      const old = previous.get(c.id);
      return { ...c, context: c.context ? { ...c.context, fields: undefined } : undefined,
        present: old?.present ?? c.present, sheet: old?.sheet ?? c.sheet };
    });
    return { ...snap, cast: updatedCast, ...(snap.sheets ? { sheets: snapshotSheets(mergeSheets(snap.sheets)) } : {}) };
  };
  const record = (rec?: SheetUpdateRecord) => rec ? {
    ...rec, ...(rec.sheets ? { sheets: mergeSheets(rec.sheets) } : {}),
    ...(rec.proposed ? { proposed: mergeSheets(rec.proposed) } : {}),
    ...(rec.baseSheets ? { baseSheets: mergeSheets(rec.baseSheets) } : {}),
  } : undefined;
  const turns = current.turns.map(t => ({
    ...t, snapshot: snapshot(t.snapshot),
    ...(t.preReplySheets ? { preReplySheets: snapshotSheets(mergeSheets(t.preReplySheets)) } : {}),
    ...(t.sheetUpdate ? { sheetUpdate: record(t.sheetUpdate) } : {}),
    ...(t.swipes ? { swipes: t.swipes.map(sw => ({
      ...sw, after: snapshot(sw.after), ...(sw.sheetUpdate ? { sheetUpdate: record(sw.sheetUpdate) } : {}),
    })) } : {}),
  }));
  const openings = incoming.openings?.map(o => ({
    ...o, id: current.openings?.find(prev => key(prev.title) === key(o.title))?.id ?? o.id,
    present: o.present?.map(id => castIds.get(id) ?? id),
  })) ?? (incoming.turns[0]?.kind === 'opening' && incoming.turns[0].source === 'author'
    ? [{ id: current.openings?.[0]?.id ?? newId('op'), title: 'Opening', narration: incoming.turns[0].narration }] : current.openings);
  // Replace the memories of the last package, keep the player's own, and do not bring back those they removed.
  const had = new Set(current.packageBase?.coreMemories);
  const mine = current.coreMemories ?? [], theirs = incoming.coreMemories ?? [];
  const retired = mine.filter(m => had.has(m) && !theirs.includes(m));
  if (retired.length) warnings.push(`Replaced core memories from the last package: ${retired.join(' · ')}`);
  const allMemories = [...mine.filter(m => !retired.includes(m)), ...theirs.filter(m => !mine.includes(m) && !had.has(m))];
  const coreMemories = allMemories.slice(0, 16);
  if (allMemories.length > 16) warnings.push(`Not added, because a story holds 16 core memories: ${allMemories.slice(16).join(' · ')}`);
  const p = current.play, m = current.memory;
  const play = incoming.play && p ? {
    ...mergeFields('play', p, incoming.play, 'settings'), model: p.model, provider: p.provider, reasoning: p.reasoning,
    media: { ...mergeFields('media', p.media, incoming.play.media, 'settings', 'Scene artwork'), model: p.media.model, provider: p.media.provider },
  } : incoming.play ?? p;
  const memory = incoming.memory && m ? { ...mergeFields('memory', m, incoming.memory, 'settings', 'Memory'), model: m.model, provider: m.provider, reasoning: m.reasoning } : incoming.memory ?? m;
  const definitions = mergeFields('story', current, incoming, 'writing');
  let story: Story = {
    ...current, title: definitions.title, premise: definitions.premise, prompts: mergeFields('prompts', current.prompts, incoming.prompts, 'writing'),
    cast: currentCast, codex, turns, sheets, play, openings, memory, coreMemories,
    scene: current.turns.length ? current.scene : incoming.scene,
    localRules: rules.size ? [...rules.values()] : undefined, dynamicCast: definitions.dynamicCast, narratorGuide: definitions.narratorGuide,
    packs: incoming.packs, cover: art('cover', 'Cover', current.cover, incoming.cover),
    backgrounds: mergeGallery(current.backgrounds, incoming.backgrounds, MAX_BACKGROUNDS, (label, own, next) => art(`background:${key(label)}`, label, own, next)),
    foregrounds: mergeGallery(current.foregrounds, incoming.foregrounds, MAX_FOREGROUNDS, (label, own, next) => art(`foreground:${key(label)}`, label, own, next)),
    packageBase: {
      sheets: list.flatMap(s => nextTemplates.has(s.id) ? [{ id: s.id, text: nextTemplates.get(s.id)! }] : []),
      codex: [...codex.flatMap(e => signatures.get(e.id) ?? []), ...deleted],
      fields: revision,
      cast: links,
      media: packageMedia(incoming),
      coreMemories: [...theirs],
    },
    updatedAt: Date.now(),
  };
  const choices = resolveStoryPacks(current);
  for (const id of EXPANSION_PACK_IDS) {
    if (!changed(`packs:${id}`, 'settings', `Pack: ${spaced(id)}`) || resolveStoryPacks(story)[id] === choices[id]) continue;
    story = toggleStoryPack(story, id, choices[id]);
    if (base) warnings.push(`Kept your pack setting: ${id} ${choices[id] ? 'on' : 'off'}.`);
  }
  delete story.codexBase;
  delete story.profileBase;
  return { story, warnings, addedCast, protectedSheets, protectedRecords,
    unknown: Object.fromEntries([...unknown].map(([group, labels]) => [group, [...labels]])) };
}
