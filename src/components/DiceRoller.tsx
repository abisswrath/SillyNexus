import { useState } from 'react';
import type { DiceResult, MechanicsSettings } from '../core/types.ts';
import { rollDice } from '../core/mechanics/index.ts';
import { diceLine } from '../core/mechanics/dice.ts';
import { Field } from './common.tsx';
import './SheetsPanel.css';

export function DiceRoller({ settings, rolls, onChange, disabled, open, onClose }: {
  settings: MechanicsSettings; rolls: readonly DiceResult[]; onChange: (rolls: DiceResult[]) => void;
  disabled: boolean; open: boolean; onClose: () => void;
}) {
  const [notation, setNotation] = useState('1d20');
  const [check, setCheck] = useState('');
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (!open && rolls.length === 0) return null;
  return <section className="mech-roller" aria-label="Player dice">
    {open && <form className="mech-roll-form" onSubmit={(e) => {
      e.preventDefault();
      if (disabled) return;
      const roll = rollDice({ check, notation, ...(target.trim() ? { target: Number(target) } : {}) }, settings);
      if (typeof roll === 'string') { setError(roll); return; }
      onChange([...rolls, roll]); setError(null); setCheck(''); onClose();
    }}>
      <Field label="Check"><input maxLength={300} required value={check} disabled={disabled} placeholder="What are you attempting?" onChange={(e) => setCheck(e.target.value)} /></Field>
      <div className="mech-roll-options">
        <Field label="Dice notation"><input maxLength={100} required value={notation} disabled={disabled} placeholder="2d6+3" onChange={(e) => setNotation(e.target.value)} /></Field>
        <Field label={`Target (${settings.target === 'atLeast' ? 'at least' : 'at most'})`}><input type="number" step={1} placeholder="Optional" value={target} disabled={disabled} onChange={(e) => setTarget(e.target.value)} /></Field>
      </div>
      <div className="mech-roll-actions"><button type="submit" disabled={disabled || !check.trim() || !notation.trim()}>Roll &amp; attach</button>
        <button type="button" className="ghost" onClick={onClose}>Cancel</button></div>
      {error && <p className="warn" role="alert">{error}</p>}
    </form>}
    {rolls.length > 0 && <div className="mech-chips" aria-label="Rolls for the next action">
      {rolls.map((r, i) => <span key={i} className="mech-chip">
        <span><strong>{r.check}</strong> · {diceLine(r)}</span>
        <button type="button" className="ghost" disabled={disabled} aria-label={`Remove roll: ${r.check}`} onClick={() => onChange(rolls.filter((_, n) => n !== i))}>×</button>
      </span>)}
    </div>}
  </section>;
}
