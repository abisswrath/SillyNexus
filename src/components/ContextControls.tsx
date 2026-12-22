import { useEffect, useId, useState, type ReactNode } from 'react';
import type {
  CastMode,
  CharacterContext,
  ContextDelivery,
  ContextFieldRule,
  DynamicCastSettings,
  LocalRule,
  ProfileField,
  ProfileKey,
  SheetContext,
  SheetFieldRule,
  SheetOptions,
} from '../core/types.ts';
import { DEFAULT_DYNAMIC_CAST } from '../core/contextSettings.ts';
import { sheetRuleKey, sheetSections } from '../core/sheets.ts';
import { Field } from './common.tsx';
import './ContextControls.css';

export const CONTEXT_LIMITS = {
  summary: 600,
  aliases: 20, aliasLen: 80,
  keywords: 32, keywordLen: 120,
  fields: 32, fieldLabel: 80, fieldText: 20000,
  sheetRules: 64, sheetName: 120,
  localRules: 32, ruleName: 100, ruleText: 4000,
  keepTurns: 20,
} as const;

/** Drop cleared options rather than overriding a story default with undefined. */
function clean<T extends object>(o: T): T | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return Object.keys(out).length ? (out as T) : undefined;
}

/** Sets or removes one optional key without leaving an explicit undefined behind. */
export function setOpt<T extends object, K extends keyof T>(o: T, key: K, value: T[K] | undefined): T {
  const next = { ...o };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

const CAST_MODES: Array<{ id: CastMode; label: string; help: string }> = [
  { id: 'permanent', label: 'Always sent', help: 'Keep the profile in the fixed roster. Field rules still apply.' },
  { id: 'auto', label: 'Automatic', help: 'Keep a short identity. Load details on a mention or when present in the opening.' },
  { id: 'chapter', label: 'Chapter', help: 'Keep details available while a mention remains in the current unsummarized history.' },
  { id: 'manual', label: 'Manual', help: 'Keep the short identity. Use Active now to send the rest until you switch it off.' },
  { id: 'dormant', label: 'Dormant', help: 'Hide the whole profile and linked sheet without deleting them. Previous prose and summaries stay as written.' },
];
const RULE_MODES: Array<{ id: ContextFieldRule['mode']; label: string }> = [
  { id: 'always', label: 'Always' },
  { id: 'active', label: 'When active' },
  { id: 'keyword', label: 'When a keyword appears' },
  { id: 'manual', label: 'Manual' },
  { id: 'never', label: 'Never' },
];
const PROFILE_RULES: Array<{ key: ProfileKey; label: string; fallback: ContextFieldRule['mode'] }> = [
  { key: 'role', label: 'Role', fallback: 'always' },
  { key: 'personality', label: 'Personality', fallback: 'active' },
  { key: 'notes', label: 'Notes', fallback: 'active' },
  { key: 'appearance', label: 'Appearance', fallback: 'active' },
];

function parseLines(text: string, max: number, maxLen: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().slice(0, maxLen);
    if (!line || seen.has(line.toLowerCase())) continue;
    seen.add(line.toLowerCase());
    out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

/** One entry per line. Keeps the raw text locally so Enter and trailing spaces are not swallowed while typing. */
function LinesField({ label, hint, value, max, maxLen, onChange }: {
  label: string; hint?: string; value: string[] | undefined; max: number; maxLen: number; onChange: (next: string[] | undefined) => void;
}) {
  const saved = value?.join('\n') ?? '';
  const [text, setText] = useState(saved);
  useEffect(() => {
    setText((prev) => (parseLines(prev, max, maxLen).join('\n') === saved ? prev : saved));
  }, [saved, max, maxLen]);
  const entries = text.split(/\r?\n/).filter((s) => s.trim());
  const tooLong = entries.length > max || entries.some((line) => line.trim().length > maxLen);
  return (
    <Field label={label} hint={hint ?? `One per line, up to ${max} (${maxLen} characters each).`}>
      <textarea
        rows={2}
        value={text}
        onBlur={() => setText(saved)}
        onChange={(e) => {
          setText(e.target.value);
          const next = parseLines(e.target.value, max, maxLen);
          onChange(next.length ? next : undefined);
        }}
      />
      {tooLong && <span className="warn" role="status">Only the first {max} unique lines and {maxLen} characters per line are kept.</span>}
    </Field>
  );
}

export function SheetAliases({ value, onChange }: { value?: string[]; onChange: (aliases: string[]) => void }) {
  return <LinesField label="Sheet aliases" max={CONTEXT_LIMITS.aliases} maxLen={CONTEXT_LIMITS.aliasLen} value={value} onChange={(next) => onChange(next ?? [])} />;
}

function NumberField({ label, hint, value, min, max, optional, disabled, onChange }: {
  label: string; hint?: string; value: number | undefined; min: number; max: number; optional?: boolean; disabled?: boolean;
  onChange: (next: number | undefined) => void;
}) {
  const shown = value === undefined ? '' : String(value);
  const [text, setText] = useState(shown);
  useEffect(() => { setText((prev) => (prev === shown || (prev !== '' && Number(prev) === value) ? prev : shown)); }, [shown, value]);
  return (
    <Field label={label} hint={hint}>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={text}
        disabled={disabled}
        placeholder={optional ? 'Inherit' : undefined}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          if (raw === '') { if (optional) onChange(undefined); return; }
          const n = Number(raw);
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, Math.round(n))));
        }}
        onBlur={() => setText(shown)}
      />
    </Field>
  );
}

