import { describe, expect, it } from 'vitest';
import { wordBoundaries } from '../src/components/stats.ts';

describe('local narration reveal', () => {
  it('reveals whole words without splitting emoji or paragraph spacing', () => {
    const text = 'You wave.\n\n"Hello," she says. 🌙';
    const ends = wordBoundaries(text);
    expect(ends.map((end, i) => text.slice(i ? ends[i - 1]! : 0, end))).toEqual(['You ', 'wave.\n\n', '"Hello," ', 'she ', 'says. ', '🌙']);
    expect(ends.at(-1)).toBe(text.length);
  });
  it('starts continuations after the already-visible text', () => {
    const text = 'Already read.\n\nYou continue.';
    expect(wordBoundaries(text, 13).map((end) => text.slice(13, end))).toEqual(['\n\nYou ', '\n\nYou continue.']);
  });
  it('handles empty replies safely', () => {
    expect(wordBoundaries('')).toEqual([0]);
  });
});
