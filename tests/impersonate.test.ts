import { describe, expect, it, vi } from 'vitest';
import {
  buildImpersonateRequest,
  IMPERSONATE_RECENT_TURNS,
  impersonateStyleCue,
  parseImpersonateOptions,
  runImpersonate,
  type ImpersonateProgress,
} from '../src/core/impersonate.ts';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { outputReminder } from '../src/core/prompts.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { newCharacter } from '../src/core/factory.ts';
import type { ChatBody, GenerateOk } from '../src/core/types.ts';
import type { Transport } from '../src/core/runTurn.ts';
import { createSampleStory } from './fixtures.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };

const okReply = (content: string, patch: Partial<GenerateOk> = {}): GenerateOk => ({
  ok: true,
  model: settings.model,
  content,
  finishReason: 'stop',
  usage: { prompt_tokens: 400, completion_tokens: 90, cost: 0.0005, currency: 'USD' },
  requestId: 'req-imp',
  providerExtras: {},
  request: { url: 'mock:', body: '' },
  ...patch,
});

describe('Impersonate compact request building (last 3 turns only)', () => {
  it.each(['directed', 'player', 'own', 'free'] as const)(
    'sends a dedicated protagonist-coach prompt and only the last 3 turns without narrator rules, memory chapters, or tools (%s)',
    (control) => {
      const s = createSampleStory();
      s.play = { ...s.play!, protagonistControl: control, perspective: 'third', tense: 'past', language: 'Spanish (Spain)', notes: true };
      s.cast = [
        newCharacter({ name: 'Elena', role: 'Courier', personality: 'Sharp-tongued', isPlayer: true, present: true }),
        newCharacter({ name: 'Garrick', role: 'Gatekeeper', personality: 'Suspicious', isPlayer: false, present: true }),
        newCharacter({ name: 'Absent NPC', role: 'Offstage', isPlayer: false, present: false }),
      ];
      s.chapters = [{ id: 'ch1', number: 1, title: 'Old Chapter', summary: 'ANCIENT_CHAPTER_SECRET', fromTurn: 0, toTurn: 2, frozenAt: 1 }];
      s.turns = Array.from({ length: 7 }, (_, i) => ({
        id: `t${i}`,
        kind: i === 0 ? 'opening' as const : 'action' as const,
        input: i === 0 ? '' : `USER_TURN_${i}`,
        narration: `NARRATION_TURN_${i}\n<notes>HIDDEN_NOTE_${i}</notes>`,
        source: 'api' as const,
        createdAt: i + 1,
        model: 'synthetic/narrator',
        usage: null,
        toolEvents: [],
        exchange: [],
        snapshot: null,
        rounds: [],
        prefixHash: null,
        firstDiff: null,
      }));

      const imp = buildImpersonateRequest(s, settings);
      if (!imp.ok) throw new Error(imp.reason);

      expect(IMPERSONATE_RECENT_TURNS).toBe(3);
      expect(imp.body).not.toHaveProperty('tools');

      const sys = imp.body.messages[0]?.content ?? '';
      expect(imp.body.messages[0]?.role).toBe('system');
      expect(sys).toContain(DEFAULT_PROMPTS.impersonate);
      expect(sys).toContain('Name: Elena');
      expect(sys).toContain('Garrick');
      expect(sys).not.toContain('Absent NPC');
      expect(sys).toContain('Spanish (Spain)');
      expect(sys).not.toContain('ANCIENT_CHAPTER_SECRET');
      expect(sys).not.toContain(outputReminder(s));
      expect(sys).not.toContain('End a narrated reply with your updated notes');

      const joined = imp.body.messages.map((m) => m.content).join('\n');
      // Only the last 3 turns (turns 4, 5, 6) are included — never older turns 0..3 or hidden notes.
      for (const oldIdx of [0, 1, 2, 3]) {
        expect(joined).not.toContain(`NARRATION_TURN_${oldIdx}`);
        expect(joined).not.toContain(`USER_TURN_${oldIdx}`);
      }
      for (const recentIdx of [4, 5, 6]) {
        expect(joined).toContain(`NARRATION_TURN_${recentIdx}`);
        expect(joined).toContain(`USER_TURN_${recentIdx}`);
        expect(joined).not.toContain(`HIDDEN_NOTE_${recentIdx}`);
      }
    },
  );

  it('names the scene only once somebody chose one', () => {
    const s = createSampleStory();
    const context = () => {
      const imp = buildImpersonateRequest(s, settings);
      if (!imp.ok) throw new Error(imp.reason);
      return imp.body.messages[0]!.content;
    };
    expect(context()).not.toContain('Current scene');
    s.scene = { time: 'dusk', scenery: 'harbor', background: 'Old library' };
    expect(context()).toContain('Current scene: Old library\n');
    s.scene = { time: 'night', scenery: 'woods' };
    expect(context()).toContain('Current scene: woods · night\n');
  });

  it('tailors the style cue to protagonist control, player name, and language', () => {
    const s = createSampleStory();
    s.cast = [newCharacter({ name: 'Rowan', role: 'Navigator', isPlayer: true })];
    s.play = { ...s.play!, protagonistControl: 'own', perspective: 'first', tense: 'past', language: 'French' };
    const cue = impersonateStyleCue(s);
    expect(cue).toContain('Protagonist: Rowan.');
    expect(cue).toContain('finished protagonist prose');
    expect(cue).toContain('first person ("I")');
    expect(cue).toContain('past tense');
    expect(cue).toContain('French');
  });

  it('rejects stories with no opening turn or an empty Impersonate prompt', () => {
    const empty = createSampleStory(false);
    expect(buildImpersonateRequest(empty, settings)).toEqual({
      ok: false,
      reason: 'Begin the story before using Impersonate.',
    });
    const s = createSampleStory();
    s.prompts = { ...s.prompts, impersonate: '   ' };
    expect(buildImpersonateRequest(s, settings)).toEqual({
      ok: false,
      reason: 'Set an Impersonate request in Custom prompts before using Impersonate.',
    });
  });

  it('hydrates older saves missing prompts.impersonate with the default and preserves custom edits', () => {
    const raw = JSON.parse(JSON.stringify(createSampleStory())) as Record<string, unknown>;
    delete (raw.prompts as Record<string, unknown>).impersonate;
    const restored = hydrateStory(raw);
    expect(restored?.prompts.impersonate).toBe(DEFAULT_PROMPTS.impersonate);

    const custom = { ...createSampleStory(), prompts: { ...DEFAULT_PROMPTS, impersonate: '[Give me 3 terse noir lines.]' } };
    const roundtrip = hydrateStory(JSON.parse(JSON.stringify(custom)));
    expect(roundtrip?.prompts.impersonate).toBe('[Give me 3 terse noir lines.]');
  });
});

