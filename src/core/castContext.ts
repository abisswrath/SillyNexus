import { DEFAULT_DYNAMIC_CAST, includeField, profileMode, PROFILE_KEYS } from './contextSettings.ts';
import { fnv1a } from './ids.ts';
import { mentionFinder } from './lore.ts';
import { namedCast } from './macros.ts';
import { isNotesOnlyReply, notesOn, preparationNames, visibleProseOnly, visibleTurnText } from './notes.ts';
import { sceneCastAt, sceneTracking, storyDirectory } from './sceneCast.ts';
import { castTriggers } from './sheets.ts';
import type { CastReference, Character, ContextFieldRule, PlaySettings, ProfileBase, Story, Turn } from './types.ts';

type Profile = Pick<ProfileBase, 'name' | 'role' | 'appearance' | 'personality' | 'notes' | 'isPlayer'>;

const PLAYER_LABEL: Record<PlaySettings['perspective'], (name: string) => string> = {
  first: (name) => `${name || 'The protagonist'} — the protagonist, played by the user ("I")`,
  second: (name) => `${name || 'You'} — the protagonist ("you")`,
  third: (name) => `${name || 'The protagonist'} — the protagonist, played by the user`,
};

export function describeProfiles(list: readonly Profile[], perspective: PlaySettings['perspective'] = 'second'): string {
  if (list.length === 0) return '(No characters defined.)';
  return list.map((c) => {
    const label = c.isPlayer ? PLAYER_LABEL[perspective](c.name) : `${c.name || 'Unnamed'}${c.role ? ` (${c.role})` : ''}`;
    const parts = [`- ${label}`];
    if (c.isPlayer && c.role) parts.push(`  Role: ${c.role}`);
    if (c.appearance.trim()) parts.push(`  Appearance: ${c.appearance.trim()}`);
    if (c.personality.trim()) parts.push(`  Personality: ${c.personality.trim()}`);
    if (c.notes.trim()) parts.push(`  Notes: ${c.notes.trim()}`);
    return parts.join('\n');
  }).join('\n');
}

export interface CastRow {
  name: string;
  placement: 'identity' | 'permanent' | 'history' | 'insert' | 'temporary' | 'prepared' | 'dormant';
  reason: string;
  fixedTokens: number;
  detailTokens: number;
  sentTokens: number;
  mentions: number;
}

export interface CastReport {
  rows: CastRow[];
  turns: number;
  fixedTokens: number;
  historyTokens: number;
  newTokens: number;
  temporaryTokens: number;
  fullTokens: number;
}

export interface CastPlan {
  profiles: string;
  replay: Map<string, string[]>;
  insert: string[];
  temporary: string[];
  refs: CastReference[];
  active: Set<string>;
  report: CastReport;
}

const tokens = (s: string) => Math.ceil(s.length / 4);
const labels = { role: 'Role', appearance: 'Appearance', personality: 'Personality', notes: 'Notes' };

function fieldsFor(c: Character, scan: string, selected: boolean, perspective: PlaySettings['perspective'] | undefined) {
  const mode = profileMode(c);
  const index = [describeProfiles([{ ...c, role: '', appearance: '', personality: '', notes: '' }], perspective)];
  if (c.context?.summary?.trim()) index.push(`  ${c.context.summary.trim()}`);
  const active: string[] = [];
  const conditional: string[] = [];
  const optional: string[] = [];
  const add = (label: string, text: string, rule: ContextFieldRule) => {
    if (!label.trim() || !text.trim() || rule.mode === 'never') return;
    const line = `  ${label.trim()}: ${text.trim()}`;
    if (rule.mode === 'always') index.push(line);
    else if (rule.mode === 'active' && !rule.negativeKeywords?.length) {
      if (mode === 'permanent') index.push(line);
      else active.push(line);
    }
    else {
      optional.push(line);
      if (includeField(rule, selected, scan)) conditional.push(line);
    }
  };
  for (const key of PROFILE_KEYS) {
    add(labels[key], c[key], c.context?.rules?.[key] ?? { mode: key === 'role' ? 'always' : 'active' });
  }
  for (const field of c.context?.fields ?? []) add(field.label, field.text, field);
  const block = (lines: string[]) => lines.length ? `### ${c.name}\n${lines.join('\n')}` : '';
  return { fixed: index.join('\n'), detail: block(active), extra: block(conditional), full: block([...active, ...optional]) };
}

