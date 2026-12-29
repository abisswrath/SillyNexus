import { useMemo, useRef, useState, type CSSProperties } from 'react';
import type { PanelAction, Story, TextSheet } from '../core/types.ts';
import { barColor, fold, iconForLabel, parseLine, pctOf } from '../core/lines.ts';
import { labelOf, parseSheet, qtyOf, sceneRoster, sheetContent, sheetSections } from '../core/sheets.ts';
import { SHEET_GROUPS } from '../core/types.ts';
import {
  buildPanelPromptNote,
  computeNetPanelDiff,
  formatPanelPills,
  getProtagonistSheet,
  hasNetPanelDiff,
  itemDisplayName,
  readUnspentPoints,
  replayPanelActions,
  undoPanelPill,
  UNSPENT_POINTS_RE,
} from '../core/panelActions.ts';
import { SheetEditor } from './SheetEditor.tsx';
import { newId } from '../core/ids.ts';
import { Thumb, useFocusTrap } from './common.tsx';
import { GameIcon } from './MenuIcons.tsx';
import { Icon } from './icons.tsx';
import './ProtagonistPanel.css';

const LEVEL_RE = /^(nivel|level|lv|rango|rank|grado|grade)$/;
const EXP_RE = /^(xp|exp|experiencia|experience)$/;
const COIN_COLORS: Array<[RegExp, string]> = [
  [/^(gold|oro|gp|sovereign|crown|ducat)/, '#ffd56b'],
  [/^(silver|plata|sp|shilling)/, '#d4dfee'],
  [/^(copper|cobre|cp|bronze|bronce|penny)/, '#e59a6a'],
  [/^(platinum|platino|pp|mithril)/, '#a8ecff'],
  [/^(gem|gems|gema|gemas|crystal|cristal)/, '#e49bff'],
];
const coinAccent = (label: string) => {
  const f = fold(label);
  for (const [re, color] of COIN_COLORS) if (re.test(f)) return color;
  return '#ffd56b';
};
const bare = (line: string) => line.replace(/^!\s*/, '').replace(/^[-*•]\s+/, '');

type SheetTab = 'all' | 'stats' | 'gear' | 'skills';

export interface CharacterPanelProps {
  story: Story;
  /** 'fixed' renders as left column on wide desktop; 'overlay' renders as slide-over / full-screen mobile drawer. */
  variant: 'fixed' | 'overlay';
  onClose: () => void;
  onUpdateStory: (f: (s: Story) => Story) => void;
  onOpenAllSheets: (sheetId?: string) => void;
  onUpdateSheetsNow?: () => void;
  updatingSheets: boolean;
  busy: boolean;
}

