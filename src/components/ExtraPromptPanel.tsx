import { EXTRA_PROMPT_MAX_CHARS, EXTRA_PROMPT_TITLE, extraPromptPreset } from '../core/extraPrompt.ts';
import { noPreset, PresetOption, ProtectedPresetPanel, type PresetChoice, type PresetDefinition } from './ProtectedPresetPanel.tsx';

const def: PresetDefinition<string> = {
  store: extraPromptPreset, title: EXTRA_PROMPT_TITLE, noun: 'prompt', testId: 'extra-prompt-card',
  description: 'One extra field, encrypted with its own password, that can be added to the storyteller prompt of any story when it is created.',
  empty: () => '', valid: text => !!text.trim(),
  Fields: ({ value, onChange }) => <label className="field">
    <span className="label">Extra storyteller prompt</span>
    <textarea rows={7} value={value} maxLength={EXTRA_PROMPT_MAX_CHARS} onChange={e => onChange(e.target.value)} data-autofocus="" spellCheck={false} autoComplete="off" />
    <span className="hint">Appended to the storyteller prompt of every story that opts in. Stored encrypted; it can only be read with its own password.</span>
  </label>,
};
export const ExtraPromptPanel = (p: { secure: boolean; remote: boolean }) => <ProtectedPresetPanel def={def} {...p} />;
export type ExtraChoice = PresetChoice;
export const noExtra = noPreset;
export const ExtraPromptOption = (p: { value: ExtraChoice; onChange(v: ExtraChoice): void; disabled?: boolean }) =>
  <PresetOption def={def} {...p} label="Add my extra storyteller prompt" passwordLabel="Extra prompt password" />;
