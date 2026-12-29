import { memo, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { AuthoredOpening, CustomMenuTemplate, PresentationSettings, SheetUpdateRecord, Turn } from '../core/types.ts';
import type { LiveFunctionActivity } from '../core/runTurn.ts';
import { TurnOutcomes } from './MechanicalOutcomes.tsx';
import { OutcomeChips } from './ProtagonistHud.tsx';
import { Narration } from './Narration.tsx';
import type { MessagePart } from '../core/actions.ts';
import { isNotesOnlyReply, narratorNotes, visibleNarration } from '../core/notes.ts';
import { DEFAULT_PRESENTATION } from '../core/defaults.ts';
import { estimateTokens } from '../core/prompts.ts';
import { cutReason } from '../core/stream.ts';
import { fmtPct, fmtTokens, hasModelRequests, statsOf } from './stats.ts';
import { allVersionsTotal, fmtTotal, fmtUsd, usdOf } from '../core/spend.ts';
import { goBill, ofFiveHours } from '../core/openCode.ts';
import { UsageDetailsModal } from './UsageDetailsModal.tsx';

export interface TurnActions {
  /** Resolves to false when nothing was replaced (failed, stopped or cancelled), so the guidance can be given back. */
  retry: (guidance: string) => Promise<boolean>;
  extend: () => void;
  swipe: (to: number) => void;
  edit: (patch: { input?: string; narration?: string }) => void;
  deleteFrom: (part: MessagePart) => void;
  /** Without a part, the last message of the turn: its reply, or the input once it has none. */
  deleteMessage: (part?: MessagePart) => void;
  /** Starts another playthrough of this story that shares everything up to this turn. No model call. */
  branch?: () => void;
}

interface Props {
  turn: Turn;
  openings?: readonly AuthoredOpening[];
  index: number;
  latest: boolean;
  busy: boolean;
  /** Whether the latest turn can be regenerated (engine-provided, falls back to undo availability). */
  retryable: boolean;
  actions: TurnActions;
  presentation?: PresentationSettings;
  /** The player writes their character's part of the story: show their input as story prose. */
  authoredInput?: boolean;
  revealFrom?: number;
  revealDock?: HTMLDivElement | null;
  onRevealDone?: () => void;
  onRevealProgress?: () => void;
  revealKey?: string;
  streaming?: boolean;
  round?: number;
  activity?: LiveFunctionActivity;
  pending?: boolean;
  editable?: boolean;
  rewindable?: boolean;
  /** The state this turn left is still known, so another playthrough can start from it. */
  branchable?: boolean;
  reducedMotion?: boolean;
  customMenus?: readonly CustomMenuTemplate[];
  /** Sheet AI status for this turn (ACT-28). */
  sheetUpdate?: SheetUpdateRecord;
  sheetUpdating?: boolean;
  sheetPendingCount?: number;
  onCancelSheetUpdate?: () => void;
  onRunSheetUpdate?: () => void;
  onUndoSheetChanges?: (turnId: string, changeIds: string[]) => void;
  onApplyReviewSheets?: (turnId: string) => void;
  onDiscardReviewSheets?: (turnId: string) => void;
}

export function reasoningOf(t: Turn): string {
  if (t.reasoning?.trim()) return t.reasoning.trim();
  return t.rounds
    .map((r) => r.reasoning?.trim() ?? '')
    .filter(Boolean)
    .join('\n\n');
}

/** Exact provider-reported reasoning tokens when available; falls back to an estimate while streaming or when omitted. */
export function reasoningTokenCount(t: Turn, reasoning: string): { count: number; estimated: boolean } {
  const fromStats = statsOf(t).reasoningTokens;
  if (typeof fromStats === 'number' && Number.isFinite(fromStats) && fromStats > 0) {
    return { count: Math.round(fromStats), estimated: false };
  }
  const fromUsage = t.usage?.reasoningTokens;
  if (typeof fromUsage === 'number' && Number.isFinite(fromUsage) && fromUsage > 0) {
    return { count: Math.round(fromUsage), estimated: false };
  }
  const fromRounds = t.rounds
    .filter((r) => r.purpose !== 'media' && r.purpose !== 'sheets')
    .map((r) => r.usage?.reasoningTokens)
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
  if (fromRounds.length > 0) {
    return { count: Math.round(fromRounds.reduce((a, b) => a + b, 0)), estimated: false };
  }
  return { count: estimateTokens(reasoning.trim()), estimated: true };
}

function Stat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <span className={`stat${value === 'unknown' ? ' unknown' : ''}`} title={title}>
      <span className="stat-l">{label}</span> {value}
    </span>
  );
}

