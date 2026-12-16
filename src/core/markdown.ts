/**
 * Narration Markdown for the reader (SN-023): a small, safe subset for roleplay replies.
 *
 * - Paragraphs split on blank lines; single newlines stay line breaks.
 * - Headings, rules (scene breaks), bullet and numbered lists.
 * - Inline: **bold**, *italic*, ***both***, `chips`, ~~strike~~, dialogue in "…" or “…”, backslash escapes.
 * - System panels: every run of `>` lines is one panel, blank lines between them included. The first heading or
 *   bold-only line is its title, every other line is a row, a leading **Label:** is a key, and blank or empty `>`
 *   lines divide sections.
 * - `<t>` starts a compact region that `</t>` (or the end of the reply) closes. The tags are never displayed.
 *
 * Nothing here produces HTML: the renderer outputs text nodes only. Every run keeps the source offset of its first
 * character and is contiguous in the source, so a gradual reveal can animate exactly the new words.
 */

import { isKnownBracketHeader, type CustomMenuTemplate } from './menus.ts';

export interface Run {
  text: string;
  /** Source offset of text[0]. */
  start: number;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  dialogue?: boolean;
  /** Panels: the leading bold label of a row ("**HP:** 52"). */
  key?: boolean;
  /** Panels: a "·" separator. */
  sep?: boolean;
}

export type PanelLineRole = 'title' | 'head' | 'row' | 'item';

export type PanelItem =
  | { kind: 'line'; role: PanelLineRole; start: number; runs: Run[]; bullet?: string }
  | { kind: 'gap'; start: number }
  | { kind: 'panel'; start: number; items: PanelItem[]; label: string };

export type Block =
  | { kind: 'paragraph'; start: number; compact: boolean; runs: Run[] }
  | { kind: 'heading'; start: number; compact: boolean; level: number; runs: Run[] }
  | { kind: 'rule'; start: number; compact: boolean }
  | { kind: 'list'; start: number; compact: boolean; ordered: boolean; first: number; items: Array<{ start: number; runs: Run[] }> }
  | { kind: 'panel'; start: number; compact: boolean; items: PanelItem[]; label: string; raw?: string };

export interface ParseOptions {
  /** The text may stop mid-reply (streaming or a gradual reveal): markers opened in its last line stay open. */
  partial?: boolean;
  /** Optional custom menu templates so MEN-6 bracket-outside detection recognizes them. */
  customMenus?: readonly CustomMenuTemplate[];
}

interface Line {
  text: string;
  start: number;
}

const LEAD_TAGS = /^[ \t]*(?:<\/?t>[ \t]*)+/i;
const QUOTE = /^ {0,3}> ?/;
const FENCE = /^ {0,3}(`{3,})([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const BULLET = /^ {0,3}([-*+•])[ \t]+/;
const ORDERED = /^ {0,3}(\d{1,3})[.)][ \t]+/;
const TAG_AT = /^<\/?t>/i;
const ESCAPABLE = '\\`*_~>#[]()-.!<"+|';

function splitLines(text: string): Line[] {
  const out: Line[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i < text.length && text[i] !== '\n') continue;
    const end = i > start && text[i - 1] === '\r' ? i - 1 : i;
    out.push({ text: text.slice(start, end), start });
    start = i + 1;
  }
  return out;
}

/** Leading `<t>`/`</t>` tags do not change what a line is; they only mark the compact region. */
function stripLead(l: Line): Line {
  const m = LEAD_TAGS.exec(l.text);
  return m ? { text: l.text.slice(m[0].length), start: l.start + m[0].length } : l;
}

const blank = (l: Line) => !l.text.trim();
const endOf = (l: Line) => l.start + l.text.length;

function listItem(l: Line): { ordered: boolean; n: number; at: number } | null {
  if (RULE.test(l.text)) return null;
  const o = ORDERED.exec(l.text);
  if (o) return { ordered: true, n: Number(o[1]), at: o[0].length };
  const b = BULLET.exec(l.text);
  return b ? { ordered: false, n: 1, at: b[0].length } : null;
}

