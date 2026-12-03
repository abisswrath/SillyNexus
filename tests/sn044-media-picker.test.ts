import { describe, expect, it } from 'vitest';
import type { ChatBody, GenerateResponse, Story } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, defaultPlay } from '../src/core/defaults.ts';
import { applyMediaResponse, applyMediaSelection, buildMediaRequest, mediaOptions } from '../src/core/mediaPicker.ts';
import { runTurn } from '../src/core/runTurn.ts';
import type { Transport } from '../src/core/runTurn.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { NANOGPT_BASE_URL, OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { createSampleStory } from './fixtures.ts';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const settings = { ...DEFAULT_SETTINGS, model: 'narr-m', provider: undefined, reasoning: undefined };

const story = (): Story => {
  const s = createSampleStory();
  s.play = defaultPlay();
  s.play.media.enabled = true;
  s.play.media.model = 'picker-m';
  s.backgrounds = [{ label: 'Docks', media: A }];
  s.foregrounds = [{ label: 'Mira', media: B }, { label: 'Empty slot', media: '' }];
  s.scene.scenery = 'hall';
  s.scene.background = 'Docks';
  s.scene.foreground = 'Mira';
  return s;
};
const ok = (content: string, model: string, finishReason = 'stop'): GenerateResponse => ({
  ok: true, content, reasoning: null, usage: null, providerExtras: {}, requestId: null, model, finishReason,
  request: { url: 'mock://', body: '' },
}) as GenerateResponse;

describe('SN-044C options and echo', () => {
  it('lets the current procedural scenery stay valid beside uploaded images', () => {
    const s = story();
    delete s.scene.background;
    const o = mediaOptions(s);
    expect(o.currentBackground).toBe('simple:hall');
    expect(o.backgrounds.map((b) => b.key)).toEqual(['b0', 'simple:hall']);
    const r = applyMediaSelection(s, JSON.stringify({ foreground: o.currentForeground, background: o.currentBackground }));
    expect(r.status).toBe('selected');
    expect(s.scene.scenery).toBe('hall');
    expect(s.scene.background).toBeUndefined();
  });

  it('reports none for a no-media foreground and accepts the echo', () => {
    const s = story();
    s.scene.foreground = 'Empty slot';
    const o = mediaOptions(s);
    expect(o.foregrounds.map((f) => f.key)).toEqual(['f0']);
    expect(o.currentForeground).toBe('none');
    expect(applyMediaSelection(s, JSON.stringify({ foreground: 'none', background: o.currentBackground })).status).toBe('selected');
  });

  it('rejects invented keys atomically', () => {
    const s = story();
    const before = JSON.stringify(s.scene);
    for (const raw of [{ foreground: 'f1', background: 'b0' }, { foreground: 'f0', background: 'b9' }, { foreground: 'f0', background: 'simple:woods' }]) {
      expect(applyMediaSelection(s, JSON.stringify(raw)).status).toBe('error');
      expect(JSON.stringify(s.scene)).toBe(before);
    }
  });

  it('rejects an ambiguous (duplicate label) image unless it is already current', () => {
    const s = story();
    s.backgrounds.push({ label: 'docks', media: B });
    const before = JSON.stringify(s.scene);
    expect(applyMediaSelection(s, '{"foreground":"f0","background":"b1"}').status).toBe('error');
    expect(JSON.stringify(s.scene)).toBe(before);
  });

  it('distinguishes empty, malformed, wrong-shape and missing-key answers', () => {
    const s = story();
    const msgs = ['', 'Sure! I pick the docks.', '[1]', '{"foreground":"f0"}'].map((r) => applyMediaSelection(s, r).message);
    expect(msgs[0]).toMatch(/empty/);
    expect(msgs[1]).toMatch(/valid JSON/);
    expect(msgs[2]).toMatch(/not an object/);
    expect(msgs[3]).toMatch(/"foreground" or "background"/);
    expect(new Set(msgs).size).toBe(4);
  });
});

