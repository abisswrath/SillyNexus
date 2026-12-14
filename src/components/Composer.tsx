import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { PresentationSettings, Story } from '../core/types.ts';
import { composerPlaceholder, presetOf, styleOf } from '../core/playStyle.ts';
import { oocInput } from '../core/actions.ts';
import { liveFrom } from '../core/prompts.ts';
import { defaultPlay } from '../core/defaults.ts';
import { computeNetPanelDiff, formatPanelPills, getProtagonistSheet, hasNetPanelDiff, replayPanelActions } from '../core/panelActions.ts';
import { ProtagonistHud } from './ProtagonistHud.tsx';

export interface ComposerHandle {
  getDraft(): string;
  setDraft(text: string): void;
  clearIfMatches(submitted: string): void;
  resetForStory(): void;
  focus(): void;
}

interface ComposerProps {
  ref?: Ref<ComposerHandle>;
  story: Story;
  presentation: PresentationSettings;
  busy: boolean;
  blockedTurn: boolean;
  sceneMode: boolean;
  error: string | null;
  retryableLast: boolean;
  /** True when the Protagonist Panel is currently open (hides redundant compact HUD strip). */
  characterPanelOpen: boolean;
  /** Non-null when user clicked Send while Sheet AI is still finishing (ACT-3: 8s wait + Send now). */
  waitingForSheetUpdate?: { onSendNow: () => void } | null;
  onSend: (text: string) => void;
  onSendOoc: (oocText: string, rawDraft: string) => void;
  onContinue: () => void;
  /** Rewrites the latest reply: plainly without text, or with the draft as guidance. */
  onRetry: (guidance: string) => void;
  onEraseLast: () => void;
  onStop: () => void;
  onOpenMenu: () => void;
  onToggleCharacterPanel: () => void;
  onOpenGallery: () => void;
  onOpenMemory: () => void;
  onOpenInspector: () => void;
}

/**
 * Isolated composer holding `draft` locally so typing never re-renders the transcript or Scene.
 */
