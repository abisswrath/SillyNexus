import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from '../src/components/Markdown.tsx';
import { wordBoundaries } from '../src/components/stats.ts';
import { inline, parseNarration, SYNTAX_ONLY_WORD } from '../src/core/markdown.ts';
import type { Block, PanelItem, Run } from '../src/core/markdown.ts';

const join = (runs: Run[]) => runs.map((r) => r.text).join('');
const shape = (items: PanelItem[]): string[] => items.map((it) => (it.kind === 'line' ? `${it.role}:${join(it.runs)}` : it.kind === 'gap' ? 'gap' : `panel[${shape(it.items).join('|')}]`));

function allRuns(blocks: Block[]): Run[] {
  const fromItems = (items: PanelItem[]): Run[] => items.flatMap((it) => (it.kind === 'line' ? it.runs : it.kind === 'panel' ? fromItems(it.items) : []));
  return blocks.flatMap((b) => {
    if (b.kind === 'paragraph' || b.kind === 'heading') return b.runs;
    if (b.kind === 'list') return b.items.flatMap((i) => i.runs);
    if (b.kind === 'panel') return fromItems(b.items);
    return [];
  });
}

const SHEET = [
  '<t>**Dawn · Ashfall Market**',
  '',
  'The System chimes. "Status window."',
  '',
  '> ### You — System Sheet',
  '> **Status:** Alive · Level 3 · XP 240/300',
  '',
  '> **Skills:** `Ember Lance` · ~~Spark~~',
  '>',
  '> ***Changes*** *(this turn)*',
  '> - **HP:** 40 → 52',
  '> - Gold 12 → 9',
  '',
  '## What changed',
  '1. You rested.',
  '2. You paid.',
  '',
  '---',
  '</t>',
  'The market wakes around you.',
].join('\n');

describe('SN-023 narration Markdown: system panels', () => {
  it('joins consecutive > lines, blank lines included, into one panel with title, rows, sections and items', () => {
    const blocks = parseNarration(SHEET);
    const panels = blocks.filter((b) => b.kind === 'panel');
    expect(panels).toHaveLength(1);
    const panel = panels[0]!;
    if (panel.kind !== 'panel') throw new Error('panel');
    expect(panel.label).toBe('You — System Sheet');
    expect(shape(panel.items)).toEqual([
      'title:You — System Sheet',
      'row:Status: Alive · Level 3 · XP 240/300',
      'gap',
      'row:Skills: Ember Lance · Spark',
      'gap',
      'head:Changes (this turn)',
      'item:HP: 40 → 52',
      'item:Gold 12 → 9',
    ]);
  });

  it('marks leading bold labels as keys, separators, chips and strikes', () => {
    const [panel] = parseNarration('> **Status:** Alive · Level 3\n> **Skills**: `Ember Lance` · ~~Spark~~\n> - **Gold:** 12').filter((b) => b.kind === 'panel');
    if (panel?.kind !== 'panel') throw new Error('panel');
    const [status, skills, gold] = panel.items as Array<Extract<PanelItem, { kind: 'line' }>>;
    expect(status!.role).toBe('row');
    expect(status!.runs[0]).toMatchObject({ text: 'Status:', bold: true, key: true });
    expect(status!.runs.filter((r) => r.sep).map((r) => r.text)).toEqual(['·']);
    expect(skills!.runs[0]).toMatchObject({ text: 'Skills', bold: true, key: true });
    expect(skills!.runs.find((r) => r.code)).toMatchObject({ text: 'Ember Lance' });
    expect(skills!.runs.find((r) => r.strike)).toMatchObject({ text: 'Spark' });
    expect(gold).toMatchObject({ role: 'item', bullet: '•' });
    expect(gold!.runs[0]).toMatchObject({ text: 'Gold:', key: true });
  });

  it('uses a bold-only first line as the title and keeps later bold lines as rows unless a divider precedes them', () => {
    const [panel] = parseNarration('> **Quest Log**\n> **Bold row**\n>\n> **Section**\n> text');
    if (panel?.kind !== 'panel') throw new Error('panel');
    expect(shape(panel.items)).toEqual(['title:Quest Log', 'row:Bold row', 'gap', 'head:Section', 'row:text']);
  });

  it('nests >> lines, numbers ordered items and drops trailing dividers', () => {
    const [panel] = parseNarration('> **Quest Log**\n>> **Active:** Find the key\n>> 2. Report back\n> Done.\n>\n>');
    if (panel?.kind !== 'panel') throw new Error('panel');
    expect(shape(panel.items)).toEqual(['title:Quest Log', 'panel[row:Active: Find the key|item:Report back]', 'row:Done.']);
    const nested = panel.items[1];
    if (nested?.kind !== 'panel') throw new Error('nested');
    expect(nested.items[1]).toMatchObject({ bullet: '2.' });
  });

  it('keeps separate panels apart when narration sits between them', () => {
    expect(parseNarration('> A\n\nText.\n\n> B').map((b) => b.kind)).toEqual(['panel', 'paragraph', 'panel']);
  });

  it('accepts CRLF line endings', () => {
    const [panel] = parseNarration('> **Title**\r\n> row\r\n');
    if (panel?.kind !== 'panel') throw new Error('panel');
    expect(shape(panel.items)).toEqual(['title:Title', 'row:row']);
  });
});

