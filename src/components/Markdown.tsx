import { Fragment, memo, useMemo } from 'react';
import type { ReactNode } from 'react';
import { parseNarration } from '../core/markdown.ts';
import type { Block, PanelItem, Run } from '../core/markdown.ts';
import { parseMenuHeader, type CustomMenuTemplate } from '../core/menus.ts';
import { MenuCard } from './MenuCard.tsx';

interface Ctx {
  /** Wrap each word in a reveal span (live replies). */
  words: boolean;
  /** Words and panels at or after this source offset are new in this reveal and animate once. */
  from: number;
  partial: boolean;
  customMenus?: readonly CustomMenuTemplate[];
}

function classes(r: Run): string {
  return [r.bold && 'strong', r.italic && 'italic', r.code && 'md-chip', r.strike && 'strike', r.dialogue && 'dialogue', r.key && 'md-key', r.sep && 'md-sep']
    .filter(Boolean)
    .join(' ');
}

/** A run's words as reveal spans keyed by source offset, so words already shown keep their nodes as text arrives. */
function wordsOf(r: Run, ctx: Ctx): ReactNode[] {
  const out: ReactNode[] = [];
  for (const m of r.text.matchAll(/\s+|\S+\s*/g)) {
    const at = r.start + m.index;
    if (!/\S/.test(m[0])) out.push(m[0]);
    else out.push(<span key={at} className={at >= ctx.from ? 'narration-word word-enter' : 'narration-word'}>{m[0]}</span>);
  }
  return out;
}

function runs(list: Run[], ctx: Ctx): ReactNode[] {
  return list.map((r) => {
    const content = ctx.words ? wordsOf(r, ctx) : r.text;
    const cls = classes(r);
    if (!cls) return <Fragment key={r.start}>{content}</Fragment>;
    const Tag = r.code ? 'code' : r.bold ? 'strong' : r.italic ? 'em' : r.strike ? 's' : 'span';
    return <Tag key={r.start} className={cls}>{content}</Tag>;
  });
}

/** Whether a panel has anything to show yet (a reply may stop right after a bare `>` or `- `). */
const filled = (items: PanelItem[]): boolean => items.some((it) => (it.kind === 'line' ? it.runs.length > 0 : it.kind === 'panel' && filled(it.items)));

function Panel({ start, items, label, ctx, nested = false }: { start: number; items: PanelItem[]; label: string; ctx: Ctx; nested?: boolean }) {
  const enter = !nested && ctx.words && start >= ctx.from;
  return (
    <div className={`md-panel${nested ? ' md-nested' : ''}${enter ? ' md-enter' : ''}`} role="group" aria-label={label || undefined}>
      {items.map((it) => panelItem(it, ctx))}
    </div>
  );
}

function panelItem(it: PanelItem, ctx: Ctx): ReactNode {
  if (it.kind === 'gap') return <div key={`g${it.start}`} className="md-gap" aria-hidden="true" />;
  if (it.kind === 'panel') return filled(it.items) ? <Panel key={`p${it.start}`} start={it.start} items={it.items} label={it.label} ctx={ctx} nested /> : null;
  if (!it.runs.length) return null;
  return (
    <div key={`l${it.start}`} className={`md-line md-${it.role}`}>
      {it.bullet && <span className="md-bullet" aria-hidden="true">{it.bullet}</span>}
      {runs(it.runs, ctx)}
    </div>
  );
}

const hasLegacyPanelFeatures = (items: PanelItem[]): boolean =>
  items.some((it) => it.kind === 'panel' || (it.kind === 'line' && it.runs.some((r) => r.key)));

function shouldUseMenuCard(raw: string | undefined, items: PanelItem[], custom?: readonly CustomMenuTemplate[]): boolean {
  if (!raw) return false;
  const firstLine = raw.split('\n').map((l) => l.replace(/^\s*>\s?/, '').trim()).find(Boolean) ?? '';
  if (parseMenuHeader(firstLine, custom)) return true;
  if (hasLegacyPanelFeatures(items)) return false;
  // Untagged blocks with structured lines (gauges, diffs, items, checkboxes, A -> B, gains) upgrade automatically to MenuCard.
  return /(?:=>|⇒|→|➜|\s->\s|\b\d+\s*\/\s*\d+\b|\[[ xX✓✔]\]\s+|\b[x×]\s?\d+\b|\[[^\]]+\]\s+\S)/.test(raw);
}

function block(b: Block, ctx: Ctx): ReactNode {
  const key = `b${b.start}`;
  switch (b.kind) {
    case 'paragraph':
      return b.runs.length ? <p key={key}>{runs(b.runs, ctx)}</p> : null;
    case 'heading': {
      if (!b.runs.length) return null;
      const H = b.level <= 2 ? 'h3' : b.level === 3 ? 'h4' : 'h5';
      return <H key={key} className={`md-h md-h${Math.min(b.level, 4)}`}>{runs(b.runs, ctx)}</H>;
    }
    case 'rule':
      return <div key={key} className="md-rule" role="separator"><span aria-hidden="true">✦</span></div>;
    case 'list': {
      const items = b.items.filter((it) => it.runs.length);
      if (!items.length) return null;
      const L = b.ordered ? 'ol' : 'ul';
      return (
        <L key={key} className="md-list" start={b.ordered && b.first !== 1 ? b.first : undefined}>
          {items.map((it) => <li key={it.start}>{runs(it.runs, ctx)}</li>)}
        </L>
      );
    }
    case 'panel':
      if (!filled(b.items)) return null;
      if (shouldUseMenuCard(b.raw, b.items, ctx.customMenus)) {
        return <MenuCard key={key} raw={b.raw!} custom={ctx.customMenus} enter={ctx.words && b.start >= ctx.from} partial={ctx.partial} />;
      }
      return <Panel key={key} start={b.start} items={b.items} label={b.label} ctx={ctx} />;
  }
}

/**
 * A reply rendered from its Markdown (SN-023) and game-style menu cards (MEN-1..33).
 * Static by default; with `words`, every word is a reveal span and `partial` keeps
 * markers in the last line open while the reply is still arriving.
 */
export const Markdown = memo(function Markdown({ text, words = false, from = Number.POSITIVE_INFINITY, partial = false, customMenus }: { text: string; words?: boolean; from?: number; partial?: boolean; customMenus?: readonly CustomMenuTemplate[] }) {
  const blocks = useMemo(() => parseNarration(text, { partial, customMenus }), [text, partial, customMenus]);
  const ctx: Ctx = { words, from, partial, customMenus };
  const groups: Array<{ compact: boolean; start: number; blocks: Block[] }> = [];
  for (const b of blocks) {
    const g = groups[groups.length - 1];
    if (g && g.compact === b.compact) g.blocks.push(b);
    else groups.push({ compact: b.compact, start: b.start, blocks: [b] });
  }
  return (
    <>
      {groups.map((g) => g.compact
        ? <div key={`c${g.start}`} className="md-compact">{g.blocks.map((b) => block(b, ctx))}</div>
        : <Fragment key={`n${g.start}`}>{g.blocks.map((b) => block(b, ctx))}</Fragment>)}
    </>
  );
});