/** What a reply cost. With OpenCode Go that is a part of the subscription, unless OpenCode charged the balance. */
function costText(rounds: Parameters<typeof goBill>[0], charged: string): string {
  const bill = goBill(rounds), plan = bill?.month == null ? null : `${ofFiveHours(bill.month)} of 5 h`;
  if (bill?.balance) return [plan, `${charged} from your balance`].filter(Boolean).join(' · ');
  return plan ?? charged;
}

function StatsFooter({ t }: { t: Turn }) {
  const s = statsOf(t);
  const all = allVersionsTotal(t);
  const go = goBill(t.rounds);
  return (
    <footer className="turn-stats" aria-label="Turn statistics">
      {t.model && <span className="model" title="Model reported by the provider">{t.model}</span>}
      <Stat label="context" value={fmtTokens(s.contextTokens)} title="Prompt tokens of the final narration request (not the small media request)" />
      <Stat label="out" value={fmtTokens(s.completionTokens)} title="Completion tokens" />
      <Stat label="cache" value={fmtPct(s.cacheRatio)} title={s.cachedTokens !== null ? `${s.cachedTokens.toLocaleString('en-US')} cached prompt tokens` : 'Cache use not reported'} />
      <Stat label="cost" value={fmtUsd(s.costUsd)} title="Cost in US dollars; unknown if the provider did not report a USD amount." />
      {go?.month != null && <Stat label="Go" value={`${ofFiveHours(go.month)} of the 5-hour limit`} title="How much of your OpenCode subscription this reply used." />}
      {go?.balance && <span className="stat">Paid with your OpenCode balance</span>}
      {all && <Stat label="all versions" value={fmtTotal(all)} title="Everything spent on every version of this reply, including discarded ones" />}
      {t.rounds.some((r) => r.purpose === 'media') && <span className="stat">Includes media selection</span>}
      {t.rounds.some((r) => r.purpose === 'sheets') && <span className="stat">Includes Sheet AI</span>}
    </footer>
  );
}

const noop = () => {};

