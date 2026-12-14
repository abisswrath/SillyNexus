import { PROTAGONIST_LIMITS, protagonistPreset, type ProtagonistProfile } from '../core/protagonist.ts';
import { noPreset, PresetOption, ProtectedPresetPanel, type PresetChoice, type PresetDefinition } from './ProtectedPresetPanel.tsx';

const fields = [
  ['name', 'Protagonist name', 1], ['role', 'Role (optional)', 1], ['appearance', 'Appearance (optional)', 2],
  ['personality', 'Personality (optional)', 2], ['notes', 'Notes (optional)', 3],
] as const;
const def: PresetDefinition<ProtagonistProfile> = {
  store: protagonistPreset, title: 'Saved protagonist', noun: 'protagonist', testId: 'protagonist-card',
  description: 'Keep one character profile behind its own password. Choose which new stories get a copy; its name stays hidden here until you unlock it.',
  empty: () => ({ name: '', role: '', appearance: '', personality: '', notes: '' }), valid: p => !!p.name.trim(),
  Fields: ({ value, onChange }) => <>
    {fields.map(([key, label, rows]) => <label key={key} className="field">
      <span className="label">{label}</span>
      {rows === 1 ? <input value={value[key]} maxLength={PROTAGONIST_LIMITS[key]} onChange={e => onChange({ ...value, [key]: e.target.value })}
        data-autofocus={key === 'name' ? '' : undefined} autoComplete="off" />
        : <textarea rows={rows} value={value[key]} maxLength={PROTAGONIST_LIMITS[key]} onChange={e => onChange({ ...value, [key]: e.target.value })} autoComplete="off" />}
    </label>)}
    <label className="field">
      <span className="label">Character sheet (optional)</span>
      <textarea rows={5} value={value.sheet ?? ''} maxLength={8000} placeholder={'Vitals:\nHP: 20/20\n\nInventory:\n- Lantern'}
        onChange={e => onChange({ ...value, sheet: e.target.value || undefined })} autoComplete="off" />
    </label>
  </>,
};
export const ProtagonistPanel = (p: { secure: boolean; remote: boolean }) => <ProtectedPresetPanel def={def} {...p} />;
export type ProtagonistChoice = PresetChoice;
export const noProtagonist = noPreset;
export const ProtagonistOption = ({ many, ...p }: { value: ProtagonistChoice; onChange(v: ProtagonistChoice): void; disabled?: boolean; many?: boolean }) =>
  <PresetOption def={def} {...p} testId="protagonist-option" label="Use my saved protagonist" passwordLabel="Protagonist password"
    hint={`Copies the profile into ${many ? 'each story' : 'this story'} in place of any existing protagonist. Artwork and opening text stay unchanged. The profile is sent to your narrator with the cast.`} />;
