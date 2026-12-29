import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { DEFAULT_ARCHITECT_PERMISSIONS, runArchitectTurn, type ArchitectDeps } from '../src/core/storyArchitect.ts';
import type { StudioDraft } from '../src/core/storyStudio.ts';
import type { ChatBody, GenerationDelta } from '../src/core/types.ts';
import type { ClientResult } from '../src/api.ts';

const ENDPOINT = 'https://api.nano-gpt.com/api/v1';

const emptyDraft = (): StudioDraft => ({
  title: '', premise: '', narratorPrompt: '', scenery: 'harbor', time: 'dusk', playStyle: DEFAULT_PLAY_STYLE, mechanicsPack: 'none',
  cast: [], codex: [], openings: [{ title: 'Opening 1', narration: '' }], artPrompts: { cover: '', backgrounds: [], foregrounds: [] },
});

function deps(overrides: Partial<ArchitectDeps>, sent: ChatBody[], deltas: GenerationDelta[] = []): ArchitectDeps {
  const draft = emptyDraft();
  return {
    settings: {
      ...DEFAULT_SETTINGS,
      model: 'default/narrator',
      provider: { id: 'narrator-route', name: 'Narrator route', model: 'default/narrator', endpoint: ENDPOINT },
      reasoning: undefined,
    },
    endpoint: ENDPOINT,
    permissions: { ...DEFAULT_ARCHITECT_PERMISSIONS },
    getDraft: () => draft,
    setDraft: () => {},
    getMediaSummary: () => ({ hasCover: false, backgrounds: [], foregrounds: [] }),
    addMedia: async () => [],
    importLibraryCharacters: async () => ({ imported: [], missing: [] }),
    listLibraryCharacters: () => [],
    listExistingStories: () => [],
    readExistingStory: async () => ({ ok: false, reason: 'none' }),
    updateAppSettings: async () => ({ ok: false, reason: 'none' }),
    getMcpServers: () => [],
    generate: async (body, _signal, onDelta) => {
      sent.push(body);
      for (const d of deltas) onDelta?.(d);
      return { ok: true, content: '## Plan\n\n- **One**', reasoning: 'Thinking it over.', model: body.model, requestId: null, usage: undefined, finishReason: 'stop', providerExtras: {}, request: { url: '', body: '' } };
    },
    webSearch: async () => ({ ok: true, results: [] }),
    webBrowse: async () => ({ ok: true, pages: [] }),
    webFetchImages: async () => ({ ok: true, images: [] }),
    callMcpBatch: async () => ({ ok: true, results: [] }),
    readMcpResource: async () => ({ ok: false, message: 'none' }),
    ...overrides,
  };
}

describe('Story Architect model choice', () => {
  it('uses the default model and its route when nothing is chosen', async () => {
    const sent: ChatBody[] = [];
    const res = await runArchitectTurn('Hello', [], deps({}, sent), new AbortController().signal);
    expect(res.ok).toBe(true);
    expect(sent[0]?.model).toBe('default/narrator');
    expect(JSON.stringify(sent[0])).toContain('narrator-route');
  });

  it('sends the model and route picked in the model browser instead of the default', async () => {
    const sent: ChatBody[] = [];
    const modelChoice = { model: 'cheap/architect', provider: { id: 'fast-route', name: 'Fast route', model: 'cheap/architect', endpoint: ENDPOINT } };
    const res = await runArchitectTurn('Hello', [], deps({ modelChoice }, sent), new AbortController().signal);
    expect(res.ok).toBe(true);
    expect(sent[0]?.model).toBe('cheap/architect');
    const wire = JSON.stringify(sent[0]);
    expect(wire).toContain('fast-route');
    expect(wire).not.toContain('narrator-route');
  });

  it('a picked model without a route lets the endpoint choose, never borrowing the default route', async () => {
    const sent: ChatBody[] = [];
    const res = await runArchitectTurn('Hello', [], deps({ modelChoice: { model: 'cheap/architect' } }, sent), new AbortController().signal);
    expect(res.ok).toBe(true);
    expect(sent[0]?.model).toBe('cheap/architect');
    expect(JSON.stringify(sent[0])).not.toContain('narrator-route');
  });

  it('streams reasoning and content deltas to the panel and returns the reasoning with the reply', async () => {
    const sent: ChatBody[] = [];
    const seen: GenerationDelta[] = [];
    const res = await runArchitectTurn('Hello', [], deps({ onStreamDelta: (d) => seen.push(d) }, sent,
      [{ reasoning: 'Thinking ' }, { reasoning: 'it over.' }, { content: '## Plan' }, { content: '\n\n- **One**' }]), new AbortController().signal);
    expect(sent[0]?.stream).toBe(true);
    expect(seen.map((d) => d.reasoning ?? '').join('')).toBe('Thinking it over.');
    expect(seen.map((d) => d.content ?? '').join('')).toBe('## Plan\n\n- **One**');
    expect(res.ok && res.reply).toBe('## Plan\n\n- **One**');
    expect(res.ok && res.reasoning).toBe('Thinking it over.');
  });

  it('sends reasoning_effort="none" cleanly when reasoningOverride is "off"', async () => {
    const sent: ChatBody[] = [];
    const res = await runArchitectTurn('Hello', [], deps({ reasoningOverride: 'off' }, sent), new AbortController().signal);
    expect(res.ok).toBe(true);
    expect(sent[0]?.reasoning_effort).toBe('none');
  });
});