describe('SN-044C request data', () => {
  const count = (text: string, needle: string) => text.split(needle).length - 1;

  it('adds catalogs, current selection, narration and reply shape exactly once to a 149-char prompt', () => {
    const s = story();
    s.play!.media.prompt = 'Choose visuals for the scene.'.padEnd(149, '.');
    s.play!.media.turnTemplate = 'Scene update.';
    const b = buildMediaRequest(s, 'NARRATION-X', 'narr-m', false)!;
    const [sys, user] = b.messages.map((m) => String(m.content));
    expect(count(sys!, '"key":"b0"')).toBe(1);
    expect(count(sys!, '"key":"f0"')).toBe(1);
    expect(sys).toMatch(/REPLY FORMAT/);
    expect(count(user!, 'NARRATION-X')).toBe(1);
    expect(user).toContain('Current background: b0');
    expect(user).toContain('Current foreground: f0');
    expect(b.model).toBe('picker-m');
    expect(b.max_tokens).toBe(4096);
  });

  it('honours repositioned placeholders without duplicating data', () => {
    const s = story();
    s.play!.media.prompt = 'Narration: {{narration}}';
    s.play!.media.turnTemplate = 'Say {"foreground":"none","background":"b0"}. FG {{foregroundOptions}} BG {{backgroundOptions}} {{currentForeground}} {{currentBackground}}';
    const b = buildMediaRequest(s, 'NARRATION-X', 'narr-m', false)!;
    const all = b.messages.map((m) => String(m.content)).join('\n');
    expect(count(all, 'NARRATION-X')).toBe(1);
    expect(count(all, '"key":"b0"')).toBe(1);
    expect(all).not.toMatch(/REPLY FORMAT|Latest complete narration/);
  });

  it('leaves complete default templates unchanged', () => {
    const s = story();
    const p = s.play!.media;
    const b = buildMediaRequest(s, 'N', 'narr-m', false)!;
    const sys = String(b.messages[0]!.content);
    expect(sys).not.toMatch(/REPLY FORMAT/);
    expect(sys.match(/FOREGROUNDS:/g)).toHaveLength(1);
    expect(sys.match(/BACKGROUNDS:/g)).toHaveLength(1);
    expect(String(b.messages[0]!.content).startsWith(p.prompt.split('{{foregroundOptions}}')[0]!)).toBe(true);
    const usr = String(b.messages[1]!.content);
    expect(usr.match(/Current foreground:/g)).toHaveLength(1);
    expect(usr.match(/Latest complete narration/g)).toHaveLength(1);
  });
});

describe('SN-044C runTurn with an independent picker', () => {
  const run = async (picker: (body: ChatBody) => GenerateResponse | Promise<GenerateResponse>) => {
    const bodies: ChatBody[] = [];
    const transport: Transport = async (body) => {
      bodies.push(body);
      return body.model === 'picker-m' ? picker(body) : ok('The tide turns.', 'narr-m');
    };
    const res = await runTurn(story(), settings, 'I look around.', transport);
    return { res, bodies };
  };

  it('sends exactly two requests, offers real keys and persists the selection', async () => {
    const { res, bodies } = await run(() => ok('{"foreground":"none","background":"b0"}', 'picker-m'));
    if (!res.ok) throw new Error('turn failed');
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.model).toBe('picker-m');
    const wire = bodies[1]!.messages.map((m) => String(m.content)).join('\n');
    expect(wire).toContain('"key":"b0"');
    expect(wire).toContain('"key":"f0"');
    expect(res.turn.media?.status).toBe('selected');
    expect(res.story.scene.foreground).toBe('');
    expect(res.story.scene.background).toBe('Docks');
    const reopened = hydrateStory(JSON.parse(JSON.stringify(res.story)))!;
    expect(reopened.scene.background).toBe('Docks');
    expect(reopened.scene.foreground ?? '').toBe('');
  });

  it('uses an endpoint-compatible factory picker for new or imported stories, never rewriting an explicit or saved choice', () => {
    const json = (model?: string) => JSON.stringify({ format: 'sillynexus.story', version: 2, story: {
      title: 'The hall', premise: 'The hall is quiet.', play: { media: { enabled: true, model } },
    } });
    for (const endpoint of [NANOGPT_BASE_URL, OPENROUTER_BASE_URL, 'http://127.0.0.1:7777/v1']) {
      const initial = defaultPlay(true, endpoint).media.model;
      expect(initial).toBe(endpoint === NANOGPT_BASE_URL ? 'deepseek/deepseek-v4.1-flash-uncensored' : '');
      for (const model of [undefined, '', 'chosen/picker']) {
        const parsed = parseStoryImport(json(model), undefined, endpoint);
        if (!parsed.ok) throw Error(parsed.reason);
        const s = parsed.stories[0]!;
        expect(s.play?.media.model).toBe(model ?? initial);
        expect(buildMediaRequest(s, 'Scene', 'chosen/narrator', false)?.model).toBe((model ?? initial) || 'chosen/narrator');
        expect(hydrateStory(s)?.play?.media.model).toBe(model ?? initial);
      }
    }
  });

  it('on a provider error sends two requests, never retries, keeps the scene and saves the narration', async () => {
    const { res, bodies } = await run(() => ({ ok: false, error: { code: 'upstream_error', message: 'Model unavailable.' } }) as GenerateResponse);
    if (!res.ok) throw new Error('turn failed');
    expect(bodies).toHaveLength(2);
    expect(bodies.map((b) => b.model)).toEqual(['narr-m', 'picker-m']);
    expect(res.turn.narration).toBe('The tide turns.');
    expect(res.turn.media?.status).toBe('error');
    expect(res.turn.media?.message).toMatch(/picker model "picker-m" failed/);
    expect(res.story.scene.background).toBe('Docks');
    expect(res.story.scene.foreground).toBe('Mira');
  });

  it('reports a length stop distinctly even with truncated content', async () => {
    const { res, bodies } = await run(() => ok('{"foreground":"f0","back', 'picker-m', 'length'));
    if (!res.ok) throw new Error('turn failed');
    expect(bodies).toHaveLength(2);
    expect(res.turn.media?.message).toMatch(/Requested: 4096 tokens.*Picker output limit/);
    expect(res.story.scene.foreground).toBe('Mira');
  });

  it('reports an empty result distinctly', async () => {
    const { res } = await run(() => ok('', 'picker-m'));
    if (!res.ok) throw new Error('turn failed');
    expect(res.turn.media?.message).toMatch(/empty/);
  });
});