describe('SN-023 narration Markdown: blocks and inline marks', () => {
  it('parses headings, ordered lists across blank lines, rules and paragraphs', () => {
    const blocks = parseNarration('## What changed ##\n1. One\n\n2. Two\n\n---\n\nShe said "hi" and *smiled* **boldly** ***both*** ~~gone~~.\nNext line.');
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'list', 'rule', 'paragraph']);
    const [heading, list, , para] = blocks;
    expect(heading).toMatchObject({ level: 2 });
    if (heading?.kind === 'heading') expect(join(heading.runs)).toBe('What changed');
    expect(list).toMatchObject({ ordered: true, first: 1 });
    if (list?.kind === 'list') expect(list.items.map((i) => join(i.runs))).toEqual(['One', 'Two']);
    if (para?.kind !== 'paragraph') throw new Error('paragraph');
    expect(join(para.runs)).toBe('She said "hi" and smiled boldly both gone.\nNext line.');
    expect(para.runs.find((r) => r.dialogue)?.text).toBe('"hi"');
    expect(para.runs.find((r) => r.italic && !r.bold)?.text).toBe('smiled');
    expect(para.runs.find((r) => r.bold && !r.italic)?.text).toBe('boldly');
    expect(para.runs.find((r) => r.bold && r.italic)?.text).toBe('both');
    expect(para.runs.find((r) => r.strike)?.text).toBe('gone');
  });

  it('shows unclosed markers literally in finished text and keeps them open while the reply arrives', () => {
    expect(inline('A **bold start', 0, 14)).toEqual([{ text: 'A **bold start', start: 0 }]);
    const live = parseNarration('A **bold start', { partial: true })[0];
    if (live?.kind !== 'paragraph') throw new Error('paragraph');
    expect(live.runs).toEqual([{ text: 'A ', start: 0 }, { text: 'bold start', start: 4, bold: true }]);
    const earlier = parseNarration('**not last\n\nlast line', { partial: true })[0];
    if (earlier?.kind !== 'paragraph') throw new Error('paragraph');
    expect(join(earlier.runs)).toBe('**not last');
  });

  it('waits for the rest of a tag cut in half while the reply arrives', () => {
    const live = parseNarration('<t>Small <', { partial: true })[0];
    if (live?.kind !== 'paragraph') throw new Error('paragraph');
    expect(join(live.runs)).toBe('Small ');
    for (const tail of ['</', '<t', '</T']) expect(allRuns(parseNarration(`Text${tail}`, { partial: true })).map((r) => r.text).join('')).toBe('Text');
    expect(join((parseNarration('a < b')[0] as Extract<Block, { kind: 'paragraph' }>).runs)).toBe('a < b');
  });

  it('honours escapes and code spans, and leaves raw HTML as text', () => {
    expect(join(inline('\\*not italic\\*', 0, 14))).toBe('*not italic*');
    expect(inline('`**x**`', 0, 7)).toEqual([{ text: '**x**', start: 1, code: true }]);
    const [p] = parseNarration('<b>bold</b> <script>x</script> <img src=x onerror=alert(1)>');
    if (p?.kind !== 'paragraph') throw new Error('paragraph');
    expect(join(p.runs)).toBe('<b>bold</b> <script>x</script> <img src=x onerror=alert(1)>');
  });

  it('highlights a curly opening quote only when it closes or the text is still arriving', () => {
    expect(inline('“Stay.” she said', 0, 16)[0]).toMatchObject({ text: '“Stay.”', dialogue: true });
    expect(inline('a “stray quote', 0, 14).some((r) => r.dialogue)).toBe(false);
    expect(inline('a “still speaking', 0, 17, true).some((r) => r.dialogue)).toBe(true);
  });

  it('keeps every run contiguous in the source with increasing offsets', () => {
    const runs = allRuns(parseNarration(SHEET));
    expect(runs.length).toBeGreaterThan(20);
    for (const r of runs) expect(SHEET.slice(r.start, r.start + r.text.length)).toBe(r.text);
    for (let k = 1; k < runs.length; k++) expect(runs[k]!.start).toBeGreaterThan(runs[k - 1]!.start);
  });
});