function Expander({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="settings-section cc-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><span>{title}</span>{hint && <span className="section-detail">{hint}</span>}</summary>
      {open && <div className="cc-body stack">{children}</div>}
    </details>
  );
}

function ModeSelect<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Array<{ id: T; label: string }>; onChange: (next: T) => void;
}) {
  return (
    <Field label={label}>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </Field>
  );
}

/** Mode, manual inclusion and triggers shared by profile fields and sheet sections. */
function RuleControls({ label, rule, onChange }: { label: string; rule: ContextFieldRule; onChange: (next: ContextFieldRule) => void }) {
  const set = (p: Partial<ContextFieldRule>) => onChange({ ...rule, ...p });
  return (
    <>
      <ModeSelect label={label} value={rule.mode} options={RULE_MODES} onChange={(mode) => set({ mode })} />
      {rule.mode === 'manual' && (
        <label className="check">
          <input type="checkbox" checked={rule.enabled === true} onChange={(e) => set({ enabled: e.target.checked || undefined })} /> Include it now
        </label>
      )}
      {rule.mode === 'keyword' && (
        <LinesField label="Trigger keywords" hint="Match the current input or last visible reply. Leave empty to send nothing." value={rule.keywords} max={CONTEXT_LIMITS.keywords} maxLen={CONTEXT_LIMITS.keywordLen} onChange={(keywords) => set({ keywords })} />
      )}
      {(rule.mode === 'keyword' || rule.mode === 'active') && (
        <LinesField label="Blocking keywords" hint="Hide it while one of these appears. One per line." value={rule.negativeKeywords} max={CONTEXT_LIMITS.keywords} maxLen={CONTEXT_LIMITS.keywordLen} onChange={(negativeKeywords) => set({ negativeKeywords })} />
      )}
    </>
  );
}

