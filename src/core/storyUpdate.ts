import { EXPANSION_PACK_IDS, type Character, type CodexEntry, type SheetUpdateRecord, type Snapshot, type Story, type TextSheet } from './types.ts';
import { MAX_BACKGROUNDS, MAX_CAST, MAX_FOREGROUNDS, snapshotSheets } from './factory.ts';
import { fnv1a, newId } from './ids.ts';
import { defaultStorySheets, mergeManualEdits, sheetContent } from './sheets.ts';
import { fold } from './lines.ts';
import { resolveStoryPacks, toggleStoryPack } from './packs.ts';

const key = (s: string) => s.trim().toLowerCase();

function codexBase({ id, content, revealed: _revealed, consumed: _consumed, ...definition }: CodexEntry) {
  return { id, signature: fnv1a(content), definition: fnv1a(JSON.stringify(definition)) };
}

/** Compare each field against the last edition, not the result of merging it with a player's edits. */
function templateFields(story: Story) {
  const fields: Record<string, string> = {};
  const remember = (section: string, values?: object) => {
    for (const [name, value] of Object.entries(values ?? {})) {
      if (value === undefined || ['provider', 'reasoning', 'model', 'media'].includes(name)) continue;
      fields[`${section}:${name}`] = fnv1a(JSON.stringify(value));
    }
  };
  remember('story', { premise: story.premise, narratorGuide: story.narratorGuide, dynamicCast: story.dynamicCast });
  remember('prompts', story.prompts);
  remember('play', story.play);
  remember('media', story.play?.media);
  remember('memory', story.memory);
  remember('sheets', story.sheets?.settings);
  remember('packs', resolveStoryPacks(story));
  for (const { name, role, appearance, personality, notes, context, hue } of story.cast) {
    remember(`cast:${key(name)}`, { role, appearance, personality, notes, context, hue });
  }
  for (const rule of story.localRules ?? []) fields[`rule:${key(rule.name)}`] = fnv1a(JSON.stringify(rule));
  return fields;
}

export function packageBaseOf(story: Story): NonNullable<Story['packageBase']> {
  return {
    sheets: (story.sheets?.list ?? []).map(s => ({ id: s.id, text: s.text })),
    codex: story.codex.map(codexBase),
    fields: templateFields(story),
  };
}

