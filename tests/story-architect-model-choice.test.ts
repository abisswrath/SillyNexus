import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { DEFAULT_ARCHITECT_PERMISSIONS, runArchitectTurn, type ArchitectDeps } from '../src/core/storyArchitect.ts';
import type { StudioDraft } from '../src/core/storyStudio.ts';
import type { ChatBody, GenerationDelta } from '../src/core/types.ts';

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
