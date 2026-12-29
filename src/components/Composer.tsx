import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { PresentationSettings, SceneDirection, Story } from '../core/types.ts';
import type { ImpersonateMode, ImpersonateOption } from '../core/impersonate.ts';
import { composerPlaceholder, presetOf, styleOf } from '../core/playStyle.ts';
import { oocInput } from '../core/actions.ts';
import { liveFrom } from '../core/prompts.ts';
import { defaultPlay } from '../core/defaults.ts';
import { fmtUsd } from '../core/spend.ts';
import { computeNetPanelDiff, formatPanelPills, getProtagonistSheet, hasNetPanelDiff, replayPanelActions } from '../core/panelActions.ts';
import { isPackEnabled, resolveStoryPacks } from '../core/packs.ts';
import { ProtagonistHud } from './ProtagonistHud.tsx';
import { Icon } from './icons.tsx';
import { WithLinks } from './common.tsx';
import { useBack } from './useBack.ts';

export interface ImpersonateMenuState {
  open: boolean;
  mode: ImpersonateMode;
  loading: boolean;
  phase: 'thinking' | 'drafting' | null;
  options: ImpersonateOption[];
  error: string | null;
  costUsd: number | null;
}

export interface ComposerHandle {
  getDraft(): string;
  setDraft(text: string): void;
  clearIfMatches(submitted: string): void;
  /** Another story, or a new version of this one, with the text that was being written in it. */
  resetForStory(draft: string): void;
  focus(): void;
}

interface ComposerProps {
  ref?: Ref<ComposerHandle>;
  story: Story;
  presentation: PresentationSettings;
  busy: boolean;
  /** What was being written in this story when its reader closed. */
  savedDraft: string;
  onDraft: (text: string) => void;
  blockedTurn: boolean;
  sceneMode: boolean;
  error: string | null;
  onOpenConnection: () => void;
  retryableLast: boolean;
  /** True when the Protagonist Panel is currently open (hides redundant compact HUD strip). */
  characterPanelOpen: boolean;
  /** Non-null when user clicked Send while Sheet AI is still finishing (ACT-3: 8s wait + Send now). */
  waitingForSheetUpdate?: { onSendNow: () => void } | null;
  impersonate: ImpersonateMenuState;
  fateArmed?: boolean;
  onToggleFate?: () => void;
  onPlotNudge?: () => void;
  onSend: (text: string) => void;
  onSendOoc: (oocText: string, rawDraft: string) => void;
  onContinue: () => void;
  onImpersonate: () => void;
  onImpersonateMode?: (mode: ImpersonateMode) => void;
  onRegenerateImpersonate: () => void;
  onCloseImpersonate: () => void;
  /** Rewrites the latest reply: plainly without text, or with the draft as guidance. */
  onRetry: (guidance: string) => void;
  onEraseLast: () => void;
  onStop: () => void;
  onOpenMenu: () => void;
  onToggleCharacterPanel: () => void;
  onOpenGallery: () => void;
  onOpenMemory: () => void;
  onOpenInspector: () => void;
  onSetSceneDirection?: (dir: SceneDirection | null) => void;
}

/**
 * Isolated composer holding `draft` locally so typing never re-renders the transcript or Scene.
 */