export function CharacterContextControls({ name, isPlayer, context, enabled = true, onChange }: {
  name: string;
  isPlayer: boolean;
  context: CharacterContext | undefined;
  enabled?: boolean;
  onChange: (next: CharacterContext | undefined) => void;
}) {
  const mode: CastMode = context?.mode ?? (isPlayer ? 'permanent' : 'auto');
  const choice = CAST_MODES.find((m) => m.id === mode)!;
  const set = (p: Partial<CharacterContext>) => onChange(clean({ ...context, ...p }));
  const fields = context?.fields ?? [];
  const setField = (i: number, p: Partial<ProfileField>) => set({ fields: fields.map((f, idx) => (idx === i ? (clean({ ...f, ...p }) as ProfileField) : f)) });
  return (
    <Expander title="Context for the narrator" hint={enabled ? choice.label : 'Dynamic Cast off'}>
      {!enabled && <p className="hint">Enable Dynamic Cast in Packs to use automatic delivery and extra fields. Base profiles are sent normally, subject to privacy rules.</p>}
      <ModeSelect label="Send this character" value={mode} options={CAST_MODES} onChange={(m) => set({ mode: m })} />
      <p className="hint">{choice.help}</p>
      {mode === 'manual' && (
        <label className="check">
          <input type="checkbox" checked={context?.manualActive === true} onChange={(e) => set({ manualActive: e.target.checked || undefined })} /> Active now
        </label>
      )}
      <Expander title="Advanced" hint="Identity, aliases and delivery">
        <Field label="Compact identity" hint={`Always included in the roster unless dormant. Keep secrets out (${(context?.summary ?? '').length}/${CONTEXT_LIMITS.summary}).`}>
          <textarea rows={2} maxLength={CONTEXT_LIMITS.summary} value={context?.summary ?? ''} onChange={(e) => set({ summary: e.target.value || undefined })} />
        </Field>
        <LinesField label="Also called (aliases)" value={context?.aliases} max={CONTEXT_LIMITS.aliases} maxLen={CONTEXT_LIMITS.aliasLen} onChange={(aliases) => set({ aliases })} />
        <LinesField label="Trigger keywords" hint={`Load details for ${name.trim() || 'this character'} without using their name. One per line.`} value={context?.keywords} max={CONTEXT_LIMITS.keywords} maxLen={CONTEXT_LIMITS.keywordLen} onChange={(keywords) => set({ keywords })} />
        <LinesField label="Blocking keywords" hint="Skip new matches. This does not erase details already in history." value={context?.negativeKeywords} max={CONTEXT_LIMITS.keywords} maxLen={CONTEXT_LIMITS.keywordLen} onChange={(negativeKeywords) => set({ negativeKeywords })} />
        {(mode === 'auto' || mode === 'chapter') && (
          <>
            <label className="check">
              <input type="checkbox" checked={context?.preload !== false} onChange={(e) => set({ preload: e.target.checked ? undefined : false })} /> Let private notes prepare this character
            </label>
            <ModeSelect<ContextDelivery | 'inherit'>
              label="Delivery"
              value={context?.delivery ?? 'inherit'}
              options={[{ id: 'inherit', label: 'Inherit the story setting' }, { id: 'history', label: 'Keep in history' }, { id: 'temporary', label: 'Temporary' }]}
              onChange={(d) => set({ delivery: d === 'inherit' ? undefined : d })}
            />
            {mode === 'auto' && <NumberField label="Keep for turns" hint="0–20 recent turns. Leave empty to inherit the story setting." value={context?.keepTurns} min={0} max={CONTEXT_LIMITS.keepTurns} optional onChange={(keepTurns) => set({ keepTurns })} />}
          </>
        )}
      </Expander>
      <Expander title="Fields" hint="When each part of the profile is sent">
        <p className="hint">Add voice, dialogue examples, motives or any other detail. For a secret, use Never or Manual until it can be shared.</p>
        {PROFILE_RULES.map(({ key, label, fallback }) => (
          <fieldset key={key} className="cc-rule">
            <legend>{label}</legend>
            <RuleControls
              label={`${label}: send`}
              rule={context?.rules?.[key] ?? { mode: fallback }}
              onChange={(rule) => set({ rules: clean({ ...context?.rules, [key]: rule }) })}
            />
          </fieldset>
        ))}
        {fields.map((f, i) => (
          <fieldset key={i} className="cc-rule">
            <legend>Custom field {i + 1}</legend>
            <Field label="Label"><input value={f.label} maxLength={CONTEXT_LIMITS.fieldLabel} placeholder="Voice, dialogue examples, backstory, secrets…" onChange={(e) => setField(i, { label: e.target.value })} /></Field>
            <Field label="Text" hint={`${f.text.length}/${CONTEXT_LIMITS.fieldText}`}>
              <textarea rows={3} maxLength={CONTEXT_LIMITS.fieldText} value={f.text} onChange={(e) => setField(i, { text: e.target.value })} />
            </Field>
            {(!f.label.trim() || !f.text.trim()) && <p className="hint">Fill in both the label and the text to use this field.</p>}
            <RuleControls label="Send" rule={f} onChange={(rule) => setField(i, rule)} />
            <button type="button" className="ghost small-btn danger-text" onClick={() => set({ fields: fields.filter((_, idx) => idx !== i) })}>Remove field {f.label || i + 1}</button>
          </fieldset>
        ))}
        <button
          type="button"
          className="ghost small-btn"
          disabled={fields.length >= CONTEXT_LIMITS.fields}
          onClick={() => set({ fields: [...fields, { label: '', text: '', mode: 'active' }] })}
        >
          Add custom field
        </button>
      </Expander>
    </Expander>
  );
}

