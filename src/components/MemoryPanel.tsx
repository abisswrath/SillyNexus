import { useEffect, useState } from 'react';
import type { Catalog, CatalogResult } from '../core/models.ts';
import type { CompressionLevel, MemorySettings, Story } from '../core/types.ts';
import { COMPRESSION_LEVELS } from '../core/types.ts';
import { COMPRESSION_LABELS, RESERVED_TURNS } from '../core/defaults.ts';
import { blockLabel, clampChapterTurns, historyLimitWarning, maxWordsFor, memoryOf, planBlocks, summaryModel, summaryModelCost } from '../core/chapters.ts';
import type { Block } from '../core/chapters.ts';
import { fmtUsd, usdOf } from '../core/spend.ts';
import { Field } from './common.tsx';
import { ReasoningControls } from './ReasoningControls.tsx';
import { ProviderPicker } from './ProviderPicker.tsx';
import type { ProviderResult } from '../core/providers.ts';
import { ModelBadge } from './ModelBadge.tsx';
import './MemoryPanel.css';

type Update = (f: (s: Story) => Story) => void;

export function MemoryPanel({ story, update, setMemory, packaging, problem, historyLimit, endpoint, catalog, loadModels, loadProviders, onPackage, onStop, onBrowseModels }: {
  story: Story;
  update: Update;
  setMemory: (patch: Partial<MemorySettings>) => void;
  packaging: { index: number; total: number; block: Block } | null;
  problem: { error: string | null; paused: boolean } | null;
  historyLimit: number;
  endpoint: string;
  catalog: Catalog | undefined;
  loadModels: (signal: AbortSignal) => Promise<CatalogResult>;
  loadProviders?: (model: string, signal: AbortSignal) => Promise<ProviderResult>;
  onPackage: () => void;
  onStop: () => void;
  onBrowseModels: () => void;
}) {
  const m = memoryOf(story);
  const plan = planBlocks(story, m.chapterTurns);
  const pendingTurns = plan.blocks.length * m.chapterTurns;
  const total = Math.max(1, story.turns.length);
  const pct = (n: number) => `${(n / total) * 100}%`;
  const warning = historyLimitWarning(historyLimit, m.chapterTurns);
  const model = catalog?.models.find((x) => x.id === m.model);
  const lastIdx = story.chapters.length - 1;
  const cost = summaryModelCost(model);
  // A text draft, so typing "30" is not clamped to 5 after the "3".
  const [sizeDraft, setSizeDraft] = useState(String(m.chapterTurns));
  useEffect(() => setSizeDraft(String(m.chapterTurns)), [m.chapterTurns]);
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

  return (
    <div className="stack memory-panel">
      <p className="note">
        Older turns are packaged into chapter summaries. The last {RESERVED_TURNS} turns always stay word-for-word, so the narrator keeps fresh context. Frozen chapters sit in the cached prefix and shrink every later request.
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
        <p className="hint">The last {RESERVED_TURNS} turns always stay word-for-word.</p>
        {packaging ? (
          <div className="mem-run" role="status">
            <span>Packaging chapter {packaging.index + 1} of {packaging.total} ({blockLabel(packaging.block)})…</span>
            <button type="button" className="ghost mem-btn" onClick={onStop}>Stop</button>
          </div>
        ) : (
          <div className="mem-run">
            <span>{plan.blocks.length > 0 ? `${plan.blocks.length} chapter${plan.blocks.length === 1 ? '' : 's'} ready (${blockLabel({ from: plan.blocks[0]!.from, to: plan.blocks[plan.blocks.length - 1]!.to })}).` : 'Nothing to package yet.'}</span>
            <button type="button" className="mem-btn" disabled={plan.blocks.length === 0} onClick={onPackage}>
              {plan.blocks.length > 1 ? `Package ${plan.blocks.length} chapters now` : 'Package now'}
            </button>
          </div>
        )}
        {problem?.error && <p className="note mem-error" role="alert">{problem.error}</p>}
      </section>

      <section className="card stack">
        <h3>Chapter size</h3>
        <Field label="Turns per chapter" hint="5 to 100. A chapter is made only when this many turns are outside the reserve.">
          <input type="number" min={5} max={100} value={sizeDraft} onChange={(e) => typeSize(e.target.value)} onBlur={commitSize}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitSize(); } }} />
        </Field>
        {warning && <p className="note mem-error" role="alert">{warning}</p>}
        <fieldset className="mem-levels">
          <legend>Compression</legend>
          {COMPRESSION_LEVELS.map((level: CompressionLevel) => (
            <label key={level} className={`mem-level${m.compression === level ? ' on' : ''}`}>
              <input type="radio" name="compression" checked={m.compression === level} onChange={() => setMemory({ compression: level })} />
              <span><b>{COMPRESSION_LABELS[level].label}</b><small>{COMPRESSION_LABELS[level].hint} Up to {Math.round(m.chapterTurns * COMPRESSION_LABELS[level].wordsPerTurn)} words.</small></span>
            </label>
          ))}
        </fieldset>
        <p className="hint">Budget for this chapter size: {maxWordsFor(m)} words. Edit the wording under Prompts.</p>
      </section>

      <section className="card stack">
        <h3>Summary model</h3>
        <button type="button" className="model-card" onClick={onBrowseModels}>
          <ModelBadge small id={m.model} />
          <b>{summaryModel(story, endpoint) || (m.model && m.model !== summaryModel(story, endpoint) ? 'Same as the narration model' : 'Choose a model')}</b>
          {cost.map((line) => <small key={line} className="mem-cost">{line}</small>)}
          <small>Each chapter is one extra request, listed in the Inspector.</small>
        </button>
        {loadProviders && (
          <ProviderPicker label="Summary" model={m.model} endpoint={endpoint} choice={m.provider} descriptor={model}
            onChange={(provider) => setMemory({ provider: provider ?? undefined })} load={loadProviders}
            limits={{ maxTokens: m.maxTokens.trim() === '' ? null : Number(m.maxTokens), effort: m.reasoning?.effort ?? '' }} />
        )}
        <ReasoningControls modelId={m.model} endpoint={endpoint} model={model} preference={m.reasoning} onChange={(reasoning) => setMemory({ reasoning })} loadModels={loadModels} />
        <Field label="Token limit" hint="Maximum summary length in tokens. Leave empty for no limit.">
          <input inputMode="numeric" value={m.maxTokens} onChange={(e) => setMemory({ maxTokens: e.target.value.replace(/[^0-9]/g, '') })} />
        </Field>
      </section>

      {story.chapters.length > 0 && (
        <section className="stack">
          <h3>Chapters</h3>
          {story.chapters.map((c, i) => {
            const usd = usdOf(c.usage);
            return (
              <details key={c.id} className="card chapter" open={i === lastIdx}>
                <summary>
                  <strong>{c.title}</strong> <span className="hint">turns {c.fromTurn + 1}–{c.toTurn}</span>
                  <span className="hint mem-meta">{[c.level ? COMPRESSION_LABELS[c.level].label : null, c.model, usd !== null ? fmtUsd(usd) : null, new Date(c.frozenAt).toLocaleDateString()].filter(Boolean).join(' · ')}</span>
                </summary>
                <div className="stack">
                  <Field label="Title"><input value={c.title} maxLength={120} onChange={(e) => update((s) => ({ ...s, chapters: s.chapters.map((x) => (x.id === c.id ? { ...x, title: e.target.value } : x)) }))} /></Field>
                  <Field label="Summary" hint="Editing a frozen chapter changes the cached prefix once.">
                    <textarea rows={6} value={c.summary} onChange={(e) => update((s) => ({ ...s, chapters: s.chapters.map((x) => (x.id === c.id ? { ...x, summary: e.target.value } : x)) }))} />
                  </Field>
                  {c.mechanicsEvidence && <details><summary>Mechanical record</summary><p className="chapter-evidence">{c.mechanicsEvidence}</p></details>}
                  {i === lastIdx && (
                    <button type="button" className="ghost small-btn" disabled={!!packaging} onClick={() => update((s) => ({ ...s, chapters: s.chapters.filter((x) => x.id !== c.id) }))}>
                      Unfreeze (turns return to the live history)
                    </button>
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
