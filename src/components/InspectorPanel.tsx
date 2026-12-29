import { visibleNarration } from '../core/notes.ts';
import { sceneCastAt, sceneTracking } from '../core/sceneCast.ts';
import { useEffect, useState } from 'react';
import type { ChatBody, ChatMessage, MechReceipt, RoundMechanics, Settings, SpendBucket, Story, ToolCall, Turn, Usage } from '../core/types.ts';
import { formatPerM, type Catalog, type ModelDescriptor } from '../core/models.ts';
import type { CastReport, CastRow } from '../core/castContext.ts';
import { providerSelectionApplies, type ProviderDiscovery, type ProviderResult } from '../core/providers.ts';
import { settingsOnConnection, storyOnConnection } from '../core/modelChoice.ts';
import { estimateNextSheetUpdate, resolveSheetAiPricing, sheetAiModel } from '../core/sheetAi.ts';
import { MechanicalOutcomes } from './MechanicalOutcomes.tsx';
import { fmtTotal, fmtUsd, ledgerTotal, usdOf } from '../core/spend.ts';
import type { SessionSpend } from '../core/spend.ts';
import { buildRequest, estimateTokens, firstDiff, prefixHash } from '../core/prompts.ts';
import { validateEndpoint } from '../core/endpoint.ts';
import { normalizeUsage } from '../core/usage.ts';
import type { RunRequest } from '../core/runTurn.ts';
import { levelToSlider, sliderToLevel, summarizeTelemetry, TELEMETRY_META, telemetryOf, telemetryToJsonl, telemetryToMarkdown } from '../core/telemetryLog.ts';
import { hidePolicy } from '../core/appPolicy.ts';
import { deleteStoryTelemetry, telemetryLogUrl } from '../api.ts';
import { hasModelRequests } from './stats.ts';
import { Field } from './common.tsx';
import './SheetsPanel.css';

export interface LastSent {
  label: string;
  requests: RunRequest[];
}

const show = (n: number | null) => (n === null ? 'unknown' : n.toLocaleString('en-US'));
const msgChars = (m: ChatMessage) => (m.content ?? '').length;
const pretty = (s: unknown): string => {
  if (typeof s !== 'string') return JSON.stringify(s ?? null, null, 2);
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
};

function UsageTable({ u }: { u: Usage | null }) {
  if (!u) return <p className="hint">The provider reported no usage for this request.</p>;
  const ratio = u.cacheReadTokens !== null && u.promptTokens ? `${Math.round((u.cacheReadTokens / u.promptTokens) * 100)}% of prompt tokens read from cache` : 'unknown';
  return (
    <>
      <table className="usage">
        <tbody>
          <tr><th>Prompt tokens</th><td>{show(u.promptTokens)}</td></tr>
          <tr><th>Completion tokens</th><td>{show(u.completionTokens)}</td></tr>
          <tr><th>of which reasoning</th><td>{show(u.reasoningTokens ?? null)}</td></tr>
          <tr><th>Cache read</th><td>{show(u.cacheReadTokens)}</td></tr>
          <tr><th>Cache write</th><td>{show(u.cacheWriteTokens)}</td></tr>
          <tr><th>Cache share</th><td>{ratio}</td></tr>
          <tr><th>Cost (USD)</th><td>{fmtUsd(usdOf(u))}</td></tr>
        </tbody>
      </table>
      <details><summary>Raw usage</summary><pre>{JSON.stringify(u.diagnostics, null, 2)}</pre></details>
    </>
  );
}

function sumKnown(list: (number | null)[]) {
  const known = list.filter((n): n is number => n !== null);
  return { total: known.reduce((a, b) => a + b, 0), missing: list.length - known.length };
}

