import type { Mechanics, Settings, Story, Swipe, TextSheet, Turn, TurnStats } from './types.ts';
import type { RunOptions, RunResult, Transport } from './runTurn.ts';
import { joinReasoning, pruneSnapshots, restoredSheets, restoreSnapshot, rewindEffects, rewindSheets, rewindTo, runLoop, sumUsage, swipeOf, takeBack } from './runTurn.ts';
import { buildRequest, continueRequest, firstDiff, guidedRetry, liveFrom, prefixHash } from './prompts.ts';
import { MAX_RECEIPTS } from './mechanics/ledger.ts';
import { narratorNotes, ongoingNotes, visibleProseOnly, withNotes } from './notes.ts';
import { clone, snapshotSheets, takeSnapshot } from './factory.ts';
import { newId } from './ids.ts';
import { statsFromRounds, turnStats as computeTurnStats } from './stats.ts';
import { mechanicsOn, setStatus } from './mechanics/index.ts';
import { replayCodexEdits } from './lore.ts';
import { MAX_HISTORY_ENTRIES } from './sheets.ts';
import { isSheetTool } from './narratorTools.ts';
import { readPartOf } from './sheetAi.ts';

export const MAX_SWIPES = 20;

/** Apply an I1 player edit (or surface its validation error) without a turn, receipt or inference. */
export function applyPlayerSheetEdit(story: Story, edit: Mechanics | string): Story | string {
  if (typeof edit === 'string') return edit;
  const presence = new Map<string, boolean>();
  for (const sheet of edit.sheets) {
    const old = story.mechanics?.sheets.find((s) => s.id === sheet.id);
    if (sheet.castId && (old?.castId !== sheet.castId || old?.status !== sheet.status)) presence.set(sheet.castId, sheet.status === 'active');
  }
  return { ...story, mechanics: edit, cast: story.cast.map((c) => presence.has(c.id) ? { ...c, present: presence.get(c.id)! } : c), updatedAt: Date.now() };
}

export function setCastPresence(story: Story, castId: string, present: boolean): Story | string {
  if (!story.cast.some((c) => c.id === castId)) return 'That cast member is no longer in the story.';
  let mechanics = story.mechanics;
  if (!story.sheets && mechanicsOn(story)) {
    const sheet = story.mechanics.sheets.find((s) => s.castId === castId);
    if (sheet && (sheet.status === 'active') !== present) {
      const edit = setStatus(story.mechanics, sheet.id, present ? 'active' : 'absent');
      if (typeof edit === 'string') return edit;
      mechanics = edit;
    }
  }
  return { ...story, ...(mechanics ? { mechanics } : {}), cast: story.cast.map((c) => c.id === castId ? { ...c, present } : c), updatedAt: Date.now() };
}

/** Aggregates provider-reported usage over all rounds of a turn. Unknown stays null. */
export function turnStats(turn: Turn): TurnStats {
  return computeTurnStats(turn);
}

/** Index is a live (not frozen) turn. */
function isLive(story: Story, index: number): boolean {
  return Number.isInteger(index) && index >= liveFrom(story) && index < story.turns.length;
}

function mirror(turn: Turn, s: Swipe): void {
  turn.source = s.source === 'author' ? 'author' : 'api';
  turn.narration = s.narration;
  turn.reasoning = s.reasoning;
  turn.toolEvents = s.toolEvents;
  turn.exchange = s.exchange;
  turn.rounds = s.rounds;
  turn.usage = s.usage;
  turn.model = s.model;
  turn.stats = statsFromRounds(s.rounds);
  turn.media = s.media;
  if (s.receipts) turn.receipts = s.receipts;
  else delete turn.receipts;
  if (s.codexEdits) turn.codexEdits = s.codexEdits;
  else delete turn.codexEdits;
  if (s.sheetUpdate) turn.sheetUpdate = s.sheetUpdate;
  else delete turn.sheetUpdate;
  if (s.castRefs?.length) turn.castRefs = s.castRefs;
  else delete turn.castRefs;
  if (s.sceneCast) turn.sceneCast = s.sceneCast;
  else delete turn.sceneCast;
  if (s.sceneCastIssue) turn.sceneCastIssue = s.sceneCastIssue;
  else delete turn.sceneCastIssue;
  if (s.sentSheetIds) turn.sentSheetIds = s.sentSheetIds;
  else delete turn.sentSheetIds;
  if (s.lore !== undefined) {
    if (s.lore.length) turn.lore = s.lore;
    else delete turn.lore;
  }
}