export function SheetContextControls({ sections, context, onChange }: {
  /** Section titles found in the sheet, offered as suggestions. */
  sections?: string[];
  context: SheetContext | undefined;
  onChange: (next: SheetContext | undefined) => void;
}) {
  const listId = useId();
  const set = (p: Partial<SheetContext>) => onChange(clean({ ...context, ...p }));
  const rules = context?.rules ?? [];
  const setRule = (i: number, p: Partial<SheetFieldRule>) => set({ rules: rules.map((r, idx) => (idx === i ? (clean({ ...r, ...p }) as SheetFieldRule) : r)) });
  return (
    <Expander title="Sheet context" hint={`${rules.length} of ${CONTEXT_LIMITS.sheetRules} rules`}>
      <p className="hint">A line rule overrides its section. These rules also limit direct edits and Sheet AI. Use ! to lock a line against edits.</p>
      <NumberField label="Keep sheet for turns" hint="Default: 2 turns. Mention triggers apply only until a scene cast is known or while Notes is off." value={context?.keepTurns} min={0} max={CONTEXT_LIMITS.keepTurns} optional onChange={(keepTurns) => set({ keepTurns })} />
      <LinesField label="Extra trigger keywords" value={context?.keywords} max={CONTEXT_LIMITS.keywords} maxLen={CONTEXT_LIMITS.keywordLen} onChange={(keywords) => set({ keywords })} />
      <LinesField label="Blocking keywords" value={context?.negativeKeywords} max={CONTEXT_LIMITS.keywords} maxLen={CONTEXT_LIMITS.keywordLen} onChange={(negativeKeywords) => set({ negativeKeywords })} />
      <datalist id={listId}>{(sections ?? []).map((s) => <option key={s} value={s} />)}</datalist>
      {rules.map((r, i) => (
        <fieldset key={i} className="cc-rule">
          <legend>Rule {i + 1}</legend>
          <Field label="Section"><input list={listId} placeholder="Vitals" value={r.section} maxLength={CONTEXT_LIMITS.sheetName} onChange={(e) => setRule(i, { section: e.target.value })} /></Field>
          <Field label="Line label (optional)" hint="Use Health for Health: 8/8. Leave empty for the entire section."><input value={r.field ?? ''} maxLength={CONTEXT_LIMITS.sheetName} onChange={(e) => setRule(i, { field: e.target.value || undefined })} /></Field>
          {r.section.trim() && rules.slice(0, i).some((other) => sheetRuleKey(other.section, other.field) === sheetRuleKey(r.section, r.field)) && (
            <p className="warn" role="status">This target already has a rule. Only the last one applies.</p>
          )}
          <RuleControls label="Send" rule={r} onChange={(rule) => setRule(i, rule)} />
          <button type="button" className="ghost small-btn danger-text" onClick={() => set({ rules: rules.filter((_, idx) => idx !== i) })}>Remove rule {i + 1}</button>
        </fieldset>
      ))}
      <button
        type="button"
        className="ghost small-btn"
        disabled={rules.length >= CONTEXT_LIMITS.sheetRules}
        onClick={() => set({ rules: [...rules, { section: '', mode: 'active' }] })}
      >
        Add section rule
      </button>
    </Expander>
  );
}