/** Heading text without its closing hashes ("## Title ##"). */
function headingLength(body: string): number {
  return body.replace(/[ \t]+#+[ \t]*$/, '').replace(/[ \t]+$/, '').length;
}

/** The compact regions [from, to) between a `<t>` and the next `</t>` (or the end). */
function compactRegions(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let open = -1;
  for (const m of text.matchAll(/<(\/?)t>/gi)) {
    if (!m[1]) {
      if (open < 0) open = m.index + m[0].length;
    } else if (open >= 0) {
      if (m.index > open) out.push([open, m.index]);
      open = -1;
    }
  }
  if (open >= 0) out.push([open, Number.POSITIVE_INFINITY]);
  return out;
}

type Mark = 'b' | 'i' | 'strike' | 'dq' | 'oq' | 'cq' | 'tag';
interface Tok {
  kind: 'text' | 'codeSpan' | Mark;
  at: number;
  len: number;
}

function tokenize(src: string, from: number, to: number, open = false): Tok[] {
  const toks: Tok[] = [];
  let textAt = -1;
  const flush = (end: number) => {
    if (textAt >= 0 && end > textAt) toks.push({ kind: 'text', at: textAt, len: end - textAt });
    textAt = -1;
  };
  const mark = (kind: Mark, at: number, len: number) => {
    flush(at);
    toks.push({ kind, at, len });
  };
  let i = from;
  while (i < to) {
    const c = src[i]!;
    if (c === '`') {
      const close = src.indexOf('`', i + 1);
      if (close >= 0 && close < to) {
        flush(i);
        if (close > i + 1) toks.push({ kind: 'codeSpan', at: i + 1, len: close - (i + 1) });
        i = close + 1;
        continue;
      }
      if (open) {
        flush(i);
        if (to > i + 1) toks.push({ kind: 'codeSpan', at: i + 1, len: to - (i + 1) });
        i = to;
        continue;
      }
      if (textAt < 0) textAt = i;
      i++;
      continue;
    }
    if (c === '\\' && i + 1 < to && ESCAPABLE.includes(src[i + 1]!)) {
      flush(i);
      toks.push({ kind: 'text', at: i + 1, len: 1 });
      i += 2;
      continue;
    }
    if (c === '<') {
      const m = TAG_AT.exec(src.slice(i, Math.min(to, i + 4)));
      if (m) {
        mark('tag', i, m[0].length);
        i += m[0].length;
        continue;
      }
    }
    if (c === '~' && i + 1 < to && src[i + 1] === '~') {
      mark('strike', i, 2);
      i += 2;
      continue;
    }
    if (c === '*') {
      let n = 1;
      while (i + n < to && src[i + n] === '*') n++;
      if (n === 1) mark('i', i, 1);
      else if (n === 2) mark('b', i, 2);
      else if (n === 3) {
        mark('b', i, 2);
        mark('i', i + 2, 1);
      } else if (textAt < 0) textAt = i;
      i += n;
      continue;
    }
    if (c === '"' || c === '“' || c === '”') {
      mark(c === '"' ? 'dq' : c === '“' ? 'oq' : 'cq', i, 1);
      i++;
      continue;
    }
    if (textAt < 0) textAt = i;
    i++;
  }
  flush(to);
  return toks;
}

type Flags = Pick<Run, 'bold' | 'italic' | 'code' | 'strike' | 'dialogue'>;
const FLAG_KEYS = ['bold', 'italic', 'code', 'strike', 'dialogue'] as const;

/**
 * Inline runs for src[from, to). Markers pair in order. In finished text an unpaired last marker is shown as written;
 * while the text is still arriving (`open`) it stays open, so a bold label is bold before its closing marker lands.
 */
export function inline(src: string, from: number, to: number, open = false): Run[] {
  const toks = tokenize(src, from, to, open);
  const literal = new Set<number>();
  for (const kind of ['b', 'i', 'strike', 'dq'] as const) {
    const idx = toks.flatMap((t, k) => (t.kind === kind && !literal.has(k) ? [k] : []));
    if (idx.length % 2 === 1 && !open) literal.add(idx[idx.length - 1]!);
  }
  // A curly opening quote highlights only when a closing one follows, or while the text is still arriving.
  const closerAfter: boolean[] = new Array(toks.length).fill(false);
  for (let k = toks.length - 2; k >= 0; k--) closerAfter[k] = closerAfter[k + 1]! || (toks[k + 1]!.kind === 'cq' && !literal.has(k + 1));

  const runs: Run[] = [];
  const st: Flags = {};
  const push = (at: number, text: string) => {
    if (!text) return;
    const last = runs[runs.length - 1];
    if (last && last.start + last.text.length === at && FLAG_KEYS.every((f) => !!last[f] === !!st[f])) {
      last.text += text;
      return;
    }
    const run: Run = { text, start: at };
    for (const f of FLAG_KEYS) if (st[f]) run[f] = true;
    runs.push(run);
  };
  toks.forEach((t, k) => {
    const raw = src.slice(t.at, t.at + t.len);
    if (t.kind === 'codeSpan') {
      st.code = true;
      push(t.at, raw);
      st.code = false;
      return;
    }
    if (t.kind === 'text' || literal.has(k)) return push(t.at, raw);
    switch (t.kind) {
      case 'tag':
        return;
      case 'b':
        st.bold = !st.bold;
        return;
      case 'i':
        st.italic = !st.italic;
        return;
      case 'strike':
        st.strike = !st.strike;
        return;
      case 'dq':
        if (st.dialogue) {
          push(t.at, raw);
          st.dialogue = false;
        } else {
          st.dialogue = true;
          push(t.at, raw);
        }
        return;
      case 'oq':
        if (!st.dialogue && (open || closerAfter[k])) st.dialogue = true;
        return push(t.at, raw);
      case 'cq':
        push(t.at, raw);
        st.dialogue = false;
        return;
    }
  });
  return runs;
}

/** Splits "·" separators out of non-chip runs, for the muted separator style in panels. */
function splitSeps(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (r.code || !r.text.includes('·')) {
      out.push(r);
      continue;
    }
    let last = 0;
    for (let k = 0; k < r.text.length; k++) {
      if (r.text[k] !== '·') continue;
      if (k > last) out.push({ ...r, text: r.text.slice(last, k), start: r.start + last });
      out.push({ ...r, text: '·', start: r.start + k, sep: true });
      last = k + 1;
    }
    if (last < r.text.length) out.push({ ...r, text: r.text.slice(last), start: r.start + last });
  }
  return out;
}