/** A sheet born in one alternative has no live counterpart to carry its locks and sharing choices back from another. */
function rememberCreatedSheets(swipe: Swipe | undefined, story: Story): void {
  const record = swipe?.sheetUpdate;
  if (!swipe?.after?.sheets || !record?.sheets || !story.sheets) return;
  const created = new Set(record.changes.filter(c => c.result === 'created' && c.before === undefined).map(c => c.sheetId));
  if (!created.size) return;
  const current = new Map(story.sheets.list.filter(s => created.has(s.id)).map(s => [s.id, clone(s)]));
  const retain = (saved: TextSheet[]) => saved.flatMap(s => created.has(s.id) ? current.get(s.id) ?? [] : s);
  swipe.after.sheets = snapshotSheets(retain(swipe.after.sheets));
  record.sheets = retain(record.sheets);
}

/** Keeps every authored alternative and at most MAX_SWIPES generated ones, dropping the oldest generated first. */
export function evictSwipes(swipes: Swipe[]): void {
  let generated = swipes.filter((s) => s.source !== 'author').length;
  for (let i = 0; generated > MAX_SWIPES && i < swipes.length;) {
    if (swipes[i]!.source === 'author') i++;
    else {
      swipes.splice(i, 1);
      generated--;
    }
  }
}

/** True when the turn at `index` can be regenerated (latest live turn with a snapshot). */
export function canRetry(story: Story, index: number): boolean {
  return index === story.turns.length - 1 && isLive(story, index) && story.turns[index]!.snapshot !== null;
}

export function canRetryFrom(story: Story, index: number): boolean {
  return isLive(story, index) && story.turns[index]!.snapshot !== null
    && (index === story.turns.length - 1 || story.turns[index + 1]?.snapshot != null);
}

