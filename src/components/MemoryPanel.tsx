import { useEffect, useState } from 'react';
import type { Catalog, CatalogResult } from '../core/models.ts';
import type { Chapter, CompressionLevel, MemorySettings, OpenThread, Story, StoryArc, VerbatimRange } from '../core/types.ts';
import { COMPRESSION_LEVELS } from '../core/types.ts';
import { COMPRESSION_LABELS, RESERVED_TURNS } from '../core/defaults.ts';
import {
  blockLabel,
  clampChapterTurns,
  clampCustomMaxWords,
  clampReservedTurns,
  deleteChapter,
  findJoinableArcChapters,
  formatVerbatimRange,
  historyLimitWarning,
  MAX_OPEN_THREADS_SENT,
  maxArcWordsFor,
  maxWordsFor,
  memoryOf,
  nextThreadNumber,
  orderedMemoryPieces,
  planBlocks,
  reservedTurnsOf,
  splitArc,
  summaryModel,
  summaryModelCost,
} from '../core/chapters.ts';
import type { Block } from '../core/chapters.ts';
import { isSetAside, storyOnConnection } from '../core/modelChoice.ts';
import { estimateTokens } from '../core/prompts.ts';
import { newId } from '../core/ids.ts';
import { isPackEnabled } from '../core/packs.ts';
import { fmtUsd, usdOf } from '../core/spend.ts';
import { Field } from './common.tsx';
import { ReasoningControls } from './ReasoningControls.tsx';
import { ProviderPicker } from './ProviderPicker.tsx';
import type { ProviderResult } from '../core/providers.ts';
import { ModelBadge } from './ModelBadge.tsx';
import './MemoryPanel.css';

type Update = (f: (s: Story) => Story) => void;

export interface RewriteDraft {
  kind: 'chapter' | 'arc' | 'verbatim';
  id: string;
  title: string;
  currentText: string;
  proposedText: string;
  onAccept: () => void;
}