function Totals({ story }: { story: Story }) {
  const used = story.turns.filter(hasModelRequests);
  if (!used.length) return <p className="hint">No model turns in this story yet.</p>;
  const rows: Array<[string, (u: Usage) => number | null, boolean]> = [
    ['Prompt tokens', (u) => u.promptTokens, false],
    ['Completion tokens', (u) => u.completionTokens, false],
    ['of which reasoning', (u) => u.reasoningTokens ?? null, false],
    ['Cache read', (u) => u.cacheReadTokens, false],
    ['Cache write', (u) => u.cacheWriteTokens, false],
    ['Cost (USD)', usdOf, true],
  ];
  return (
    <table className="usage">
      <tbody>
        {rows.map(([label, pick, isCost]) => {
          const s = sumKnown(used.map((t) => (t.usage ? pick(t.usage) : null)));
          const val = s.missing === used.length ? 'unknown' : isCost ? fmtUsd(s.total) : s.total.toLocaleString('en-US');
          return (
            <tr key={label}>
              <th>{label}</th>
              <td>{val}{s.missing > 0 && s.missing < used.length ? <span className="hint"> (+ {s.missing} turn{s.missing === 1 ? '' : 's'} unknown)</span> : null}</td>
            </tr>
          );
        })}
        <tr><th>Model turns</th><td>{used.length}</td></tr>
      </tbody>
    </table>
  );
}

const PLACEMENT: Record<CastRow['placement'], string> = {
  identity: 'Identity only', permanent: 'Always sent', history: 'In history', insert: 'New reference',
  temporary: 'Temporary', prepared: 'Prepared', dormant: 'Dormant',
};

const sceneIssues = {
  invalid: 'Invalid scene cast format',
  ambiguous: 'Ambiguous character name or alias',
  unknown: 'Unknown character in scene cast',
  protagonist: 'Scene cast included the protagonist',
};

function SheetInspector({ story, turn }: { story: Story; turn: Turn }) {
  const cast = sceneCastAt(story, story.turns.indexOf(turn));
  const sheetName = (id: string) => story.sheets?.list.find(s => s.id === id)?.name ?? 'Removed sheet';
  const present = cast ? [
    ...cast.castIds.map(id => story.cast.find(c => c.id === id)?.name ?? 'Removed character'),
    ...cast.sheetIds.map(sheetName),
    ...(cast.unlinkedNames ?? []).map(name => `${name} (name only)`),
  ] : undefined;
  const edited = turn.sheetUpdate?.status === 'updated' ? turn.sheetUpdate.changes.filter(c =>
    !c.undone && ['added', 'changed', 'created', 'removed', 'moved'].includes(c.result)) : [];
  const names = [...new Set(edited.map(c => c.sheetName))];
  const hint = !sceneTracking(story) ? 'Notes is off. Auto uses mentions.'
    : turn.sceneCastIssue ? ''
    : !cast ? 'No roster yet. Auto uses mentions until one is reported.'
    : !turn.sceneCast ? 'No new roster in this reply. Kept the last valid roster.'
    : 'Auto uses this roster for the following request.';
  return (
    <section className="stack tight cast-inspector" aria-label="Scene and sheets">
      <h3>Scene and sheets</h3>
      <div className="kv small">
        <span>NPCs at end</span><span>{present ? present.join(', ') || 'None' : 'Not reported'}</span>
        <span>Sheets sent</span><span>{turn.sentSheetIds ? turn.sentSheetIds.map(sheetName).join(', ') || 'None' : 'Not recorded'}</span>
        <span>Sheets edited</span><span>{names.join(', ') || (turn.sheetUpdate?.status === 'review' ? 'Awaiting review' : 'None')}</span>
      </div>
      {turn.sceneCastIssue && <p className="warn" role="status">
        {sceneIssues[turn.sceneCastIssue]}. {cast ? 'Kept the last valid roster.' : 'No previous roster. Auto uses mentions.'}
      </p>}
      {hint && <p className="hint">{hint}</p>}
    </section>
  );
}