/** Only an explicit Prepare line in the previous selected reply is actionable. A plan is not a sighting. */
function preparation(story: Story, history: readonly Turn[]): Set<string> {
  const cfg = { ...DEFAULT_DYNAMIC_CAST, ...story.dynamicCast };
  const last = history.at(-1);
  const ids = new Set<string>();
  if (!cfg.prepare || !cfg.maxPrepare || !notesOn(story) || !last?.narration || isNotesOnlyReply(last.narration)) return ids;
  const directory = storyDirectory(story);
  for (const item of preparationNames(last.narration)) {
    const c = directory.resolve(item)?.character;
    if (!c || c.context?.preload === false || !['auto', 'chapter'].includes(profileMode(c))) continue;
    ids.add(c.id);
    if (ids.size >= cfg.maxPrepare) break;
  }
  return ids;
}

/** Plan once against exactly the turns being sent. Historical refs never store or resurrect obsolete text. */
export function planCast(given: Story, history: readonly Turn[], pending: string): CastPlan | undefined {
  if (!given.packs?.dynamicCast) return undefined;
  const story: Story = { ...given, cast: namedCast(given) };
  const cfg = { ...DEFAULT_DYNAMIC_CAST, ...story.dynamicCast };
  const prepared = preparation(story, history);
  // Someone in the scene needs their voice even when the prose calls them "the girl" or they stay silent.
  const present = new Set(sceneTracking(story) ? sceneCastAt(story)?.castIds : undefined);
  const opening = !story.turns.length || (story.turns.length === 1 && history[0]?.kind === 'opening' && history[0].source === 'author');
  const findInTurn = (t: Turn) => mentionFinder(visibleTurnText(t));
  const current = mentionFinder(pending);
  const recent = history.slice(-20).map(findInTurn);
  const earlier = story.cast.some((c) => profileMode(c) === 'chapter') ? history.slice(0, -20).map(findInTurn) : [];
  const scan = `${pending}\n${visibleProseOnly(history.at(-1)?.narration ?? '')}`;
  const report: CastReport = { rows: [], turns: recent.length, fixedTokens: 0, historyTokens: 0, newTokens: 0, temporaryTokens: 0, fullTokens: 0 };
  const plan: CastPlan = { profiles: '', replay: new Map(), insert: [], temporary: [], refs: [], active: new Set(), report };
  const profiles: string[] = [];
  const queue: { row: CastRow; rank: number; text: string; reason: string; placement: CastRow['placement']; ref?: CastReference }[] = [];
  const anchors = new Map<string, string>();
  const replayById = new Map<string, string>();
  for (const t of history) for (const ref of t.castRefs ?? []) {
    const key = `${ref.castId}:${ref.signature}`;
    if (!anchors.has(key)) anchors.set(key, t.id);
  }
  for (const { character: c, keys, negative } of castTriggers(story)) {
    const mode = profileMode(c);
    if (mode === 'dormant') {
      report.rows.push({ name: c.name, placement: 'dormant', reason: 'Not sent', fixedTokens: 0, detailTokens: 0, sentTokens: 0, mentions: 0 });
      continue;
    }
    const ctx = c.context;
    const match = (find: typeof current) => find(keys) >= 0 && find(negative) < 0;
    const mentions = recent.map(match);
    const last = mentions.lastIndexOf(true);
    const age = last < 0 ? Infinity : recent.length - last;
    const direct = current(keys) >= 0;
    const veto = current(negative) >= 0;
    const limit = ctx?.keepTurns ?? cfg.keepTurns;
    const inChapter = mode === 'chapter' && (last >= 0 || earlier.some(match));
    const here = present.has(c.id) && mode !== 'manual';
    const active = mode === 'permanent' || (mode === 'manual' ? !!ctx?.manualActive
      : here || (!veto && (direct || age <= limit || inChapter || (opening && c.present))));
    const preload = !active && !veto && prepared.has(c.id);
    const fields = fieldsFor(c, scan, active || preload, story.play?.perspective);
    profiles.push(fields.fixed);
    if (active && mode !== 'permanent') plan.active.add(c.id);
    const row: CastRow = {
      name: c.name, placement: mode === 'permanent' ? 'permanent' : 'identity',
      reason: mode === 'permanent' ? 'Fixed profile' : mode === 'manual' ? 'Manual' : veto && !here ? 'Negative keyword' : active ? 'Identity only' : 'Not mentioned',
      fixedTokens: tokens(fields.fixed), detailTokens: tokens(fields.full), sentTokens: 0, mentions: mentions.filter(Boolean).length,
    };
    report.rows.push(row);
    report.fixedTokens += row.fixedTokens;
    report.fullTokens += row.fixedTokens + row.detailTokens;
    const signature = fnv1a(fields.detail);
    const keep = (ctx?.delivery ?? cfg.delivery) === 'history' && (mode === 'auto' || mode === 'chapter');
    const anchor = keep && fields.detail && anchors.get(`${c.id}:${signature}`);
    if (anchor) {
      replayById.set(`${c.id}:${signature}`, fields.detail);
      row.placement = 'history';
      row.reason = 'Already in history';
      row.sentTokens += tokens(fields.detail);
      report.historyTokens += tokens(fields.detail);
    } else if (fields.detail && (active || preload)) {
      const seen = !cfg.reinject && keep && story.turns.some((t) => t.castRefs?.some((r) => r.castId === c.id && r.signature === signature));
      if (seen) row.reason = 'Reinjection off';
      else {
        queue.push({
          row, rank: preload ? 3 : direct || mode === 'manual' ? 0 : here ? 1 : 2,
          placement: preload ? 'prepared' : keep ? 'insert' : 'temporary',
          reason: preload ? 'Narrator notes' : mode === 'manual' ? 'Manual' : direct ? 'Current message' : here ? 'In the scene' : inChapter ? 'Current chapter' : last < 0 ? 'Opening cast' : `Mentioned ${age} turn${age === 1 ? '' : 's'} ago`,
          text: preload ? `[Possible next appearance, not present yet]\n${fields.detail}` : fields.detail,
          ...(keep && !preload ? { ref: { castId: c.id, signature } } : {}),
        });
      }
    }
    if (fields.extra && (mode !== 'manual' || active) && (here || !veto)) {
      queue.push({ row, rank: 1, text: fields.extra, placement: 'temporary', reason: 'Field rule' });
    }
  }
  plan.profiles = profiles.join('\n');
  // Rebuild the exact order of the original message, not today's roster order.
  for (const t of history) for (const ref of t.castRefs ?? []) {
    const key = `${ref.castId}:${ref.signature}`;
    const text = replayById.get(key);
    if (!text || anchors.get(key) !== t.id) continue;
    replayById.delete(key);
    const blocks = plan.replay.get(t.id) ?? [];
    blocks.push(text);
    plan.replay.set(t.id, blocks);
  }
  const deferred = new Set<CastRow>();
  for (const { row, text, ref, reason, placement } of queue.sort((a, b) => a.rank - b.rank)) {
    const size = tokens(text);
    if (cfg.budgetTokens && report.newTokens + report.temporaryTokens + size > cfg.budgetTokens) {
      deferred.add(row);
      continue;
    }
    if (row.placement === 'identity' || ref) {
      row.placement = placement;
      row.reason = reason;
    }
    row.sentTokens += size;
    if (ref) {
      plan.insert.push(text);
      plan.refs.push(ref);
      report.newTokens += size;
    } else {
      plan.temporary.push(text);
      report.temporaryTokens += size;
    }
  }
  for (const row of deferred) row.reason = row.sentTokens ? 'Some fields over budget' : 'Over budget';
  return plan;
}