export function CharacterPanel({
  story,
  variant,
  onClose,
  onUpdateStory,
  onOpenAllSheets,
  onUpdateSheetsNow,
  updatingSheets,
  busy,
}: CharacterPanelProps) {
  const [choosingSlotFor, setChoosingSlotFor] = useState<string | null>(null);
  const [newSlotName, setNewSlotName] = useState('');
  const [itemMenuFor, setItemMenuFor] = useState<string | null>(null);
  const [expandedBio, setExpandedBio] = useState(false);
  const [section, setSection] = useState<SheetTab>('all');
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showExactSent, setShowExactSent] = useState(false);
  const [editing, setEditing] = useState(false);
  const [liveStatus, setLiveStatus] = useState('');
  const panelRef = useRef<HTMLElement>(null);
  useFocusTrap(panelRef, variant === 'overlay', onClose);

  const st = story.sheets;
  const heroHit = getProtagonistSheet(story);
  const hero: TextSheet | null = heroHit?.sheet ?? null;
  const playerCast = story.cast.find((c) => (hero?.castId ? c.id === hero.castId : c.isPlayer));
  const heroName = hero?.name || playerCast?.name || 'Protagonist';

  const actions = st?.pendingActions ?? [];
  const baseText = hero?.text ?? '';
  const replayed = hero ? replayPanelActions(baseText, actions) : { text: '', validActions: [], droppedNotices: [] };
  const playedText = replayed.text;
  const diff = hero ? computeNetPanelDiff(baseText, playedText) : null;
  const pills = diff ? formatPanelPills(diff) : [];
  const hasPending = !!diff && hasNetPanelDiff(diff);
  const narrate = st?.settings.narrate !== false;
  const previewBuilt = diff && hasPending ? buildPanelPromptNote(story, heroName, diff) : null;

  const pushAction = (action: PanelAction extends infer T ? (T extends PanelAction ? Omit<T, 'id'> : never) : never, announce: string) => {
    onUpdateStory((s) => {
      if (!s.sheets) return s;
      const next: PanelAction = { ...action, id: newId('pa') } as PanelAction;
      return { ...s, sheets: { ...s.sheets, pendingActions: [...s.sheets.pendingActions, next] } };
    });
    setChoosingSlotFor(null);
    setNewSlotName('');
    setItemMenuFor(null);
    setLiveStatus(announce);
  };

  const undoPill = (kind: ReturnType<typeof formatPanelPills>[number]['kind'], key: string) => {
    onUpdateStory((s) => {
      if (!s.sheets) return s;
      return { ...s, sheets: { ...s.sheets, pendingActions: undoPanelPill(s.sheets.pendingActions, kind, key) } };
    });
    setLiveStatus(`Undid ${key}`);
  };

  const setNarrate = (on: boolean) => {
    onUpdateStory((s) => {
      if (!s.sheets) return s;
      return { ...s, sheets: { ...s.sheets, settings: { ...s.sheets.settings, narrate: on } } };
    });
  };

  const saveDirectEdit = (text: string) => {
    if (!hero) return;
    onUpdateStory((s) => {
      if (!s.sheets) return s;
      const nextList = s.sheets.list.map((sh) => (sh.id === hero.id ? { ...sh, ...sheetContent(text), updatedAt: Date.now() } : sh));
      const fixLine = `${heroName}: sheet corrected by hand`;
      const manualFixes = s.sheets.manualFixes.includes(fixLine) ? s.sheets.manualFixes : [...s.sheets.manualFixes, fixLine];
      const pendingActions = s.sheets.pendingActions.length
        ? replayPanelActions(text, s.sheets.pendingActions).validActions
        : s.sheets.pendingActions;
      return { ...s, sheets: { ...s.sheets, list: nextList, manualFixes, pendingActions } };
    });
    setEditing(false);
    setLiveStatus('Sheet saved.');
  };

  const sections = sheetSections(playedText);
  const baseSections = parseSheet(baseText);
  const sec = (k: string) => sections.find((x) => x.key === k);
  const baseSec = (k: string) => baseSections.find((x) => x.key === k);

  const vitals = sec('Vitals')?.lines ?? [];
  const lvlLine = vitals.find((l) => LEVEL_RE.test(labelOf(l)));
  const lvlText = lvlLine ? bare(lvlLine).replace(/^level\s*:\s*/i, 'Lv ').replace(/^level\s+/i, 'Lv ') : '';
  const allGauges = vitals
    .map((l) => ({ raw: l, parsed: parseLine(bare(l), 'stats') }))
    .filter((x): x is { raw: string; parsed: Extract<ReturnType<typeof parseLine>, { kind: 'gauge' }> } => x.parsed.kind === 'gauge');
  const expGauge = allGauges.find((g) => EXP_RE.test(fold(g.parsed.label)));
  const combatGauges = allGauges.filter((g) => g !== expGauge);
  const conditions = sec('Conditions')?.lines ?? [];
  const attrs = (sec('Attributes')?.lines ?? []).filter((l) => !UNSPENT_POINTS_RE.test(labelOf(l)));
  const baseAttrs = baseSec('Attributes')?.lines ?? [];
  const unspent = readUnspentPoints(playedText);
  const equipLines = sec('Equipment')?.lines ?? [];
  const invLines = sec('Inventory')?.lines ?? [];
  const abilities = hero?.records?.abilities ?? sheetContent(playedText).records.abilities;
  const moneyLines = sec('Money')?.lines ?? [];
  const resourceLines = sec('Resources')?.lines ?? [];
  const otherVitals = vitals.filter(l => l !== lvlLine && !allGauges.some(g => g.raw === l));

  const sceneOthers = useMemo(() => sceneRoster(story).filter((s) => s.id !== hero?.id), [story, hero?.id]);

  const roleText = playerCast?.role?.trim() || '';
  const showGearTab = equipLines.length > 0 || invLines.length > 0 || moneyLines.length > 0 || resourceLines.length > 0;
  const tabs: Array<[SheetTab, string]> = [['all', 'All']];
  if (combatGauges.length || otherVitals.length || attrs.length || conditions.length) tabs.push(['stats', 'Stats']);
  if (showGearTab) tabs.push(['gear', 'Gear & Bag']);
  if (abilities.length) tabs.push(['skills', 'Abilities']);
  const selected = tabs.some(([id]) => id === section) ? section : 'all';
  const tabActive = (group: SheetTab) => selected === 'all' || selected === group;

  const content = (
    <>
      <header className="cp-head">
        <div className="cp-topbar">
          <div className="cp-topbar-left">
            <Icon kind="users" /><h2>Character sheet</h2>
            {hasPending && <span className="cp-pending-dot">{pills.length} pending</span>}
          </div>
          <button type="button" className="ghost cp-close-btn" onClick={onClose} aria-label={variant === 'fixed' ? 'Hide character panel' : 'Close character panel'} title={variant === 'fixed' ? 'Collapse panel' : 'Close'}>
            <Icon kind={variant === 'fixed' ? 'collapse' : 'close'} />
          </button>
        </div>

        <div className="cp-hero">
          <div className="cp-portrait">
            {playerCast?.portrait
              ? <Thumb id={playerCast.portrait} alt={heroName} />
              : <span aria-hidden="true">{Array.from(heroName.trim())[0]}</span>}
          </div>
          <div className="cp-hero-meta">
            <div className="cp-name-row">
              <strong className="cp-name" title={heroName}>{heroName}</strong>
              {lvlText && <span className="cp-level-pill">{lvlText}</span>}
            </div>
            {roleText && (
              <button
                type="button"
                className={`cp-bio-btn${expandedBio ? ' is-open' : ''}`}
                title={roleText}
                aria-expanded={expandedBio}
                onClick={() => setExpandedBio((v) => !v)}
              >
                {roleText}
              </button>
            )}
            {expGauge && (
              <div className="cp-exp-row" title={expGauge.parsed.note || `${expGauge.parsed.label} ${expGauge.parsed.value}/${expGauge.parsed.max}`}>
                <span className="cp-exp-lbl">{expGauge.parsed.label}</span>
                <span className="cp-track cp-track-thin" aria-hidden="true">
                  <i style={{ transform: `scaleX(${pctOf(expGauge.parsed.value, expGauge.parsed.max) / 100})`, '--fill': '#ffd56b' } as CSSProperties} />
                </span>
                <span className="cp-exp-num">{`${expGauge.parsed.value}/${expGauge.parsed.max}`}</span>
              </div>
            )}
          </div>
        </div>

        {tabs.length > 2 && !editing && (
          <nav className="cp-tabs" aria-label="Character sections">
            {tabs.map(([id, label]) => (
              <button key={id} type="button" className="ghost" aria-pressed={selected === id}
                onClick={() => { setSection(id); scrollRef.current?.scrollTo(0, 0); }}>{label}</button>
            ))}
          </nav>
        )}
      </header>

      <div className="cp-scroll" ref={scrollRef}>
        {hasPending && (
          <div className="cp-pending" role="region" aria-label="Changes for your next message">
            <div className="cp-pending-head">
              <span className="cp-pending-title">Queued for next turn</span>
              <span className="cp-pending-count">{pills.length}</span>
            </div>
            <div className="cp-pending-list">
              {pills.map((p) => (
                <div key={`${p.kind}:${p.key}`} className="cp-pending-item">
                  <span>{p.label}</span>
                  <button type="button" className="ghost cp-mini-btn" disabled={busy} onClick={() => undoPill(p.kind, p.key)}>Undo</button>
                </div>
              ))}
            </div>
            <label className="switch cp-narrate-switch">
              <span>Narrate these changes</span>
              <input type="checkbox" role="switch" checked={narrate} disabled={busy} onChange={(e) => setNarrate(e.target.checked)} />
            </label>
            <div className="cp-pending-foot">
              <span className="hint">{narrate ? `Told in the next reply.` : 'Applied silently.'}</span>
              <button type="button" className="ghost cp-mini-btn" onClick={() => setShowExactSent((v) => !v)}>
                {showExactSent ? 'Hide note' : 'Preview'}
              </button>
            </div>
            {showExactSent && previewBuilt && (
              <div className="cp-preview-text">{previewBuilt.note}</div>
            )}
          </div>
        )}

        {!hero ? (
          <div className="cp-empty">
            <p className="hint">No protagonist sheet yet. Open the roster to write one or link a character.</p>
            <div className="row tight wrap">
              {onUpdateSheetsNow && <button type="button" className="ghost" disabled={busy || updatingSheets} onClick={onUpdateSheetsNow}>Create now</button>}
              <button type="button" className="ghost" onClick={() => onOpenAllSheets()}>Write it myself</button>
            </div>
          </div>
        ) : editing ? (
          <div className="cp-editor">
            <SheetEditor key={hero.id} text={baseText} disabled={busy} onSave={saveDirectEdit} onCancel={() => setEditing(false)} />
          </div>
        ) : (
          <>
            {tabActive('stats') && combatGauges.length > 0 && (
              <section className="cp-sec" aria-label="Vitals">
                <div className="cp-vitals">
                  {combatGauges.map(({ raw, parsed }) => {
                    const pct = pctOf(parsed.value, parsed.max);
                    const fill = barColor(parsed.label, pct);
                    return (
                      <div key={raw} className="cp-vital">
                        <div className="cp-vital-top">
                          <span className="cp-vital-name">
                            <GameIcon name={iconForLabel(parsed.label)} className="cp-ic" style={{ color: fill }} />
                            <span>{parsed.label}</span>
                          </span>
                          <strong className="cp-vital-val">{`${parsed.value}/${parsed.max}`}</strong>
                        </div>
                        <span className="cp-track" aria-hidden="true">
                          <i style={{ transform: `scaleX(${pct / 100})`, '--fill': fill } as CSSProperties} />
                        </span>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {tabActive('stats') && otherVitals.length > 0 && (
              <section className="cp-sec" aria-label="Other stats">
                {otherVitals.map((line, i) => <div key={i} className="cp-note-row">{bare(line)}</div>)}
              </section>
            )}

            {tabActive('stats') && conditions.length > 0 && (
              <section className="cp-sec">
                <div className="cp-sec-head"><h3>Conditions</h3></div>
                <div className="cp-chips">
                  {conditions.map((c, idx) => <span key={idx} className="cp-chip">{bare(c)}</span>)}
                </div>
              </section>
            )}

            {tabActive('stats') && attrs.length > 0 && (
              <section className="cp-sec">
                <div className="cp-sec-head">
                  <h3>Attributes</h3>
                  {(unspent > 0 || actions.some((a) => a.type === 'point')) && (
                    <span className="cp-points-badge">{unspent} pt{unspent === 1 ? '' : 's'} left</span>
                  )}
                </div>
                <div className="cp-attrs-grid">
                  {attrs.map((l, idx) => {
                    const q = parseLine(bare(l), 'stats');
                    const isPair = q.kind === 'stat' || q.kind === 'key';
                    const attrLabel = isPair ? q.label : bare(l);
                    const attrValStr = isPair ? q.value.trim() : '';
                    const curNumM = isPair ? /^(-?\d+)(?:\s|$)/.exec(attrValStr) : null;
                    const numAttr = curNumM !== null;
                    const baseMatch = baseAttrs.find((b) => labelOf(b) === labelOf(l));
                    const baseQ = baseMatch ? parseLine(bare(baseMatch), 'stats') : null;
                    const baseNumM = baseQ?.kind === 'stat' || baseQ?.kind === 'key' ? /^(-?\d+)(?:\s|$)/.exec(baseQ.value.trim()) : null;
                    const curVal = curNumM ? Number(curNumM[1]) : 0;
                    const baseVal = baseNumM ? Number(baseNumM[1]) : curVal;
                    const canSpend = numAttr && !l.startsWith('!') && (unspent > 0 || curVal > baseVal);
                    const raised = curVal > baseVal;
                    return (
                      <div key={idx} className={`cp-attr${raised ? ' is-raised' : ''}${canSpend ? ' is-spendable' : ''}`}>
                        <div className="cp-attr-top">
                          <GameIcon name={iconForLabel(attrLabel)} className="cp-ic" />
                          <span className="cp-attr-lbl" title={attrLabel}>{attrLabel}</span>
                          {l.startsWith('!') && <GameIcon name="lock" className="cp-lock-ic" />}
                        </div>
                        <div className="cp-attr-bottom">
                          {canSpend ? (
                            <div className="cp-stepper">
                              <button
                                type="button"
                                className="ghost cp-step-btn"
                                disabled={busy || curVal <= baseVal}
                                aria-label={`Take back a point from ${attrLabel}`}
                                onClick={() => pushAction({ type: 'point', name: attrLabel, by: -1 }, `Took back a point from ${attrLabel}`)}
                              >
                                −
                              </button>
                              <strong className={`cp-attr-val${raised ? ' up' : ''}`}>{attrValStr}</strong>
                              <button
                                type="button"
                                className="ghost cp-step-btn"
                                disabled={busy || unspent <= 0}
                                aria-label={`Add a point to ${attrLabel}`}
                                onClick={() => pushAction({ type: 'point', name: attrLabel, by: 1 }, `Added a point to ${attrLabel}`)}
                              >
                                +
                              </button>
                            </div>
                          ) : (
                            <strong className="cp-attr-val">{attrValStr || '—'}</strong>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {tabActive('gear') && (moneyLines.length > 0 || resourceLines.length > 0) && (
              <section className="cp-sec">
                <div className="cp-sec-head">
                  <h3>{moneyLines.length && resourceLines.length ? 'Wealth & Resources' : moneyLines.length ? 'Wealth' : 'Resources'}</h3>
                </div>
                {moneyLines.length > 0 && (
                  <div className="cp-money-strip">
                    {moneyLines.map((l, idx) => {
                      const q = parseLine(bare(l), 'stats');
                      const lbl = q.kind === 'stat' || q.kind === 'key' ? q.label : bare(l);
                      const val = q.kind === 'stat' || q.kind === 'key' ? q.value : '';
                      const col = coinAccent(lbl);
                      return (
                        <div key={idx} className="cp-coin" style={{ '--coin': col } as CSSProperties}>
                          <span className="cp-coin-dot" aria-hidden="true" />
                          <span className="cp-coin-lbl">{lbl}</span>
                          <strong className="cp-coin-val">{val}</strong>
                        </div>
                      );
                    })}
                  </div>
                )}
                {resourceLines.length > 0 && (
                  <div className="cp-kv-list">
                    {resourceLines.map((l, idx) => {
                      const q = parseLine(bare(l), 'stats');
                      const lbl = q.kind === 'stat' || q.kind === 'key' ? q.label : bare(l);
                      const val = q.kind === 'stat' || q.kind === 'key' ? q.value : '';
                      return (
                        <div key={idx} className="cp-kv-row">
                          <GameIcon name={iconForLabel(lbl)} className="cp-ic" />
                          <span className="cp-kv-k">{lbl}</span>
                          <strong className="cp-kv-v">{val}</strong>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {tabActive('gear') && equipLines.length > 0 && (
              <section className="cp-sec">
                <div className="cp-sec-head"><h3>Equipment</h3></div>
                <div className="cp-item-list">
                  {equipLines.map((l, idx) => {
                    const m = /^([^:]+):\s+(.+)$/.exec(bare(l));
                    const slot = m ? m[1]!.trim() : '';
                    const item = itemDisplayName(m ? m[2]! : bare(l));
                    const locked = l.startsWith('!');
                    const ic = iconForLabel(slot || item);
                    return (
                      <div key={idx} className="cp-item-row">
                        <GameIcon name={ic === 'dot' ? 'shield' : ic} className="cp-ic" />
                        <div className="cp-item-main">
                          {slot && <span className="cp-slot-tag">{slot}</span>}
                          <span className="cp-item-name">{item}</span>
                        </div>
                        {locked ? (
                          <GameIcon name="lock" className="cp-lock-ic" />
                        ) : (
                          <button type="button" className="ghost cp-action-btn" disabled={busy} onClick={() => pushAction({ type: 'unequip', item }, `Unequipped ${item}`)}>
                            Unequip
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {tabActive('gear') && invLines.length > 0 && (
              <section className="cp-sec">
                <div className="cp-sec-head">
                  <h3>Inventory</h3>
                  <span className="cp-count-pill">{invLines.length}</span>
                </div>
                <div className="cp-item-list">
                  {invLines.map((l, idx) => {
                    const item = itemDisplayName(l);
                    const selling = /\((?:to sell|for sale)\)/i.test(l);
                    const qty = qtyOf(l);
                    const locked = l.startsWith('!');
                    const isPotion = /pocion|potion|elixir|tonic|waterskin|flask|vial/.test(fold(item));
                    const slots = equipLines
                      .map((el) => /^([^:]+):\s+(.+)$/.exec(bare(el)))
                      .filter((m): m is RegExpExecArray => !!m)
                      .map((m) => ({ slot: m[1]!.trim(), current: itemDisplayName(m[2]!) }));
                    return (
                      <div key={idx} className="cp-inv-block">
                        <div className="cp-item-row">
                          <GameIcon name={isPotion ? 'potion' : 'bag'} className="cp-ic" />
                          <div className="cp-item-main">
                            <span className="cp-item-name">
                              {item}
                              {qty !== null && qty !== 1 ? <em className="cp-qty">{` ×${qty}`}</em> : null}
                            </span>
                            {selling && <span className="cp-sell-pill">to sell</span>}
                          </div>
                          {locked ? (
                            <GameIcon name="lock" className="cp-lock-ic" />
                          ) : (
                            <div className="cp-item-actions">
                              <button
                                type="button"
                                className={`ghost cp-action-btn${choosingSlotFor === item ? ' is-active' : ''}`}
                                disabled={busy}
                                onClick={() => { setItemMenuFor(null); setChoosingSlotFor(choosingSlotFor === item ? null : item); }}
                              >
                                Equip
                              </button>
                              <button
                                type="button"
                                className="ghost cp-action-btn"
                                disabled={busy}
                                onClick={() => pushAction({ type: 'sell', item, on: !selling }, selling ? `Kept ${item}` : `Marked ${item} to sell`)}
                              >
                                {selling ? 'Keep' : 'Sell'}
                              </button>
                              <button
                                type="button"
                                className={`ghost cp-action-btn cp-more-btn${itemMenuFor === item ? ' is-active' : ''}`}
                                disabled={busy}
                                aria-label={`More actions for ${item}`}
                                onClick={() => { setChoosingSlotFor(null); setItemMenuFor(itemMenuFor === item ? null : item); }}
                              >
                                ⋯
                              </button>
                            </div>
                          )}
                        </div>
                        {!busy && choosingSlotFor === item && (
                          <div className="cp-subtray">
                            <span className="cp-subtray-lbl">Slot:</span>
                            {slots.map((sl) => (
                              <button
                                key={sl.slot}
                                type="button"
                                className="ghost cp-mini-btn"
                                title={`Replaces ${sl.current}`}
                                onClick={() => pushAction({ type: 'equip', item, slot: sl.slot }, `Equipped ${item} in ${sl.slot}`)}
                              >
                                {sl.slot}
                              </button>
                            ))}
                            <input
                              placeholder="New slot…"
                              value={newSlotName}
                              maxLength={40}
                              onChange={(e) => setNewSlotName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && newSlotName.trim()) {
                                  e.preventDefault();
                                  pushAction({ type: 'equip', item, slot: newSlotName.trim() }, `Equipped ${item} in ${newSlotName.trim()}`);
                                }
                              }}
                            />
                            {newSlotName.trim() && (
                              <button
                                type="button"
                                className="cp-mini-btn"
                                onClick={() => pushAction({ type: 'equip', item, slot: newSlotName.trim() }, `Equipped ${item} in ${newSlotName.trim()}`)}
                              >
                                Use
                              </button>
                            )}
                            <button type="button" className="ghost cp-mini-btn" onClick={() => pushAction({ type: 'equip', item, slot: '' }, `Equipped ${item}`)}>
                              No slot
                            </button>
                          </div>
                        )}
                        {!busy && itemMenuFor === item && (
                          <div className="cp-subtray">
                            <button type="button" className="ghost danger cp-mini-btn" onClick={() => pushAction({ type: 'drop', item }, `Dropped ${item}`)}>
                              Drop {item}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {tabActive('skills') && SHEET_GROUPS.abilities.map(kind => {
              const entries = abilities.filter(a => a.section === kind);
              if (!entries.length) return null;
              return <section key={kind} className="cp-sec" aria-label={kind}>
                <div className="cp-sec-head">
                  <h3>{kind}</h3>
                  <span className="cp-count-pill">{entries.length}</span>
                </div>
                <div className="cp-skill-list">
                  {entries.map((sk, idx) => (
                      <div key={idx} className="cp-skill">
                        <div className="cp-skill-top">
                          <GameIcon name={kind === 'Skills' ? 'star' : kind === 'Spells' ? 'spark' : 'bolt'} className="cp-ic" />
                          <strong className="cp-skill-name">{sk.name}</strong>
                          {sk.tag && <span className="cp-skill-tag">{sk.tag}</span>}
                          {sk.locked && <GameIcon name="lock" className="cp-lock-ic" />}
                        </div>
                        {sk.detail && <p className="cp-skill-desc">{sk.detail}</p>}
                      </div>
                  ))}
                </div>
              </section>;
            })}
          </>
        )}

        {!editing && sceneOthers.length > 0 && (
          <section className="cp-sec">
            <div className="cp-sec-head"><h3>In this scene</h3></div>
            <div className="cp-scene-list">
              {sceneOthers.map((other) => {
                const firstGauge = (other.records ?? sheetContent(other.text).records).stats.find(row => row.max);
                return (
                  <button key={other.id} type="button" className="cp-scene-btn ghost" onClick={() => onOpenAllSheets(other.id)}>
                    <span className="cp-scene-name">{other.name}</span>
                    {firstGauge && <span className="cp-scene-hp">{`${firstGauge.name} ${firstGauge.value}/${firstGauge.max}`}</span>}
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {!editing && <footer className="cp-footer">
        {hero && (
          <button type="button" className="ghost" onClick={() => { setEditing(true); scrollRef.current?.scrollTo(0, 0); }}>
            Edit sheet
          </button>
        )}
        <button type="button" className="ghost" onClick={() => onOpenAllSheets()}>All sheets</button>
        {st?.settings.updates !== 'direct' && <button type="button" className="ghost" disabled={busy || updatingSheets || !onUpdateSheetsNow} onClick={onUpdateSheetsNow}>
          {updatingSheets ? 'Updating…' : onUpdateSheetsNow ? 'Update now' : 'Up to date'}
        </button>}
      </footer>}

      <span className="sr" role="status" aria-live="polite">{liveStatus}</span>
    </>
  );

  if (variant === 'fixed') {
    return <aside ref={panelRef} className="cp-shell cp-fixed" aria-label="Protagonist">{content}</aside>;
  }
  return (
    <div className="cp-scrim" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside ref={panelRef} tabIndex={-1} className="cp-shell cp-drawer" role="dialog" aria-modal="true" aria-label="Protagonist">
        {content}
      </aside>
    </div>
  );
}
