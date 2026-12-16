import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PanelAction, Story, TextSheet } from '../core/types.ts';
import { barColor, fold, iconForLabel, parseLine, pctOf } from '../core/lines.ts';
import { isSheetMentioned, labelOf, parseSheet, qtyOf, WARN_SHEET_CHARS } from '../core/sheets.ts';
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
import { visibleNarration } from '../core/notes.ts';
import { estimateTokens } from '../core/prompts.ts';
import { newId } from '../core/ids.ts';
import { Thumb } from './common.tsx';
import { GameIcon } from './MenuIcons.tsx';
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

/** Splits a skill line like "Appraisal (Novice) - reads Name..." or "Origin Skill: Unwritten..." into name, badge and detail. */
function splitSkill(raw: string): { name: string; tag: string; detail: string } {
  const s = bare(raw);
  let head = s;
  let detail = '';
  const colon = /^([^:]{1,60}?)\s*:\s+(.+)$/u.exec(s);
  if (colon) {
    head = colon[1]!.trim();
    detail = colon[2]!.trim();
  } else {
    const dash = /^(.{1,60}?)\s+[-–—]\s+(.+)$/u.exec(s);
    if (dash) {
      head = dash[1]!.trim();
      detail = dash[2]!.trim();
    }
  }
  let tag = '';
  const paren = /^(.+?)\s*\(([^)]{1,28})\)\s*$/u.exec(head);
  if (paren) {
    head = paren[1]!.trim();
    tag = paren[2]!.trim();
  }
  return { name: head, tag, detail };
}

type MobileTab = 'all' | 'stats' | 'gear' | 'skills';

export interface CharacterPanelProps {
  story: Story;
  /** 'fixed' renders as left column on wide desktop; 'overlay' renders as slide-over / full-screen mobile drawer. */
  variant: 'fixed' | 'overlay';
  onClose: () => void;
  onCollapse?: () => void;
  onUpdateStory: (f: (s: Story) => Story) => void;
  onOpenAllSheets: (sheetId?: string) => void;
  onUpdateSheetsNow: () => void;
  updatingSheets: boolean;
  busy: boolean;
}