export function MemoryPanel({
  story,
  update,
  setMemory,
  packaging,
  problem,
  historyLimit,
  endpoint,
  fallbackModel,
  catalog,
  loadModels,
  loadProviders,
  onPackage,
  onStop,
  onBrowseModels,
  onJoinNow,
  onRewrite,
  rewriteDraft,
  onClearRewriteDraft,
}: {
  story: Story;
  update: Update;
  setMemory: (patch: Partial<MemorySettings>) => void;
  packaging: { index: number; total: number; block: Block } | null;
  problem: { error: string | null; paused: boolean } | null;
  historyLimit: number;
  endpoint: string;
  fallbackModel: string;
  catalog: Catalog | undefined;
  loadModels: (signal: AbortSignal) => Promise<CatalogResult>;
  loadProviders?: (model: string, signal: AbortSignal) => Promise<ProviderResult>;
  onPackage: () => void;
  onStop: () => void;
  onBrowseModels: () => void;
  onJoinNow?: () => void;
  onRewrite?: (target: { kind: 'chapter'; chapter: Chapter } | { kind: 'arc'; arc: StoryArc } | { kind: 'verbatim'; range: VerbatimRange }, guidance: string) => void;
  rewriteDraft?: RewriteDraft | null;
  onClearRewriteDraft?: () => void;
}) {
  const m = memoryOf(storyOnConnection(story, endpoint));
  const reservedTurns = reservedTurnsOf(m);
  const plan = planBlocks(story, m.chapterTurns, reservedTurns);
  const pendingTurns = plan.blocks.length * m.chapterTurns;
  const total = Math.max(1, story.turns.length);
  const pct = (n: number) => `${(n / total) * 100}%`;
  const warning = historyLimitWarning(historyLimit, m.chapterTurns, reservedTurns);
  const active = summaryModel(story, endpoint, fallbackModel);
  const model = catalog?.models.find((x) => x.id === active);
  const cost = summaryModelCost(model);
  const [sizeDraft, setSizeDraft] = useState(String(m.chapterTurns));
  useEffect(() => setSizeDraft(String(m.chapterTurns)), [m.chapterTurns]);
  const [reserveDraft, setReserveDraft] = useState(String(reservedTurns));
  useEffect(() => setReserveDraft(String(reservedTurns)), [reservedTurns]);
  const [wordsDraft, setWordsDraft] = useState(m.customMaxWords ? String(m.customMaxWords) : '');
  useEffect(() => setWordsDraft(m.customMaxWords ? String(m.customMaxWords) : ''), [m.customMaxWords]);
  const [newThread, setNewThread] = useState('');
  const [newCoreMemory, setNewCoreMemory] = useState('');
  const [rewritingId, setRewritingId] = useState<string | null>(null);
  const [guidanceText, setGuidanceText] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const typeSize = (v: string) => {
    setSizeDraft(v);
    const n = Number(v);
    if (v.trim() !== '' && Number.isInteger(n) && n >= 5 && n <= 100 && n !== m.chapterTurns) setMemory({ chapterTurns: n });
  };
  const commitSize = () => {
    const n = clampChapterTurns(sizeDraft);
    setSizeDraft(String(n ?? m.chapterTurns));
    if (n !== null && n !== m.chapterTurns) setMemory({ chapterTurns: n });
  };
  const typeReserve = (v: string) => {
    setReserveDraft(v);
    const n = Number(v);
    if (v.trim() !== '' && Number.isInteger(n) && n >= 5 && n <= 100 && n !== reservedTurns) setMemory({ reservedTurns: n });
  };
  const commitReserve = () => {
    const n = clampReservedTurns(reserveDraft);
    setReserveDraft(String(n ?? reservedTurns));
    if (n !== null && n !== reservedTurns) setMemory({ reservedTurns: n });
  };
  const typeWords = (v: string) => {
    const digits = v.replace(/\D/g, '');
    setWordsDraft(digits);
    if (digits === '') {
      if (m.customMaxWords !== undefined) setMemory({ customMaxWords: undefined });
      return;
    }
    const n = Number(digits);
    if (Number.isInteger(n) && n >= 100 && n <= 6000 && n !== m.customMaxWords) setMemory({ customMaxWords: n });
  };
  const commitWords = () => {
    if (wordsDraft.trim() === '') {
      if (m.customMaxWords !== undefined) setMemory({ customMaxWords: undefined });
      return;
    }
    const n = clampCustomMaxWords(wordsDraft);
    setWordsDraft(n ? String(n) : '');
    if (n !== null && n !== m.customMaxWords) setMemory({ customMaxWords: n });
  };

  const pieces = orderedMemoryPieces(story);
  const canJoin = !!findJoinableArcChapters(story, { requireTrigger: false, includeNoAutoJoin: true });
  const threads = story.threads ?? [];
  const openThreads = threads.filter((t) => t.status === 'open');
  const closedThreads = threads.filter((t) => t.status === 'closed');

  const coreMemories = story.coreMemories ?? [];
  const addCoreMemory = () => {
    const text = newCoreMemory.trim().slice(0, 300);
    if (!text || coreMemories.length >= 16) return;
    update((s) => ({ ...s, coreMemories: [...(s.coreMemories ?? []), text].slice(0, 16) }));
    setNewCoreMemory('');
  };
  const removeCoreMemory = (idx: number) => {
    update((s) => {
      const next = (s.coreMemories ?? []).filter((_, i) => i !== idx);
      return next.length ? { ...s, coreMemories: next } : { ...s, coreMemories: undefined };
    });
  };

  const addThread = () => {
    const text = newThread.trim().slice(0, 300);
    if (!text) return;
    update((s) => {
      const cur = s.threads ?? [];
      const next: OpenThread = { id: newId('th'), num: nextThreadNumber(cur), text, status: 'open', userTouched: true, createdAt: Date.now() };
      return { ...s, threads: [...cur, next] };
    });
    setNewThread('');
  };

  const toggleThread = (id: string) => {
    update((s) => ({
      ...s,
      threads: (s.threads ?? []).map((t) =>
        t.id === id ? { ...t, status: t.status === 'open' ? 'closed' : 'open', userTouched: true } : t,
      ),
    }));
  };

  const editThread = (id: string, text: string) => {
    update((s) => ({
      ...s,
      threads: (s.threads ?? []).map((t) => (t.id === id ? { ...t, text: text.slice(0, 300), userTouched: true } : t)),
    }));
  };

  return (
    <div className="stack memory-panel">
      <p className="note">
        Older turns are packaged into chapter summaries, and 10 loose chapters fold the oldest 5 into a Part. The last {reservedTurns} turns always stay word-for-word (default {RESERVED_TURNS}).
      </p>

      <section className="card stack" aria-label="Memory timeline">
        <h3>Timeline</h3>
        <div className="mem-timeline" role="img" aria-label={`${plan.frozen} turns in chapters, ${pendingTurns} ready to package, ${plan.remainder} loose, ${plan.reserved} reserved`}>
          <span className="seg frozen" style={{ width: pct(plan.frozen) }} />
          <span className="seg pending" style={{ width: pct(pendingTurns) }} />
          <span className="seg loose" style={{ width: pct(plan.remainder) }} />
          <span className="seg reserved" style={{ width: pct(plan.reserved) }} />
        </div>
        <ul className="mem-legend">
          <li><i className="seg frozen" />In chapters <b>{plan.frozen}</b></li>
          <li><i className="seg pending" />Ready to package <b>{pendingTurns}</b></li>
          <li><i className="seg loose" />Waiting for a full chapter <b>{plan.remainder}</b></li>
          <li><i className="seg reserved" />Always verbatim <b>{plan.reserved}</b></li>
        </ul>
        <div className="preference">
          <label className="switch">
            <span>Chapter summaries: {m.auto ? 'Automatic' : 'Manual'}</span>
            <input type="checkbox" role="switch" checked={m.auto === true} onChange={(e) => setMemory({ auto: e.target.checked })} />
          </label>
          <p className="hint">Automatic writes a chapter every {m.chapterTurns} turns, in the background. Each chapter is one extra request.</p>
        </div>
        <div className="preference">
          <label className="switch">
            <span>Suggest codex entries</span>
            <input type="checkbox" role="switch" checked={m.suggestCodex !== false} onChange={(e) => setMemory({ suggestCodex: e.target.checked })} />
          </label>
          <p className="hint">Proposes up to 3 unpinned codex entries when a chapter closes, at zero extra requests.</p>
        </div>
        {packaging ? (
          <div className="mem-run" role="status">
            <span>Packaging chapter {packaging.index + 1} of {packaging.total} ({blockLabel(packaging.block)})…</span>
            <button type="button" className="ghost mem-btn" onClick={onStop}>Stop</button>
          </div>
        ) : (
          <div className="mem-run">
            <span>{plan.blocks.length > 0 ? `${plan.blocks.length} chapter${plan.blocks.length === 1 ? '' : 's'} ready (${blockLabel({ from: plan.blocks[0]!.from, to: plan.blocks[plan.blocks.length - 1]!.to })}).` : 'Nothing to package yet.'}</span>
            <div className="row tight wrap">
              <button type="button" className="mem-btn" disabled={plan.blocks.length === 0} onClick={onPackage}>
                {plan.blocks.length > 1 ? `Package ${plan.blocks.length} chapters now` : 'Package now'}
              </button>
              {canJoin && onJoinNow && (
                <button type="button" className="ghost mem-btn" disabled={!!packaging} onClick={onJoinNow}>Join now</button>
              )}
            </div>
          </div>
        )}
        {problem?.error && <p className="note mem-error" role="alert">{problem.error}</p>}
      </section>

      {rewriteDraft && (
        <section className="card stack" aria-label="Compare rewritten summary">
          <h3>Compare rewrite · {rewriteDraft.title}</h3>
          <div className="row">
            <Field label="Current"><textarea rows={7} readOnly value={rewriteDraft.currentText} /></Field>
            <Field label="New"><textarea rows={7} readOnly value={rewriteDraft.proposedText} /></Field>
          </div>
          <p className="hint">This renews the cached memory once, in your next message.</p>
          <div className="row tight">
            <button type="button" onClick={() => { rewriteDraft.onAccept(); onClearRewriteDraft?.(); }}>Use the new one</button>
            <button type="button" className="ghost" onClick={() => onClearRewriteDraft?.()}>Keep the current one</button>
          </div>
        </section>
      )}

      <section className="card stack" aria-label="Core memories">
        <h3>Core memories ({coreMemories.length}/16)</h3>
        {!isPackEnabled(story, 'memory') && <p className="warn" role="status">Not sent: the Memory pack is off for this story. Turn it on in Packs.</p>}
        <p className="hint">Cornerstone moments, oaths, nicknames or secrets that stay pinned in memory and are never merged away when chapters fold into Parts.</p>
        <div className="row tight">
          <input
            placeholder="Add a permanent core memory…"
            value={newCoreMemory}
            maxLength={300}
            disabled={coreMemories.length >= 16}
            onChange={(e) => setNewCoreMemory(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCoreMemory(); } }}
          />
          <button type="button" className="ghost small-btn" disabled={!newCoreMemory.trim() || coreMemories.length >= 16} onClick={addCoreMemory}>Add</button>
        </div>
        {coreMemories.map((mem, idx) => (
          <div key={`${idx}-${mem.slice(0, 24)}`} className="row tight mem-core-row">
            <span>{mem}</span>
            <button type="button" className="ghost small-btn" aria-label={`Remove core memory ${idx + 1}`} onClick={() => removeCoreMemory(idx)}>✕</button>
          </div>
        ))}
      </section>

      <section className="card stack" aria-label="Open threads">
        <h3>Open threads ({openThreads.length})</h3>
        <p className="hint">Promises, debts, secrets and unresolved questions that are never compressed away.</p>
        {openThreads.length > MAX_OPEN_THREADS_SENT && (
          <p className="warn">Only the {MAX_OPEN_THREADS_SENT} newest open threads are sent to the narrator ({openThreads.length - MAX_OPEN_THREADS_SENT} older ones are not sent).</p>
        )}
        <div className="row tight">
          <input placeholder="Add an open thread…" value={newThread} maxLength={300} onChange={(e) => setNewThread(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addThread(); } }} />
          <button type="button" className="ghost small-btn" disabled={!newThread.trim()} onClick={addThread}>Add</button>
        </div>
        {openThreads.map((t) => (
          <div key={t.id} className="row tight" style={{ alignItems: 'center' }}>
            <span className="tag">T{t.num}</span>
            <input aria-label={`Thread T${t.num}`} value={t.text} maxLength={300} onChange={(e) => editThread(t.id, e.target.value)} />
            <button type="button" className="ghost small-btn" onClick={() => toggleThread(t.id)}>Resolve</button>
          </div>
        ))}
        {closedThreads.length > 0 && (
          <details>
            <summary>Resolved threads ({closedThreads.length})</summary>
            <div className="stack tight" style={{ marginTop: 6 }}>
              {closedThreads.map((t) => (
                <div key={t.id} className="row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="hint">T{t.num}: {t.text}</span>
                  <button type="button" className="ghost small-btn" onClick={() => toggleThread(t.id)}>Reopen</button>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      <section className="card stack">
        <h3>Chapter size &amp; verbatim reserve</h3>
        <div className="row">
          <Field label="Turns per chapter" hint="5 to 100. Default: 20.">
            <input type="number" min={5} max={100} value={sizeDraft} onChange={(e) => typeSize(e.target.value)} onBlur={commitSize}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitSize(); } }} />
          </Field>
          <Field label="Always kept verbatim" hint={`5 to 100 newest turns never summarized. Default: ${RESERVED_TURNS}.`}>
            <input type="number" min={5} max={100} value={reserveDraft} onChange={(e) => typeReserve(e.target.value)} onBlur={commitReserve}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitReserve(); } }} />
          </Field>
        </div>
        {warning && <p className="note mem-error" role="alert">{warning}</p>}
        <fieldset className="mem-levels">
          <legend>Compression</legend>
          {COMPRESSION_LEVELS.map((level: CompressionLevel) => (
            <label key={level} className={`mem-level${m.compression === level ? ' on' : ''}`}>
              <input type="radio" name="compression" checked={m.compression === level} onChange={() => setMemory({ compression: level })} />
              <span>
                <b>{COMPRESSION_LABELS[level].label}</b>
                <small>{COMPRESSION_LABELS[level].hint} Up to {Math.round(m.chapterTurns * COMPRESSION_LABELS[level].wordsPerTurn).toLocaleString('en-US')} words ({COMPRESSION_LABELS[level].wordsPerTurn} words/turn).</small>
              </span>
            </label>
          ))}
        </fieldset>
        <Field label="Custom word budget per chapter (optional)" hint={`100 to 6,000 words. Leave blank to use the selected level (${Math.round(m.chapterTurns * COMPRESSION_LABELS[m.compression].wordsPerTurn).toLocaleString('en-US')} words).`}>
          <input inputMode="numeric" value={wordsDraft} placeholder={`${Math.round(m.chapterTurns * COMPRESSION_LABELS[m.compression].wordsPerTurn)} (level default)`}
            onChange={(e) => typeWords(e.target.value)} onBlur={commitWords}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitWords(); } }} />
        </Field>
        <p className="hint">
          Active budget: <strong>{maxWordsFor(m).toLocaleString('en-US')} words</strong>/chapter (≈ {Math.round(maxWordsFor(m) * 1.35).toLocaleString('en-US')} cached tokens) · Part of 5 chapters: up to {maxArcWordsFor(m).toLocaleString('en-US')} words.
        </p>
      </section>

      <section className="card stack">
        <h3>Summary model</h3>
        <button type="button" className="model-card" onClick={onBrowseModels}>
          <ModelBadge small id={active} />
          <b>{active || 'Choose a model'}</b>
          {active && active !== m.model.trim() && <small>Same as the narration model</small>}
          {cost.map((line) => <small key={line} className="mem-cost">{line}</small>)}
          <small>Each chapter is one extra request, listed in the Inspector.</small>
        </button>
        {loadProviders && (
          <ProviderPicker label="Summary" model={active} endpoint={endpoint} choice={m.provider} descriptor={model}
            onChange={(provider) => setMemory({ provider: provider ?? undefined })} load={loadProviders}
            limits={{ maxTokens: m.maxTokens.trim() === '' ? null : Number(m.maxTokens), effort: m.reasoning?.effort ?? '' }} />
        )}
        <ReasoningControls modelId={active} endpoint={endpoint} model={model} preference={m.reasoning} kept={isSetAside(story.memory, m)} onChange={(reasoning) => setMemory({ reasoning })} loadModels={loadModels} />
        <Field label="Token limit" hint="Maximum summary length in tokens. Leave empty for no limit.">
          <input inputMode="numeric" value={m.maxTokens} onChange={(e) => setMemory({ maxTokens: e.target.value.replace(/[^0-9]/g, '') })} />
        </Field>
      </section>

      {pieces.length > 0 && (
        <section className="stack">
          <h3>Story memory</h3>
          <p className="hint">Editing, rewriting, deleting or splitting renews the cached memory once, in your next message.</p>
          {pieces.map((p, idx) => {
            if (p.kind === 'arc') {
              const a = p.arc;
              const usd = usdOf(a.usage);
              return (
                <details key={a.id} className="card chapter">
                  <summary>
                    <strong>Part {a.number}: {a.title}</strong>{' '}
                    <span className="hint">turns {a.fromTurn + 1}–{a.toTurn} · {a.chapters.length} chapters</span>
                    <span className="hint mem-meta">{[a.model, usd !== null ? fmtUsd(usd) : null, new Date(a.createdAt).toLocaleDateString('en-US')].filter(Boolean).join(' · ')}</span>
                  </summary>
                  <div className="stack">
                    <Field label="Title"><input value={a.title} maxLength={120} onChange={(e) => update((s) => ({ ...s, arcs: (s.arcs ?? []).map((x) => (x.id === a.id ? { ...x, title: e.target.value } : x)) }))} /></Field>
                    <Field label="Part summary"><textarea rows={6} value={a.summary} onChange={(e) => update((s) => ({ ...s, arcs: (s.arcs ?? []).map((x) => (x.id === a.id ? { ...x, summary: e.target.value } : x)) }))} /></Field>
                    <div className="row tight wrap">
                      {onRewrite && (
                        <button type="button" className="ghost small-btn" disabled={!!packaging} onClick={() => { setRewritingId(rewritingId === a.id ? null : a.id); setGuidanceText(''); }}>
                          Rewrite…
                        </button>
                      )}
                      <button type="button" className="ghost small-btn" disabled={!!packaging} onClick={() => update((s) => splitArc(s, a.id))}>
                        Split back into {a.chapters.length} chapters
                      </button>
                    </div>
                    {rewritingId === a.id && onRewrite && (
                      <div className="stack tight">
                        <Field label="Direction (optional)"><input value={guidanceText} placeholder="e.g. keep more about the guild pact" onChange={(e) => setGuidanceText(e.target.value)} /></Field>
                        <div className="row tight">
                          <button type="button" className="small-btn" onClick={() => { onRewrite({ kind: 'arc', arc: a }, guidanceText); setRewritingId(null); }}>Generate rewrite</button>
                          <button type="button" className="ghost small-btn" onClick={() => setRewritingId(null)}>Cancel</button>
                        </div>
                      </div>
                    )}
                    <details>
                      <summary>Original chapters preserved inside ({a.chapters.length})</summary>
                      <div className="stack tight" style={{ marginTop: 6 }}>
                        {a.chapters.map((ch, k) => (
                          <div key={ch.id} className="stack tight" style={{ paddingTop: 6, borderTop: '1px solid var(--line)' }}>
                            <strong>Chapter {ch.number ?? k + 1}: {ch.title} <span className="hint">(turns {ch.fromTurn + 1}–{ch.toTurn})</span></strong>
                            <p className="note">{ch.summary}</p>
                          </div>
                        ))}
                      </div>
                    </details>
                  </div>
                </details>
              );
            }

            if (p.kind === 'verbatim') {
              const r = p.range;
              const est = estimateTokens(formatVerbatimRange(story, r.fromTurn, r.toTurn));
              return (
                <div key={r.id} className="card row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <strong>Turns {r.fromTurn + 1}–{r.toTurn}, in full</strong>
                    <div className="hint">Deleted summary · ~{est.toLocaleString('en-US')} tokens sent verbatim</div>
                  </div>
                  {onRewrite && (
                    <button type="button" className="ghost small-btn" disabled={!!packaging} onClick={() => onRewrite({ kind: 'verbatim', range: r }, '')}>
                      Summarize again
                    </button>
                  )}
                </div>
              );
            }

            const c = p.chapter;
            const usd = usdOf(c.usage);
            const rawGrowth = Math.max(0, estimateTokens(formatVerbatimRange(story, c.fromTurn, c.toTurn)) - estimateTokens(c.summary));
            return (
              <details key={c.id} className="card chapter" open={idx === pieces.length - 1}>
                <summary>
                  <strong>Chapter {p.ordinal}: {c.title}</strong> <span className="hint">turns {c.fromTurn + 1}–{c.toTurn}</span>
                  <span className="hint mem-meta">{[c.level ? COMPRESSION_LABELS[c.level].label : null, c.model, usd !== null ? fmtUsd(usd) : null, new Date(c.frozenAt).toLocaleDateString('en-US')].filter(Boolean).join(' · ')}</span>
                </summary>
                <div className="stack">
                  <Field label="Title"><input value={c.title} maxLength={120} onChange={(e) => update((s) => ({ ...s, chapters: s.chapters.map((x) => (x.id === c.id ? { ...x, title: e.target.value } : x)) }))} /></Field>
                  <Field label="Summary" hint="Editing a chapter renews the cached memory once, in your next message.">
                    <textarea rows={6} value={c.summary} onChange={(e) => update((s) => ({ ...s, chapters: s.chapters.map((x) => (x.id === c.id ? { ...x, summary: e.target.value } : x)) }))} />
                  </Field>
                  {c.mechanicsEvidence && <details><summary>Mechanical record</summary><p className="chapter-evidence">{c.mechanicsEvidence}</p></details>}
                  <div className="row tight wrap">
                    {onRewrite && (
                      <button type="button" className="ghost small-btn" disabled={!!packaging} onClick={() => { setRewritingId(rewritingId === c.id ? null : c.id); setGuidanceText(''); }}>
                        Rewrite…
                      </button>
                    )}
                    <button type="button" className="ghost danger small-btn" disabled={!!packaging} onClick={() => setConfirmDeleteId(confirmDeleteId === c.id ? null : c.id)}>
                      Delete
                    </button>
                  </div>
                  {rewritingId === c.id && onRewrite && (
                    <div className="stack tight">
                      <Field label="Direction (optional)"><input value={guidanceText} placeholder="e.g. emphasize the promise to Mira" onChange={(e) => setGuidanceText(e.target.value)} /></Field>
                      <div className="row tight">
                        <button type="button" className="small-btn" onClick={() => { onRewrite({ kind: 'chapter', chapter: c }, guidanceText); setRewritingId(null); }}>Generate rewrite</button>
                        <button type="button" className="ghost small-btn" onClick={() => setRewritingId(null)}>Cancel</button>
                      </div>
                    </div>
                  )}
                  {confirmDeleteId === c.id && (
                    <div className="card stack tight" role="alert">
                      <p className="hint">Deleting returns turns {c.fromTurn + 1}–{c.toTurn} verbatim: about {rawGrowth.toLocaleString('en-US')} more tokens in every message. Threads opened or closed only by this chapter are reverted.{m.auto && c.toTurn >= plan.frozen ? ' Automatic chapters switch to Manual, so these turns are not summarized again at once. To get a better summary, use Rewrite instead.' : ''}</p>
                      <div className="row tight">
                        <button type="button" className="danger small-btn" onClick={() => { update((s) => deleteChapter(s, c.id)); setConfirmDeleteId(null); }}>Delete chapter</button>
                        <button type="button" className="ghost small-btn" onClick={() => setConfirmDeleteId(null)}>Keep</button>
                      </div>
                    </div>
                  )}
                </div>
              </details>
            );
          })}
        </section>
      )}
    </div>
  );
}
