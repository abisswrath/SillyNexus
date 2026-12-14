import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PanelAction, Story, TextSheet } from '../core/types.ts';
import { barColor, fold, iconForLabel, parseLine, pctOf } from '../core/lines.ts';
import { isSheetMentioned, labelOf, MAX_SHEET_CHARS, parseSheet, qtyOf, WARN_SHEET_CHARS } from '../core/sheets.ts';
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
import { estimateTokens } from '../core/prompts.ts';
import { newId } from '../core/ids.ts';
import { Thumb } from './common.tsx';
import { GameIcon } from './MenuIcons.tsx';
import './ProtagonistPanel.css';

const LEVEL_RE = /^(nivel|level|lv|rango|rank|grado|grade)$/;
const bare = (line: string) => line.replace(/^!\s*/, '');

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
  const [showExactSent, setShowExactSent] = useState(false);
  const [editingRaw, setEditingRaw] = useState(false);
  const [rawDraft, setRawDraft] = useState('');
  const [liveStatus, setLiveStatus] = useState('');
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (variant !== 'overlay') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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
    if (rawDraft.length > MAX_SHEET_CHARS) return;
    onUpdateStory((s) => {
      if (!s.sheets) return s;
      const nextList = s.sheets.list.map((sh) => (sh.id === hero.id ? { ...sh, text: rawDraft, updatedAt: Date.now() } : sh));
      const fixLine = `${heroName}: sheet corrected by hand`;
      const manualFixes = s.sheets.manualFixes.includes(fixLine) ? s.sheets.manualFixes : [...s.sheets.manualFixes, fixLine];
      return { ...s, sheets: { ...s.sheets, list: nextList, manualFixes } };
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
  const gauges = vitals.map((l) => ({ raw: l, parsed: parseLine(bare(l), 'stats') })).filter((x) => x.parsed.kind === 'gauge');
  const conditions = sec('Conditions')?.lines ?? [];
  const attrs = sec('Attributes')?.lines ?? [];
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
  const recentText = story.turns.slice(-2).map((t) => `${t.input}\n${t.narration}`).join('\n');
  const sceneOthers = (st?.list ?? []).filter((s) => s.id !== hero?.id && s.status === 'active' && (s.send === 'always' || isSheetMentioned(s, allNames, recentText)));

  const content = (
    <>
      <div className="pp-topbar">
        <span className="hint" style={{ fontWeight: 600 }}>Character</span>
        <div className="row tight">
          {variant === 'fixed' && onCollapse && (
            <button type="button" className="ghost small-btn" onClick={onCollapse} aria-label="Hide character panel" title="Collapse panel">‹ Hide</button>
          )}
          {variant === 'overlay' && (
            <button type="button" className="ghost small-btn" onClick={onClose} aria-label="Close character panel">✕</button>
          )}
        </div>
      </div>

      <div className="pp-hero">
        <div className="pp-pic">
          {playerCast?.portrait
            ? <Thumb id={playerCast.portrait} alt={heroName} />
            : <GameIcon name="person" className="" />}
        </div>
        <div className="pp-identity">
          <b>{heroName}</b>
          <small>{[lvlLine ? bare(lvlLine) : '', playerCast?.role?.trim() || ''].filter(Boolean).join(' · ') || 'Protagonist'}</small>
        </div>
      </div>

      {hasPending && (
        <div className="pp-pending" role="region" aria-label="Changes for your next message">
          <div className="pp-pending-title">Changes for your next message</div>
          {pills.map((p) => (
            <div key={`${p.kind}:${p.key}`} className="pp-pending-item">
              <span>{p.label}</span>
              <button type="button" className="ghost" onClick={() => undoPill(p.kind, p.key)}>Undo</button>
            </div>
          ))}
          <label className="switch" style={{ margin: '2px 0 0' }}>
            <span>Narrate these changes</span>
            <input type="checkbox" role="switch" checked={narrate} onChange={(e) => setNarrate(e.target.checked)} />
          </label>
          <p className="hint" style={{ margin: 0 }}>
            {narrate ? `Told in the next reply as something ${heroName} does.` : 'The narrator knows, but does not tell it.'}
          </p>
          <button type="button" className="ghost small-btn" onClick={() => setShowExactSent((v) => !v)}>
            {showExactSent ? 'Hide what will be sent' : 'See what will be sent'}
          </button>
          {showExactSent && previewBuilt && (
            <div className="pp-preview-text">{previewBuilt.note}</div>
          )}
        </div>
      )}

      {!hero ? (
        <div className="stack">
          <p className="hint">No sheet yet. It is created after the next reply.</p>
          <div className="row tight wrap">
            <button type="button" className="ghost" disabled={busy || updatingSheets} onClick={onUpdateSheetsNow}>Create now</button>
            <button type="button" className="ghost" onClick={() => onOpenAllSheets()}>Write it myself</button>
          </div>
        </div>
      ) : editingRaw ? (
        <div className="stack">
          <label className="field">
            <span className="label">Edit sheet directly (out-of-band fix)</span>
            <textarea className="mono" rows={14} value={rawDraft} onChange={(e) => setRawDraft(e.target.value)} autoFocus />
          </label>
          {rawDraft.length > MAX_SHEET_CHARS && <p className="warn" role="alert">Sheet exceeds {MAX_SHEET_CHARS.toLocaleString()} characters and cannot be saved.</p>}
          {rawDraft.length > WARN_SHEET_CHARS && rawDraft.length <= MAX_SHEET_CHARS && (
            <p className="hint">Long sheet: about {estimateTokens(rawDraft)} tokens in every message.</p>
          )}
          <div className="row tight">
            <button type="button" disabled={rawDraft.length > MAX_SHEET_CHARS} onClick={saveDirectEdit}>Save</button>
            <button type="button" className="ghost" onClick={() => setEditingRaw(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
          {gauges.length > 0 && (
            <section className="pp-sec" aria-label="Vitals">
              <div className="pp-bars">
                {gauges.map(({ raw, parsed }) => {
                  if (parsed.kind !== 'gauge') return null;
                  const pct = pctOf(parsed.value, parsed.max);
                  const fill = barColor(parsed.label, pct);
                  return (
                    <div key={raw} className="pp-bar-row">
                      <GameIcon name={iconForLabel(parsed.label)} className="" style={{ color: fill }} />
                      <span>{parsed.label}</span>
                      <b>{`${parsed.value}/${parsed.max}`}</b>
                      <span className="sn-bar" aria-hidden="true">
                        <i style={{ transform: `scaleX(${pct / 100})`, '--fill': fill } as CSSProperties} />
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {conditions.length > 0 && (
            <section className="pp-sec">
              <h3>Conditions</h3>
              <div className="pp-chips">
                {conditions.map((c, idx) => <span key={idx} className="pp-chip">{bare(c)}</span>)}
              </div>
            </section>
          )}

          {attrs.length > 0 && (
            <section className="pp-sec">
              <h3>Attributes</h3>
              {(unspent > 0 || actions.some((a) => a.type === 'point')) && (
                <div className="pp-points">{unspent} unspent point{unspent === 1 ? '' : 's'}</div>
              )}
              <div className="pp-list">
                {attrs.map((l, idx) => {
                  if (UNSPENT_POINTS_RE.test(labelOf(l))) return null;
                  const q = parseLine(bare(l), 'stats');
                  const numAttr = q.kind === 'stat' && /^-?\d+$/.test(q.value.trim());
                  const baseMatch = baseAttrs.find((b) => labelOf(b) === labelOf(l));
                  const baseQ = baseMatch ? parseLine(bare(baseMatch), 'stats') : null;
                  const baseVal = baseQ?.kind === 'stat' ? Number(baseQ.value) : Number(q.kind === 'stat' ? q.value : 0);
                  const curVal = q.kind === 'stat' ? Number(q.value) : 0;
                  const canSpend = numAttr && !l.startsWith('!') && (unspent > 0 || curVal > baseVal);
                  return (
                    <div key={idx} className="pp-row">
                      <GameIcon name={iconForLabel(q.kind === 'stat' || q.kind === 'key' ? q.label : l)} className="" />
                      <span className="nm">{q.kind === 'stat' || q.kind === 'key' ? q.label : bare(l)}</span>
                      {canSpend ? (
                        <>
                          <button
                            type="button"
                            className="ghost sq"
                            disabled={curVal <= baseVal}
                            aria-label={`Take back a point from ${q.label}`}
                            onClick={() => pushAction({ type: 'point', name: q.label, by: -1 }, `Took back a point from ${q.label}`)}
                          >
                            −
                          </button>
                          <span className={`val${curVal > baseVal ? ' up' : ''}`}>{q.value}</span>
                          <button
                            type="button"
                            className="ghost sq"
                            disabled={unspent <= 0}
                            aria-label={`Add a point to ${q.label}`}
                            onClick={() => pushAction({ type: 'point', name: q.label, by: 1 }, `Added a point to ${q.label}`)}
                          >
                            +
                          </button>
                        </>
                      ) : (
                        <span className="val">{q.kind === 'stat' || q.kind === 'key' ? q.value : ''}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {equipLines.length > 0 && (
            <section className="pp-sec">
              <h3>Equipment</h3>
              <div className="pp-list">
                {equipLines.map((l, idx) => {
                  const m = /^([^:]+):\s+(.+)$/.exec(bare(l));
                  const slot = m ? m[1]!.trim() : '';
                  const item = itemDisplayName(m ? m[2]! : bare(l));
                  const locked = l.startsWith('!');
                  const ic = iconForLabel(slot || item);
                  return (
                    <div key={idx} className="pp-row">
                      <GameIcon name={locked ? 'lock' : ic === 'dot' ? 'shield' : ic} className="" />
                      <span className="nm">
                        {item}
                        {slot && <small>{slot}</small>}
                      </span>
                      {!locked && (
                        <button type="button" className="ghost" onClick={() => pushAction({ type: 'unequip', item }, `Unequipped ${item}`)}>
                          Unequip
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {invLines.length > 0 && (
            <section className="pp-sec">
              <h3>Inventory</h3>
              <div className="pp-list">
                {invLines.map((l, idx) => {
                  const item = itemDisplayName(l);
                  const selling = /\(to sell\)/i.test(l);
                  const qty = qtyOf(l);
                  const locked = l.startsWith('!');
                  const isPotion = /pocion|potion|elixir|tonic/.test(fold(item));
                  const slots = equipLines
                    .map((el) => /^([^:]+):\s+(.+)$/.exec(bare(el)))
                    .filter((m): m is RegExpExecArray => !!m)
                    .map((m) => ({ slot: m[1]!.trim(), current: itemDisplayName(m[2]!) }));
                  return (
                    <div key={idx} className="stack tight">
                      <div className="pp-row">
                        <GameIcon name={locked ? 'lock' : isPotion ? 'potion' : 'bag'} className="" />
                        <span className="nm">
                          {item}
                          {qty !== null && qty !== 1 ? ` ×${qty}` : ''}
                          {selling && <span className="sell-tag">to sell</span>}
                        </span>
                        {!locked && (
                          <>
                            <button type="button" className="ghost" onClick={() => setChoosingSlotFor(choosingSlotFor === item ? null : item)}>
                              Equip
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => pushAction({ type: 'sell', item, on: !selling }, selling ? `Kept ${item}` : `Marked ${item} to sell`)}
                            >
                              {selling ? 'Keep' : 'Sell'}
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              aria-label={`More actions for ${item}`}
                              onClick={() => setItemMenuFor(itemMenuFor === item ? null : item)}
                            >
                              ⋯
                            </button>
                          </>
                        )}
                      </div>
                      {choosingSlotFor === item && (
                        <div className="pp-slots">
                          <span>Slot:</span>
                          {slots.map((sl) => (
                            <button
                              key={sl.slot}
                              type="button"
                              className="ghost"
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
                              onClick={() => pushAction({ type: 'equip', item, slot: newSlotName.trim() }, `Equipped ${item} in ${newSlotName.trim()}`)}
                            >
                              Use
                            </button>
                          )}
                          <button type="button" className="ghost" onClick={() => pushAction({ type: 'equip', item, slot: '' }, `Equipped ${item}`)}>
                            No slot
                          </button>
                        </div>
                      )}
                      {itemMenuFor === item && (
                        <div className="pp-slots">
                          <button type="button" className="ghost danger" onClick={() => pushAction({ type: 'drop', item }, `Dropped ${item}`)}>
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

          {skillLines.length > 0 && (
            <section className="pp-sec">
              <h3>Skills</h3>
              <div className="pp-list">
                {skillLines.map((l, idx) => {
                  const locked = l.startsWith('!');
                  const m = /^([^:]+):\s+(.+)$/.exec(bare(l));
                  return (
                    <div key={idx} className="pp-row">
                      <GameIcon name={locked ? 'lock' : 'spark'} className="" />
                      <span className="nm">
                        {m ? m[1] : bare(l)}
                        {m && <small>{m[2]}</small>}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {(moneyLines.length > 0 || resourceLines.length > 0) && (
            <section className="pp-sec">
              <h3>{moneyLines.length && resourceLines.length ? 'Money & Resources' : moneyLines.length ? 'Money' : 'Resources'}</h3>
              <div className="pp-list">
                {[...moneyLines, ...resourceLines].map((l, idx) => {
                  const q = parseLine(bare(l), 'stats');
                  return (
                    <div key={idx} className="pp-row">
                      <GameIcon name={iconForLabel(q.kind === 'stat' || q.kind === 'key' ? q.label : 'coin')} className="" />
                      <span className="nm">{q.kind === 'stat' || q.kind === 'key' ? q.label : bare(l)}</span>
                      <span className="val">{q.kind === 'stat' || q.kind === 'key' ? q.value : ''}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {[...customSections, ...(noteLines.length ? [{ title: 'Notes', key: 'Notes', lines: noteLines }] : [])].map((cs) => (
            <section key={cs.key} className="pp-sec">
              <h3>{cs.title}</h3>
              <div className="pp-list">
                {cs.lines.map((l, idx) => (
                  <div key={idx} className="pp-row">
                    <GameIcon name={l.startsWith('!') ? 'lock' : iconForLabel(l)} className="" />
                    <span className="nm">{bare(l)}</span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </>
      )}

      {sceneOthers.length > 0 && (
        <section className="pp-sec">
          <h3>In this scene</h3>
          <div className="pp-list">
            {sceneOthers.map((other) => {
              const firstGauge = parseSheet(other.text)
                .flatMap((s) => s.lines)
                .map((l) => parseLine(bare(l), 'stats'))
                .find((p) => p.kind === 'gauge');
              return (
                <button key={other.id} type="button" className="pp-scene-card ghost" onClick={() => onOpenAllSheets(other.id)}>
                  <span>{other.name}</span>
                  {firstGauge?.kind === 'gauge' && <span className="hint">{`${firstGauge.label} ${firstGauge.value}/${firstGauge.max}`}</span>}
                </button>
              );
            })}
          </div>
        </section>
      )}

      <div className="pp-footer">
        {hero && !editingRaw && (
          <button type="button" className="ghost" onClick={() => { setRawDraft(baseText); setEditingRaw(true); }}>
            Edit as text
          </button>
        )}
        <button type="button" className="ghost" onClick={() => onOpenAllSheets()}>All sheets</button>
        <button type="button" className="ghost" disabled={busy || updatingSheets} onClick={onUpdateSheetsNow}>
          {updatingSheets ? 'Updating…' : 'Update now'}
        </button>
      </div>

      <span className="sr" role="status" aria-live="polite">{liveStatus}</span>
    </>
  );

  if (variant === 'fixed') {
    return <aside ref={panelRef} className="protag-panel-fixed" aria-label="Protagonist">{content}</aside>;
  }
  return (
    <div className="protag-panel-scrim" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside ref={panelRef} className="protag-panel-drawer" role="dialog" aria-modal="true" aria-label="Protagonist">
        {content}
      </aside>
    </div>
  );
}