function CastInspector({ report, model }: { report: CastReport; model?: ModelDescriptor }) {
  const { fixedTokens, historyTokens, newTokens, temporaryTokens, fullTokens } = report;
  const total = fixedTokens + historyTokens + newTokens + temporaryTokens;
  const delta = fullTokens - total;
  const input = model?.inputPerM;
  const read = model?.cacheReadPerM;
  return (
    <section className="stack tight cast-inspector" aria-label="Character context">
      <h3>Character context</h3>
      <p className="hint">Estimated character text only. A profile in history still takes space. Only the provider can confirm cache hits.</p>
      <div className="kv small">
        <span>Full / selected</span><span>~{show(fullTokens)} / {show(total)} tokens</span>
        <span>{delta < 0 ? 'Extra context' : 'Space saved'}</span><span>~{show(Math.abs(delta))} tokens</span>
        <span>Fixed / in history</span><span>{show(fixedTokens)} / {show(historyTokens)}</span>
        <span>New / temporary</span><span>{show(newTokens)} / {show(temporaryTokens)}</span>
      </div>
      {input != null ? (
        <p className="hint">
          Catalogue estimates, full → selected: {fmtUsd(fullTokens * input / 1e6)} → {fmtUsd(total * input / 1e6)} without cache.
          {read != null
            ? ` With all fixed and historical text cached: ${fmtUsd(fullTokens * read / 1e6)} → ${fmtUsd(((fixedTokens + historyTokens) * read + (newTokens + temporaryTokens) * input) / 1e6)}.`
            : ' Cache price not reported.'}
          {' '}Excludes route differences, cache writes and output. Not an invoice.
        </p>
      ) : <p className="hint">Input price unavailable. Browse Models to load catalogue prices. Token savings are not a billing estimate.</p>}
      <details className="prompt-block">
        <summary>Why these profiles? ({report.rows.length})</summary>
        <p className="hint">Mentions count matching turns in the last {report.turns} visible turns. New details can be reused while their turn stays in history.</p>
        <ul className="cast-context-list">
          {report.rows.map((row, i) => (
            <li key={i}>
              <strong>{row.name || 'Unnamed'}</strong> · {PLACEMENT[row.placement]} · {row.reason}
              <div className="hint">{show(row.fixedTokens)} fixed + {show(row.sentTokens)} detail tokens · {row.mentions} matching turns</div>
              {input != null && read != null && row.detailTokens > 0 && (
                <div className="hint">Full details per use: {fmtUsd(row.detailTokens * read / 1e6)} cached · {fmtUsd(row.detailTokens * input / 1e6)} uncached</div>
              )}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

function Spending({ story, session }: { story: Story; session: SessionSpend }) {
  const l = story.spend;
  const total = ledgerTotal(l);
  const rows: Array<[string, SpendBucket | undefined]> = [
    ['Narration', l?.narration],
    ['Image picker', l?.media],
    ['Sheets', l?.sheets],
    ['Chapter summaries', l?.summary],
  ];
  return (
    <section className="stack" aria-label="Spending">
      <h3>Spending</h3>
      <table className="usage spend-table">
        <tbody>
          <tr><th>Story total</th><td>{fmtTotal(total)}</td></tr>
          {rows.map(([label, b]) => (
            <tr key={label}><th>{label}</th><td>{b ? fmtTotal(b) : fmtUsd(0)}<span className="hint"> · {b?.requests ?? 0} request{b?.requests === 1 ? '' : 's'}{b?.unknown ? `, ${b.unknown} without cost` : ''}</span></td></tr>
          ))}
          <tr><th>Requests</th><td>{total.requests}{total.unknown ? ` (${total.unknown} without a reported cost)` : ''}</td></tr>
          {!!l?.tokens && <tr><th>Tokens used</th><td>{l.tokens.toLocaleString('en-US')}<span className="hint"> · sent and received, as reported</span></td></tr>}
          <tr><th>This session</th><td>{fmtTotal(session)}</td></tr>
        </tbody>
      </table>
      <p className="hint">
        Amounts are in US dollars. The story total counts what this story spent since {new Date(l?.since ?? story.createdAt).toLocaleDateString('en-US')}; deleting or rewinding replies never lowers it.
        {l?.backfilled ? ' Earlier chapter summaries, failed requests and deleted replies were not recorded.' : ''} The session is this tab since the story was opened. A request with no reported USD cost is counted as unknown, so the total is a lower bound (≥).
      </p>
    </section>
  );
}

function Messages({ body, calls }: { body: ChatBody; calls?: ToolCall[] }) {
  return (
    <>
    <p className="hint mech-round-data">Tools: {body.tools === undefined ? 'absent' : `${body.tools.length} · ${JSON.stringify(body.tools).length.toLocaleString('en-US')} characters`} · Tool messages: {body.messages.filter((m) => m.role === 'tool').length}</p>
    <ol className="msg-list small">
      {body.messages.map((m, i) => (
        <li key={i} className={`msg-${m.role}`}>
          <span className="mono">{m.role}</span>
          {' · '}{msgChars(m).toLocaleString('en-US')} chars
          {m.role === 'tool' && <details><summary>Tool result · {m.tool_call_id}</summary><pre>{m.content}</pre></details>}
          {m.role === 'assistant' && !!m.tool_calls?.length && <details><summary>Replayed calls · {m.tool_calls.length}</summary><pre>{pretty(m.tool_calls)}</pre></details>}
        </li>
      ))}
    </ol>
    {calls && <details><summary>Returned calls · {calls.length}</summary><pre>{pretty(calls)}</pre></details>}
    </>
  );
}

function Sizes({ data: d }: { data: RoundMechanics }) {
  return <dl className="mech-sizes">
    <dt>Catalogue</dt><dd>{d.catalogueChars} characters</dd>
    <dt>Sheet context</dt><dd>{d.sheetsChars} characters</dd>
    <dt>Tool results</dt><dd>{d.resultsChars} characters</dd>
    <dt>Sheets omitted</dt><dd>{d.omittedSheets}</dd><dt>Returned calls</dt><dd>{d.calls}</dd>
  </dl>;
}

function ReceiptDetails({ receipts, label }: { receipts?: readonly MechReceipt[]; label: string }) {
  if (!receipts?.length) return null;
  return <details><summary>{label} · {receipts.length}</summary>
    <MechanicalOutcomes receipts={receipts} />
    {receipts.map((r) => <details key={r.id} className="mech-saved-receipt">
      <summary>Raw receipt #{r.id} · {r.tool}</summary>
      <pre>{pretty(r)}</pre>
    </details>)}
  </details>;
}

function SavedRounds({ turn }: { turn: Turn }) {
  const version = turn.swipes?.[turn.swipeIndex ?? 0];
  const receipts = version ? version.receipts : turn.receipts;
  return <>
    {(turn.swipes?.length ?? 0) > 1 && <p className="hint">Shown alternative: {(turn.swipeIndex ?? 0) + 1} of {turn.swipes!.length}</p>}
    {turn.rounds.map((r, i) => r.mechanics && <details className="mech-round-data" key={i}>
      <summary>Round {i + 1} mechanics · {r.mechanics.calls} calls</summary>
      <Sizes data={r.mechanics} />
      {r.narratedWithCalls && <p className="hint">Prose returned with calls was replayed, not saved as narration.</p>}
    </details>)}
    <ReceiptDetails receipts={receipts} label="Saved receipts" />
    {!!turn.playerRolls?.length && <details><summary>Saved player rolls · {turn.playerRolls.length}</summary>
      <MechanicalOutcomes rolls={turn.playerRolls} /><details><summary>Raw player rolls</summary><pre>{pretty(turn.playerRolls)}</pre></details>
    </details>}
  </>;
}

function downloadText(name: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function TelemetrySection({ story, update, busy }: { story: Story; update?: (f: (s: Story) => Story) => void; busy?: boolean }) {
  const cfg = telemetryOf(story);
  const meta = TELEMETRY_META[cfg.level];
  const entries = story.telemetryLog ?? [];
  const summary = summarizeTelemetry(entries);
  const slug = story.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || story.id;
  const setCfg = (patch: Partial<typeof cfg>) => update?.((s) => ({ ...s, telemetry: { ...telemetryOf(s), ...patch } }));

  return (
    <section className="stack card" aria-label="Telemetry and message logging">
      <h3>Telemetry &amp; message logging</h3>
      {update && (
        <>
          <Field label={`Logging level · ${meta.title}`} hint={meta.summary}>
            <input
              type="range"
              min={0}
              max={2}
              step={1}
              disabled={busy}
              aria-label="Story telemetry logging level"
              aria-valuetext={meta.title}
              value={levelToSlider(cfg.level)}
              onChange={(e) => setCfg({ level: sliderToLevel(Number(e.target.value)) })}
            />
          </Field>
          <div className="row tight" style={{ justifyContent: 'space-between', fontSize: '0.78rem', opacity: 0.8 }}>
            <span>0 · Off</span>
            <span>1 · Metrics</span>
            <span>2 · Full messages</span>
          </div>
          {cfg.level !== 'off' && (
            <div className="preference">
              <label className="switch">
                <span>Also save JSONL file on local server (<code>data/telemetry/</code>)</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={cfg.persistToDisk}
                  disabled={busy}
                  onChange={(e) => setCfg({ persistToDisk: e.target.checked })}
                />
              </label>
              <p className="hint">Server logs are plain text, even for encrypted stories. Leave this off to keep logs inside the story.</p>
            </div>
          )}
        </>
      )}
      {entries.length > 0 ? (
        <>
          <table className="usage">
            <tbody>
              <tr><th>Logged exchanges</th><td>{summary.entries} ({summary.requests} requests)</td></tr>
              <tr><th>Weighted cache hit</th><td>{summary.avgCacheHitPct !== null ? `${summary.avgCacheHitPct}%` : 'unknown'}</td></tr>
              <tr><th>Prefix hash changes</th><td>{summary.prefixChanges}</td></tr>
              <tr><th>Avg latency / speed</th><td>{summary.avgWallMs !== null ? `${(summary.avgWallMs / 1000).toFixed(2)} s` : '—'} · {summary.avgTokensPerSec !== null ? `${summary.avgTokensPerSec} tok/s` : '—'}</td></tr>
              <tr><th>Tool calls</th><td>{summary.toolCallsTotal} ({summary.toolCallsOk} ok{summary.toolCallsFailed ? `, ${summary.toolCallsFailed} failed` : ''})</td></tr>
              <tr><th>Logged cost (USD)</th><td>{summary.totalCostUsd !== null ? fmtUsd(summary.totalCostUsd) : 'unknown'}</td></tr>
            </tbody>
          </table>
          <div className="row tight wrap">
            <button type="button" className="ghost small-btn" onClick={() => downloadText(`${slug}.telemetry.jsonl`, telemetryToJsonl(entries), 'application/x-ndjson')}>Export JSONL</button>
            <button type="button" className="ghost small-btn" onClick={() => downloadText(`${slug}.telemetry.md`, telemetryToMarkdown(story, entries), 'text/markdown')}>Export Markdown report</button>
            {cfg.persistToDisk && (
              <a className="ghost small-btn button" href={telemetryLogUrl(story.id)} download={`${story.id}.telemetry.jsonl`}>Server JSONL</a>
            )}
            {update && (
              <button
                type="button"
                className="ghost small-btn danger-text"
                disabled={busy}
                onClick={() => {
                  update((s) => ({ ...s, telemetryLog: [] }));
                  if (cfg.persistToDisk) void deleteStoryTelemetry(story.id);
                }}
              >
                Clear log
              </button>
            )}
          </div>
          <details>
            <summary>Logged exchanges ({entries.length})</summary>
            <div className="stack tight" style={{ marginTop: 8 }}>
              {[...entries].reverse().slice(0, 30).map((e) => {
                const primary = e.rounds.find((r) => r.purpose !== 'media') ?? e.rounds[0];
                return (
                  <details key={e.id} className="mech-saved-receipt">
                    <summary>
                      {e.label} · {primary?.model ?? '—'} · {e.cacheHitPct !== null ? `cache ${e.cacheHitPct}%` : 'cache —'} · {(e.wallMs / 1000).toFixed(2)}s{e.tokensPerSec ? ` · ${e.tokensPerSec} tok/s` : ''}{e.costUsd !== null ? ` · ${fmtUsd(e.costUsd)}` : ''}
                    </summary>
                    <pre>{JSON.stringify(e, null, 2)}</pre>
                  </details>
                );
              })}
            </div>
          </details>
        </>
      ) : (
        <p className="hint">{cfg.level === 'off' ? 'Move the slider to Metrics or Full messages to record per-turn telemetry.' : 'No logged turns yet. Send a message or Continue to record telemetry.'}</p>
      )}
    </section>
  );
}

const PURPOSE_LABEL: Record<NonNullable<RunRequest['purpose']>, string> = {
  narration: 'narration',
  media: 'media selection',
  sheets: 'sheet update',
  summary: 'chapter summary',
  impersonate: 'impersonate',
};

function ExchangeRounds({ exchange }: { exchange: LastSent }) {
  return (
    <>
      {exchange.requests.map((r, i) => {
        const kind = PURPOSE_LABEL[r.purpose ?? 'narration'];
        return r.response.ok ? (
          <details key={i} className="card round" open={i === exchange.requests.length - 1}>
            <summary>
              Round {i + 1} · {kind}
              {r.response.finishReason ? ` · ${r.response.finishReason}` : ''}
            </summary>
            <p className="mono small">POST {r.response.request.url}{r.response.requestId ? ` · request ${r.response.requestId}` : ''}{r.response.model ? ` · ${r.response.model}` : ''}</p>
            <Messages body={r.body} calls={r.response.toolCalls ?? []} />
            {r.mechanics && <details><summary>Round mechanics</summary><Sizes data={r.mechanics} /></details>}
            <ReceiptDetails receipts={r.receipts} label="Local results" />
            <UsageTable u={normalizeUsage(r.response.usage, r.response.providerExtras)} />
            <details><summary>Body as sent</summary><pre>{pretty(r.response.request.body)}</pre></details>
          </details>
        ) : (
          <details key={i} className="card round" open>
            <summary>Request {i + 1} · {kind} · failed</summary>
            <p className="warn">{r.response.error.message}</p>
            <p className="hint">Usage is unknown. A failed or stopped request may still be billed.</p>
            <Messages body={r.body} />
            {r.mechanics && <details><summary>Attempted round mechanics</summary><Sizes data={r.mechanics} /></details>}
            <details><summary>Attempted request body</summary><pre>{JSON.stringify(r.body, null, 2)}</pre></details>
          </details>
        );
      })}
    </>
  );
}

export function InspectorPanel({
  story,
  update,
  busy,
  settings,
  hasKey,
  draft,
  lastSent,
  lastBackground,
  prevBody,
  session,
  catalog,
  loadProviders,
}: {
  story: Story;
  update?: (f: (s: Story) => Story) => void;
  /** A reply is being written, so the story cannot change yet. */
  busy?: boolean;
  settings: Settings;
  hasKey: boolean;
  draft: string;
  lastSent: LastSent | null;
  lastBackground?: LastSent | null;
  prevBody: ChatBody | null;
  session: SessionSpend;
  catalog?: Catalog;
  loadProviders?: (model: string, signal: AbortSignal) => Promise<ProviderResult>;
}) {
  const ep = validateEndpoint(settings.baseUrl);
  const built = buildRequest(story, settings, draft.trim());
  // What is shown, never what is sent: the app global policy appears as a placeholder.
  const shown = built.ok ? hidePolicy(built.body, story.app_global_policy?.text) : null;
  const sheetAiOn = story.sheets?.settings.enabled === true && story.sheets.settings.updates !== 'direct';
  const fallbackModel = settingsOnConnection(settings).model;
  const sheetModel = sheetAiOn ? sheetAiModel(story, settings.baseUrl, fallbackModel) : '';
  const [sheetDiscovery, setSheetDiscovery] = useState<{ key: string; data: ProviderDiscovery } | null>(null);
  const sheetDiscKey = `${settings.baseUrl}\n${sheetModel}`;
  useEffect(() => {
    if (!sheetAiOn || !sheetModel || !loadProviders || !providerSelectionApplies(settings.baseUrl)) return;
    if (sheetDiscovery?.key === sheetDiscKey) return;
    const ac = new AbortController();
    void loadProviders(sheetModel, ac.signal).then((r) => {
      if (!ac.signal.aborted && r.ok) setSheetDiscovery({ key: sheetDiscKey, data: r.discovery });
    });
    return () => ac.abort();
  }, [sheetAiOn, sheetModel, settings.baseUrl, loadProviders, sheetDiscovery?.key, sheetDiscKey]);
  const sheetDescriptor = sheetAiOn ? catalog?.models.find((m) => m.id === sheetModel) : undefined;
  const sheetEstimate = sheetAiOn
    ? estimateNextSheetUpdate(
        story,
        settings.baseUrl,
        fallbackModel,
        resolveSheetAiPricing(storyOnConnection(story, settings.baseUrl).sheets?.settings.provider, sheetModel, settings.baseUrl, sheetDescriptor, sheetDiscovery?.key === sheetDiscKey ? sheetDiscovery.data : null),
      )
    : null;
  const [picked, setPicked] = useState('');
  const latest = story.turns.at(-1);
  const saved = story.turns.find((t) => t.id === picked) ?? latest;
  return (
    <div className="stack">
      <TelemetrySection story={story} update={update} busy={busy} />
      <Spending story={story} session={session} />
      {latest && story.sheets?.settings.enabled && <SheetInspector story={story} turn={latest} />}
      <section className="stack">
        <h3>Next request (preview)</h3>
        {!built.ok && <p className="warn">Cannot build a request yet: {built.reason}</p>}
        <p className="mono small">POST {ep.ok ? `${ep.url}/chat/completions` : '(invalid endpoint)'}</p>
        <p className="mono small">Authorization: {hasKey ? '****** (key set, hidden)' : '(none, no key set)'}</p>
        {built.ok && shown && (
          <>
            <div className="kv small">
              <span>Prefix hash</span><code>{prefixHash(built.body)}</code>
              <span>Size</span><span>≈ {estimateTokens(JSON.stringify(built.body)).toLocaleString('en-US')} tokens (estimate)</span>
              <span>Changed vs last sent</span><span>{prevBody ? firstDiff(prevBody, built.body) : 'nothing sent yet in this session'}</span>
              {built.sceneSheets && (
                <>
                  <span>Next sheets</span>
                  <span>
                    {built.sceneSheets.included.length
                      ? `${built.sceneSheets.included.join(', ')} (${built.sceneSheets.chars.toLocaleString('en-US')} chars)`
                      : 'None'}
                  </span>
                </>
              )}
            </div>
            {built.castReport && <CastInspector report={built.castReport} model={catalog?.models.find((m) => m.id === built.body.model)} />}
            <Messages body={shown} />
            <details><summary>Full JSON body</summary><pre>{JSON.stringify(shown, null, 2)}</pre></details>
          </>
        )}
      </section>
      {sheetEstimate && (
        <section className="stack" aria-label="Next Sheet AI update preview">
          <h3>Next Sheet AI update (0% cache baseline)</h3>
          <div className="kv small">
            <span>Model</span><span>{sheetEstimate.model || '(none chosen)'}</span>
            <span>Scope</span>
            <span>
              {sheetEstimate.basis === 'pending'
                ? `${sheetEstimate.turnsCovered} waiting ${sheetEstimate.turnsCovered === 1 ? 'reply' : 'replies'}${sheetEstimate.waitingTurns > sheetEstimate.turnsCovered ? ` (of ${sheetEstimate.waitingTurns} waiting)` : ''}`
                : `Projected next update (${sheetEstimate.turnsCovered} ${sheetEstimate.turnsCovered === 1 ? 'reply' : 'replies'})`}
            </span>
            <span>Input (0% cache)</span>
            <span>≈ {sheetEstimate.inputTokens.toLocaleString('en-US')} tok (~{sheetEstimate.systemTokens.toLocaleString('en-US')} system + ~{sheetEstimate.userTokens.toLocaleString('en-US')} sheets &amp; passage · {sheetEstimate.sheetsIncluded} {sheetEstimate.sheetsIncluded === 1 ? 'sheet' : 'sheets'})</span>
            <span>Est. output</span>
            <span>≈ {sheetEstimate.estimatedOutputTokens.toLocaleString('en-US')} tok ({sheetEstimate.outputBasis === 'history' ? 'story avg' : sheetEstimate.outputBasis === 'first_sheet' ? 'initial sheet' : 'typical diff'} · cap {sheetEstimate.maxOutputTokens.toLocaleString('en-US')})</span>
            <span>Rate</span>
            <span>
              {sheetEstimate.pricing.source === 'unknown'
                ? 'Price not reported'
                : `${sheetEstimate.pricing.label} · ${formatPerM(sheetEstimate.pricing.inputPerM)} in · ${formatPerM(sheetEstimate.pricing.outputPerM)} out`}
            </span>
            <span>Est. cost (0% cache)</span>
            <span>
              {sheetEstimate.estimatedTotalUsd !== null
                ? `${fmtUsd(sheetEstimate.estimatedTotalUsd)}${sheetEstimate.maxTotalUsd !== null ? ` (ceiling ${fmtUsd(sheetEstimate.maxTotalUsd)})` : ''}${sheetEstimate.pricing.subscriptionCovered ? ' · Included in NanoGPT subscription on Auto' : ''}`
                : 'unknown'}
            </span>
          </div>
          <p className="hint">Estimated strictly at 0% prompt cache because Sheet AI sends a short system prompt and fresh sheets + passage each call.</p>
        </section>
      )}
      <section className="stack">
        <h3>Last exchange{lastSent ? ` · ${lastSent.label}` : ''}</h3>
        {lastSent && lastSent.requests.length ? (
          <ExchangeRounds exchange={lastSent} />
        ) : (
          <p className="note">Nothing has been sent in this session yet.</p>
        )}
      </section>
      {lastBackground && lastBackground.requests.length > 0 && (
        <section className="stack">
          <h3>Last background exchange · {lastBackground.label}</h3>
          <ExchangeRounds exchange={lastBackground} />
        </section>
      )}
      {saved && (
        <section className="stack">
          <h3>{saved === latest ? 'Last turn' : 'Saved turn'}</h3>
          {story.turns.length > 1 && <Field label="Inspect saved turn"><select value={saved.id} onChange={(e) => setPicked(e.target.value)}>
            {story.turns.map((t, i) => <option key={t.id} value={t.id}>Turn {i + 1} · {(t.kind === 'action' && t.input ? t.input : visibleNarration(t.narration)).slice(0, 60)}</option>)}
          </select></Field>}
          {saved !== latest && (saved.sentSheetIds || saved.sceneCast || saved.sceneCastIssue) && <SheetInspector story={story} turn={saved} />}
          <div className="kv small">
            <span>Requests</span><span>{saved.rounds.length}</span>
            <span>Prefix hash</span><code>{saved.prefixHash ?? 'unknown'}</code>
            <span>First change</span><span>{saved.firstDiff ?? 'unknown'}</span>
          </div>
          {hasModelRequests(saved) && <UsageTable u={saved.usage} />}
          <SavedRounds turn={saved} />
        </section>
      )}
      <section className="stack">
        <h3>Story totals</h3>
        <Totals story={story} />
        <p className="hint">Totals include only reported values. Costs are shown only when reported in USD. Cache share is not a discount: cached tokens may still be billed.</p>
      </section>
    </div>
  );
}
