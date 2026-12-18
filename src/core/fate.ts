import type { FateRoll } from './types.ts';

function defaultRandom(): number {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    return buf[0]! / 0x1_0000_0000;
  }
  return Math.random();
}

/** Rolls a real local d20 for risky actions so the LLM does not default to effortless protagonist success. */
export function rollFate(rng: () => number = defaultRandom): FateRoll {
  const n = Math.min(20, Math.max(1, Math.floor(rng() * 20) + 1));
  if (n === 1) {
    return {
      roll: n,
      sides: 20,
      tier: 'critical_fail',
      label: 'Critical setback',
      cue: 'the risky attempt fails hard and triggers an immediate, tangible cost, complication or reversal',
    };
  }
  if (n <= 7) {
    return {
      roll: n,
      sides: 20,
      tier: 'fail',
      label: 'Setback',
      cue: 'the risky attempt falls short or meets real resistance; leave a concrete obstacle or cost',
    };
  }
  if (n <= 13) {
    return {
      roll: n,
      sides: 20,
      tier: 'mixed',
      label: 'Mixed outcome',
      cue: 'partial success, success at a real cost, or a new complication that keeps pressure alive',
    };
  }
  if (n <= 19) {
    return {
      roll: n,
      sides: 20,
      tier: 'success',
      label: 'Success',
      cue: 'the risky attempt lands cleanly on its merits without effortless miracles',
    };
  }
  return {
    roll: n,
    sides: 20,
    tier: 'critical_success',
    label: 'Breakthrough',
    cue: 'the risky attempt succeeds decisively with an earned extra advantage or opening',
  };
}

/** Compact volatile prompt line appended only to the newest user message (zero prompt-cache impact). */
export function formatFateCue(fate: FateRoll): string {
  return `[Fate roll · d20 = ${fate.roll} (${fate.label}): ${fate.cue}. Show the outcome naturally through events and reactions without printing dice numbers or game terms.]`;
}

/** Zero-LLM plot nudges injected as a next-turn scene direction when a scene feels stagnant. */
export const PLOT_NUDGES: readonly string[] = [
  'Let another character pursue their own agenda right now—make an unexpected demand, withhold something, or change the subject to what they actually want.',
  'Bring an off-screen consequence or delayed piece of news into the scene through a messenger, rumor, sound or physical detail.',
  'Surface an unresolved thread, debt, promise or suspicion from earlier in the story through a concrete detail.',
  'Slow the pace for one grounded, human beat—a small mundane detail, an honest hesitation or a quiet shift in atmosphere instead of a big twist.',
  'Introduce a minor practical obstacle (weather, shortage, locked door, timing, interruption) that forces an immediate choice.',
  'Let someone misread the protagonist’s intent or push back with their own perspective, creating friction without turning cartoonishly hostile.',
];

export function pickPlotNudge(previous?: string, rng: () => number = defaultRandom): string {
  const pool = PLOT_NUDGES.filter((n) => n !== previous);
  const list = pool.length ? pool : PLOT_NUDGES;
  return list[Math.floor(rng() * list.length) % list.length]!;
}
