import { describe, it, expect } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import {
  DEFAULT_MEDIA_MODEL, DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_REASONING, DEFAULT_SETTINGS, DEFAULTS_VERSION, defaultPlay,
} from '../src/core/defaults.ts';
import { NANOGPT_BASE_URL } from '../src/core/endpoint.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { providerChoice } from '../src/core/providers.ts';
import { hydrateStory, loadSettings, parsePlay, parseSave, serializeSave, SETTINGS_KEY } from '../src/core/storage.ts';
import type { StorageLike } from '../src/core/storage.ts';
import type { Settings, Story } from '../src/core/types.ts';

function storage(saved?: unknown): StorageLike {
  const m = new Map<string, string>();
  if (saved !== undefined) m.set(SETTINGS_KEY, JSON.stringify(saved));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

const OLD = 'deepseek/deepseek-v4.1-flash-uncensored';

describe('SN-029 defaults', () => {
  it('uses GLM 5.3 Flash on Astorias with low reasoning, and keeps DeepSeek for media', () => {
    expect(DEFAULT_MODEL).toBe('z-ai/glm-5.3-flash-uncensored');
    expect(DEFAULT_SETTINGS.model).toBe(DEFAULT_MODEL);
    expect(DEFAULT_SETTINGS.provider).toMatchObject({ id: 'astorias', name: 'Astorias', model: DEFAULT_MODEL });
    expect(DEFAULT_SETTINGS.provider).toEqual(DEFAULT_PROVIDER);
    expect(DEFAULT_SETTINGS.reasoning).toMatchObject({ mode: 'on', effort: 'low', efforts: ['low', 'high', 'max'], supported: true });
    expect(DEFAULT_SETTINGS.reasoning).toEqual(DEFAULT_REASONING);
    expect(DEFAULT_SETTINGS.defaultsVersion).toBe(DEFAULTS_VERSION);
    expect(DEFAULT_MEDIA_MODEL).toBe(OLD);
    expect(defaultPlay().media.model).toBe(OLD);
  });
});

describe('SN-029 settings migration', () => {
  const nano = { preset: 'nanogpt', baseUrl: NANOGPT_BASE_URL };

  it('gives new users the defaults', () => {
    expect(loadSettings(storage())).toEqual(DEFAULT_SETTINGS);
  });
  it('moves the old default model once, with provider and reasoning', () => {
    for (const model of ['', OLD]) {
      const s = loadSettings(storage({ ...nano, model }));
      expect(s.model).toBe(DEFAULT_MODEL);
      expect(s.provider).toEqual(DEFAULT_PROVIDER);
      expect(s.reasoning).toEqual(DEFAULT_REASONING);
      expect(s.defaultsVersion).toBe(DEFAULTS_VERSION);
    }
  });
  it('keeps another saved model without provider or reasoning', () => {
    const s = loadSettings(storage({ ...nano, model: 'someone/else' }));
    expect(s.model).toBe('someone/else');
    expect(s.provider).toBeUndefined();
    expect(s.reasoning).toBeUndefined();
    expect(s.defaultsVersion).toBe(DEFAULTS_VERSION);
  });
  it('does not migrate again once versioned', () => {
    const s = loadSettings(storage({ ...nano, model: OLD, defaultsVersion: 1 }));
    expect(s.model).toBe(OLD);
    expect(s.provider).toBeUndefined();
    expect(s.reasoning).toBeUndefined();
  });
  it('does not touch custom connections', () => {
    const s = loadSettings(storage({ preset: 'custom', baseUrl: 'http://127.0.0.1:1/v1', model: OLD }));
    expect(s.model).toBe(OLD);
    expect(s.provider).toBeUndefined();
    expect(s.reasoning).toBeUndefined();
  });
  it('keeps valid versioned choices and drops malformed ones', () => {
    const kept = loadSettings(storage({ ...nano, model: DEFAULT_MODEL, defaultsVersion: 1, provider: DEFAULT_PROVIDER, reasoning: DEFAULT_REASONING }));
    expect(kept.provider).toEqual(DEFAULT_PROVIDER);
    expect(kept.reasoning).toEqual(DEFAULT_REASONING);
    const bad = loadSettings(storage({ ...nano, model: DEFAULT_MODEL, defaultsVersion: 1, provider: { id: 'bad id!' }, reasoning: 'high' }));
    expect(bad.provider).toBeUndefined();
    expect(bad.reasoning).toBeUndefined();
  });
});

describe('SN-029 effective choice in requests', () => {
  const base = (): Story => {
    const s = createSampleStory();
    return s;
  };
  const inheriting = (): Story => {
    const s = base();
    s.play = { ...(s.play ?? defaultPlay()), model: '' };
    delete s.play.provider;
    delete s.play.reasoning;
    return s;
  };

  it('an inheriting story sends the Settings provider and reasoning effort', () => {
    const r = buildRequest(inheriting(), DEFAULT_SETTINGS, 'Act');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body.provider).toBe('astorias');
      expect(r.body.reasoning_effort).toBe('low');
    }
  });
  it('a story with its own model sends neither', () => {
    const s = inheriting();
    s.play!.model = 'someone/else';
    const r = buildRequest(s, { ...DEFAULT_SETTINGS, model: 'someone/else' }, 'Act');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect('provider' in r.body).toBe(false);
      expect('reasoning_effort' in r.body).toBe(false);
    }
  });
  it("the story's own provider wins, and null sends none", () => {
    const own = inheriting();
    own.play!.provider = providerChoice('other-host', 'Other host', DEFAULT_MODEL, NANOGPT_BASE_URL);
    const a = buildRequest(own, DEFAULT_SETTINGS, 'Act');
    expect(a.ok && a.body.provider).toBe('other-host');
    const auto = inheriting();
    auto.play!.provider = null;
    const b = buildRequest(auto, DEFAULT_SETTINGS, 'Act');
    expect(b.ok).toBe(true);
    if (b.ok) expect('provider' in b.body).toBe(false);
  });
  it('a Settings choice bound to another model fails and names Settings', () => {
    const moved: Settings = { ...DEFAULT_SETTINGS, model: 'someone/else' };
    const r = buildRequest(inheriting(), moved, 'Act');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/in Settings/);
    const onlyReasoning = buildRequest(inheriting(), { ...moved, provider: undefined }, 'Act');
    expect(onlyReasoning.ok).toBe(false);
    if (!onlyReasoning.ok) expect(onlyReasoning.reason).toContain('default reasoning in Settings');
  });
});

describe('SN-029 play.provider null', () => {
  it('survives parsing, hydration, export and import', () => {
    expect(parsePlay({ provider: null }).provider).toBeNull();
    expect(parsePlay({}).provider).toBeUndefined();
    const s = createSampleStory();
    s.play = { ...(s.play ?? defaultPlay()), provider: null };
    expect(hydrateStory(JSON.parse(JSON.stringify(s)))?.play?.provider).toBeNull();
    const imported = parseSave(serializeSave([s]));
    expect(imported.ok && imported.stories[0]?.play?.provider).toBeNull();
  });
});
