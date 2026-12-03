/** Test-only helpers for the SN-008K vault tests. */
import { createSampleStory } from './fixtures.ts';
import { newId } from '../src/core/ids.ts';
import type { Snapshot, Story, Turn } from '../src/core/types.ts';

export const MARKER = 'ZEBRA-MARKER-7731';
export const PASSWORD = 'correct horse battery staple';
export const PASSWORD2 = 'a different long password 42';

const hex = (n: number, seed: number) => Array.from({ length: n }, (_, i) => ((i * 7 + seed) % 16).toString(16)).join('');
export const MEDIA_A = hex(64, 1);
export const MEDIA_B = hex(64, 5);
export const MEDIA_C = hex(32, 9);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function snapshotOf(s: Story): Snapshot {
  return clone({ cast: s.cast, codex: s.codex, scene: s.scene });
}

function turn(s: Story, input: string, narration: string, at: number): Turn {
  const t: Turn = {
    id: newId('t'),
    kind: 'action',
    input,
    narration,
    createdAt: at,
    source: 'api',
    model: 'test-model',
    usage: null,
    toolEvents: [],
    exchange: [],
    snapshot: snapshotOf(s),
    rounds: [],
    prefixHash: null,
    firstDiff: null,
    reasoning: `${MARKER} reasoning`,
    stats: null,
  };
  return t;
}

/** A story using every identified structure; ids are generated, so identity must survive a vault round trip. */
export function richStory(): Story {
  const s = createSampleStory(true);
  s.title = `Rich ${MARKER}`;
  s.premise = `${s.premise} ${MARKER}`;
  s.cast[1]!.portrait = MEDIA_A;
  s.foregrounds = [{ label: 'Oren Vale - neutral', media: MEDIA_B, character: 'Oren Vale' }];
  s.backgrounds = [{ label: 'harbor night', media: MEDIA_C }];
  s.scene.background = 'harbor night';
  s.cover = MEDIA_A;
  s.chapters = [{ id: newId('ch'), title: 'Prologue', summary: 'Quiet.', fromTurn: 0, toTurn: 1, frozenAt: 1000 }];
  for (let i = 1; i <= 5; i++) {
    const t = turn(s, `do thing ${i}`, `narration ${i} ${MARKER}`, 2000 + i);
    t.swipes = [
      {
        narration: t.narration,
        reasoning: null,
        toolEvents: [],
        exchange: [],
        rounds: [],
        usage: null,
        model: 'test-model',
        createdAt: 2000 + i,
        guidance: '',
        after: snapshotOf(s),
      },
      {
        narration: `alt ${i}`,
        reasoning: null,
        toolEvents: [],
        exchange: [],
        rounds: [],
        usage: null,
        model: 'test-model',
        createdAt: 3000 + i,
        guidance: 'be brief',
        after: snapshotOf(s),
      },
    ];
    t.swipeIndex = 0;
    s.turns.push(t);
  }
  return s;
}

export const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137]);
