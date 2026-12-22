import { useRef, useState } from 'react';
import type { SheetUpdateRecord, Turn, Usage } from '../core/types.ts';
import { allVersionsTotal, fmtTotal, fmtUsd, usdOf } from '../core/spend.ts';
import { fmtPct, fmtTokens, statsOf } from './stats.ts';
import { handleTablistKeyDown, useFocusTrap } from './common.tsx';
import './UsageDetailsModal.css';

interface RequestTab {
  id: string;
  label: string;
  model: string;
  finishReason: string;
  usage: Usage | null;
  note?: string;
}

interface UsageDetailsModalProps {
  turn: Turn;
  sheetUpdate?: SheetUpdateRecord;
  onClose: () => void;
}

function cacheRatioOf(u: Usage | null): number | null {
  if (!u || u.promptTokens === null || u.promptTokens <= 0 || u.cacheReadTokens === null) return null;
  return u.cacheReadTokens / u.promptTokens;
}

export function UsageDetailsModal({ turn, sheetUpdate, onClose }: UsageDetailsModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  useFocusTrap(modalRef, true, onClose);

  const tabs: RequestTab[] = [];
  const rounds = turn.rounds ?? [];
  const narrationCount = rounds.filter(r => r.purpose !== 'media' && r.purpose !== 'sheets').length;
  let narration = 0;
  rounds.forEach((r, idx) => {
    const isMedia = r.purpose === 'media';
    const label = isMedia ? 'Media Picker' : r.purpose === 'sheets' ? 'Sheet AI'
      : narrationCount > 1 ? `Narration #${++narration}` : 'Narration';
    tabs.push({
      id: `round-${idx}`,
      label,
      model: r.model || turn.model || 'Unknown',
      finishReason: r.finishReason || '—',
      usage: r.usage,
      note: isMedia ? turn.media?.message : undefined,
    });
  });

  if (tabs.length === 0 && turn.usage) {
    tabs.push({
      id: 'turn-usage',
      label: 'Narration',
      model: turn.model || 'Unknown',
      finishReason: '—',
      usage: turn.usage,
    });
  }

  const sheetRec = sheetUpdate ?? turn.sheetUpdate;
  if (sheetRec?.usage && !rounds.some(r => r.purpose === 'sheets')) {
    tabs.push({
      id: 'sheet-ai',
      label: 'Sheet AI',
      model: sheetRec.model || 'Sheet model',
      finishReason: sheetRec.status,
      usage: sheetRec.usage,
    });
  }

  const [activeId, setActiveId] = useState<string>(tabs[0]?.id ?? 'summary');
  const activeTab = tabs.find((x) => x.id === activeId) ?? tabs[0];
  const tabIds = tabs.map((x) => x.id);
  const turnStats = statsOf(turn);
  const allVersions = allVersionsTotal(turn);

  const u = activeTab?.usage ?? null;
  const cachePct = cacheRatioOf(u);
  const cost = usdOf(u);

  return (
    <div className="usage-modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        ref={modalRef}
        tabIndex={-1}
        className="usage-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Usage details"
      >
        <header className="usage-modal-head">
          <h3>Usage Details</h3>
          <button type="button" className="ghost usage-modal-close" onClick={onClose} aria-label="Close usage details">✕</button>
        </header>

        {tabs.length > 1 && (
          <div className="usage-modal-tabs" role="tablist" aria-label="Requests in this turn">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab?.id === tab.id}
                tabIndex={activeTab?.id === tab.id ? 0 : -1}
                onClick={() => setActiveId(tab.id)}
                onKeyDown={(e) => handleTablistKeyDown(e, tabIds, activeTab?.id ?? tabIds[0]!, setActiveId)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {activeTab ? (
          <table className="usage-detail-table">
            <thead>
              <tr>
                <th>Metric</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Model</td><td className="mono">{activeTab.model}</td></tr>
              <tr><td>Finish Reason</td><td>{activeTab.finishReason}</td></tr>
              <tr><td>Prompt Tokens</td><td>{fmtTokens(u?.promptTokens ?? null)}</td></tr>
              <tr><td>Output Tokens</td><td>{fmtTokens(u?.completionTokens ?? null)}</td></tr>
              {typeof u?.reasoningTokens === 'number' && (
                <tr><td>Reasoning Tokens</td><td>{fmtTokens(u.reasoningTokens)}</td></tr>
              )}
              <tr>
                <td>Cached Tokens</td>
                <td className={cachePct !== null && cachePct > 0 ? 'usage-cache-hit' : undefined}>
                  {u?.cacheReadTokens !== null && u?.cacheReadTokens !== undefined
                    ? `${fmtTokens(u.cacheReadTokens)}${cachePct !== null ? ` (${fmtPct(cachePct)})` : ''}`
                    : 'unknown'}
                </td>
              </tr>
              <tr><td>Cache Write Tokens</td><td>{fmtTokens(u?.cacheWriteTokens ?? null)}</td></tr>
              <tr className="usage-total-row">
                <td>Total Tokens</td>
                <td>{fmtTokens(u?.totalTokens ?? null)}</td>
              </tr>
              <tr>
                <td>Reported Cost (USD)</td>
                <td>{cost === null ? 'unknown' : fmtUsd(cost)}</td>
              </tr>
            </tbody>
          </table>
        ) : (
          <p className="hint">No provider usage breakdown was reported for this turn.</p>
        )}

        {activeTab?.note && <p className="hint" style={{ marginTop: 8 }}>{activeTab.note}</p>}

        <footer className="usage-modal-foot">
          <span>Turn total: <strong>{turnStats.costUsd === null ? 'cost unknown' : fmtUsd(turnStats.costUsd)}</strong> · {fmtPct(turnStats.cacheRatio)} cache</span>
          {allVersions && <span>All alternatives: {fmtTotal(allVersions)}</span>}
        </footer>
      </div>
    </div>
  );
}