const visibleRuns = (runs: Run[]) => runs.filter((r) => r.text.trim() && !r.sep);

/** Bold only, optionally followed by an italic note: "**Matched curse — ASH RENT** *(Deep, fixed)*". */
function titleLike(runs: Run[]): boolean {
  const vis = visibleRuns(runs);
  return vis.length > 0 && !!vis[0]!.bold && vis.every((r, k) => r.bold || (k > 0 && r.italic));
}

/** "**HP:** 52" or "**HP**: 52": the leading bold label is the row's key. */
function markKey(runs: Run[]): void {
  const vis = visibleRuns(runs);
  const first = vis[0];
  if (!first?.bold) return;
  const next = vis[1];
  if (/:\s*$/.test(first.text) || (next && !next.bold && /^\s*:/.test(next.text))) first.key = true;
}

function labelOf(items: PanelItem[]): string {
  const first = items[0];
  return first?.kind === 'line' && first.role === 'title' ? first.runs.map((r) => r.text).join('').replace(/\s+/g, ' ').trim() : '';
}

function panelItems(src: string, lines: Line[], open: (to: number) => boolean): PanelItem[] {
  const items: PanelItem[] = [];
  const gap = (start: number) => {
    if (items.length && items[items.length - 1]!.kind !== 'gap') items.push({ kind: 'gap', start });
  };
  let i = 0;
  while (i < lines.length) {
    const l = stripLead(lines[i]!);
    if (blank(l) || RULE.test(l.text)) {
      gap(l.start);
      i++;
      continue;
    }
    if (QUOTE.test(l.text)) {
      const nested: Line[] = [];
      let j = i;
      while (j < lines.length) {
        const x = stripLead(lines[j]!);
        const q = QUOTE.exec(x.text);
        if (!q) break;
        nested.push({ text: x.text.slice(q[0].length), start: x.start + q[0].length });
        j++;
      }
      const sub = panelItems(src, nested, open);
      items.push({ kind: 'panel', start: l.start, items: sub, label: labelOf(sub) });
      i = j;
      continue;
    }
    const h = HEADING.exec(l.text);
    if (h) {
      const from = l.start + h[0].length;
      const to = from + headingLength(l.text.slice(h[0].length));
      items.push({ kind: 'line', role: 'head', start: l.start, runs: splitSeps(inline(src, from, to, open(endOf(l)))) });
      i++;
      continue;
    }
    const li = listItem(l);
    const from = li ? l.start + li.at : l.start;
    const runs = splitSeps(inline(src, from, endOf(l), open(endOf(l))));
    items.push(li
      ? { kind: 'line', role: 'item', start: l.start, runs, bullet: li.ordered ? `${li.n}.` : '•' }
      : { kind: 'line', role: 'row', start: l.start, runs });
    i++;
  }
  while (items.length && items[items.length - 1]!.kind === 'gap') items.pop();
  items.forEach((it, k) => {
    if (it.kind !== 'line') return;
    if (it.role === 'row' && titleLike(it.runs) && (k === 0 || items[k - 1]!.kind === 'gap')) it.role = 'head';
    if (k === 0 && it.role === 'head') it.role = 'title';
    if (it.role === 'row' || it.role === 'item') markKey(it.runs);
  });
  return items;
}

