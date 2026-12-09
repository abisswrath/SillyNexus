import { useId } from 'react';
import type { PlayStyle } from '../core/types.ts';
import { CONTROL_OPTIONS, LANGUAGE_SUGGESTIONS, LENGTH_OPTIONS, PERSPECTIVE_OPTIONS, PLAY_PRESETS, TENSE_OPTIONS, cleanLanguage, presetOf } from '../core/playStyle.ts';
import { paragraphRange } from '../core/defaults.ts';
import { Field } from './common.tsx';

function Radios<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  const id = useId();
  return (
    <fieldset className="choice-field">
      <legend>{label}</legend>
      <div className="choice-options">
        {options.map(([key, text]) => (
          <label key={key} className={value === key ? 'selected' : ''}>
            <input type="radio" name={id} value={key} checked={value === key} onChange={() => onChange(key)} />
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * How the user likes to roleplay: a preset for common styles, then every field on its own.
 * `detailsOpen` shows the individual fields expanded (story settings); the creation form keeps them folded.
 */
export function PlayStyleEditor({ value, onChange, detailsOpen = false, label = 'Play style' }: {
  value: PlayStyle;
  onChange: (style: PlayStyle) => void;
  detailsOpen?: boolean;
  label?: string;
}) {
  const id = useId();
  const languages = useId();
  const preset = presetOf(value);
  const control = CONTROL_OPTIONS.find((c) => c.value === value.protagonistControl) ?? CONTROL_OPTIONS[0]!;
  const set = (patch: Partial<PlayStyle>) => onChange({ ...value, ...patch });
  return (
    <div className="play-style stack">
      <fieldset className="choice-field">
        <legend>{label}</legend>
        <div className="choice-options play-presets">
          {PLAY_PRESETS.map((p) => (
            <label key={p.id} className={preset?.id === p.id ? 'selected' : ''}>
              <input type="radio" name={id} value={p.id} checked={preset?.id === p.id} onChange={() => onChange({ ...p.style, ...(value.language ? { language: value.language } : {}) })} />
              {p.label}
            </label>
          ))}
          {!preset && <label className="selected"><input type="radio" name={id} value="custom" checked readOnly />Custom</label>}
        </div>
      </fieldset>
      <p className="hint play-style-summary">{preset ? preset.summary : `${control.label}. ${control.hint}`}</p>
      <Field label="Story language" hint="The narrator writes in this language, whatever language you type in. Pick one or type any other.">
        <input
          list={languages}
          value={value.language ?? ''}
          maxLength={60}
          spellCheck={false}
          placeholder="Model’s choice (usually English)"
          onChange={(e) => {
            const { language: _previous, ...rest } = value;
            onChange(cleanLanguage(e.target.value) ? { ...rest, language: e.target.value } : rest);
          }}
        />
      </Field>
      <datalist id={languages}>{LANGUAGE_SUGGESTIONS.map((l) => <option key={l} value={l} />)}</datalist>
      <details className="play-style-details" open={detailsOpen || undefined}>
        <summary>Fine-tune</summary>
        <div className="stack">
          <Radios label="Perspective" value={value.perspective} options={PERSPECTIVE_OPTIONS} onChange={(perspective) => set({ perspective })} />
          <Radios label="Tense" value={value.tense} options={TENSE_OPTIONS} onChange={(tense) => set({ tense })} />
          <Radios label="Who writes your character" value={value.protagonistControl} options={CONTROL_OPTIONS.map((c) => [c.value, c.label] as const)} onChange={(protagonistControl) => set({ protagonistControl })} />
          <p className="hint">{control.hint}</p>
          <Radios label="Narration length (paragraphs)" value={value.responseLength} options={LENGTH_OPTIONS.map(([k, t]) => [k, `${t} · ${paragraphRange(k)}`] as const)} onChange={(responseLength) => set({ responseLength })} />
        </div>
      </details>
    </div>
  );
}
