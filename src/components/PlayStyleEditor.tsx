import { useId, useState } from 'react';
import type { AntiSlopLevel, PlayStyle, ProseClarity, ResponseLength, StylePromptKey, WorldFriction } from '../core/types.ts';
import {
  ANTI_SLOP_OPTIONS,
  CONTROL_OPTIONS,
  FLAVOR_OPTIONS,
  FRAMING_OPTIONS,
  FRICTION_OPTIONS,
  LANGUAGE_SUGGESTIONS,
  LENGTH_OPTIONS,
  MAX_STYLE_PROMPT_CHARS,
  PERSPECTIVE_OPTIONS,
  PLAY_PRESETS,
  PROSE_OPTIONS,
  TENSE_OPTIONS,
  TONAL_STABILITY_OPTIONS,
  antiSlopOption,
  cleanLanguage,
  defaultStylePrompt,
  effectiveAntiSlop,
  effectiveFlavor,
  effectiveFraming,
  effectiveFriction,
  effectiveProse,
  effectiveTonalStability,
  flavorOption,
  framingOption,
  frictionOption,
  isStylePromptEdited,
  presetOf,
  proseOption,
  resolveStylePrompt,
  tonalStabilityOption,
  withStylePromptOverride,
} from '../core/playStyle.ts';
import { MAX_PARAGRAPHS, paragraphRange, parseResponseLength } from '../core/defaults.ts';
import { estimateTokens } from '../core/prompts.ts';
import { Field } from './common.tsx';

function PromptEditorDisclosure({
  label,
  value,
  edited,
  active = true,
  disabled = false,
  onChange,
  onReset,
}: {
  label: string;
  value: string;
  edited: boolean;
  active?: boolean;
  disabled?: boolean;
  onChange: (next: string) => void;
  onReset: () => void;
}) {
  const tokens = estimateTokens(value.trim());
  const rows = Math.min(8, Math.max(2, Math.ceil(Math.max(value.length, 1) / 88) + (value.match(/\n/g)?.length ?? 0)));
  return (
    <details className="style-prompt-box" open>
      <summary>
        <span>{active ? 'Prompt sent' : 'Prompt sent when enabled'}</span>
        <span className="style-prompt-meta">
          {tokens > 0 ? `≈ ${tokens} tokens` : '0 tokens · none'}
          {edited ? ' · edited' : ''}
        </span>
      </summary>
      <div className="style-prompt-body stack">
        <textarea
          className="mono style-prompt-input"
          aria-label={`Prompt for ${label}`}
          rows={rows}
          maxLength={MAX_STYLE_PROMPT_CHARS}
          disabled={disabled}
          value={value}
          placeholder="No extra prompt at this level. Type here to add your own instruction…"
          onChange={(e) => onChange(e.target.value)}
        />
        <div className="row tight style-prompt-foot">
          <span className="hint">{edited ? 'Custom override active for this option.' : 'Built-in default · edit freely to customize.'}</span>
          {edited && (
            <button type="button" className="ghost small-btn" disabled={disabled} onClick={onReset}>
              Reset to default
            </button>
          )}
        </div>
      </div>
    </details>
  );
}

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

