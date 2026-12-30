import type { Prompts, Story } from '../core/types.ts';
import { DEFAULT_PROMPTS, FULL_STORYTELLER_PROMPT, PROMPT_LABELS } from '../core/defaults.ts';
import { antiSlopOption } from '../core/playStyle.ts';
import { continueRequest, estimateTokens, isCustomAvoid, resolveAvoidBlock, sheetPrompt, storytellerPrompt, systemPrompt } from '../core/prompts.ts';
import { Field } from './common.tsx';

type Update = (f: (s: Story) => Story) => void;
const ORDER: Array<keyof Prompts> = [
  'system', 'notes', 'narrator', 'avoid', 'control', 'menus', 'reminder', 'notesTurn',
  'context', 'characters', 'codex', 'sheets', 'sheetsTurn', 'panelNarrated', 'panelSettled',
  'sheetUpdate', 'sheetUpdateTurn', 'memory', 'turn', 'state', 'opening', 'advance', 'impersonate', 'continue', 'retry',
  'summary', 'summaryHigh', 'summaryDetailed', 'summaryExtras', 'summaryArc', 'summaryGuidance',
];
const ROWS: Partial<Record<keyof Prompts, number>> = {
  system: 12, narrator: 10, avoid: 8, notes: 8, menus: 10, sheets: 7, sheetUpdate: 14, sheetUpdateTurn: 10,
  impersonate: 6, retry: 5, context: 6, state: 4, summary: 5, summaryHigh: 5, summaryDetailed: 5, summaryExtras: 8, summaryArc: 6,
};

export function PromptsPanel({ story, update }: { story: Story; update: Update }) {
  return (
    <div className="stack">
      <p className="note">The next request uses your current storyteller and character profiles, not their edit history. Editing them can change the cached prefix. Earlier dialogue and chapter summaries are not rewritten. The Inspector shows the exact request.</p>
      <p className="hint">The System and Storyteller prompts can be replaced. Keep them to your story's voice and style: the app already adds its play rules and each Expansion Pack's instructions, so repeating them only costs tokens. Put characters in Cast and the narrator guide switch in Packs.</p>
      <Field label="Title"><input value={story.title} maxLength={200} onChange={(e) => update((s) => ({ ...s, title: e.target.value }))} /></Field>
      <Field label="Premise" hint="Who the protagonist is, the setting, and where the story starts. Sent with every request (cached)."><textarea rows={5} value={story.premise} onChange={(e) => update((s) => ({ ...s, premise: e.target.value }))} /></Field>

      <fieldset className="card stack">
        <legend>Backgrounds &amp; foregrounds</legend>
        <p className="hint">Manage scene art in the Gallery. Backgrounds fill the frame; foreground sprites are shown whole. The visual picker sees labels, never image files. {story.backgrounds.length} backgrounds · {story.foregrounds.length} foregrounds.</p>
      </fieldset>

      {ORDER.map((key) => {
        const isAvoid = key === 'avoid';
        const customAvoid = isAvoid && isCustomAvoid(story);
        const value = isAvoid && !customAvoid ? resolveAvoidBlock(story)
          : key === 'system' ? systemPrompt(story) : key === 'narrator' ? storytellerPrompt(story)
          : key === 'advance' ? continueRequest(story) : key === 'sheets' ? sheetPrompt(story) : story.prompts[key];
        const changed = isAvoid ? customAvoid : story.prompts[key] !== DEFAULT_PROMPTS[key];
        const full = key === 'narrator' && story.prompts.narrator === FULL_STORYTELLER_PROMPT;
        const suffix = full
          ? ' · full preset'
          : isAvoid && !customAvoid
            ? ` · slider (${antiSlopOption(story.play?.antiSlop).shortLabel})`
            : changed
              ? (isAvoid ? ' · edited (overrides slider)' : ' · edited')
              : '';
        return (
          <details key={key} className="prompt-block" open={key === 'narrator' || undefined}>
            <summary>{PROMPT_LABELS[key].label}{suffix}</summary>
            <div className="stack">
            <Field label={PROMPT_LABELS[key].label} hint={key === 'sheets'
              ? 'How the narrator uses current values. The app adds the sheet format and the rules for your selected update mode.'
              : key === 'reminder' && story.play?.minimalReminder
                ? 'Not sent now: Minimal reminder is on in Writing and replaces this text.'
                : PROMPT_LABELS[key].hint}>
              <textarea
                className="mono"
                rows={ROWS[key] ?? 3}
                value={value}
                placeholder={isAvoid && !value ? 'Anti-slop slider is set to Off. Type here to use a custom list instead.' : undefined}
                onChange={(e) => update((s) => ({ ...s, prompts: { ...s.prompts, [key]: e.target.value } }))}
              />
            </Field>
            {key === 'turn' && !story.prompts.turn.includes('{{input}}') && <p className="warn" role="alert">The turn template needs {'{{input}}'}; sending is blocked until it is added.</p>}
            <div className="row tight">
              <span className="hint">≈ {estimateTokens(value).toLocaleString('en-US')} tokens{suffix}</span>
              {key === 'narrator' && !changed
                ? <button type="button" className="ghost small-btn" onClick={() => update((s) => ({ ...s, prompts: { ...s.prompts, narrator: FULL_STORYTELLER_PROMPT } }))}>Use full writing modes</button>
                : <button type="button" className="ghost small-btn" disabled={!changed} onClick={() => update((s) => ({ ...s, prompts: { ...s.prompts, [key]: DEFAULT_PROMPTS[key] } }))}>{full ? 'Use compact writing modes' : isAvoid ? 'Use Anti-Slop slider' : 'Reset to default'}</button>}
            </div>
            </div>
          </details>
        );
      })}
    </div>
  );
}