describe('SN-023 compact replies', () => {
  it('marks blocks between <t> and </t> compact and never displays the tags', () => {
    const blocks = parseNarration(SHEET);
    expect(blocks.map((b) => `${b.kind}:${b.compact}`)).toEqual([
      'paragraph:true', 'paragraph:true', 'panel:true', 'heading:true', 'list:true', 'rule:true', 'paragraph:false',
    ]);
    expect(allRuns(blocks).some((r) => /<\/?t>/i.test(r.text))).toBe(false);
  });

  it('runs an unclosed <t> to the end of the reply and ignores empty regions', () => {
    expect(parseNarration('<t>One.\n\nTwo.').every((b) => b.compact)).toBe(true);
    expect(parseNarration('<t></t>Normal.').some((b) => b.compact)).toBe(false);
    expect(parseNarration('Normal.\n\n<T>Small.').map((b) => b.compact)).toEqual([false, true]);
  });
});

describe('SN-023 reveal pacing', () => {
  it('does not stop on syntax-only words', () => {
    const text = '> ### Title\n> **HP:** 5';
    const ends = wordBoundaries(text);
    expect(ends.map((end, i) => text.slice(i ? ends[i - 1]! : 0, end))).toEqual(['> ### Title\n', '> **HP:** ', '5']);
    expect(wordBoundaries('<t> Hello')).toEqual([9]);
    expect(wordBoundaries('Hi\n>')).toEqual([3, 4]);
  });

  it('recognises only pure syntax as syntax-only', () => {
    for (const w of ['>', '>>', '###', '-', '•', '1.', '12)', '**', '`', '<t>', '</t>', '<t></t>', '---', '***']) expect(SYNTAX_ONLY_WORD.test(w)).toBe(true);
    for (const w of ['HP:', '**HP:**', '-5', '3.5', 'a', '<t>Hello', '>=']) expect(SYNTAX_ONLY_WORD.test(w)).toBe(false);
  });
});

describe('SN-023 renderer', () => {
  it('renders panels, keys and compact groups as text only', () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: SHEET }));
    expect(html).toContain('class="md-compact"');
    expect(html).toContain('role="group" aria-label="You — System Sheet"');
    expect(html).toContain('class="strong md-key"');
    expect(html).toContain('<code class="md-chip">Ember Lance</code>');
    expect(html).not.toMatch(/&lt;\/?t&gt;|\*\*|^&gt;|~~|###/m);
    expect(html).not.toContain('md-enter');
    expect(html).not.toContain('narration-word');
  });

  it('wraps each new word for the reveal and opens new panels once', () => {
    const text = 'Old words.\n\n> **Status**\n> **HP:** 5';
    const html = renderToStaticMarkup(createElement(Markdown, { text, words: true, from: 12, partial: true }));
    expect(html).toContain('<span class="narration-word">Old </span>');
    expect(html).toContain('class="md-panel md-enter"');
    expect(html).toContain('<strong class="strong md-key"><span class="narration-word word-enter">HP:</span></strong>');
    const settled = renderToStaticMarkup(createElement(Markdown, { text, words: true, from: Number.POSITIVE_INFINITY }));
    expect(settled).not.toMatch(/md-enter|word-enter/);
  });

  it('draws no empty panel, heading or list while their first words are still on the way', () => {
    for (const text of ['Hi.\n\n> ', 'Hi.\n\n> - ', 'Hi.\n\n>\n>> ', 'Hi.\n\n## ', 'Hi.\n\n- ', 'Hi.\n\n**']) {
      const html = renderToStaticMarkup(createElement(Markdown, { text, words: true, from: 0, partial: true }));
      expect(html, text).toBe('<p><span class="narration-word word-enter">Hi.</span></p>');
    }
  });
});