export function continuedText(previous: string, addition: string): string {
  const prev = previous.replace(/\s+$/, '');
  if (!addition) return prev;
  const sep = /[.!?\u2026"'\u201d\u2019)*\]]$/.test(prev) ? '\n\n' : ' ';
  return prev ? `${prev}${sep}${addition}` : addition;
}

/** Replaces a selected reply and its descendants atomically: a failed request leaves the original intact. */
export async function retryFrom(story: Story, index: number, settings: Settings, transport: Transport, guidance = '', opts: RunOptions = {}): Promise<RunResult> {
  if (!canRetryFrom(story, index)) return { ok: false, aborted: false, message: 'This turn has no retained snapshot or is covered by a frozen chapter.', requests: [] };
  if (index === story.turns.length - 1) return retryLast(story, settings, transport, guidance, opts);
  const base = clone(story);
  const born = takeBack(base, index + 1);
  base.turns = base.turns.slice(0, index + 1);
  // The next turn captured exactly the state after the selected one.
  const after = story.turns[index + 1]?.snapshot;
  if (!after) return { ok: false, aborted: false, message: 'The state after this turn is no longer retained. Retry a newer turn.', requests: [] };
  rewindTo(base, after, born);
  if (base.sheets) base.sheets = { ...base.sheets, readToTurn: Math.min(base.sheets.readToTurn, index + 1) };
  return retryLast(base, settings, transport, guidance, opts);
}

export function oocInput(draft: string): string {
  const text = draft.trim();
  return text ? `[OOC: ${text}]` : '';
}

/**
 * Regenerates the latest turn from its pre-turn snapshot and stores the result as a new swipe
 * (the previous narration stays as an earlier swipe). `guidance` makes it a retry+: the version on
 * screen goes back with it, so the same scene is rewritten with those changes instead of starting over.
 */
export async function retryLast(story: Story, settings: Settings, transport: Transport, guidance = '', opts: RunOptions = {}): Promise<RunResult> {
  const index = story.turns.length - 1;
  if (!canRetry(story, index)) return { ok: false, aborted: false, message: 'Only the latest live turn can be retried.', requests: [] };
  const old = story.turns[index]!;
  const before = clone(story);
  const born = takeBack(before, index);
  before.turns.pop();
  rewindTo(before, old.snapshot!, born);
  // Always rewind readToTurn to `index` so Sheet AI runs on the retried reply (preserving preReplySheets when present).
  if (before.sheets) {
    before.sheets = {
      ...before.sheets,
      ...(old.preReplySheets ? { list: restoredSheets(before.sheets.list, old.preReplySheets) } : {}),
      readToTurn: Math.min(before.sheets.readToTurn, index),
    };
  }
  // Repeat the direction this turn used. One queued since then belongs to the next turn and stays queued.
  const queued = story.sceneDirection;
  const direction = old.sceneDirection ?? (queued?.scope === 'scene' ? queued : undefined);
  if (direction) before.sceneDirection = direction;
  else delete before.sceneDirection;
  const input = old.kind === 'continue' ? continueRequest(before, old.input) : old.input;
  const built = buildRequest(before, settings, old.kind === 'opening' ? null : input, {
    advance: old.kind === 'continue' ? input : undefined,
    panelNote: old.panelNote, fate: old.fateRoll,
  });
  if (!built.ok) return { ok: false, aborted: false, message: built.reason, requests: [] };
  const g = guidance.trim();
  const first = g ? guidedRetry(before, built.body, old, g) : built.body;
  const r = await runLoop(before, first, transport, { ...opts, baseUrl: settings.baseUrl, turnId: old.id, panelSummary: old.panelSummary,
    toolScan: built.toolScan, triggeredCodexIds: built.triggeredCodexIds, sheetsChars: built.sceneSheets?.chars,
    sheetScope: built.sceneSheets?.scope, ooc: old.kind === 'action' && /^\s*\[OOC:/i.test(old.input) });
  if (!r.ok) return r;
  const work = r.work;
  // Rolls the rewritten scene kept belong to this version too.
  if (g && old.narration.trim() && !r.receipts.some(x => x.tool === 'roll_dice')) {
    const kept = (old.receipts ?? []).filter(x => x.ok && x.tool === 'roll_dice');
    // A turn holds a limited number of records. Corrected attempts give way first, then the oldest rolls.
    let extra = kept.length + r.receipts.length - MAX_RECEIPTS;
    const own = r.receipts.filter(x => x.ok || x.code === 'late_call' || extra-- <= 0);
    const all = [...clone(kept).slice(Math.max(0, kept.length + own.length - MAX_RECEIPTS)).map(x => ({ ...x, id: '' })), ...own];
    const ids = new Map(all.flatMap((x, i) => x.id ? [[x.id, String(i + 1)] as const] : []));
    r.receipts = all.map(({ duplicateOf, ...x }, i) => ({ ...x, id: String(i + 1), ...(duplicateOf && ids.has(duplicateOf) ? { duplicateOf: ids.get(duplicateOf)! } : {}) }));
  }
  if (queued) work.sceneDirection = queued;
  else delete work.sceneDirection;
  const now = Date.now();
  const firstSwipe = old.narration ? swipeOf(old, '', takeSnapshot(story)) : null;
  // Sheets that have not read all of this version yet read it when it is shown again.
  if (firstSwipe?.sheetUpdate && !firstSwipe.sheetUpdate.sheets && story.sheets && story.sheets.readToTurn > index) {
    firstSwipe.sheetUpdate = { ...firstSwipe.sheetUpdate, sheets: clone(story.sheets.list) };
  }
  const swipes = old.swipes?.length ? clone(old.swipes) : firstSwipe ? [firstSwipe] : [];
  rememberCreatedSheets(swipes[old.swipeIndex ?? 0], story);
  swipes.push({
    ...r.context,
    narration: r.narration,
    reasoning: r.reasoning,
    toolEvents: [],
    exchange: [],
    rounds: r.rounds,
    usage: sumUsage(r.rounds.map((x) => x.usage)),
    model: r.model,
    createdAt: now,
    guidance: g,
    after: takeSnapshot(work),
    media: r.media,
    ...(r.receipts.length ? { receipts: r.receipts } : {}),
    ...(r.codexEdits ? { codexEdits: r.codexEdits } : {}),
    ...(r.sheetUpdate ? { sheetUpdate: r.sheetUpdate } : {}),
    lore: built.lore ?? [],
    ...(built.castRefs ? { castRefs: built.castRefs } : {}),
  });
  evictSwipes(swipes);
  const turn: Turn = {
    ...clone(old),
    input,
    source: opts.source ?? 'api',
    prefixHash: prefixHash(first),
    firstDiff: opts.prevBody ? firstDiff(opts.prevBody, first) : null,
    swipes,
    swipeIndex: swipes.length - 1,
  };
  mirror(turn, swipes[swipes.length - 1]!);
  // The retried request may meet different lore (an edited codex); the turn keeps what this version was sent.
  if (built.lore) turn.lore = built.lore; else delete turn.lore;
  work.turns.push(turn);
  pruneSnapshots(work.turns, undefined, !!work.sheets);
  work.updatedAt = now;
  return { ok: true, story: work, turn, requests: r.requests, lastBody: r.lastBody };
}

export function swipeUnavailableReason(story: Story, turnIndex: number, swipeIndex: number): string | null {
  const t = story.turns[turnIndex];
  const s = t?.swipes?.[swipeIndex];
  if (!s || !Number.isInteger(swipeIndex) || turnIndex !== story.turns.length - 1 || !isLive(story, turnIndex)) return 'This version cannot be selected.';
  if (!s.after && s.receipts?.length) return "This version's state was not kept.";
  return null;
}

export function selectSwipe(story: Story, turnIndex: number, swipeIndex: number): Story | null {
  if (swipeUnavailableReason(story, turnIndex, swipeIndex)) return null;
  const next = clone(story);
  const turn = next.turns[turnIndex]!;
  rememberCreatedSheets(turn.swipes?.[turn.swipeIndex ?? 0], next);
  const chosen = turn.swipes![swipeIndex]!;
  const born = takeBack(next, turnIndex);
  mirror(turn, chosen);
  turn.swipeIndex = swipeIndex;
  if (chosen.after) rewindTo(next, chosen.after, born);
  else if (turn.snapshot) {
    rewindTo(next, turn.snapshot, born);
    const present = chosen.openingId ? next.openings?.find((o) => o.id === chosen.openingId)?.present : undefined;
    if (present) for (const c of next.cast) c.present = present.includes(c.id);
  }
  next.codex = replayCodexEdits(next.codex, chosen.codexEdits, true);
  // Restore this alternative's saved sheets only when its update actually succeeded.
  if (next.sheets) {
    if (chosen.receipts?.some(r => isSheetTool(r.tool)) && chosen.sheetUpdate?.status === 'updated') {
      const changes = chosen.sheetUpdate.changes.filter(c => ['added', 'changed', 'created', 'removed', 'moved'].includes(c.result));
      next.sheets.history = [...next.sheets.history, ...changes].slice(-MAX_HISTORY_ENTRIES);
    }
    const okSheetStatus = chosen.sheetUpdate?.status === 'updated' || chosen.sheetUpdate?.status === 'no_changes';
    if (okSheetStatus && chosen.sheetUpdate?.sheets) {
      next.sheets = { ...next.sheets, list: restoredSheets(next.sheets.list, chosen.sheetUpdate.sheets, born), readToTurn: Math.max(next.sheets.readToTurn, turnIndex + 1) };
    } else {
      // Values go with how far they had read. Extend may have left only the end of this version unread. Without `after`, what it did is lost.
      const read = okSheetStatus && !!chosen.after;
      const list = read ? undefined : turn.preReplySheets;
      const saved = list ? turn.snapshot : chosen.after;
      const readToTurn = saved?.readToTurn ?? (read ? turnIndex + 1 : next.sheets.readToTurn);
      next.sheets = {
        ...next.sheets,
        ...(list ? { list: restoredSheets(next.sheets.list, list, born) } : {}),
        readToTurn: Math.min(readToTurn, read ? turnIndex + 1 : turnIndex), readPart: saved?.readPart,
      };
    }
  }
  next.updatedAt = Date.now();
  return next;
}

/** Asks the model to continue the latest narration; the continuation is appended to it. */
export async function continueLast(story: Story, settings: Settings, transport: Transport, opts: RunOptions = {}): Promise<RunResult> {
  const index = story.turns.length - 1;
  if (!isLive(story, index) || index !== story.turns.length - 1) {
    return { ok: false, aborted: false, message: 'Only the latest live reply can be extended.', requests: [] };
  }
  // "Next reply only" waits for the next reply. Extending this one neither uses it nor spends it.
  const { sceneDirection, ...rest } = story;
  const built = buildRequest(sceneDirection?.scope === 'next_turn' ? rest : story, settings, '', { continue: true });
  if (!built.ok) return { ok: false, aborted: false, message: built.reason, requests: [] };
  const first = built.body;
  const old = story.turns[index]!;
  if (!old.narration) return { ok: false, aborted: false, message: 'The reply was deleted; retry the turn instead.', requests: [] };
  const r = await runLoop(story, first, transport, { ...opts, baseUrl: settings.baseUrl, mediaPrefix: visibleProseOnly(old.narration), sheetScope: built.sceneSheets?.scope });
  if (!r.ok) return r;
  const work = r.work;
  const turn = work.turns[index]!;
  if (r.context.sceneCast) {
    turn.sceneCast = r.context.sceneCast;
    delete turn.sceneCastIssue;
  }
  if (r.context.sceneCastIssue) turn.sceneCastIssue = r.context.sceneCastIssue;
  if (r.context.sentSheetIds) turn.sentSheetIds = [...new Set([...(turn.sentSheetIds ?? []), ...r.context.sentSheetIds])];
  const extensionText = visibleProseOnly(r.narration);
  // Notes always close the reply: the new ones replace those of the part being extended.
  const notes = narratorNotes(r.narration) || ongoingNotes(story, narratorNotes(turn.narration));
  turn.narration = withNotes(continuedText(visibleProseOnly(turn.narration), extensionText), notes);
  if (built.castRefs?.length) {
    const added = new Set(built.castRefs.map((ref) => ref.castId));
    turn.castRefs = [...(turn.castRefs ?? []).filter((ref) => !added.has(ref.castId)), ...built.castRefs];
  }
  turn.rounds = [...turn.rounds, ...r.rounds];
  turn.usage = sumUsage(turn.rounds.map((x) => x.usage));
  turn.reasoning = joinReasoning(turn.rounds);
  turn.stats = statsFromRounds(turn.rounds);
  turn.model = r.model;
  turn.media = r.media;
  // F07: Extending an already-read turn rewinds readToTurn so Sheet AI reads the added prose, and only that: the rest would count twice.
  if (extensionText && work.sheets && work.sheets.readToTurn > index) {
    work.sheets = { ...work.sheets, readToTurn: index, readPart: readPartOf(old) };
  }
  const si = turn.swipeIndex ?? -1;
  const active = turn.swipes?.[si];
  if (active) {
    turn.swipes![si] = swipeOf(turn, active.guidance, takeSnapshot(work), active.createdAt, active);
  }
  work.updatedAt = Date.now();
  return { ok: true, story: work, turn, requests: r.requests, lastBody: r.lastBody, extensionText };
}

/**
 * Zero-inference branch copy: forks a story up through `turnIndex` (inclusive), restoring the exact
 * world state captured right after that turn and resetting the spend ledger so parent spend is never double-counted.
 */
export function forkStoryAtTurn(story: Story, turnIndex: number, branchTitle?: string): Story | null {
  if (!Number.isInteger(turnIndex) || turnIndex < 0 || turnIndex >= story.turns.length) return null;
  const isLast = turnIndex === story.turns.length - 1;
  const afterSnap = isLast ? null : story.turns[turnIndex + 1]?.snapshot ?? null;
  if (!isLast && !afterSnap) return null;

  const now = Date.now();
  const next = clone(story);
  next.id = newId('s');
  next.title = (branchTitle?.trim() || `${story.title || 'Story'} (Branch · turn ${turnIndex + 1})`).slice(0, 200);
  rewindEffects(next, turnIndex + 1);
  next.turns = next.turns.slice(0, turnIndex + 1);
  if (afterSnap) {
    restoreSnapshot(next, afterSnap);
  }
  // Keep only chapters/arcs fully covered within the forked range.
  next.chapters = next.chapters.filter((c) => c.toTurn <= turnIndex + 1);
  if (next.arcs) next.arcs = next.arcs.filter((a) => a.toTurn <= turnIndex + 1);
  if (next.deletedRanges) next.deletedRanges = next.deletedRanges.filter((r) => r.toTurn <= turnIndex + 1);
  if (next.sheets) {
    next.sheets = {
      ...next.sheets,
      readToTurn: Math.min(next.sheets.readToTurn, next.turns.length),
      pendingActions: [],
    };
  }
  delete next.spend;
  delete next.telemetryLog;
  next.createdAt = now;
  next.updatedAt = now;
  return next;
}

export type MessagePart = 'input' | 'reply';

/**
 * Rewinds: removes a message of turn `index` and everything after it, restoring the state from before `index`. From the
 * reply on, the player's input stays.
 */
export function deleteFrom(story: Story, index: number, part: MessagePart = 'input'): Story | null {
  if (!isLive(story, index)) return null;
  const snap = story.turns[index]!.snapshot;
  if (!snap) return null;
  const next = clone(story);
  if (part === 'reply') {
    const born = takeBack(next, index + 1);
    next.turns = next.turns.slice(0, index + 1);
    return dropMessage(next, index, 'reply', born);
  }
  const born = takeBack(next, index);
  next.turns = next.turns.slice(0, index);
  rewindTo(next, snap, born);
  if (next.sheets) next.sheets = { ...next.sheets, readToTurn: Math.min(next.sheets.readToTurn, index) };
  next.updatedAt = Date.now();
  return next;
}

/**
 * Deletes one message of turn `index`: the player's input and the reply are two. Without `part` it takes the last one:
 * the reply, or the input once it has no reply. Turns without a player input (opening, Continue) go whole, so no phantom
 * turn remains. Deleting the latest reply restores pre-reply sheets (keeping panel changes); deleting the turn restores pre-turn snapshot (7.7).
 */
export function deleteMessage(story: Story, index: number, part?: MessagePart): Story | null {
  return dropMessage(story, index, part);
}

/** `later`: sheets started by turns that have just gone from after this one. */
function dropMessage(story: Story, index: number, part?: MessagePart, later: ReadonlySet<string> = new Set()): Story | null {
  if (!isLive(story, index)) return null;
  const next = clone(story);
  const turn = next.turns[index]!;
  if (part === 'reply' && !turn.narration) return null;
  if (part === 'input' && turn.kind === 'action' && turn.narration) {
    // A reply nobody asked for is what an opening or a Continue turn is.
    turn.kind = index === 0 ? 'opening' : 'continue';
    turn.input = index === 0 ? '' : continueRequest(story);
    delete turn.playerRolls;
    delete turn.panelNote;
    delete turn.panelSummary;
    delete turn.panelPills;
    delete turn.panelActions;
    delete turn.castRefs;
    for (const sw of turn.swipes ?? []) delete sw.castRefs;
    next.updatedAt = Date.now();
    return next;
  }
  const latest = index === next.turns.length - 1;
  const hadReply = Boolean(turn.narration);
  const deletingWhole = turn.kind !== 'action' || !hadReply;
  const born = new Set(later);
  if (latest && hadReply) for (const id of takeBack(next, index)) born.add(id);
  if (deletingWhole) {
    if (latest && turn.snapshot) {
      if (hadReply) rewindTo(next, turn.snapshot, born);
      else rewindSheets(next, turn.snapshot);
    }
    next.turns.splice(index, 1);
    for (const state of next.turns.flatMap((t) => [t.snapshot, ...(t.swipes ?? []).map((sw) => sw.after)])) {
      if (state?.readToTurn !== undefined && state.readToTurn > index) state.readToTurn--;
    }
    if (next.sheets) {
      const shifted = index < next.sheets.readToTurn ? Math.max(0, next.sheets.readToTurn - 1) : next.sheets.readToTurn;
      next.sheets = { ...next.sheets, readToTurn: Math.min(shifted, next.turns.length) };
    }
  } else {
    // Deleting the reply only: keep player input + panel changes (preReplySheets), and rewind readToTurn. The sheets keep what an
    // earlier reply did: later ones build on it, and reading those again would count them twice.
    if (latest && turn.snapshot) {
      rewindTo(next, turn.snapshot, born);
      if (next.sheets) {
        next.sheets = {
          ...next.sheets,
          ...(turn.preReplySheets ? { list: restoredSheets(next.sheets.list, turn.preReplySheets) } : {}),
          readToTurn: Math.min(next.sheets.readToTurn, index),
        };
      }
    }
    turn.narration = '';
    turn.reasoning = null;
    turn.toolEvents = [];
    turn.exchange = [];
    turn.rounds = [];
    turn.usage = null;
    turn.stats = null;
    turn.model = null;
    turn.prefixHash = null;
    turn.firstDiff = null;
    turn.source = 'api';
    delete turn.swipes;
    delete turn.swipeIndex;
    delete turn.media;
    delete turn.sheetUpdate;
    delete turn.codexEdits;
    delete turn.sceneCast;
    delete turn.sceneCastIssue;
    delete turn.sentSheetIds;
    delete turn.castRefs;
    if (latest) delete turn.receipts;
  }
  next.updatedAt = Date.now();
  return next;
}

/** Edits the player input and/or narration of turn `index` in place. */
export function editTurn(story: Story, index: number, patch: { input?: string; narration?: string }): Story | null {
  if (!isLive(story, index)) return null;
  if (patch.narration !== undefined && !patch.narration.trim()) return null;
  if (patch.input === undefined && patch.narration === undefined) return null;
  const next = clone(story);
  const turn = next.turns[index]!;
  if (patch.input !== undefined && turn.kind === 'action' && patch.input !== turn.input) {
    turn.input = patch.input;
    delete turn.castRefs;
    for (const sw of turn.swipes ?? []) delete sw.castRefs;
  }
  if (patch.narration !== undefined) {
    turn.narration = patch.narration;
    const active = turn.swipes?.[turn.swipeIndex ?? -1];
    if (active) active.narration = patch.narration;
  }
  next.updatedAt = Date.now();
  return next;
}