export function Composer({
  ref,
  story,
  presentation,
  busy,
  savedDraft,
  onDraft,
  blockedTurn,
  sceneMode,
  error,
  onOpenConnection,
  retryableLast,
  characterPanelOpen,
  waitingForSheetUpdate,
  impersonate,
  fateArmed = false,
  onToggleFate,
  onPlotNudge,
  onSend,
  onSendOoc,
  onContinue,
  onImpersonate,
  onImpersonateMode,
  onRegenerateImpersonate,
  onCloseImpersonate,
  onRetry,
  onEraseLast,
  onStop,
  onOpenMenu,
  onToggleCharacterPanel,
  onOpenGallery,
  onOpenMemory,
  onOpenInspector,
  onSetSceneDirection,
}: ComposerProps) {
  const [draft, showDraft] = useState(savedDraft);
  const keepDraft = useRef(onDraft);
  keepDraft.current = onDraft;
  /** The text is also kept outside, because this component goes away when the Library opens. */
  const setDraft = (text: string) => { showDraft(text); keepDraft.current(text); };
  const [expandedInput, setExpandedInput] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const commandsButton = useRef<HTMLButtonElement>(null);
  const commandList = useRef<HTMLDivElement>(null);
  const [directionOpen, setDirectionOpen] = useState(false);
  const [dirText, setDirText] = useState(story.sceneDirection?.text ?? '');
  const [dirScope, setDirScope] = useState<'next_turn' | 'scene'>(story.sceneDirection?.scope ?? 'next_turn');
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const draftValRef = useRef(draft);
  draftValRef.current = draft;

  useImperativeHandle(ref, () => ({
    getDraft: () => draftValRef.current,
    setDraft,
    clearIfMatches: (submitted: string) => { if (draftValRef.current.trim() === submitted.trim()) setDraft(''); },
    resetForStory: (text: string) => {
      showDraft(text);
      setCommandsOpen(false);
      setDirectionOpen(false);
      setDirText('');
      setDirScope('next_turn');
    },
    focus: () => draftRef.current?.focus(),
  }), []);

  useEffect(() => {
    const input = draftRef.current;
    if (input) {
      input.style.height = 'auto';
      input.style.height = `${expandedInput ? 220 : Math.min(110, input.scrollHeight)}px`;
    }
  }, [draft, story.id, expandedInput]);

  useEffect(() => {
    if (!commandsOpen) return;
    commandList.current?.querySelector('button')?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (!el?.closest('.command-list, [aria-controls="command-list"]')) setCommandsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setCommandsOpen(false);
      commandsButton.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKey);
    };
  }, [commandsOpen]);

  useEffect(() => {
    if (!impersonate.open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseImpersonate(); };
    // Keep scrolling/reading the transcript safe while generating; dismiss on outside click once settled.
    const outside = (e: PointerEvent) => {
      if (impersonate.loading) return;
      const el = e.target as Element | null;
      if (!el?.closest('.impersonate-menu, [aria-controls="impersonate-menu"]')) onCloseImpersonate();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', outside);
    };
  }, [impersonate.open, impersonate.loading, onCloseImpersonate]);
  useBack(commandsOpen, () => setCommandsOpen(false));
  useBack(impersonate.open, onCloseImpersonate);

  const pickImpersonateOption = (text: string) => {
    setDraft(text);
    onCloseImpersonate();
    requestAnimationFrame(() => {
      const input = draftRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(text.length, text.length);
    });
  };

  const last = story.turns[story.turns.length - 1];
  const sheetsOn = story.sheets?.settings.enabled === true;
  const impersonateOn = isPackEnabled(story, 'impersonate');
  const activePacksCount = Object.values(resolveStoryPacks(story)).filter(Boolean).length;
  const play = story.play ?? defaultPlay(false);
  const styleLabel = presetOf(styleOf(play))?.label ?? 'Custom';
  const modeMeta = `${styleLabel} · ${activePacksCount} packs`;

  // Pending protagonist panel changes count + send-without-text eligibility (PAN-19, PAN-20)
  const heroHit = sheetsOn ? getProtagonistSheet(story) : null;
  const pendingActions = story.sheets?.pendingActions ?? [];
  const pendingCount = (() => {
    if (!heroHit || !pendingActions.length) return 0;
    const played = replayPanelActions(heroHit.sheet.text, pendingActions).text;
    const diff = computeNetPanelDiff(heroHit.sheet.text, played);
    return hasNetPanelDiff(diff) ? formatPanelPills(diff).length : 0;
  })();
  const canSendChangesOnly = pendingCount > 0 && story.sheets?.settings.narrate !== false;

  const guided = !!draft.trim();
  const canSend = (!!draft.trim() || canSendChangesOnly) && !blockedTurn;
  const sendKeys = presentation.sendOnEnter ? 'Enter' : 'Ctrl + Enter';
  const send = () => {
    const text = draft.trim();
    if ((!text && !canSendChangesOnly) || busy) return;
    onSend(text);
    setCommandsOpen(false);
  };

  const sendOoc = () => {
    if (busy) return;
    const text = oocInput(draft);
    if (text) onSendOoc(text, draft);
  };

  const wrapDraft = (before: string, after = before) => {
    const input = draftRef.current;
    const start = input?.selectionStart ?? draft.length;
    const end = input?.selectionEnd ?? start;
    setDraft(draft.slice(0, start) + before + draft.slice(start, end) + after + draft.slice(end));
    requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(start + before.length, end + before.length); });
    setCommandsOpen(false);
  };

  return (
    <div className={`director${expandedInput ? ' expanded' : ''}`} inert={sceneMode}>
      {error && (
        <p className="warn" role="alert">
          <WithLinks text={error} />
          {error.includes('Settings → Connection') && <button type="button" className="ghost" onClick={onOpenConnection}>Open connection settings</button>}
        </p>
      )}
      {blockedTurn && <p className="warn" role="alert">The turn template has no {'{{input}}'} placeholder. Fix it in Settings → Writing → Custom prompts.</p>}
      {waitingForSheetUpdate && (
        <div className="row tight" role="status" style={{ alignItems: 'center', justifyContent: 'space-between', padding: '4px 8px', borderRadius: 8, background: 'var(--ink3)', border: '1px solid var(--line)' }}>
          <span className="hint">Finishing the sheet update…</span>
          <button type="button" className="ghost small-btn" onClick={waitingForSheetUpdate.onSendNow}>Send now</button>
        </div>
      )}
      {sheetsOn && !characterPanelOpen && presentation.showHud !== false && (
        <ProtagonistHud story={story} onOpen={() => onToggleCharacterPanel()} />
      )}
      {story.sceneDirection?.text && !directionOpen && (
        <div className="row tight direction-reminder" role="status">
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <strong>Scene direction ({story.sceneDirection.scope === 'next_turn' ? 'next reply' : 'until cleared'}):</strong> {story.sceneDirection.text}
          </span>
          <span className="row tight" style={{ flex: 'none' }}>
            <button type="button" className="ghost small-btn" onClick={() => { setDirText(story.sceneDirection?.text ?? ''); setDirScope(story.sceneDirection?.scope ?? 'next_turn'); setDirectionOpen(true); }}>Edit</button>
            <button type="button" className="ghost small-btn" disabled={busy} onClick={() => onSetSceneDirection?.(null)}>Clear</button>
          </span>
        </div>
      )}
      {fateArmed && onToggleFate && (
        <div className="row tight fate-pill" role="status">
          <span><strong>Fate roll armed (d20):</strong> rolls locally when you send to decide a risky attempt.</span>
          <button type="button" className="ghost small-btn" onClick={onToggleFate}>Cancel</button>
        </div>
      )}
      {directionOpen && (
        <div className="card stack tight direction-editor">
          <div className="row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: '.94rem' }}>Temporary scene direction</strong>
            <button type="button" className="ghost small-btn" onClick={() => setDirectionOpen(false)}>Close</button>
          </div>
          <p className="hint">Steers tone, pacing or focus without altering permanent prompts or breaking prompt caching.</p>
          <input
            aria-label="Temporary scene direction"
            autoFocus
            value={dirText}
            maxLength={400}
            placeholder="e.g. Keep tension high; Mara hides her suspicion until asked directly."
            onChange={(e) => setDirText(e.target.value)}
          />
          <div className="row tight wrap" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div className="row tight">
              <label className="check" style={{ fontSize: '0.78rem' }}><input type="radio" name="dir-scope" checked={dirScope === 'next_turn'} onChange={() => setDirScope('next_turn')} /> Next reply only</label>
              <label className="check" style={{ fontSize: '0.78rem' }}><input type="radio" name="dir-scope" checked={dirScope === 'scene'} onChange={() => setDirScope('scene')} /> Until cleared</label>
            </div>
            <div className="row tight">
              {story.sceneDirection && <button type="button" className="ghost small-btn" disabled={busy} onClick={() => { onSetSceneDirection?.(null); setDirText(''); setDirectionOpen(false); }}>Clear</button>}
              <button
                type="button"
                className="small-btn"
                disabled={busy || !dirText.trim()}
                onClick={() => { onSetSceneDirection?.({ text: dirText.trim(), scope: dirScope }); setDirectionOpen(false); }}
              >
                Apply direction
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="composer-toolbar" role="toolbar" aria-label="Story shortcuts">
        <button type="button" className="ghost composer-settings" aria-label="Story settings" title="Story settings" disabled={busy} onClick={onOpenMenu}><Icon kind="settings" size={18} /></button>
        {sheetsOn && (
          <button type="button" className="ghost" aria-label="Character" title="Character" disabled={busy} aria-expanded={characterPanelOpen} onClick={onToggleCharacterPanel}>
            <Icon kind="users" size={17} /><span>Character</span>
          </button>
        )}
        <button type="button" className="ghost continue-btn" disabled={busy || blockedTurn || !last} title={story.play?.continueControl === 'world' ? 'Advance the world without acting for your protagonist' : 'Let the narrator choose what your protagonist does next'} onClick={onContinue}><Icon kind="next" size={16} />Continue</button>
        {impersonateOn && (
          <button type="button" className="ghost" aria-label="Impersonate" disabled={busy || blockedTurn || !last} aria-expanded={impersonate.open} aria-controls="impersonate-menu" title="Suggest 3 editable protagonist actions or scene pivots before sending" onClick={() => { setCommandsOpen(false); onImpersonate(); }}><Icon kind="writing" size={16} /><span>Impersonate</span></button>
        )}
        {story.play?.fateRoll && onToggleFate && (
          <button type="button" className={fateArmed ? 'fate-btn armed' : 'ghost fate-btn'} disabled={busy || blockedTurn} aria-pressed={fateArmed} title="Arm a local d20 fate roll for your next risky action" onClick={onToggleFate}><span>{fateArmed ? 'd20 armed' : 'Fate d20'}</span></button>
        )}
        <button type="button" className="ghost" disabled={busy || !retryableLast} aria-label={guided ? 'Retry + with your text' : 'Retry last reply'} title={guided ? 'Rewrite the same scene with the changes you typed; your last message goes with it' : 'Write the last reply again. Type what to change first to turn this into Retry +'} onClick={() => onRetry(draft.trim())}><Icon kind="retry" size={16} /><span>Retry</span>{guided && ' +'}</button>
        <button type="button" className="ghost" disabled={busy || !draft.trim()} title="Send the current draft as [OOC: your direction]" onClick={sendOoc}>OOC</button>
        <button type="button" className="ghost" disabled={busy || !last || story.turns.length <= liveFrom(story)} title="Delete the latest message: first the reply, then your own" aria-label="Erase last message" onClick={onEraseLast}><Icon kind="erase" size={16} /><span>Erase</span></button>
      </div>
      {commandsOpen && <div className="command-list" id="command-list" ref={commandList}
        onBlur={(e) => {
          if (e.relatedTarget && e.relatedTarget !== commandsButton.current && !e.currentTarget.contains(e.relatedTarget)) setCommandsOpen(false);
        }}
        onClick={() => commandsButton.current?.focus({ preventScroll: true })}>
        {onSetSceneDirection && (
          <button type="button" onClick={() => { setDirText(story.sceneDirection?.text ?? ''); setDirScope(story.sceneDirection?.scope ?? 'next_turn'); setDirectionOpen(true); setCommandsOpen(false); }}>
            Scene direction…
          </button>
        )}
        {onPlotNudge && (
          <button type="button" onClick={() => { onPlotNudge(); setCommandsOpen(false); }}>
            Plot nudge (next reply)
          </button>
        )}
        {onToggleFate && (
          <button type="button" onClick={() => { onToggleFate(); setCommandsOpen(false); }}>
            {fateArmed ? 'Disarm fate roll (d20)' : 'Roll fate (d20) next turn'}
          </button>
        )}
        <button type="button" onClick={() => { onOpenGallery(); setCommandsOpen(false); }}>Gallery</button>
        <button type="button" onClick={() => { onOpenMemory(); setCommandsOpen(false); }}>Chapters and memory</button>
        <button type="button" onClick={() => { onOpenInspector(); setCommandsOpen(false); }}>Inspect request</button>
        <button type="button" disabled={!draft.trim()} onClick={() => { sendOoc(); setCommandsOpen(false); }}>Send OOC direction</button>
      </div>}
      {impersonate.open && (
        <section className="impersonate-menu" id="impersonate-menu" aria-label="Impersonate suggestions">
          <div className="impersonate-head">
            <div className="impersonate-title">
              <Icon kind="writing" size={16} />
              <strong>{impersonate.mode === 'pivots' ? 'Scene pivots' : 'Impersonate'}</strong>
              {onImpersonateMode && (
                <div className="impersonate-tabs" role="tablist" aria-label="Suggestion type">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={impersonate.mode === 'protagonist'}
                    className={impersonate.mode === 'protagonist' ? 'impersonate-tab active' : 'impersonate-tab'}
                    disabled={busy}
                    onClick={() => { if (impersonate.mode !== 'protagonist') onImpersonateMode('protagonist'); }}
                  >
                    Protagonist
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={impersonate.mode === 'pivots'}
                    className={impersonate.mode === 'pivots' ? 'impersonate-tab active' : 'impersonate-tab'}
                    disabled={busy}
                    onClick={() => { if (impersonate.mode !== 'pivots') onImpersonateMode('pivots'); }}
                  >
                    Scene pivots
                  </button>
                </div>
              )}
              <span className="impersonate-sub">
                {impersonate.loading
                  ? (impersonate.phase === 'drafting' ? 'Drafting 3 options…' : 'Thinking…')
                  : impersonate.error
                    ? 'Could not generate options'
                    : impersonate.mode === 'pivots'
                      ? 'Pick a direction to steer the world'
                      : 'Pick one to edit, or close to skip'}
              </span>
            </div>
            <div className="impersonate-actions">
              {!impersonate.loading && impersonate.costUsd !== null && impersonate.costUsd > 0 && presentation.showCost !== false && (
                <span className="impersonate-cost">{fmtUsd(impersonate.costUsd)}</span>
              )}
              <button
                type="button"
                className="ghost small-btn"
                disabled={busy || impersonate.loading}
                aria-label="Generate 3 new options"
                title="Generate 3 new options"
                onClick={onRegenerateImpersonate}
              >
                ↻ {impersonate.error ? 'Try again' : 'New ideas'}
              </button>
              <button
                type="button"
                className="ghost impersonate-close"
                aria-label={impersonate.loading ? 'Cancel impersonate' : 'Close impersonate menu'}
                title={impersonate.loading ? 'Cancel' : 'Close (Esc)'}
                onClick={onCloseImpersonate}
              >
                ✕
              </button>
            </div>
          </div>
          {impersonate.error && <p className="warn impersonate-error" role="alert"><WithLinks text={impersonate.error} /></p>}
          {impersonate.options.length > 0 && (
            <div className="impersonate-list">
              {impersonate.options.map((opt, idx) => (
                <button
                  key={`${idx}-${opt.label}`}
                  type="button"
                  className="impersonate-option"
                  onClick={() => pickImpersonateOption(opt.text)}
                >
                  <span className="impersonate-option-top">
                    <span className="impersonate-option-num">{idx + 1}</span>
                    <span className="impersonate-option-label">{opt.label}</span>
                    <span className="impersonate-option-use" aria-hidden="true">Use →</span>
                  </span>
                  <span className="impersonate-option-text">{opt.text}</span>
                </button>
              ))}
            </div>
          )}
          {impersonate.loading && (
            <p className="impersonate-status" role="status">
              <span className="quill" aria-hidden="true" />
              {impersonate.options.length > 0
                ? `Writing option ${Math.min(3, impersonate.options.length + 1)} of 3…`
                : impersonate.phase === 'drafting'
                  ? 'Drafting protagonist ideas…'
                  : 'Thinking of 3 directions for your protagonist…'}
            </p>
          )}
        </section>
      )}
      <label className="sr" htmlFor="draft">What do you do, or what happens next?</label>
      <div className="composer-surface">
        <div className="composer-line">
          <textarea
            id="draft"
            ref={draftRef}
            rows={1}
            value={draft}
            placeholder={canSendChangesOnly ? 'Add a message, or send your pending character changes…' : composerPlaceholder(story.play?.protagonistControl ?? 'directed')}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey || (presentation.sendOnEnter && !e.shiftKey))) { e.preventDefault(); send(); } }}
          />
          <div className="format-tools" role="group" aria-label="Writing tools">
            <button type="button" className="format-button" aria-label="Insert quoted dialogue" title="Dialogue" disabled={busy} onClick={() => wrapDraft('"')}><Icon kind="quote" size={17} /></button>
            <button type="button" className="format-button" aria-label="Insert emphasis" title="Emphasis" disabled={busy} onClick={() => wrapDraft('*')}><Icon kind="emphasis" size={17} /></button>
            <button ref={commandsButton} type="button" className="format-button" aria-label="Quick commands" aria-expanded={commandsOpen} aria-controls="command-list" title="Commands" disabled={busy} onClick={() => { if (!commandsOpen && impersonate.open && !impersonate.loading) onCloseImpersonate(); setCommandsOpen(!commandsOpen); }}>/</button>
            <button type="button" className="format-button" aria-label={expandedInput ? 'Collapse input' : 'Expand input'} aria-pressed={expandedInput} title={expandedInput ? 'Collapse input' : 'Expand input'} onClick={() => setExpandedInput(!expandedInput)}><Icon kind={expandedInput ? 'shrink' : 'expand'} size={16} /></button>
            <div className="composer-meta"><span>{modeMeta}</span><span>Visuals {story.play?.media.enabled ? 'on' : 'off'}</span></div>
          </div>
          <div className="send-area">
            {pendingCount > 0 && !busy && (
              <button type="button" className="ghost small-btn" onClick={onToggleCharacterPanel} title="Review pending character panel changes">
                {pendingCount} {pendingCount === 1 ? 'change' : 'changes'}
              </button>
            )}
            {!busy && <span className="send-hint" aria-hidden="true">{sendKeys}</span>}
            {busy
              ? <button type="button" className="danger send-button" onClick={onStop} aria-label="Stop request">■</button>
              : <button type="button" className="send-button" onClick={send} disabled={!canSend} aria-label="Send message" title={`Send (${sendKeys})`}><Icon kind="send" size={22} /></button>}
          </div>
        </div>
      </div>
    </div>
  );
}