describe('parseImpersonateOptions', () => {
  it('parses primary <option label="..."> blocks with quoted dialogue and multi-line prose', () => {
    const raw = [
      '<option label="Direct">"I brought the charts," I say, stepping past the threshold and setting the case on the table.</option>',
      '<option label="Cautious">I linger by the door and scan the room first.\n"Are we alone?" I ask quietly.</option>',
      '<option label="Bold">I toss the brass key onto the desk. "Let\'s skip the pleasantries."</option>',
      '<notes>Should not appear anywhere.</notes>',
    ].join('\n');

    expect(parseImpersonateOptions(raw)).toEqual([
      { label: 'Direct', text: '"I brought the charts," I say, stepping past the threshold and setting the case on the table.' },
      { label: 'Cautious', text: 'I linger by the door and scan the room first.\n"Are we alone?" I ask quietly.' },
      { label: 'Bold', text: 'I toss the brass key onto the desk. "Let\'s skip the pleasantries."' },
    ]);
  });

  it('only emits closed <option> blocks while streaming (partial: true) and salvages truncated tails on completion', () => {
    const midStream = '<option label="Direct">I open the door.</option>\n<option label="Cautious">I listen at the latch</opt';
    expect(parseImpersonateOptions(midStream, { partial: true })).toEqual([
      { label: 'Direct', text: 'I open the door.' },
    ]);
    expect(parseImpersonateOptions(midStream)).toEqual([
      { label: 'Direct', text: 'I open the door.' },
      { label: 'Cautious', text: 'I listen at the latch' },
    ]);
  });

  it('falls back cleanly to JSON arrays/objects, numbered lists, or a single plain response', () => {
    const jsonRaw = '```json\n{"options":[{"label":"Steady","text":"I hold my ground."},{"label":"Quiet","text":"I slip behind the pillar."},{"label":"Blunt","text":"\\"Tell me the truth.\\""}]}\n```';
    expect(parseImpersonateOptions(jsonRaw)).toEqual([
      { label: 'Steady', text: 'I hold my ground.' },
      { label: 'Quiet', text: 'I slip behind the pillar.' },
      { label: 'Blunt', text: '"Tell me the truth."' },
    ]);

    const numberedRaw = [
      '1. **Direct:** I step up to the counter and ask for the ledger.',
      '**2. Cautious:** I pretend to browse the shelves while watching the clerk.',
      'Option 3: "You dropped this," I say, holding up the seal.',
    ].join('\n');
    expect(parseImpersonateOptions(numberedRaw)).toEqual([
      { label: 'Direct', text: 'I step up to the counter and ask for the ledger.' },
      { label: 'Cautious', text: 'I pretend to browse the shelves while watching the clerk.' },
      { label: 'Option 3', text: '"You dropped this," I say, holding up the seal.' },
    ]);

    const plainRaw = 'I step into the lantern light and raise both hands.';
    expect(parseImpersonateOptions(plainRaw)).toEqual([
      { label: 'Suggestion', text: plainRaw },
    ]);
  });

  it('deduplicates repeated suggestions and caps at 3 options', () => {
    const raw = [
      '<option label="One">I knock twice.</option>',
      '<option label="Dup">  I   knock twice.  </option>',
      '<option label="Two">I test the handle.</option>',
      '<option label="Three">I walk away.</option>',
      '<option label="Four">I climb the drainpipe.</option>',
    ].join('\n');
    expect(parseImpersonateOptions(raw)).toHaveLength(3);
    expect(parseImpersonateOptions(raw).map((o) => o.text)).toEqual([
      'I knock twice.',
      'I test the handle.',
      'I walk away.',
    ]);
  });
});