export function CharacterPanel({
  story,
  variant,
  onClose,
  onCollapse,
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
  const [mobileTab, setMobileTab] = useState<MobileTab>('all');
  const [showExactSent, setShowExactSent] = useState(false);
  const [editingRaw, setEditingRaw] = useState(false);
  const [rawDraft, setRawDraft] = useState('');
  const [liveStatus, setLiveStatus] = useState('');
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (variant !== 'overlay') return;
    const prev = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [variant, onClose]);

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

  const saveDirectEdit = () => {
    if (!hero) return;
    onUpdateStory((s) => {
      if (!s.sheets) return s;
      const nextList = s.sheets.list.map((sh) => (sh.id === hero.id ? { ...sh, text: rawDraft, updatedAt: Date.now() } : sh));
      const fixLine = `${heroName}: sheet corrected by hand`;
      const manualFixes = s.sheets.manualFixes.includes(fixLine) ? s.sheets.manualFixes : [...s.sheets.manualFixes, fixLine];
      const pendingActions = s.sheets.pendingActions.length
        ? replayPanelActions(rawDraft, s.sheets.pendingActions).validActions
        : s.sheets.pendingActions;
      return { ...s, sheets: { ...s.sheets, list: nextList, manualFixes, pendingActions } };
    });
    setEditingRaw(false);
    setLiveStatus('Sheet saved.');
  };

  const sections = parseSheet(playedText);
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
  const skillLines = sec('Skills')?.lines ?? [];
  const moneyLines = sec('Money')?.lines ?? [];
  const resourceLines = sec('Resources')?.lines ?? [];
  const knownKeys = new Set(['Vitals', 'Conditions', 'Attributes', 'Equipment', 'Inventory', 'Skills', 'Money', 'Resources', 'Notes']);
  const customSections = sections.filter((s) => !knownKeys.has(s.key) && s.lines.length > 0);
  const noteLines = sec('Notes')?.lines ?? [];

  const allNames = [...new Set([...story.cast.map((c) => c.name), ...(st?.list.map((s) => s.name) ?? [])])];
  const recentText = story.turns.slice(-2).map((t) => `${t.input}\n${visibleNarration(t.narration)}`).join('\n');
  const sceneOthers = (st?.list ?? []).filter((s) => s.id !== hero?.id && s.status === 'active' && (s.send === 'always' || isSheetMentioned(s, allNames, recentText)));

  const roleText = playerCast?.role?.trim() || '';
  const showGearTab = equipLines.length > 0 || invLines.length > 0 || moneyLines.length > 0 || resourceLines.length > 0;
  const showSkillsTab = skillLines.length > 0 || noteLines.length > 0 || customSections.length > 0;
  const showMobileTabs = variant === 'overlay' && !!hero && !editingRaw && (showGearTab || showSkillsTab);
  const tabActive = (group: 'stats' | 'gear' | 'skills') => !showMobileTabs || mobileTab === 'all' || mobileTab === group;

  const content = (
    <>
      <header className="cp-head">
        <div className="cp-topbar">
          <div className="cp-topbar-left">
            <span className="cp-brand-label">Character Sheet</span>
            {hasPending && <span className="cp-pending-dot">{pills.length} pending</span>}
          </div>
          <div className="cp-topbar-actions">
            {variant === 'fixed' && onCollapse && (
              <button type="button" className="ghost cp-icon-btn" onClick={onCollapse} aria-label="Hide character panel" title="Collapse panel">
                ‹ Hide
              </button>
            )}
            {variant === 'overlay' && (
              <button type="button" className="ghost cp-icon-btn cp-close-btn" onClick={onClose} aria-label="Close character panel">
                ✕
              </button>
            )}
          </div>
        </div>

        <div className="cp-hero">
          <div className="cp-portrait">
            {playerCast?.portrait
              ? <Thumb id={playerCast.portrait} alt={heroName} />
              : <GameIcon name="person" className="" />}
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

        {showMobileTabs && (
          <nav className="cp-tabs" aria-label="Character sections">
            <button type="button" className="ghost" aria-pressed={mobileTab === 'all'} onClick={() => setMobileTab('all')}>All</button>
            <button type="button" className="ghost" aria-pressed={mobileTab === 'stats'} onClick={() => setMobileTab('stats')}>Stats</button>
            {showGearTab && <button type="button" className="ghost" aria-pressed={mobileTab === 'gear'} onClick={() => setMobileTab('gear')}>Gear &amp; Bag</button>}
            {showSkillsTab && <button type="button" className="ghost" aria-pressed={mobileTab === 'skills'} onClick={() => setMobileTab('skills')}>Skills &amp; Info</button>}
          </nav>
        )}
      </header>

      <div className="cp-scroll">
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
                  <button type="button" className="ghost cp-mini-btn" onClick={() => undoPill(p.kind, p.key)}>Undo</button>
                </div>
              ))}
            </div>
            <label className="switch cp-narrate-switch">
              <span>Narrate these changes</span>
              <input type="checkbox" role="switch" checked={narrate} onChange={(e) => setNarrate(e.target.checked)} />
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
            <p className="hint">No sheet yet. It will be created automatically after the next reply.</p>
            <div className="row tight wrap">
              <button type="button" className="ghost" disabled={busy || updatingSheets} onClick={onUpdateSheetsNow}>Create now</button>
              <button type="button" className="ghost" onClick={() => onOpenAllSheets()}>Write it myself</button>
            </div>
          </div>
        ) : editingRaw ? (
          <div className="cp-editor">
            <label className="field">
              <span className="label">Edit sheet directly (out-of-band fix)</span>
              <textarea className="mono" rows={14} value={rawDraft} onChange={(e) => setRawDraft(e.target.value)} autoFocus />
            </label>
            {rawDraft.length > WARN_SHEET_CHARS && (
              <p className="hint">Long sheet: about {estimateTokens(rawDraft)} tokens in every message.</p>
            )}
            <div className="row tight">
              <button type="button" onClick={saveDirectEdit}>Save</button>
              <button type="button" className="ghost" onClick={() => setEditingRaw(false)}>Cancel</button>
            </div>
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
                                disabled={curVal <= baseVal}
                                aria-label={`Take back a point from ${attrLabel}`}
                                onClick={() => pushAction({ type: 'point', name: attrLabel, by: -1 }, `Took back a point from ${attrLabel}`)}
                              >
                                −
                              </button>
                              <strong className={`cp-attr-val${raised ? ' up' : ''}`}>{attrValStr}</strong>
                              <button
                                type="button"
                                className="ghost cp-step-btn"
                                disabled={unspent <= 0}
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
                          <button type="button" className="ghost cp-action-btn" onClick={() => pushAction({ type: 'unequip', item }, `Unequipped ${item}`)}>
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
                                onClick={() => { setItemMenuFor(null); setChoosingSlotFor(choosingSlotFor === item ? null : item); }}
                              >
                                Equip
                              </button>
                              <button
                                type="button"
                                className="ghost cp-action-btn"
                                onClick={() => pushAction({ type: 'sell', item, on: !selling }, selling ? `Kept ${item}` : `Marked ${item} to sell`)}
                              >
                                {selling ? 'Keep' : 'Sell'}
                              </button>
                              <button
                                type="button"
                                className={`ghost cp-action-btn cp-more-btn${itemMenuFor === item ? ' is-active' : ''}`}
                                aria-label={`More actions for ${item}`}
                                onClick={() => { setChoosingSlotFor(null); setItemMenuFor(itemMenuFor === item ? null : item); }}
                              >
                                ⋯
                              </button>
                            </div>
                          )}
                        </div>
                        {choosingSlotFor === item && (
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
                        {itemMenuFor === item && (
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

            {tabActive('skills') && skillLines.length > 0 && (
              <section className="cp-sec">
                <div className="cp-sec-head">
                  <h3>Skills</h3>
                  <span className="cp-count-pill">{skillLines.length}</span>
                </div>
                <div className="cp-skill-list">
                  {skillLines.map((l, idx) => {
                    const locked = l.startsWith('!');
                    const sk = splitSkill(l);
                    return (
                      <div key={idx} className="cp-skill">
                        <div className="cp-skill-top">
                          <GameIcon name="spark" className="cp-ic" />
                          <strong className="cp-skill-name">{sk.name}</strong>
                          {sk.tag && <span className="cp-skill-tag">{sk.tag}</span>}
                          {locked && <GameIcon name="lock" className="cp-lock-ic" />}
                        </div>
                        {sk.detail && <p className="cp-skill-desc">{sk.detail}</p>}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {tabActive('skills') && [...customSections, ...(noteLines.length ? [{ title: 'Notes', key: 'Notes', lines: noteLines }] : [])].map((cs) => (
              <section key={cs.key} className="cp-sec">
                <div className="cp-sec-head"><h3>{cs.title}</h3></div>
                <div className="cp-notes-list">
                  {cs.lines.map((l, idx) => {
                    const locked = l.startsWith('!');
                    const clean = bare(l);
                    const kv = /^([^:]{1,42}?):\s+(.+)$/u.exec(clean);
                    return (
                      <div key={idx} className="cp-note-row">
                        {kv ? (
                          <>
                            <span className="cp-note-k">{kv[1]}</span>
                            <span className="cp-note-v">{kv[2]}</span>
                          </>
                        ) : (
                          <span className="cp-note-v">{clean}</span>
                        )}
                        {locked && <GameIcon name="lock" className="cp-lock-ic" />}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </>
        )}

        {sceneOthers.length > 0 && (
          <section className="cp-sec">
            <div className="cp-sec-head"><h3>In this scene</h3></div>
            <div className="cp-scene-list">
              {sceneOthers.map((other) => {
                const firstGauge = parseSheet(other.text)
                  .flatMap((s) => s.lines)
                  .map((l) => parseLine(bare(l), 'stats'))
                  .find((p) => p.kind === 'gauge');
                return (
                  <button key={other.id} type="button" className="cp-scene-btn ghost" onClick={() => onOpenAllSheets(other.id)}>
                    <span className="cp-scene-name">{other.name}</span>
                    {firstGauge?.kind === 'gauge' && <span className="cp-scene-hp">{`${firstGauge.label} ${firstGauge.value}/${firstGauge.max}`}</span>}
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <footer className="cp-footer">
        {hero && !editingRaw && (
          <button type="button" className="ghost" onClick={() => { setRawDraft(baseText); setEditingRaw(true); }}>
            Edit text
          </button>
        )}
        <button type="button" className="ghost" onClick={() => onOpenAllSheets()}>All sheets</button>
        <button type="button" className="ghost" disabled={busy || updatingSheets} onClick={onUpdateSheetsNow}>
          {updatingSheets ? 'Updating…' : 'Update now'}
        </button>
      </footer>

      <span className="sr" role="status" aria-live="polite">{liveStatus}</span>
    </>
  );

  if (variant === 'fixed') {
    return <aside ref={panelRef} className="cp-shell cp-fixed" aria-label="Protagonist">{content}</aside>;
  }
  return (
    <div className="cp-scrim" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside ref={panelRef} className="cp-shell cp-drawer" role="dialog" aria-modal="true" aria-label="Protagonist">
        {content}
      </aside>
    </div>
  );
}