export function StartingSheetControls({ text, options, onChange }: {
  text: string;
  options?: SheetOptions;
  onChange: (value?: SheetOptions) => void;
}) {
  const patch = (value: SheetOptions) => onChange(clean({ ...options, ...value }));
  return (
    <Expander title="Starting sheet options" hint="Delivery, aliases and field rules">
      <ModeSelect label="Send sheet to the narrator" value={options?.send ?? 'auto'}
        options={[{ id: 'auto', label: 'Auto (when in scene)' }, { id: 'always', label: 'Always' }, { id: 'never', label: 'Never' }]}
        onChange={(send) => patch({ send })} />
      <ModeSelect label="Initial sheet status" value={options?.status ?? 'default'}
        options={[{ id: 'default', label: 'Follow starting presence' }, { id: 'active', label: 'Active' }, { id: 'waiting', label: 'Waiting for a mention' }, { id: 'archived', label: 'Archived' }]}
        onChange={(status) => patch({ status: status === 'default' ? undefined : status })} />
      <label className="check">
        <input type="checkbox" checked={options?.aiUpdates !== false} onChange={(e) => patch({ aiUpdates: e.target.checked })} /> Allow direct narrator edits and Sheet AI updates
      </label>
      <SheetAliases value={options?.aliases} onChange={(aliases) => patch({ aliases: aliases.length ? aliases : undefined })} />
      <SheetContextControls sections={sheetSections(text).map((s) => s.title)} context={options?.context} onChange={(context) => patch({ context })} />
    </Expander>
  );
}

export interface ContextPackSettingsProps {
  notesOn: boolean;
  dynamicCast: DynamicCastSettings | undefined;
  onDynamicCast: (next: DynamicCastSettings) => void;
  narratorGuide: boolean;
  onNarratorGuide: (next: boolean) => void;
  localRules: LocalRule[] | undefined;
  onLocalRules: (next: LocalRule[] | undefined) => void;
}