describe('runImpersonate', () => {
  it('streams progressive options, reports cost, and never mutates the story', async () => {
    const s = createSampleStory();
    const before = structuredClone(s);
    const seen: ImpersonateProgress[] = [];
    const bodies: ChatBody[] = [];
    const full = [
      '<option label="Direct">I open the observatory door.</option>',
      '<option label="Cautious">I peer through the rain-streaked glass.</option>',
      '<option label="Playful">"Anyone home?" I call through the keyhole.</option>',
    ].join('\n');

    const transport: Transport = async (body, _signal, onDelta) => {
      bodies.push(body);
      onDelta?.({ reasoning: 'Considering three angles...' });
      onDelta?.({ content: '<option label="Direct">I open the observatory door.</option>\n<option label="Cautious">I peer' });
      onDelta?.({ content: ' through the rain-streaked glass.</option>\n<option label="Playful">"Anyone home?" I call through the keyhole.</option>' });
      return okReply(full, { reasoning: 'Considering three angles...' });
    };

    const res = await runImpersonate(s, settings, transport, { onProgress: (p) => seen.push(p) });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('expected ok');
    expect(res.options).toHaveLength(3);
    expect(res.costUsd).toBe(0.0005);
    expect(res.reasoning).toBe('Considering three angles...');
    expect(seen[0]).toEqual({ phase: 'thinking', options: [] });
    expect(seen[1]).toEqual({ phase: 'drafting', options: [{ label: 'Direct', text: 'I open the observatory door.' }] });
    expect(seen[2]?.options).toHaveLength(3);
    expect(s).toEqual(before);
    expect(bodies).toHaveLength(1);

    // A draft inside <think> is not a suggestion, also while it streams.
    const drafts = '<think><option label="Draft">I run.</option></think>\n';
    const thinker = await runImpersonate(s, settings, async (_body, _signal, onDelta) => {
      onDelta?.({ content: drafts });
      return okReply(drafts + full);
    }, { onProgress: (p) => expect(p).toEqual({ phase: 'thinking', options: [] }) });
    expect(thinker.ok && thinker.options).toEqual(res.options);
  });

  it('handles aborts (with and without partial accounting), provider failures, and empty outputs cleanly', async () => {
    const s = createSampleStory();
    const abortNoAcct = vi.fn<Transport>(async () => ({ aborted: true as const }));
    expect(await runImpersonate(s, settings, abortNoAcct)).toEqual({
      ok: false,
      aborted: true,
      requests: [],
      inFlight: true,
    });

    const abortWithAcct = vi.fn<Transport>(async () => ({
      aborted: true as const,
      accounting: { usage: { prompt_tokens: 200, completion_tokens: 10, cost: 0.0001, currency: 'USD' }, providerExtras: {} },
    }));
    const rAcct = await runImpersonate(s, settings, abortWithAcct);
    expect(rAcct).toMatchObject({ ok: false, aborted: true, inFlight: false });
    if (!rAcct.ok) expect(rAcct.requests).toHaveLength(1);

    const failTransport = vi.fn<Transport>(async () => ({
      ok: false as const,
      error: { code: 'upstream', message: 'Synthetic provider error' },
    }));
    expect(await runImpersonate(s, settings, failTransport)).toMatchObject({
      ok: false,
      aborted: false,
      message: 'Synthetic provider error',
    });

    const emptyTransport = vi.fn<Transport>(async () => okReply('<notes>Only hidden notes</notes>'));
    expect(await runImpersonate(s, settings, emptyTransport)).toMatchObject({
      ok: false,
      aborted: false,
      message: expect.stringContaining('usable suggestions'),
    });
  });
});