describe('SN-049P picker output budget', () => {
  // Synthetic transport: the picker needs 900 completion tokens (reasoning included) and truncates below that.
  const run = async (maxOutputTokens: number | undefined, content = '{"foreground":"none","background":"b0"}') => {
    const s = story();
    if (maxOutputTokens !== undefined) s.play!.media.maxOutputTokens = maxOutputTokens;
    s.play!.maxTokens = '700';
    const bodies: ChatBody[] = [];
    const transport: Transport = async (body) => {
      bodies.push(body);
      if (body.model !== 'picker-m') return ok('The tide turns.', 'narr-m');
      return (body.max_tokens ?? 0) >= 900 ? ok(content, 'picker-m') : ok('', 'picker-m', 'length');
    };
    const res = await runTurn(s, settings, 'I look around.', transport);
    if (!res.ok) throw new Error('turn failed');
    return { res, bodies };
  };

  it('defaults to 4096 for saved stories without the option and succeeds in one picker request', async () => {
    const { res, bodies } = await run(undefined);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.max_tokens).toBe(4096);
    expect(bodies[0]!.max_tokens).toBe(700);
    expect(res.turn.media?.status).toBe('selected');
  });

  it('honours an explicit 512 limit with a specific message, no retry and kept visuals', async () => {
    const { res, bodies } = await run(512);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.max_tokens).toBe(512);
    expect(res.turn.narration).toBe('The tide turns.');
    expect(res.turn.media?.status).toBe('error');
    expect(res.turn.media?.message).toMatch(/Requested: 512 tokens.*Increase "Picker output limit" in Visuals, or choose a lighter picker/);
    expect(res.story.scene.foreground).toBe('Mira');
  });

  it('persists the limit across hydration and a model switch', async () => {
    const { res } = await run(1024);
    const reopened = hydrateStory(JSON.parse(JSON.stringify(res.story)))!;
    expect(reopened.play!.media.maxOutputTokens).toBe(1024);
    reopened.play!.media.model = 'other-m';
    expect(buildMediaRequest(reopened, 'Scene', 'narr-m', false)?.max_tokens).toBe(1024);
    for (const invalid of [-1, 777, 999999]) {
      reopened.play!.media.maxOutputTokens = invalid;
      expect(hydrateStory(JSON.parse(JSON.stringify(reopened)))!.play!.media.maxOutputTokens).toBeUndefined();
      expect(buildMediaRequest(reopened, 'Scene', 'narr-m', false)?.max_tokens).toBe(4096);
    }
  });

  it('applies a complete valid selection reported as length, but never a partial or invalid one', () => {
    const s = story();
    expect(applyMediaResponse(s, 'picker-m', '{"foreground":"none","background":"b0"}', 'length').status).toBe('selected');
    const t = story();
    const before = JSON.stringify(t.scene);
    for (const raw of ['{"foreground":"f0","back', '', '{"foreground":"f0","background":"b9"}']) {
      const r = applyMediaResponse(t, 'picker-m', raw, 'length', 2048);
      expect(r.status).toBe('error');
      expect(r.message).toContain('Requested: 2048 tokens');
      expect(JSON.stringify(t.scene)).toBe(before);
    }
  });

  it('keeps accounting for a buffered empty length error', async () => {
    const s = story();
    s.play!.media.maxOutputTokens = 1024;
    const usage = { prompt_tokens: 10, completion_tokens: 1024 };
    const transport: Transport = async (body) => body.model === 'picker-m'
      ? { ok: false, error: { code: 'length', message: 'cut' }, accounting: { usage, providerExtras: {} } }
      : ok('The tide turns.', 'narr-m');
    const res = await runTurn(s, settings, 'I look around.', transport);
    if (!res.ok) throw new Error('turn failed');
    expect(res.turn.media?.message).toContain('Requested: 1024 tokens');
    expect(res.turn.rounds.at(-1)?.usage?.completionTokens).toBe(1024);
    expect(res.turn.stats?.rounds).toBe(2);
  });

  it('sends no media request when the picker is disabled', async () => {
    const s = story();
    s.play!.media.enabled = false;
    const bodies: ChatBody[] = [];
    await runTurn(s, settings, 'I look around.', async (b) => { bodies.push(b); return ok('The tide turns.', 'narr-m'); });
    expect(bodies).toHaveLength(1);
  });
});