/** Story-level Dynamic Cast defaults, the narrator guide switch and local narrative rules. */
export function ContextPackSettings(p: ContextPackSettingsProps & { section: 'guide' | 'dynamicCast' | 'functions' }) {
  const dc: Required<DynamicCastSettings> = { ...DEFAULT_DYNAMIC_CAST, ...p.dynamicCast };
  const setDc = (patch: Partial<DynamicCastSettings>) => p.onDynamicCast({ ...dc, ...patch });
  const rules = p.localRules ?? [];
  const setRule = (i: number, patch: Partial<LocalRule>) => p.onLocalRules(rules.map((r, idx) => (idx === i ? (clean({ ...r, ...patch }) as LocalRule) : r)));
  return (
    <div className="cc-settings stack" data-testid={`context-pack-${p.section}`}>
      {p.section === 'guide' && (
        <>
          <label className="switch">
            <span>Narrator guide</span>
            <input type="checkbox" role="switch" checked={p.narratorGuide} onChange={(e) => p.onNarratorGuide(e.target.checked)} />
          </label>
          <p className="hint">Explain the enabled packs to the narrator. This leaves your System and Storyteller prompts untouched.</p>
        </>
      )}
      {p.section === 'dynamicCast' && (
        <Expander title="Dynamic Cast settings" hint="Defaults for every character">
          <p className="hint">Open a character and choose Context for the narrator to override these defaults. A profile tells the narrator who someone is, not that they are on stage.</p>
          <label className="switch"><span>Match names and aliases</span>
            <input type="checkbox" role="switch" checked={dc.matchNames} onChange={(e) => setDc({ matchNames: e.target.checked })} /></label>
          <label className="switch"><span>Send details again when a character returns</span>
            <input type="checkbox" role="switch" checked={dc.reinject} onChange={(e) => setDc({ reinject: e.target.checked })} /></label>
          <NumberField label="Keep details for turns" hint="Look back 0–20 visible turns for mentions." value={dc.keepTurns} min={0} max={CONTEXT_LIMITS.keepTurns} onChange={(v) => setDc({ keepTurns: v ?? dc.keepTurns })} />
          <ModeSelect<ContextDelivery>
            label="Delivery"
            value={dc.delivery}
            options={[{ id: 'history', label: 'Keep in history' }, { id: 'temporary', label: 'Temporary (this request only)' }]}
            onChange={(delivery) => setDc({ delivery })}
          />
          <p className="hint">History reuses a profile until its turn leaves the context. Temporary sends it only while relevant. Keep for turns controls how long mentions count, not when history is deleted.</p>
          <NumberField label="Token budget for new details" hint="0 means unlimited. Up to 64,000 estimated tokens per request. Direct mentions come before plans." value={dc.budgetTokens} min={0} max={64000} onChange={(v) => setDc({ budgetTokens: v ?? dc.budgetTokens })} />
          <label className="switch"><span>Prepare characters with notes</span>
            <input type="checkbox" role="switch" checked={dc.prepare && p.notesOn} disabled={!p.notesOn} onChange={(e) => setDc({ prepare: e.target.checked })} /></label>
          <Field label={`Characters prepared per turn · ${dc.maxPrepare}`} hint="0 means none. A line like “Prepare: Ada Vale” in the last private notes loads details for one reply only. No extra call.">
            <input type="range" value={dc.maxPrepare} min={0} max={5} step={1} disabled={!p.notesOn || !dc.prepare} onChange={(e) => setDc({ maxPrepare: e.target.valueAsNumber })} />
          </Field>
          {!p.notesOn && <p className="hint">Turn on the Notes pack to prepare characters ahead of a scene.</p>}
          {p.notesOn && dc.prepare && dc.maxPrepare > 0 && !p.narratorGuide && <p className="hint">With the guide off, Prepare lines still work, but the narrator is not asked to write them.</p>}
        </Expander>
      )}

      {p.section === 'functions' && (
        <Expander title="Local rules" hint={`${rules.length}/${CONTEXT_LIMITS.localRules}`}>
          <p className="hint">Plain narrative rules the narrator follows when a keyword appears. They are text only: no tools, no code.</p>
          {rules.map((r, i) => (
            <fieldset key={i} className="cc-rule">
              <legend>Rule {i + 1}</legend>
              <Field label="Name"><input value={r.name} maxLength={CONTEXT_LIMITS.ruleName} onChange={(e) => setRule(i, { name: e.target.value })} /></Field>
              <Field label="Rule text" hint={`${r.text.length}/${CONTEXT_LIMITS.ruleText}`}><textarea rows={3} maxLength={CONTEXT_LIMITS.ruleText} value={r.text} onChange={(e) => setRule(i, { text: e.target.value })} /></Field>
              <LinesField label="Trigger keywords" hint="Leave empty to always apply." value={r.keywords} max={CONTEXT_LIMITS.keywords} maxLen={CONTEXT_LIMITS.keywordLen} onChange={(keywords) => setRule(i, { keywords })} />
              <LinesField label="Blocking keywords" value={r.negativeKeywords} max={CONTEXT_LIMITS.keywords} maxLen={CONTEXT_LIMITS.keywordLen} onChange={(negativeKeywords) => setRule(i, { negativeKeywords })} />
              <button type="button" className="ghost small-btn danger-text" onClick={() => { const next = rules.filter((_, idx) => idx !== i); p.onLocalRules(next.length ? next : undefined); }}>Remove rule {r.name || i + 1}</button>
            </fieldset>
          ))}
          <button type="button" className="ghost small-btn" disabled={rules.length >= CONTEXT_LIMITS.localRules} onClick={() => p.onLocalRules([...rules, { name: '', text: '' }])}>Add local rule</button>
        </Expander>
      )}
    </div>
  );
}
