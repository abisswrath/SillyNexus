import { useId, useState } from 'react';
import type { PlayStyle, ResponseLength } from '../core/types.ts';
import { CONTROL_OPTIONS, LANGUAGE_SUGGESTIONS, LENGTH_OPTIONS, PERSPECTIVE_OPTIONS, PLAY_PRESETS, TENSE_OPTIONS, cleanLanguage, presetOf } from '../core/playStyle.ts';
import { MAX_PARAGRAPHS, paragraphRange, parseResponseLength } from '../core/defaults.ts';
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

const isRange = (length: ResponseLength) => !LENGTH_OPTIONS.some(([k]) => k === length);
const rangeText = (length: ResponseLength) => paragraphRange(length).replace('–', '-');

/** Preset lengths, the model's own choice, or a range the user types. */
function LengthChoice({ value, onChange }: { value: ResponseLength; onChange: (v: ResponseLength) => void }) {
  const [text, setText] = useState(() => rangeText(value));
  const [shown, setShown] = useState(value);
  // Follow changes made elsewhere (another preset, another story) without rewriting what is being typed.
  if (shown !== value) {
    setShown(value);
    if (parseResponseLength(text) !== value) setText(rangeText(value));
  }
  const own = isRange(value);
  const typed = parseResponseLength(text);
  const valid = typed !== null && isRange(typed);
  return (
    <>
      <Radios
        label="Narration length (paragraphs)"
        value={own ? 'range' : value}
        options={[...LENGTH_OPTIONS.map(([k, t]) => [k as string, k === 'auto' ? t : `${t} · ${paragraphRange(k)}`] as const), ['range', 'Own range']]}
        onChange={(k) => onChange(k === 'range' ? parseResponseLength(rangeText(value) || '2-6')! : k as ResponseLength)}
      />
      {value === 'auto' && <p className="hint">The AI fits each reply to the moment: short for a quick exchange, longer for a scene that earns it.</p>}
      {own && (
        <Field label="Paragraphs per reply" hint="A range such as 3-6 or 2-8, or a single number.">
          <input
            value={text}
            inputMode="text"
            maxLength={9}
            autoComplete="off"
            aria-invalid={!valid}
            onChange={(e) => {
              setText(e.target.value);
              const next = parseResponseLength(e.target.value);
              if (next !== null && isRange(next)) onChange(next);
            }}
            onBlur={() => setText(rangeText(value))}
          />
        </Field>
      )}
      {own && !valid && <p className="warn-text" role="alert">Write a range such as 3-6, from 1 to {MAX_PARAGRAPHS}. Until then the story uses {paragraphRange(value)}.</p>}
    </>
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
          <LengthChoice value={value.responseLength} onChange={(responseLength) => set({ responseLength })} />
        </div>
      </details>
    </div>
  );
}