export interface StoryUpdatePlan {
  story: Story;
  addedCast: string[];
  protectedSheets: string[];
  protectedRecords: string[];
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

function mergeGallery<T extends { label: string }>(current: T[], incoming: T[], limit: number): T[] {
  const rows = new Map(current.map(x => [key(x.label), x]));
  for (const x of incoming) {
    const old = rows.get(key(x.label));
    rows.set(key(x.label), old ? { ...x, label: old.label } : x);
  }
  if (rows.size > limit) throw new Error(`The merged gallery exceeds ${limit} entries. Remove unused artwork first.`);
  return [...rows.values()];
}

/** Overlay authored definitions only. A separately imported story has fresh IDs and is never a save-state replacement. */
export function planStoryUpdate(current: Story, incoming: Story): StoryUpdatePlan {
  const warnings: string[] = [];
  const addedCast: string[] = [], protectedSheets: string[] = [], protectedRecords: string[] = [];
  if (current.turns.some(t => t.sheetUpdate?.status === 'review')) throw new Error('Apply or discard pending sheet reviews before updating.');
  const base = current.packageBase?.fields;
  const local = templateFields(current);
  const revision = templateFields(incoming);
  const changed = (path: string) => !!base && local[path] !== base[path];
  function mergeFields<T extends object>(section: string, old: T, next: T): T {
    const result = { ...next };
    const kept: string[] = [];
    for (const name of Object.keys({ ...old, ...next }) as (keyof T & string)[]) {
      const path = `${section}:${name}`;
      if (!changed(path) || local[path] === revision[path]) continue;
      if (old[name] === undefined) delete result[name];
      else result[name] = old[name];
      kept.push(name);
    }
    if (kept.length) warnings.push(`Kept your ${section} changes: ${kept.join(', ')}.`);
    return result;
  }
  const rules = unique(incoming.localRules ?? [], r => r.name, 'incoming rule name');
  const localRules = unique(current.localRules ?? [], r => r.name, 'rule name');
  if (base) {
    for (const name of new Set([...rules.keys(), ...localRules.keys()])) {
      if (!changed(`rule:${name}`)) {
        if (!rules.has(name)) warnings.push(`Removed from this edition: rule · ${name}.`);
        continue;
      }
      const rule = localRules.get(name);
      if (rule) rules.set(name, rule);
      else rules.delete(name);
      warnings.push(`Kept your ${rule ? 'edited' : 'deleted'} rule: ${rule?.name ?? name}.`);
    }
  }
  if (rules.size > 32) throw new Error('The merged story exceeds 32 rules. Combine some rules before updating.');
  const castByName = unique(current.cast, c => c.name, 'character name');
  unique(incoming.cast, c => c.name, 'incoming character name');
  const player = current.cast.find(c => c.isPlayer);
  if ([current, incoming].some(s => s.cast.filter(c => c.isPlayer).length > 1)) throw new Error('Choose a single protagonist in each story before updating.');
  const castIds = new Map<string, string>();
  const cast = new Map(current.cast.map(c => [c.id, c]));
  for (const c of incoming.cast) {
    const named = castByName.get(key(c.name));
    if (named && named.isPlayer !== c.isPlayer) throw new Error(`"${c.name}" changes protagonist roles. Resolve this name conflict before updating.`);
    const previous = c.isPlayer ? player : named;
    const id = previous?.id ?? c.id;
    castIds.set(c.id, id);
    if (previous && key(previous.name) !== key(c.name)) {
      warnings.push(`Keeping your protagonist ${previous.name} in place of ${c.name}. References in prose are not renamed.`);
      continue;
    }
    if (!previous) {
      addedCast.push(c.name);
      cast.set(id, c);
      continue;
    }
    const profile = mergeFields(`cast:${key(c.name)}`, previous, c);
    cast.set(id, {
      ...profile, id, name: previous.name, present: previous.present, sheet: previous.sheet,
      portrait: c.portrait || previous.portrait, context: base ? profile.context : previous.context ?? c.context,
    });
  }
  if (cast.size > MAX_CAST) throw new Error(`The merged cast exceeds ${MAX_CAST} characters. Resolve unmatched names first.`);
  const currentCast = [...cast.values()];

  const bySlug = unique(current.codex, e => e.slug, 'Codex slug');
  const revised = unique(incoming.codex, e => e.slug, 'incoming Codex slug');
  const signatures = new Map(current.packageBase?.codex.map(r => [r.id, r]));
  const referenced = new Set<string>();
  for (const t of current.turns) {
    for (const version of [t, ...(t.swipes ?? [])]) for (const edit of version.codexEdits ?? []) referenced.add(edit.id);
  }
  const codex: CodexEntry[] = current.codex.filter(entry => {
    const original = signatures.get(entry.id);
    if (revised.has(key(entry.slug)) || !original?.definition || referenced.has(entry.id)
      || entry.origin === 'ai' || entry.consumed || (entry.unlockable && entry.revealed)) return true;
    const live = codexBase(entry);
    if (live.signature !== original.signature || live.definition !== original.definition) return true;
    warnings.push(`Removed from this edition: Codex · ${entry.title}.`);
    return false;
  });
  for (const entry of incoming.codex) {
    const previous = bySlug.get(key(entry.slug));
    const id = previous?.id ?? entry.id;
    const original = signatures.get(id);
    signatures.set(id, { ...codexBase(entry), id });
    if (!previous) { codex.push(entry); continue; }
    const live = codexBase(previous);
    const keep = previous.origin === 'ai' || (original
      ? live.signature !== original.signature
      : !!base || (previous.writable && current.turns.length > 0));
    const keepDefinition = original?.definition ? live.definition !== original.definition : !!base;
    const definition = keepDefinition ? previous : entry;
    if (keepDefinition && live.definition !== signatures.get(id)?.definition) warnings.push(`Kept your Codex settings: ${previous.title}.`);
    if (keep && previous.content !== entry.content) protectedRecords.push(previous.title);
    codex[codex.indexOf(previous)] = {
      ...definition, id, content: keep ? previous.content : entry.content,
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
    ? { ...mergeFields('sheets', st.settings, incomingSettings), model: st.settings.model, provider: st.settings.provider, reasoning: st.settings.reasoning }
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
  const coreMemories = [...new Set([...(current.coreMemories ?? []), ...(incoming.coreMemories ?? [])])];
  if (coreMemories.length > 16) throw new Error('The merged story has more than 16 core memories. Combine them before updating.');
  const p = current.play, m = current.memory;
  const play = incoming.play && p ? {
    ...mergeFields('play', p, incoming.play), model: p.model, provider: p.provider, reasoning: p.reasoning,
    media: { ...mergeFields('media', p.media, incoming.play.media), model: p.media.model, provider: p.media.provider },
  } : incoming.play ?? p;
  const memory = incoming.memory && m ? { ...mergeFields('memory', m, incoming.memory), model: m.model, provider: m.provider, reasoning: m.reasoning } : incoming.memory ?? m;
  const definitions = mergeFields('story', current, incoming);
  let story: Story = {
    ...current, title: incoming.title, premise: definitions.premise, prompts: mergeFields('prompts', current.prompts, incoming.prompts),
    cast: currentCast, codex, turns, sheets, play, openings, memory, coreMemories,
    scene: current.turns.length ? current.scene : incoming.scene,
    localRules: rules.size ? [...rules.values()] : undefined, dynamicCast: definitions.dynamicCast, narratorGuide: definitions.narratorGuide,
    packs: incoming.packs, cover: incoming.cover || current.cover,
    backgrounds: mergeGallery(current.backgrounds, incoming.backgrounds, MAX_BACKGROUNDS),
    foregrounds: mergeGallery(current.foregrounds, incoming.foregrounds, MAX_FOREGROUNDS),
    packageBase: {
      sheets: list.flatMap(s => nextTemplates.has(s.id) ? [{ id: s.id, text: nextTemplates.get(s.id)! }] : []),
      codex: codex.flatMap(e => signatures.get(e.id) ?? []),
      fields: revision,
    },
    updatedAt: Date.now(),
  };
  const choices = resolveStoryPacks(current);
  for (const id of EXPANSION_PACK_IDS) {
    if (!changed(`packs:${id}`) || resolveStoryPacks(story)[id] === choices[id]) continue;
    story = toggleStoryPack(story, id, choices[id]);
    warnings.push(`Kept your pack setting: ${id} ${choices[id] ? 'on' : 'off'}.`);
  }
  delete story.codexBase;
  delete story.profileBase;
  return { story, warnings, addedCast, protectedSheets, protectedRecords };
}
