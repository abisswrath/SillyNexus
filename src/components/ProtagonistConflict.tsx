import { useId } from 'react';
import type { ReactNode } from 'react';
import type { ProtagonistMergeMode } from '../core/protagonist.ts';

export interface ConflictChoice {
  mode: ProtagonistMergeMode;
  /** Keep what the saved protagonist replaces in the character's Notes. */
  archive: boolean;
  alias: boolean;
  sheet: 'story' | 'saved';
}
export const defaultConflict: ConflictChoice = { mode: 'reconcile', archive: true, alias: true, sheet: 'story' };

/** How the saved protagonist meets the one an imported story already defines. `children` appear under Reconcile. */
export function ProtagonistConflict({ intro, many, hasSheet, value, onChange, children }: {
  intro: string;
  many: boolean;
  hasSheet: boolean;
  value: ConflictChoice;
  onChange: (next: ConflictChoice) => void;
  children?: ReactNode;
}) {
  const id = useId();
  const set = (next: Partial<ConflictChoice>) => onChange({ ...value, ...next });
  return (
    <div className="protag-reconcile" data-testid="protagonist-reconcile">
      <div className="protag-reconcile-head">
        <strong>Protagonist conflict</strong>
        <span className="hint">{intro}</span>
      </div>
      <div className="protag-reconcile-modes" role="radiogroup" aria-label="How to resolve protagonist conflict">
        <label className={`protag-mode-opt${value.mode === 'reconcile' ? ' is-active' : ''}`}>
          <input type="radio" name={`${id}-pmode`} checked={value.mode === 'reconcile'} onChange={() => set({ mode: 'reconcile' })} />
          <span>
            <strong>{many ? 'Reconcile in each story' : 'Reconcile for this story'}</strong>
            <small>Use your saved name &amp; traits and keep the story&apos;s original protagonist details in Notes.</small>
          </span>
        </label>
        <label className={`protag-mode-opt${value.mode === 'replace' ? ' is-active' : ''}`}>
          <input type="radio" name={`${id}-pmode`} checked={value.mode === 'replace'} onChange={() => set({ mode: 'replace' })} />
          <span>
            <strong>Replace completely</strong>
            <small>Overwrite the story&apos;s protagonist fields with your saved protagonist.</small>
          </span>
        </label>
      </div>
      {value.mode === 'reconcile' && (
        <div className="protag-reconcile-opts">
          <label className="switch">
            <input type="checkbox" checked={value.archive} onChange={(e) => set({ archive: e.target.checked })} />
            <span>Save replaced story protagonist info in Notes (this story only)</span>
          </label>
          {hasSheet && (
            <>
              <label className="switch">
                <input type="checkbox" checked={value.alias} onChange={(e) => set({ alias: e.target.checked })} />
                <span>Keep original protagonist name as a sheet alias</span>
              </label>
              <div className="protag-sheet-choice">
                <span className="label">Character sheet</span>
                <div className="row tight wrap">
                  <button type="button" className={value.sheet === 'story' ? 'small-btn' : 'ghost small-btn'} aria-pressed={value.sheet === 'story'} onClick={() => set({ sheet: 'story' })}>
                    Keep story sheet (renamed)
                  </button>
                  <button type="button" className={value.sheet === 'saved' ? 'small-btn' : 'ghost small-btn'} aria-pressed={value.sheet === 'saved'} onClick={() => set({ sheet: 'saved' })}>
                    Use saved sheet
                  </button>
                </div>
              </div>
            </>
          )}
          {children}
        </div>
      )}
    </div>
  );
}