/** Parses a reply (or the visible part of one) into display blocks. */
export function parseNarration(source: string, opts: ParseOptions = {}): Block[] {
  // While text is still arriving, a tag cut in half ("</") waits for its end instead of showing.
  const text = opts.partial ? source.replace(/<\/?t?$/i, '') : source;
  const all = splitLines(text);
  const regions = compactRegions(text);
  const contentEnd = text.trimEnd().length;
  const open = (to: number) => !!opts.partial && to >= contentEnd;
  const compact = (from: number, to: number) => regions.some(([a, b]) => a < Math.max(to, from + 1) && b > from);
  const blocks: Block[] = [];
  let i = 0;
  while (i < all.length) {
    const l = stripLead(all[i]!);
    if (blank(l)) {
      i++;
      continue;
    }
    const fence = FENCE.exec(l.text);
    if (fence) {
      const marker = fence[1]!;
      const label = fence[2]!.trim();
      const closeRe = new RegExp(`^ {0,3}\`{${marker.length},}[ \\t]*$`);
      const items: PanelItem[] = [];
      let j = i + 1;
      let last = l;
      while (j < all.length) {
        const x = all[j]!;
        last = x;
        if (closeRe.test(x.text)) {
          j++;
          break;
        }
        if (blank(x)) {
          if (items.length && items[items.length - 1]!.kind !== 'gap') items.push({ kind: 'gap', start: x.start });
        } else {
          items.push({ kind: 'line', role: 'row', start: x.start, runs: [{ text: x.text, start: x.start, code: true }] });
        }
        j++;
      }
      while (items.length && items[items.length - 1]!.kind === 'gap') items.pop();
      blocks.push({ kind: 'panel', start: l.start, compact: compact(l.start, endOf(last)), items, label });
      i = j;
      continue;
    }
    const outsideHeader = !QUOTE.test(l.text)
      && i + 1 < all.length
      && QUOTE.test(stripLead(all[i + 1]!).text)
      && isKnownBracketHeader(l.text, opts.customMenus);
    if (QUOTE.test(l.text) || outsideHeader) {
      const inner: Line[] = [];
      const rawLines: string[] = [];
      let j = i;
      let last = l;
      if (outsideHeader) {
        inner.push({ text: l.text.trim(), start: l.start });
        rawLines.push(`> ${l.text.trim()}`);
        j = i + 1;
      }
      while (j < all.length) {
        const x = stripLead(all[j]!);
        const q = QUOTE.exec(x.text);
        if (q) {
          const body = x.text.slice(q[0].length);
          if (inner.some((ln) => ln.text.trim()) && isKnownBracketHeader(body, opts.customMenus)) break;
          inner.push({ text: body, start: x.start + q[0].length });
          rawLines.push(x.text);
          last = x;
          j++;
          continue;
        }
        if (blank(x)) {
          // Blank lines keep the panel together when another `>` line follows, UNLESS it begins a new `[template]` menu.
          let k = j;
          while (k < all.length && blank(stripLead(all[k]!))) k++;
          if (k < all.length) {
            const nextQuote = QUOTE.exec(stripLead(all[k]!).text);
            if (nextQuote) {
              const nextBody = stripLead(all[k]!).text.slice(nextQuote[0].length).trim();
              if (!isKnownBracketHeader(nextBody, opts.customMenus)) {
                inner.push({ text: '', start: x.start });
                rawLines.push('>');
                j = k;
                continue;
              }
            }
          }
        }
        break;
      }
      const items = panelItems(text, inner, open);
      blocks.push({ kind: 'panel', start: l.start, compact: compact(l.start, endOf(last)), items, label: labelOf(items), raw: rawLines.join('\n') });
      i = j;
      continue;
    }
    if (RULE.test(l.text)) {
      blocks.push({ kind: 'rule', start: l.start, compact: compact(l.start, endOf(l)) });
      i++;
      continue;
    }
    const h = HEADING.exec(l.text);
    if (h) {
      const from = l.start + h[0].length;
      const to = from + headingLength(l.text.slice(h[0].length));
      blocks.push({ kind: 'heading', start: l.start, compact: compact(l.start, endOf(l)), level: h[1]!.length, runs: inline(text, from, to, open(endOf(l))) });
      i++;
      continue;
    }
    const first = listItem(l);
    if (first) {
      const items: Array<{ start: number; runs: Run[] }> = [];
      let j = i;
      let lastEnd = endOf(l);
      while (j < all.length) {
        const x = stripLead(all[j]!);
        const m = listItem(x);
        if (m && m.ordered === first.ordered) {
          let k = j + 1;
          let to = endOf(x);
          // Indented lines right after an item continue it.
          while (k < all.length && /^[ \t]{2,}\S/.test(all[k]!.text)) {
            const y = stripLead(all[k]!);
            if (listItem(y) || QUOTE.test(y.text) || HEADING.test(y.text)) break;
            to = endOf(all[k]!);
            k++;
          }
          const from = x.start + m.at;
          items.push({ start: from, runs: inline(text, from, Math.max(from, to), open(to)) });
          lastEnd = to;
          j = k;
          continue;
        }
        if (blank(x)) {
          let k = j;
          while (k < all.length && blank(stripLead(all[k]!))) k++;
          const y = k < all.length ? listItem(stripLead(all[k]!)) : null;
          if (y && y.ordered === first.ordered) {
            j = k;
            continue;
          }
        }
        break;
      }
      blocks.push({ kind: 'list', start: l.start, compact: compact(l.start, lastEnd), ordered: first.ordered, first: first.n, items });
      i = j;
      continue;
    }
    let j = i + 1;
    let to = endOf(l);
    while (j < all.length) {
      const x = stripLead(all[j]!);
      if (blank(x) || QUOTE.test(x.text) || FENCE.test(x.text) || RULE.test(x.text) || HEADING.test(x.text) || listItem(x)) break;
      to = endOf(all[j]!);
      j++;
    }
    blocks.push({ kind: 'paragraph', start: l.start, compact: compact(l.start, to), runs: inline(text, l.start, to, open(to)) });
    i = j;
  }
  return blocks;
}

/** Words that are only Markdown syntax: the reveal does not pause on them. */
export const SYNTAX_ONLY_WORD = /^(?:>+|#{1,6}|[-*+•]|\d{1,3}[.)]|[*_~`]{1,3}|(?:<\/?t>)+|[-*_]{3,})$/i;