function SampleExcerpt({ excerpt, source, label }: { excerpt: string; source: string; label: string }) {
  return (
    <figure className="prose-sample" aria-label={label}>
      <blockquote>“{excerpt}”</blockquote>
      <figcaption>— {source}</figcaption>
    </figure>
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
 * How the user likes to narrate and play: a preset for common styles, then every field on its own.
 * `detailsOpen` shows the individual fields expanded (story settings); the creation form keeps them folded.
 */
export function PlayStyleEditor({
  value,
  onChange,
  detailsOpen = false,
  label = 'Play style',
  avoidCustomized = false,
  onResetAvoid,
}: {
  value: PlayStyle;
  onChange: (style: PlayStyle) => void;
  detailsOpen?: boolean;
  label?: string;
  avoidCustomized?: boolean;
  onResetAvoid?: () => void;
}) {
  const id = useId();
  const languages = useId();
  const antiSlopId = useId();
  const proseId = useId();
  const frictionId = useId();
  const preset = presetOf(value);
  const control = CONTROL_OPTIONS.find((c) => c.value === value.protagonistControl) ?? CONTROL_OPTIONS[0]!;
  const framing = effectiveFraming(value);
  const activeFraming = framingOption(framing);
  const antiSlop = effectiveAntiSlop(value);
  const activeAntiSlop = antiSlopOption(antiSlop);
  const antiSlopKey: StylePromptKey = `antiSlop:${antiSlop}`;
  const antiSlopText = resolveStylePrompt(value, antiSlopKey);
  const antiSlopTokens = estimateTokens(antiSlopText.trim());
  const prose = effectiveProse(value);
  const activeProse = proseOption(prose);
  const flavor = effectiveFlavor(value);
  const activeFlavor = flavorOption(flavor);
  const friction = effectiveFriction(value);
  const activeFriction = frictionOption(friction);
  const tonal = effectiveTonalStability(value);
  const activeTonal = tonalStabilityOption(tonal);
  const set = (patch: Partial<PlayStyle>) => onChange({ ...value, ...patch });
  const setPrompt = (key: StylePromptKey, nextText: string) =>
    set({ stylePrompts: withStylePromptOverride(value.stylePrompts, key, nextText) });
  const resetPrompt = (key: StylePromptKey) => setPrompt(key, defaultStylePrompt(key));
  const promptEditor = (key: StylePromptKey, editorLabel: string, active = true, disabled = false) => (
    <PromptEditorDisclosure
      key={key}
      label={editorLabel}
      value={resolveStylePrompt(value, key)}
      edited={isStylePromptEdited(value, key)}
      active={active}
      disabled={disabled}
      onChange={(next) => setPrompt(key, next)}
      onReset={() => resetPrompt(key)}
    />
  );
  const keepExtras = {
    ...(value.language ? { language: value.language } : {}),
    ...(value.framing !== undefined ? { framing: value.framing } : {}),
    ...(value.antiSlop !== undefined ? { antiSlop: value.antiSlop } : {}),
    ...(value.prose !== undefined ? { prose: value.prose } : {}),
    ...(value.flavor !== undefined ? { flavor: value.flavor } : {}),
    ...(value.friction !== undefined ? { friction: value.friction } : {}),
    ...(value.earnedRomance !== undefined ? { earnedRomance: value.earnedRomance } : {}),
    ...(value.tonalStability !== undefined ? { tonalStability: value.tonalStability } : {}),
    ...(value.profilesAsFloor !== undefined ? { profilesAsFloor: value.profilesAsFloor } : {}),
    ...(value.conciseReasoning !== undefined ? { conciseReasoning: value.conciseReasoning } : {}),
    ...(value.minimalReminder !== undefined ? { minimalReminder: value.minimalReminder } : {}),
    ...(value.compactCore !== undefined ? { compactCore: value.compactCore } : {}),
    ...(value.stylePrompts ? { stylePrompts: value.stylePrompts } : {}),
  };
  return (
    <div className="play-style stack">
      <fieldset className="choice-field">
        <legend>{label}</legend>
        <div className="choice-options play-presets">
          {PLAY_PRESETS.map((p) => (
            <label key={p.id} className={preset?.id === p.id ? 'selected' : ''}>
              <input type="radio" name={id} value={p.id} checked={preset?.id === p.id} onChange={() => onChange({ ...p.style, ...keepExtras })} />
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

          <Radios
            label="Narrative framing"
            value={framing}
            options={FRAMING_OPTIONS.map((o) => [o.value, o.label] as const)}
            onChange={(nextFraming) => set({ framing: nextFraming })}
          />
          <p className="hint">{activeFraming.hint}</p>
          {promptEditor(`framing:${framing}`, `Narrative framing (${activeFraming.label})`)}

          <div className="writing-slider stack">
            <div className="writing-slider-head">
              <label htmlFor={antiSlopId}>Anti-slop</label>
              <span className="writing-slider-badge">
                {activeAntiSlop.label} · ≈ {antiSlopTokens} tokens
              </span>
            </div>
            <input
              id={antiSlopId}
              type="range"
              min={0}
              max={3}
              step={1}
              value={antiSlop}
              aria-valuetext={`${activeAntiSlop.label}, about ${antiSlopTokens} tokens`}
              onChange={(e) => set({ antiSlop: Number(e.target.value) as AntiSlopLevel })}
            />
            <div className="slider-ticks" role="group" aria-label="Anti-slop levels">
              {ANTI_SLOP_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={antiSlop === opt.value ? 'slider-tick active' : 'slider-tick'}
                  onClick={() => set({ antiSlop: opt.value })}
                >
                  {opt.shortLabel}
                </button>
              ))}
            </div>
            <p className="hint">{activeAntiSlop.hint}</p>
            {avoidCustomized && (
              <div className="row tight writing-override-note">
                <span className="warn-text">Custom prompts → “Writing to avoid” overrides this slider.</span>
                {onResetAvoid && (
                  <button type="button" className="ghost small-btn" onClick={onResetAvoid}>
                    Use slider
                  </button>
                )}
              </div>
            )}
            {promptEditor(antiSlopKey, `Anti-slop (${activeAntiSlop.label})`, !avoidCustomized, avoidCustomized)}
          </div>

          <div className="writing-slider stack">
            <div className="writing-slider-head">
              <label htmlFor={proseId}>Prose clarity &amp; vocabulary</label>
              <span className="writing-slider-badge">{activeProse.label}</span>
            </div>
            <input
              id={proseId}
              type="range"
              min={0}
              max={3}
              step={1}
              value={prose}
              aria-valuetext={activeProse.label}
              onChange={(e) => set({ prose: Number(e.target.value) as ProseClarity })}
            />
            <div className="slider-ticks" role="group" aria-label="Prose clarity levels">
              {PROSE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={prose === opt.value ? 'slider-tick active' : 'slider-tick'}
                  onClick={() => set({ prose: opt.value })}
                >
                  {opt.shortLabel}
                </button>
              ))}
            </div>
            <p className="hint">{activeProse.hint}</p>
            <SampleExcerpt
              excerpt={activeProse.sample.excerpt}
              source={activeProse.sample.source}
              label={`Prose clarity sample: ${activeProse.label}`}
            />
            {promptEditor(`prose:${prose}`, `Prose clarity (${activeProse.label})`)}
          </div>

          <Radios
            label="Narrative flavor"
            value={flavor}
            options={FLAVOR_OPTIONS.map((o) => [o.value, o.label] as const)}
            onChange={(nextFlavor) => set({ flavor: nextFlavor })}
          />
          <p className="hint">{activeFlavor.hint}</p>
          <SampleExcerpt
            excerpt={activeFlavor.sample.excerpt}
            source={activeFlavor.sample.source}
            label={`Narrative flavor sample: ${activeFlavor.label}`}
          />
          {promptEditor(`flavor:${flavor}`, `Narrative flavor (${activeFlavor.label})`)}

          <div className="writing-slider stack">
            <div className="writing-slider-head">
              <label htmlFor={frictionId}>World friction</label>
              <span className="writing-slider-badge">{activeFriction.label}</span>
            </div>
            <input
              id={frictionId}
              type="range"
              min={0}
              max={3}
              step={1}
              value={friction}
              aria-valuetext={activeFriction.label}
              onChange={(e) => set({ friction: Number(e.target.value) as WorldFriction })}
            />
            <div className="slider-ticks" role="group" aria-label="World friction levels">
              {FRICTION_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={friction === opt.value ? 'slider-tick active' : 'slider-tick'}
                  onClick={() => set({ friction: opt.value })}
                >
                  {opt.shortLabel}
                </button>
              ))}
            </div>
            <p className="hint">{activeFriction.hint}</p>
            {promptEditor(`friction:${friction}`, `World friction (${activeFriction.label})`)}
          </div>

          <Radios
            label="Tonal stability"
            value={tonal}
            options={TONAL_STABILITY_OPTIONS.map((o) => [o.value, o.label] as const)}
            onChange={(tonalStability) => set({ tonalStability })}
          />
          <p className="hint">{activeTonal.hint}</p>
          {promptEditor(`tonal:${tonal}`, `Tonal stability (${activeTonal.label})`)}

          <fieldset className="choice-field writing-switches stack">
            <legend>Craft &amp; reasoning discipline</legend>
            <div className="preference">
              <label className="switch">
                <span>Earned romance &amp; conditional intimacy</span>
                <input type="checkbox" role="switch" checked={value.earnedRomance === true} onChange={(e) => set({ earnedRomance: e.target.checked })} />
              </label>
              <p className="hint">Stops instant flirting or unsolicited romantic escalation; switches to explicit erotic prose only once an intimate scene starts.</p>
              {promptEditor('earnedRomance', 'Earned romance & conditional intimacy', value.earnedRomance === true)}
            </div>
            <div className="preference">
              <label className="switch">
                <span>Profiles as a starting floor</span>
                <input type="checkbox" role="switch" checked={value.profilesAsFloor === true} onChange={(e) => set({ profilesAsFloor: e.target.checked })} />
              </label>
              <p className="hint">Encourages characters to develop habits and grow beyond their profile summary. Keep off for strict canon fandoms.</p>
              {promptEditor('profilesAsFloor', 'Profiles as a starting floor', value.profilesAsFloor === true)}
            </div>
            <div className="preference">
              <label className="switch">
                <span>Concise reasoning (anti-overthinking)</span>
                <input type="checkbox" role="switch" checked={value.conciseReasoning === true} onChange={(e) => set({ conciseReasoning: e.target.checked })} />
              </label>
              <p className="hint">Asks reasoning models (MiMo, Kimi, GLM, DeepSeek) to plan briefly in bullets and never draft prose inside internal thinking.</p>
              {promptEditor('conciseReasoning', 'Concise reasoning', value.conciseReasoning === true)}
            </div>
            <div className="preference">
              <label className="switch">
                <span>Minimal turn reminder</span>
                <input type="checkbox" role="switch" checked={value.minimalReminder === true} onChange={(e) => set({ minimalReminder: e.target.checked })} />
              </label>
              <p className="hint">Replaces the verbose end-of-turn reminder with a single length line so reasoning models stop re-checking rules dozens of times.</p>
              {promptEditor('minimalReminder', 'Minimal turn reminder', value.minimalReminder === true)}
            </div>
            <div className="preference">
              <label className="switch">
                <span>Compact system core (≈ 290 tokens)</span>
                <input type="checkbox" role="switch" checked={value.compactCore === true} onChange={(e) => set({ compactCore: e.target.checked })} />
              </label>
              <p className="hint">Saves about 1,400 cached tokens by swapping the full System prompt examples for a tight core (ideal for small or fast models; ignored if System prompt is customized).</p>
              {promptEditor('compactCore', 'Compact system core', value.compactCore === true)}
            </div>
          </fieldset>
        </div>
      </details>
    </div>
  );
}
