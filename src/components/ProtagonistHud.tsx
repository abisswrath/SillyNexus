import type { Mechanics, MechReceipt, Story } from '../core/types.ts';

export interface HudDestination { sheetId?: string; castId?: string; tab?: 'sheets' | 'stores' | 'functions' }

function pctClass(val: number, max: number): string {
  if (max <= 0) return '';
  const ratio = val / max;
  if (ratio <= 0.25) return ' low';
  if (ratio <= 0.55) return ' warn';
  return '';
}

/** Compact protagonist status HUD rendered above the composer when Sheets are enabled. */
export function ProtagonistHud({ story, onOpen }: { story: Story; onOpen: (dest?: HudDestination) => void }) {
  const m: Mechanics | undefined = story.mechanics;
  if (!m?.settings.enabled) return null;
  const hero = m.sheets.find((s) => s.kind === 'protagonist') ?? m.sheets.find((s) => s.status === 'active');
  const storeCount = m.customStores?.length ?? 0;
  const fnCount = (m.customFunctions ?? []).filter((f) => f.enabled).length;
  const activeQuests = m.settings.journal ? (m.journal?.quests.filter((q) => q.status === 'active').length ?? 0) : 0;
  if (!hero && !storeCount && !fnCount && !activeQuests) return null;

  return (
    <div className="protag-hud" aria-label="Character HUD">
      {hero && <span className="hud-name">{hero.name}</span>}
      <div className="hud-gauges">
        {hero?.stats.slice(0, 4).map((st) => {
          const isGauge = typeof st.value === 'number' && typeof st.max === 'number' && st.max > 0;
          const pct = isGauge ? Math.max(0, Math.min(100, Math.round((st.value as number / st.max!) * 100))) : 0;
          return (
            <span key={st.name} className="hud-gauge">
              <span className="hud-gauge-label">{st.name}</span>
              <span className="hud-gauge-val">{isGauge ? `${st.value}/${st.max}` : String(st.value)}</span>
              {isGauge && (
                <span className={`hud-bar${pctClass(st.value as number, st.max!)}`} aria-hidden="true">
                  <span style={{ width: `${pct}%` }} />
                </span>
              )}
            </span>
          );
        })}
        {hero?.conditions.slice(0, 3).map((c) => (
          <span key={c.name} className="hud-cond" title={c.note}>{c.name}</span>
        ))}
        {activeQuests > 0 && <span className="tag">{activeQuests} {activeQuests === 1 ? 'quest' : 'quests'}</span>}
      </div>
      <div className="hud-quick">
        {hero && <button type="button" className="ghost" onClick={() => onOpen({ sheetId: hero.id })}>Sheet</button>}
        {storeCount > 0 && <button type="button" className="ghost" onClick={() => onOpen({ tab: 'stores' })}>Tables ({storeCount})</button>}
        <button type="button" className="ghost" onClick={() => onOpen({ tab: 'functions' })}>Functions{fnCount ? ` (${fnCount})` : ''}</button>
      </div>
    </div>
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
