import type { CSSProperties } from 'react';
import type { MechReceipt, Story } from '../core/types.ts';
import { barColor, parseLine, pctOf } from '../core/lines.ts';
import { parseSheet } from '../core/sheets.ts';
import { getProtagonistSheet, replayPanelActions } from '../core/panelActions.ts';

export interface HudDestination { sheetId?: string; castId?: string; tab?: 'sheets' | 'changes' }

/** Compact protagonist status HUD rendered above the composer when Character sheets are enabled and the panel is closed (PAN-26). */
export function ProtagonistHud({ story, onOpen }: { story: Story; onOpen: (dest?: HudDestination) => void }) {
  if (!story.sheets?.settings.enabled) return null;
  const heroHit = getProtagonistSheet(story);
  if (!heroHit) return null;
  const hero = heroHit.sheet;
  const text = story.sheets.pendingActions.length
    ? replayPanelActions(hero.text, story.sheets.pendingActions).text
    : hero.text;
  const secs = parseSheet(text);
  const vitals = secs.find((s) => s.key === 'Vitals')?.lines ?? [];
  const gauges = vitals
    .map((l) => parseLine(l.replace(/^!\s*/, ''), 'stats'))
    .filter((p): p is Extract<ReturnType<typeof parseLine>, { kind: 'gauge' }> => p.kind === 'gauge')
    .slice(0, 4);
  const conditions = (secs.find((s) => s.key === 'Conditions')?.lines ?? []).slice(0, 3).map((l) => l.replace(/^!\s*/, ''));
  if (!gauges.length && !conditions.length) return null;

  return (
    <button type="button" className="protag-hud ghost" aria-label="Open character panel" onClick={() => onOpen({ sheetId: hero.id })}>
      <span className="hud-name">{hero.name}</span>
      <div className="hud-gauges">
        {gauges.map((g) => {
          const pct = pctOf(g.value, g.max);
          const fill = barColor(g.label, pct);
          return (
            <span key={g.label} className="hud-gauge">
              <span className="hud-gauge-label">{g.label}</span>
              <span className="hud-gauge-val">{`${g.value}/${g.max}`}</span>
              <span className="hud-bar" aria-hidden="true">
                <span style={{ transform: `scaleX(${pct / 100})`, background: fill } as CSSProperties} />
              </span>
            </span>
          );
        })}
        {conditions.map((c) => (
          <span key={c} className="hud-cond">{c}</span>
        ))}
      </div>
    </button>
  );
}

/** Compact visual summary chips for confirmed mechanical outcomes on a turn. */
export function OutcomeChips({ receipts }: { receipts?: readonly MechReceipt[] }) {
  if (!receipts?.length) return null;
  const chips: Array<{ key: string; tone: 'up' | 'down' | 'roll' | 'neutral'; label: string; value: string }> = [];
  for (const r of receipts) {
    if (!r.ok) continue;
    for (const roll of r.rolls ?? []) {
      const verdict = roll.success === null ? '' : roll.success ? ' ✓' : ' ✗';
      chips.push({
        key: `${r.id}-roll-${chips.length}`,
        tone: roll.success === true ? 'up' : roll.success === false ? 'down' : 'roll',
        label: `🎲 ${roll.check}`,
        value: `${roll.total}${roll.target !== null ? `/${roll.target}` : ''}${verdict}`,
      });
    }
    for (const cs of r.changes ?? []) {
      for (const f of cs.changes) {
        if (f.before === f.after) continue;
        const bNum = f.before !== null ? Number(f.before.split('/')[0]) : NaN;
        const aNum = f.after !== null ? Number(f.after.split('/')[0]) : NaN;
        const tone = Number.isFinite(bNum) && Number.isFinite(aNum)
          ? (aNum > bNum ? 'up' : aNum < bNum ? 'down' : 'neutral')
          : f.after === null ? 'down' : f.before === null ? 'up' : 'neutral';
        chips.push({
          key: `${r.id}-${cs.sheetId}-${f.field}-${chips.length}`,
          tone,
          label: `${cs.name} · ${f.field.replace(/^(item|ability|condition):/, '')}`,
          value: f.before && f.after ? `${f.before} → ${f.after}` : (f.after ?? 'removed'),
        });
      }
    }
    if (chips.length >= 8) break;
  }
  if (!chips.length) return null;
  return (
    <ul className="outcome-chips" aria-label="Confirmed changes">
      {chips.slice(0, 8).map((c) => (
        <li key={c.key} className={`outcome-chip ${c.tone}`}>
          <span>{c.label}</span> <b>{c.value}</b>
        </li>
      ))}
    </ul>
  );
}