export function Composer({
  ref,
  story,
  presentation,
  busy,
  blockedTurn,
  sceneMode,
  error,
  retryableLast,
  characterPanelOpen,
  waitingForSheetUpdate,
  onSend,
  onSendOoc,
  onContinue,
  onRetry,
  onEraseLast,
  onStop,
  onOpenMenu,
  onToggleCharacterPanel,
  onOpenGallery,
  onOpenMemory,
  onOpenInspector,
}: ComposerProps) {
  const [draft, setDraft] = useState('');
  const [expandedInput, setExpandedInput] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const draftValRef = useRef(draft);
  draftValRef.current = draft;

  useImperativeHandle(ref, () => ({
    getDraft: () => draftValRef.current,
    setDraft: (text: string) => setDraft(text),
    clearIfMatches: (submitted: string) => setDraft((current) => (current.trim() === submitted.trim() ? '' : current)),
    resetForStory: () => {
      setDraft('');
      setCommandsOpen(false);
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
    const outside = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (!el?.closest('.command-list, [aria-controls="command-list"]')) setCommandsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCommandsOpen(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKey);
    };
  }, [commandsOpen]);

  const last = story.turns[story.turns.length - 1];
  const sheetsOn = story.sheets?.settings.enabled === true;
  const play = story.play ?? defaultPlay(false);
  const styleLabel = presetOf(styleOf(play))?.label ?? 'Custom';
  const modeMeta = sheetsOn ? `${styleLabel} · Sheets` : `${styleLabel} · Narrator only`;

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
      {error && <p className="warn" role="alert">{error}</p>}
      {blockedTurn && <p className="warn" role="alert">The turn template has no {'{{input}}'} placeholder. Fix it in Settings → Overview → Custom prompts.</p>}
      {waitingForSheetUpdate && (
        <div className="row tight" role="status" style={{ alignItems: 'center', justifyContent: 'space-between', padding: '4px 8px', borderRadius: 8, background: 'var(--ink3)', border: '1px solid var(--line)' }}>
          <span className="hint">Finishing the sheet update…</span>
          <button type="button" className="ghost small-btn" onClick={waitingForSheetUpdate.onSendNow}>Send now</button>
        </div>
      )}
      {sheetsOn && !characterPanelOpen && presentation.showHud !== false && (
        <ProtagonistHud story={story} onOpen={() => onToggleCharacterPanel()} />
      )}
      <div className="composer-toolbar" role="toolbar" aria-label="Story shortcuts">
        <button type="button" className="ghost composer-settings" aria-label="Story settings" title="Story settings" disabled={busy} onClick={onOpenMenu}>⚒</button>
        {sheetsOn && (
          <button type="button" className="ghost" disabled={busy} aria-expanded={characterPanelOpen} onClick={onToggleCharacterPanel}>
            Character
          </button>
        )}
        <button type="button" className="ghost" disabled={busy || blockedTurn || !last} title="Start a new turn and let the narrator choose what your protagonist does next" onClick={onContinue}><span aria-hidden="true">✦</span> Continue</button>
        <button type="button" className="ghost" disabled={busy || !retryableLast} aria-label={guided ? 'Retry + with your text' : 'Retry last reply'} title={guided ? 'Rewrite the same scene with the changes you typed; your last message goes with it' : 'Write the last reply again. Type what to change first to turn this into Retry +'} onClick={() => onRetry(draft.trim())}><span aria-hidden="true">↻</span> {guided ? 'Retry +' : 'Retry'}</button>
        <button type="button" className="ghost" disabled={busy || !draft.trim()} title="Send the current draft as [OOC: your direction]" onClick={sendOoc}>OOC</button>
        <button type="button" className="ghost" disabled={busy || !last || story.turns.length <= liveFrom(story)} title="Delete the latest message: first the reply, then your own" aria-label="Erase last message" onClick={onEraseLast}><span aria-hidden="true">⌫</span> Erase</button>
        <span className="toolbar-divider" aria-hidden="true" />
        <button type="button" className="format-button" aria-label="Insert quoted dialogue" title="Dialogue" disabled={busy} onClick={() => wrapDraft('"')}>❞</button>
        <button type="button" className="format-button" aria-label="Insert emphasis" title="Emphasis" disabled={busy} onClick={() => wrapDraft('*')}>✳</button>
        <button type="button" className="format-button" aria-label="Quick commands" aria-expanded={commandsOpen} aria-controls="command-list" title="Commands" disabled={busy} onClick={() => setCommandsOpen(!commandsOpen)}>/</button>
        <button type="button" className="format-button" aria-label={expandedInput ? 'Collapse input' : 'Expand input'} aria-pressed={expandedInput} title={expandedInput ? 'Collapse input' : 'Expand input'} onClick={() => setExpandedInput(!expandedInput)}>⤢</button>
        <div className="composer-meta"><span>{modeMeta}</span><span>Visuals {story.play?.media.enabled ? 'on' : 'off'}</span></div>
      </div>
      {commandsOpen && <div className="command-list" id="command-list">
        <button type="button" onClick={() => { onOpenGallery(); setCommandsOpen(false); }}>Gallery</button>
        <button type="button" onClick={() => { onOpenMemory(); setCommandsOpen(false); }}>Chapters and memory</button>
        <button type="button" onClick={() => { onOpenInspector(); setCommandsOpen(false); }}>Inspect request</button>
        <button type="button" disabled={!draft.trim()} onClick={() => { sendOoc(); setCommandsOpen(false); }}>Send OOC direction</button>
      </div>}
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
          <div className="send-area">
            {pendingCount > 0 && !busy && (
              <button type="button" className="ghost small-btn" onClick={onToggleCharacterPanel} title="Review pending character panel changes">
                {pendingCount} {pendingCount === 1 ? 'change' : 'changes'}
              </button>
            )}
            {busy
              ? <button type="button" className="danger send-button" onClick={onStop} aria-label="Stop request">■</button>
              : <button type="button" className="send-button" onClick={send} disabled={!canSend} aria-label="Send message" title="Send (Ctrl+Enter)">➤</button>}
            <span className="send-hint">Ctrl + Enter</span>
          </div>
        </div>
      </div>
    </div>
  );
}
