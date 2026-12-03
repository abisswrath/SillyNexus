import { describe, expect, it } from 'vitest';
import { BACKGROUND_LIMITS, FOREGROUND_LIMITS, describeItem, labelKey, planImport } from '../src/components/galleryImport.ts';
import { labelFromFile, renameKey } from '../src/components/stats.ts';

const bg = BACKGROUND_LIMITS;
const fg = FOREGROUND_LIMITS;

describe('labelFromFile normalization', () => {
  it('strips the extension and normalizes separators and case', () => {
    expect(labelFromFile('Harbor_at-night.PNG')).toBe('harbor at night');
    expect(labelFromFile('  A__B--C   D.webp')).toBe('a b c d');
  });
  it('only removes the last extension of multi-dot names', () => {
    expect(labelFromFile('my.cool.scene.jpeg')).toBe('my.cool.scene');
  });
  it('falls back to "image" for blank names', () => {
    expect(labelFromFile('.png')).toBe('image');
    expect(labelFromFile('___.gif')).toBe('image');
    expect(labelFromFile('')).toBe('image');
  });
  it('normalizes unicode to NFC', () => {
    expect(labelFromFile('Cafe\u0301.png')).toBe('caf\u00e9');
  });
  it('honours a maximum length, default 40', () => {
    expect(labelFromFile(`${'x'.repeat(100)}.png`)).toHaveLength(40);
    expect(labelFromFile(`${'x'.repeat(100)}.png`, 80)).toHaveLength(80);
  });
  it('leaves renameKey unchanged', () => {
    expect(renameKey({ a: 1, b: 2 }, 'a', 'c')).toEqual({ c: 1, b: 2 });
  });
});

describe('planImport', () => {
  it('adds new files with filename labels', () => {
    const { items, slots } = planImport([{ name: 'Old_Harbor.png', media: 'a' }], [], bg);
    expect(items[0]).toMatchObject({ kind: 'added', label: 'old harbor' });
    expect(slots).toEqual([{ label: 'old harbor', media: 'a' }]);
  });

  it('fills a unique empty placeholder and keeps its explicit label', () => {
    const existing = [{ label: 'Old Harbor', media: '' }];
    const { items, slots } = planImport([{ name: 'old-harbor.jpg', media: 'm1' }], existing, bg);
    expect(items[0]).toMatchObject({ kind: 'filled', label: 'Old Harbor' });
    expect(slots).toEqual([{ label: 'Old Harbor', media: 'm1' }]);
  });

  it('does not guess among ambiguous empty placeholders', () => {
    const existing = [{ label: 'Dock', media: '' }, { label: 'dock', media: '' }];
    const { items, slots } = planImport([{ name: 'dock.png', media: 'm' }], existing, bg);
    expect(items[0]?.kind).toBe('rejected');
    expect(slots).toEqual(existing);
  });

  it('never overwrites an occupied image and suffixes collisions', () => {
    const existing = [{ label: 'dock', media: 'old' }];
    const { items, slots } = planImport([{ name: 'Dock.png', media: 'n1' }, { name: 'dock.gif', media: 'n2' }], existing, bg);
    expect(items.map((i) => i.label)).toEqual(['dock 2', 'dock 3']);
    expect(items.every((i) => i.kind === 'renamed' && i.note)).toBe(true);
    expect(slots[0]).toEqual({ label: 'dock', media: 'old' });
  });

  it('reserves labels within a batch', () => {
    const { slots } = planImport([{ name: 'a.png', media: '1' }, { name: 'A.png', media: '2' }], [], fg);
    expect(slots.map((s) => s.label)).toEqual(['a', 'a 2']);
  });

  it('keeps suffixed labels within the maximum', () => {
    const long = 'y'.repeat(fg.label);
    const { slots } = planImport([{ name: `${long}.png`, media: '1' }, { name: `${long}.png`, media: '2' }], [], fg);
    expect(slots[1]?.label.length).toBeLessThanOrEqual(fg.label);
    expect(slots[1]?.label.endsWith(' 2')).toBe(true);
  });

  it('reports truncation', () => {
    const { items } = planImport([{ name: `${'z'.repeat(120)}.png`, media: '1' }], [], bg);
    expect(items[0]?.label).toHaveLength(bg.label);
    expect(items[0]?.note).toMatch(/shortened/);
    const f = planImport([{ name: `${'z'.repeat(120)}.png`, media: '1' }], [], fg);
    expect(f.items[0]?.label).toHaveLength(fg.label);
  });

  it('rejects files beyond capacity instead of dropping silently', () => {
    const existing = Array.from({ length: fg.entries - 1 }, (_, i) => ({ label: `s${i}`, media: 'm' }));
    const { items, slots } = planImport([{ name: 'one.png', media: '1' }, { name: 'two.png', media: '2' }], existing, fg);
    expect(items.map((i) => i.kind)).toEqual(['added', 'rejected']);
    expect(items[1]?.reason).toMatch(/full/);
    expect(slots).toHaveLength(fg.entries);
  });

  it('still fills placeholders when the gallery is full', () => {
    const existing = Array.from({ length: bg.entries }, (_, i) => ({ label: `s${i}`, media: i === 5 ? '' : 'm' }));
    const { items } = planImport([{ name: 'S5.png', media: 'x' }], existing, bg);
    expect(items[0]?.kind).toBe('filled');
  });

  it('describes outcomes', () => {
    const { items } = planImport([{ name: 'a.png', media: '1' }], [], bg);
    expect(describeItem(items[0]!)).toContain('"a"');
    expect(labelKey(' A_b-C ')).toBe('a b c');
  });
});