describe('what the Architect says it did', () => {
  const says = (content: string, edits: string[] = [], finishReason = 'stop'): ClientResult => ({
    ok: true, content, finishReason, usage: null, providerExtras: {}, model: 'default/narrator', requestId: null, request: { url: '', body: '' },
    ...(edits.length ? { toolCalls: edits.map((args, i) => ({ id: `c${i}`, type: 'function' as const, function: { name: 'apply_story_edits', arguments: args } })) } : {}),
  });
  /** Runs one turn against these answers; the last one repeats. */
  const turn = async (...answers: ClientResult[]) => {
    const sent: ChatBody[] = [];
    let draft = emptyDraft();
    const res = await runArchitectTurn('Build it', [], deps({
      getDraft: () => draft,
      setDraft: (next) => { draft = next; },
      generate: async (body) => { sent.push(structuredClone(body)); return answers[Math.min(sent.length, answers.length) - 1]!; },
    }, []), new AbortController().signal);
    return { res, sent, draft };
  };
  const title = JSON.stringify({ core: { title: 'Quay' } });

  it('stops paying for a model that only sends broken calls, and says that nothing changed', async () => {
    const { res, sent, draft } = await turn(says('Working on it.', ['{"core": {"title": "Qu']));
    expect(sent).toHaveLength(3);
    expect(res).toMatchObject({ ok: false, message: expect.stringMatching(/stopped after 3 tries.*Your draft was not changed/), stats: { toolCalls: 3, batchedOps: 0, changed: false } });
    expect(draft).toEqual(emptyDraft());
    // Unknown fields and other tools are no better; a call that works starts the count again.
    const later = await turn(says('', ['{"story": "x"}']), says('', ['[]']), says('', [title]), says('', ['{']));
    expect(later.sent).toHaveLength(6);
    expect(later.res).toMatchObject({ ok: false, message: expect.stringMatching(/stays in your draft: core updated \("Quay"\)/) });
  });

  it('never claims a success it did not have', async () => {
    expect((await turn(says(''))).res).toMatchObject({ ok: false, message: expect.stringMatching(/empty answer\. Your draft was not changed/) });
    expect((await turn(says('', ['{}']), says('Done! Your story is ready.'))).res)
      .toMatchObject({ ok: true, reply: expect.stringMatching(/^Done! .*\n\n\*Your draft was not changed/), stats: { changed: false } });
    // Without words of its own, it tells what really happened.
    const silent = await turn(says('', [title]), says(''));
    expect(silent.res).toMatchObject({ ok: true, reply: 'Your draft was changed: core updated ("Quay").', stats: { changed: true } });
    expect(silent.draft.title).toBe('Quay');
  });

  it('asks for smaller calls when the output limit cut one, and passes on what the provider said', async () => {
    const { sent } = await turn(says('', ['{"cast": [{"name": "Wr'], 'length'), says('Ready.'));
    expect(sent[1]!.messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringMatching(/output limit.*smaller calls/) });
    const failed = await turn({ ok: false, error: { code: 'upstream_error', message: 'The provider returned HTTP 402.', detail: 'Add credits.' } });
    expect(failed.res).toMatchObject({ ok: false, message: 'The provider returned HTTP 402. — Add credits.' });
  });

  it('names the openings that found no room', async () => {
    const openings = Array.from({ length: 8 }, (_, i) => ({ title: `Scene ${i + 1}`, narration: `Rain, night ${i + 1}.` }));
    const { res, draft } = await turn(says('', [JSON.stringify({ openings })]), says(''));
    expect(draft.openings).toHaveLength(6);
    expect(res).toMatchObject({ ok: true, reply: expect.stringMatching(/openings: 6 updated, 2 skipped/) });
  });
});