export const TurnView = memo(function TurnView({
  turn: t, openings, index, latest, busy, retryable, actions, authoredInput = false, presentation = DEFAULT_PRESENTATION,
  revealFrom, revealDock, onRevealDone = noop, onRevealProgress = noop, revealKey, streaming, round, activity, pending = false,
  editable = true, rewindable = true, branchable = true, reducedMotion = false, customMenus,
  sheetUpdate, sheetUpdating = false, sheetPendingCount = 0,
  onCancelSheetUpdate, onRunSheetUpdate, onUndoSheetChanges, onApplyReviewSheets, onDiscardReviewSheets,
}: Props) {
  // A turn holds two messages, the player's input and the reply; each opens its own menu and its own editor.
  const [editing, setEditing] = useState<MessagePart | null>(null);
  const playerInput = t.kind === 'action' ? t.input : '';
  const [input, setInput] = useState(playerInput);
  const [narration, setNarration] = useState(t.narration);
  const [guiding, setGuiding] = useState(false);
  const [guidance, setGuidance] = useState('');
  const [menuOpen, setMenuOpen] = useState<MessagePart | null>(null);
  const [usageModalOpen, setUsageModalOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'instant' : 'smooth' });
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!articleRef.current?.contains(target)) setMenuOpen(null);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menuOpen, reducedMotion]);
  // Horizontal swipe on the latest reply moves between alternatives that already exist (never generates).
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const reasoning = reasoningOf(t);
  const swipes = t.swipes?.length ?? 0;
  const si = Math.min(t.swipeIndex ?? 0, Math.max(0, swipes - 1));
  const swipe = t.swipes?.[si];
  const openingTitle = swipe?.openingId && openings?.find((o) => o.id === swipe.openingId)?.title;
  const authorLabel = t.kind === 'opening' && swipe?.source === 'author'
    ? openingTitle ? `Authored opening · ${openingTitle}` : 'Authored opening'
    : 'written by you';
  const generated = t.source !== 'author';
  const canRegen = retryable && !busy;
  const cut = latest && !pending && t.narration ? cutReason(t) : null;
  const stats = statsOf(t);

  // With its reply deleted, the input is the only message left in the turn.
  const mainPart: MessagePart = t.narration || !playerInput ? 'reply' : 'input';
  const toggleMenu = (part: MessagePart) => setMenuOpen((open) => (open === part ? null : part));
  const startEdit = (part: MessagePart) => {
    setInput(playerInput);
    setNarration(t.narration);
    setEditing(part);
    setMenuOpen(null);
  };
  const saveEdit = () => {
    const patch: { input?: string; narration?: string } = {};
    if (editing === 'input' && input.trim() && input !== t.input) patch.input = input;
    if (editing === 'reply' && narration.trim() && narration !== t.narration) patch.narration = narration;
    if (Object.keys(patch).length) actions.edit(patch);
    setEditing(null);
  };
  const submitGuidance = () => {
    const g = guidance.trim();
    if (!g) return;
    void actions.retry(g).then((done) => { if (!done) { setGuidance(g); setGuiding(true); } });
    setGuiding(false);
    setGuidance('');
  };

  const items = (part: MessagePart) => {
    const item = (label: string, fn: () => void, opts: { disabled?: boolean; danger?: boolean } = {}) => (
      <button
        key={label}
        type="button"
        className={`ghost${opts.danger ? ' danger-text' : ''}`}
        disabled={opts.disabled}
        onClick={() => {
          setMenuOpen(null);
          fn();
        }}
      >
        {label}
      </button>
    );
    return [
      item('Edit', () => startEdit(part), { disabled: busy || !editable }),
      item(latest ? 'Retry' : 'Retry from here', () => void actions.retry(''), { disabled: !canRegen }),
      ...(part === 'reply' ? [item('Retry with guidance…', () => setGuiding(true), { disabled: !canRegen })] : []),
      ...(actions.branch ? [item('New playthrough from here', () => actions.branch?.(), { disabled: busy || !branchable })] : []),
      item('Delete message', () => actions.deleteMessage(part), { disabled: busy || !editable, danger: true }),
      item('Delete from here', () => actions.deleteFrom(part), { disabled: busy || !rewindable, danger: true }),
    ];
  };
  const menu = (part: MessagePart) => menuOpen === part && !pending && !editing && (
    <div ref={menuRef} id={`turn-menu-${t.id}`} className={`message-menu${part === 'input' ? ' input-menu' : ''}`} role="group"
      aria-label={part === 'input' ? `Actions for your message in turn ${index + 1}` : `Message actions for turn ${index + 1}`}>
      <div className="message-menu-buttons">{items(part)}</div>
      {!editable && <p className="hint">This turn is already in a chapter. To edit it, delete that chapter and any later ones under Memory in story settings.</p>}
      {editable && !retryable && <p className="hint">Retry is unavailable because the pre-turn state is no longer retained. Editing and deleting its text remain available.</p>}
    </div>
  );
  const editKeys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveEdit(); }
    if (e.key === 'Escape') setEditing(null);
  };
  const editButtons = (empty: boolean, hint: string) => <>
    <p className="hint">{hint}</p>
    <div className="row tight">
      <button type="button" disabled={empty} onClick={saveEdit}>Save edit</button>
      <button type="button" className="ghost" onClick={() => setEditing(null)}>Cancel</button>
    </div>
  </>;

  return (
    <article ref={articleRef} className={`turn${latest ? ' latest' : ''}${editing ? ' editing' : ''}${pending ? ' pending-turn' : ''}${menuOpen || usageModalOpen ? ' menu-open' : ''}`} aria-label={`Turn ${index + 1}`}
      tabIndex={pending ? undefined : 0}
      onTouchStart={(event) => {
        const touch = event.touches[0];
        swipeStart.current = latest && swipes > 1 && !editing && !pending && touch ? { x: touch.clientX, y: touch.clientY } : null;
      }}
      onTouchEnd={(event) => {
        const start = swipeStart.current;
        const touch = event.changedTouches[0];
        swipeStart.current = null;
        if (!start || !touch || busy) return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
        if (dx < 0 && si < swipes - 1) actions.swipe(si + 1);
        if (dx > 0 && si > 0) actions.swipe(si - 1);
      }}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (pending || editing || target.closest('button') || window.getSelection()?.toString()) return;
        if (target.closest('.you')) toggleMenu('input');
        else if (target.closest('.prose')) toggleMenu('reply');
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setMenuOpen(null);
        const own = event.target === event.currentTarget;
        const onInput = (event.target as HTMLElement).classList.contains('you');
        if (!pending && (own || onInput) && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggleMenu(onInput ? 'input' : mainPart); }
      }}>
      {editing === 'input' ? (
        <div className="turn-edit">
          <label className="field">
            <span>Your input</span>
            <textarea autoFocus rows={Math.min(10, Math.max(2, Math.ceil(input.length / 80)))} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={editKeys} />
          </label>
          {editButtons(!input.trim(), 'The reply stays as it is. Use Retry to get a new one for the edited message.')}
        </div>
      ) : (playerInput || t.panelPills || t.fateRoll) && (
        <p className={authoredInput ? 'you authored' : 'you'} tabIndex={pending ? undefined : 0}>
          {playerInput}
          {t.fateRoll && (
            <span className={`turn-fate tier-${t.fateRoll.tier}`}>
              Fate d20: {t.fateRoll.roll} · {t.fateRoll.label}
            </span>
          )}
          {t.panelPills && (
            <span style={{ display: 'block', marginTop: playerInput ? 6 : 0, paddingTop: playerInput ? 6 : 0, borderTop: playerInput ? '1px solid var(--line-strong)' : undefined, fontSize: '0.84em', color: 'var(--amber2)' }}>
              {t.panelPills}
            </span>
          )}
        </p>
      )}
      {menu('input')}
      {editing === 'reply' ? (
        <div className="turn-edit">
          <label className="field">
            <span>Narration</span>
            <textarea
              autoFocus
              rows={Math.min(16, Math.max(5, Math.ceil(narration.length / 80)))}
              value={narration}
              onChange={(e) => setNarration(e.target.value)}
              onKeyDown={editKeys}
            />
          </label>
          {editButtons(!narration.trim(), `Editing changes the text only. The story context stays as it is.${narratorNotes(narration) ? ' The text between <notes> and </notes> is the narrator\'s private plan; the reader hides it.' : ''}`)}
        </div>
      ) : (
        <>
          {pending && activity && <p className="hint" role="status">{streaming && round !== undefined
            ? `Round ${round + 1} · live preview` : 'Turn preview · not saved yet'}</p>}
          {reasoning && (() => {
            const rt = reasoningTokenCount(t, reasoning);
            return (
              <details className="turn-disclosure reasoning" open={presentation.expandReasoning || undefined}>
                <summary title={rt.estimated ? 'Estimated reasoning tokens (exact count not reported by provider)' : 'Reasoning tokens reported by the provider'}>
                  <span aria-hidden="true">✧</span> Reasoning <span className="muted">· {rt.estimated ? '~' : ''}{rt.count.toLocaleString('en-US')} {rt.count === 1 ? 'token' : 'tokens'}</span>
                </summary>
                <div className="reasoning-body">{reasoning}</div>
              </details>
            );
          })()}
          <TurnOutcomes activity={pending ? activity : undefined}
            receipts={pending ? undefined : swipe ? swipe.receipts : t.receipts} rolls={pending ? undefined : t.playerRolls} />
          {t.narration || pending
            ? (!pending && isNotesOnlyReply(t.narration)
                ? <p className="warn" role="status">The model returned only private narrator notes and no visible narration. Use Retry to generate a scene without revealing private notes.</p>
                : <Narration key={revealKey ?? 'saved'} text={visibleNarration(t.narration, streaming)} from={revealFrom} dock={revealDock} speed={presentation.wordsPerMinute} onDone={onRevealDone} onProgress={onRevealProgress} streaming={streaming} customMenus={customMenus} />)
            : <p className="hint reply-deleted">Reply deleted. Your message was kept: Retry writes a new reply for it.</p>}
          {cut && (
            <p className="warn" role="status">
              <b>Reply cut.</b> {cut} Extend continues it from here.{' '}
              <button type="button" className="ghost small-btn" style={{ minHeight: 44 }} disabled={busy || !editable} onClick={actions.extend}>Extend this reply</button>
            </p>
          )}
          {!pending && <OutcomeChips receipts={swipe ? swipe.receipts : t.receipts} />}
          {!pending && (() => {
            const rec = sheetUpdate ?? (swipe ? swipe.sheetUpdate : t.sheetUpdate);
            const appliedChanges = (rec?.changes ?? []).filter((c) => ['added', 'changed', 'removed', 'created', 'moved'].includes(c.result) && !c.undone);
            // Function results already show their own chips above.
            const shown = (swipe ? swipe.receipts : t.receipts)?.some((r) => r.changes?.length);
            const pills = (shown ? [] : appliedChanges.slice(0, 3)).map((c) =>
              c.result === 'created' ? `+ ${c.sheetName}`
                : c.result === 'added' ? `+ ${(c.after ?? '').slice(0, 32)}`
                : c.result === 'removed' ? `− ${(c.before ?? '').slice(0, 32)}`
                : `${(c.before ?? '').slice(0, 22)} → ${(c.after ?? '').slice(0, 22)}`,
            );
            if (sheetUpdating) {
              return (
                <details className="turn-metrics" style={{ marginTop: 8 }}>
                  <summary><span>Updating sheets…</span></summary>
                  {onCancelSheetUpdate && <button type="button" className="ghost small-btn" onClick={onCancelSheetUpdate}>Cancel</button>}
                </details>
              );
            }
            if (rec?.status === 'review') {
              return (
                <div className="card stack tight" style={{ marginTop: 8 }} role="alert">
                  <strong>Sheet changes need your review ({rec.changes.length})</strong>
                  <p className="hint">More than half of a sheet would be removed. Inspect all proposed changes before applying — manual edits to untouched fields are preserved.</p>
                  <div className="stack tight" style={{ maxHeight: 220, overflowY: 'auto' }}>
                    {rec.changes.map((c) => (
                      <div key={c.id} className="hint">{c.sheetName}: {c.result} {c.before ?? ''} {c.after ? `→ ${c.after}` : ''}</div>
                    ))}
                  </div>
                  <div className="row tight">
                    {onApplyReviewSheets && <button type="button" className="small-btn" disabled={busy} onClick={() => onApplyReviewSheets(t.id)}>Apply</button>}
                    {onDiscardReviewSheets && <button type="button" className="ghost small-btn" disabled={busy} onClick={() => onDiscardReviewSheets(t.id)}>Discard</button>}
                  </div>
                </div>
              );
            }
            if (rec?.status === 'failed') {
              return (
                <details className="turn-metrics" style={{ marginTop: 8 }}>
                  <summary>
                    <span style={{ color: 'var(--danger)' }}>Sheets not updated</span>
                    {latest && onRunSheetUpdate && (
                      <button type="button" className="ghost small-btn" style={{ marginLeft: 8 }} onClick={(e) => { e.preventDefault(); onRunSheetUpdate(); }}>Try again</button>
                    )}
                  </summary>
                  <p className="hint">{rec.error || 'The sheet model could not update this reply.'}</p>
                </details>
              );
            }
            if (appliedChanges.length > 0) {
              const cost = rec?.usage ? usdOf(rec.usage) : null;
              return (
                <details className="turn-metrics" style={{ marginTop: 8 }}>
                  <summary>
                    <span>{appliedChanges.length} sheet {appliedChanges.length === 1 ? 'change' : 'changes'}</span>
                    {pills.map((p, idx) => <span key={idx} className="tag" style={{ marginLeft: 6 }}>{p}</span>)}
                  </summary>
                  <div className="stack tight" style={{ paddingTop: 6 }}>
                    {appliedChanges.map((c) => (
                      <p key={c.id} className="hint" style={{ overflowWrap: 'anywhere' }}>
                        <strong>{c.sheetName}</strong> · {c.result === 'created' ? 'New sheet' : c.before && c.after ? `${c.before} → ${c.after}` : c.result === 'removed' ? `− ${c.before}` : c.after ? `+ ${c.after}` : c.before ?? c.result}
                      </p>
                    ))}
                    <div className="row tight wrap">
                      {rec?.usage && (
                        <span className="hint">
                          Sheet update · {fmtTokens(rec.usage.promptTokens)} tokens in · {fmtTokens(rec.usage.completionTokens)} out · {costText([{ usage: rec.usage }], fmtUsd(cost))}
                        </span>
                      )}
                      {onUndoSheetChanges && (
                        <button type="button" className="ghost small-btn sheet-undo" disabled={busy}
                          title="Undo the sheet changes from this reply"
                          onClick={() => onUndoSheetChanges(t.id, appliedChanges.map((c) => c.id))}>
                          {appliedChanges.length === 1 ? 'Undo' : 'Undo all'}
                        </button>
                      )}
                    </div>
                  </div>
                </details>
              );
            }
            if (latest && sheetPendingCount > 0 && onRunSheetUpdate) {
              return (
                <div className="row tight" style={{ marginTop: 8, alignItems: 'center' }}>
                  <span className="hint">Sheets: {sheetPendingCount} {sheetPendingCount === 1 ? 'reply' : 'replies'} waiting</span>
                  <button type="button" className="ghost small-btn" onClick={onRunSheetUpdate}>Update now</button>
                </div>
              );
            }
            if (latest && rec?.status === 'no_changes') {
              return <p className="hint" style={{ marginTop: 6, opacity: 0.72 }}>No sheet changes</p>;
            }
            return null;
          })()}
        </>
      )}

      {guiding && (
        <form
          className="guide-form"
          onSubmit={(e) => {
            e.preventDefault();
            submitGuidance();
          }}
        >
          <label className="sr" htmlFor={`guide-${t.id}`}>Guidance for the retry</label>
          <input
            id={`guide-${t.id}`}
            autoFocus
            value={guidance}
            placeholder="How should the retry differ? e.g. more dialogue, she refuses, slower pacing"
            onChange={(e) => setGuidance(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setGuiding(false)}
          />
          <button type="submit" disabled={!guidance.trim() || busy}>Retry+</button>
          <button type="button" className="ghost" onClick={() => setGuiding(false)}>Cancel</button>
        </form>
      )}

      {pending && !activity && <p className="hint live-label">{streaming ? 'Receiving reply…' : 'Reply received · finishing this turn…'}</p>}
      {!editing && !pending && (
        <div className="turn-foot">
          {!generated && <footer className="turn-stats"><span className="stat">{authorLabel}</span></footer>}
          {hasModelRequests(t) && <details className="turn-metrics">
            <summary><span>{fmtTokens(stats.contextTokens)} ctx</span><span>{fmtPct(stats.cacheRatio)} cache</span><span>{costText(t.rounds, stats.costUsd === null ? 'cost unknown' : fmtUsd(stats.costUsd))}</span></summary>
            <div className="row tight" style={{ alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
              <StatsFooter t={t} />
              <button type="button" className="ghost small-btn" onClick={() => setUsageModalOpen(true)}>Usage details</button>
            </div>
            {t.media && <p className={t.media.status === 'error' ? 'warn' : 'hint'}>Visual picker: {t.media.message}</p>}
            {t.rounds.map((r, i) => <p key={i} className="hint">{r.purpose === 'media' ? 'Media' : r.purpose === 'sheets' ? 'Sheet AI' : 'Narration'} · {r.model || t.model || 'unknown model'} · {fmtTokens(r.usage?.promptTokens ?? null)} in / {fmtTokens(r.usage?.completionTokens ?? null)} out{typeof r.usage?.reasoningTokens === 'number' ? ` (${fmtTokens(r.usage.reasoningTokens)} reasoning)` : ''} · {costText([r], fmtUsd(usdOf(r.usage)))}</p>)}
          </details>}
          <div className="turn-actions" role="toolbar" aria-label={`Actions for turn ${index + 1}`}>
            {swipes > 1 && latest && (
              <span className="swipes" aria-label={`Alternative ${si + 1} of ${swipes}`}>
                <button type="button" className="icon-btn" aria-label="Previous alternative" disabled={busy || si === 0} onClick={() => actions.swipe(si - 1)}>‹</button>
                <span className="swipe-n">{si + 1}/{swipes}</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={si === swipes - 1 ? 'Generate another alternative' : 'Next alternative'}
                  disabled={busy || (si === swipes - 1 && !canRegen)}
                  onClick={() => (si === swipes - 1 ? void actions.retry('') : actions.swipe(si + 1))}
                >
                  ›
                </button>
              </span>
            )}
            {latest && generated && (
              <span>
                <button type="button" className="ghost sm" disabled={!canRegen} onClick={() => void actions.retry('')} title="Generate another version of this reply">↻ Retry</button>
              </span>
            )}
            {latest && (
              <button type="button" className="ghost sm" disabled={busy || !editable || !t.narration} onClick={actions.extend} title="Add more narration to this reply">Extend</button>
            )}
            <button type="button" className="ghost sm" aria-label={`More actions for turn ${index + 1}`} aria-expanded={menuOpen === mainPart} aria-controls={`turn-menu-${t.id}`} onClick={() => toggleMenu(mainPart)}>⋯</button>
          </div>
        </div>
      )}
      {menu('reply')}
      {usageModalOpen && (
        <UsageDetailsModal
          turn={t}
          sheetUpdate={sheetUpdate}
          onClose={() => setUsageModalOpen(false)}
        />
      )}
    </article>
  );
});
