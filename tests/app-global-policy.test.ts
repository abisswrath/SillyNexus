import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { continueLast, retryLast } from '../src/core/actions.ts';
import { attachPolicy, currentPolicy, detachPolicy, forgetPolicy, hidePolicy, POLICY_MAX_CHARS, policyPreset, policyReady, policyVersion, resolvePolicy, storytellerTail, withoutPolicy } from '../src/core/appPolicy.ts';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, FULL_STORYTELLER_PROMPT, LEGACY_STORYTELLERS, V022_FULL_STORYTELLER, V022_SYSTEM, V070_SYSTEM } from '../src/core/defaults.ts';
import { createLocalStoryController, createMemoryLocalStoryBackend } from '../src/core/localStories.ts';
import { masterVault } from '../src/core/masterVault.ts';
import { buildMediaRequest } from '../src/core/mediaPicker.ts';
import { buildRequest, buildSummaryRequest, buildSystem } from '../src/core/prompts.ts';
import { runTurn, type Transport } from '../src/core/runTurn.ts';
import { hydrateStory, parseSave, parseStory, serializeSave } from '../src/core/storage.ts';
import { buildTelemetryEntry } from '../src/core/telemetryLog.ts';
import type { ChatBody, Story } from '../src/core/types.ts';
import { createVault } from '../src/core/vaultCrypto.ts';
import { serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import { createSampleStory } from './fixtures.ts';

// Template marks, typographic quotes and markup must reach the model untouched.
const TEXT = '[ ===== POLICY ===== ]\nKeep {{title}} and {{input}} as written: “quotes” — dashes… $& $1\n\n\n## Last heading\n[ ===== END ===== ]';
const PW = 'synthetic policy password 2026';
const policy = { text: TEXT, updatedAt: 1000 };

function rich(): Story {
  const s = createSampleStory();
  s.prompts = { ...DEFAULT_PROMPTS };
  s.chapters = [{ id: 'ch_1', title: 'Past', summary: 'Earlier events.', fromTurn: 0, toTurn: 0, createdAt: 1 } as unknown as Story['chapters'][number]];
  return s;
}
const system = (b: ChatBody) => b.messages[0]!.content as string;
const reply = (sent: ChatBody[]): Transport => async (body) => {
  sent.push(structuredClone(body));
  return { ok: true, content: 'A quiet reply.', usage: null, providerExtras: {}, requestId: null, model: 'm', finishReason: 'stop', request: { url: 'u', body: JSON.stringify(body) } };
};

describe('placement', () => {
  it('is the last text of the single system message, verbatim and once', () => {
    const plain = rich(), s = attachPolicy(plain, policy);
    expect(buildSystem(s)).toBe(`${buildSystem(plain)}\n\n${TEXT}`);
    expect(buildSystem(s).indexOf('STAY INSIDE THE FICTION.')).toBeGreaterThanOrEqual(0);
    expect(buildSystem(s).indexOf('STAY INSIDE THE FICTION.')).toBeLessThan(buildSystem(s).indexOf(TEXT));
    const r = buildRequest(s, DEFAULT_SETTINGS, 'I wait.');
    if (!r.ok) throw Error(r.reason);
    expect(r.body.messages.filter((m) => m.role === 'system')).toHaveLength(1);
    expect(JSON.stringify(r.body).split('===== END =====').length - 1).toBe(1);
  });
  it('sends nothing extra without a policy', () => {
    const s = rich();
    expect(buildSystem(detachPolicy(attachPolicy(s, policy)))).toBe(buildSystem(s));
    expect(attachPolicy(s, { text: '  \n', updatedAt: 1 })).toBe(s);
  });
  it('refuses an oversized policy instead of cutting it', () => {
    const r = buildRequest({ ...rich(), app_global_policy: { text: 'x'.repeat(POLICY_MAX_CHARS + 1), updatedAt: 1 } }, DEFAULT_SETTINGS, 'I wait.');
    expect(r.ok).toBe(false); expect(!r.ok && r.reason).toMatch(/too long/);
  });
  it('is sent on turns, retries and extensions, and not to the summary or the media picker', async () => {
    const sent: ChatBody[] = [];
    const s = attachPolicy(rich(), policy);
    s.play = { ...s.play!, media: { ...s.play!.media, enabled: false } };
    const turn = await runTurn(s, DEFAULT_SETTINGS, 'I wait.', reply(sent));
    if (!turn.ok) throw Error('turn failed');
    const again = await retryLast(turn.story, DEFAULT_SETTINGS, reply(sent));
    if (!again.ok) throw Error('retry failed');
    const more = await continueLast(again.story, DEFAULT_SETTINGS, reply(sent));
    expect(more.ok).toBe(true);
    expect(sent).toHaveLength(3);
    for (const b of sent) expect(system(b).endsWith(TEXT)).toBe(true);
    const summary = buildSummaryRequest(turn.story, DEFAULT_SETTINGS);
    expect(summary.ok && JSON.stringify(summary.body)).not.toContain('===== END');
    const media = buildMediaRequest({ ...s, play: { ...s.play!, media: { ...s.play!.media, enabled: true } } }, 'Text', 'm', false);
    expect(JSON.stringify(media)).not.toContain('===== END');
  });
});

describe('attaching', () => {
  it('removes an identical copy left by the old extra prompt and nothing else', () => {
    const s = rich();
    const old = { ...s, prompts: { ...s.prompts, narrator: `${DEFAULT_PROMPTS.narrator.trimEnd()}\n\n${TEXT}` } };
    expect(attachPolicy(old, policy).prompts.narrator).toBe(DEFAULT_PROMPTS.narrator.trimEnd());
    expect(attachPolicy(old, { text: 'Another text', updatedAt: 1 }).prompts).toBe(old.prompts);
  });
  it('finds extra text after any standard storyteller prompt', () => {
    for (const base of [DEFAULT_PROMPTS.narrator, ...LEGACY_STORYTELLERS]) expect(storytellerTail(`${base.trimEnd()}\n\nOld copy`)?.tail).toBe('Old copy');
    expect(storytellerTail(DEFAULT_PROMPTS.narrator)).toBeNull();
    expect(storytellerTail('My own prompt')).toBeNull();
  });
});

describe('storage', () => {
  it('survives a reload of the app’s own stories', () => {
    expect(hydrateStory(JSON.parse(JSON.stringify(attachPolicy(rich(), policy))))!.app_global_policy).toEqual(policy);
    expect(hydrateStory({ ...rich(), app_global_policy: { text: 5 } })!.app_global_policy).toBeUndefined();
  });
  it('is never accepted from an imported file', () => {
    const s = attachPolicy(rich(), policy);
    expect(parseStory(JSON.parse(JSON.stringify(s)))!.app_global_policy).toBeUndefined();
    const r = parseSave(serializeSave([s]));
    expect(r.ok && r.stories[0]!.app_global_policy).toBeUndefined();
  });
  it('is kept in a duplicate and left out of a readable export', async () => {
    const backend = createMemoryLocalStoryBackend();
    await backend.putStory({ ...attachPolicy(rich(), policy), id: 's_1' });
    const c = createLocalStoryController({ backend });
    const file = await c.exportReadable('s_1');
    if (!file.ok) throw Error(file.message);
    const text = await file.value.blob.text();
    expect(text).not.toContain('===== END'); expect(text).not.toContain('app_global_policy');
    const copy = await c.duplicate('s_1');
    if (!copy.ok) throw Error(copy.message);
    expect(copy.value).not.toBe('s_1');
    expect((await backend.getStory(copy.value))?.app_global_policy).toEqual(policy);
  });
});

describe('hidden from the inspector and the logs', () => {
  it('replaces the text by its length and leaves the request itself alone', async () => {
    const sent: ChatBody[] = [];
    const s = attachPolicy(rich(), policy);
    const r = await runTurn(s, DEFAULT_SETTINGS, 'I wait.', reply(sent));
    if (!r.ok) throw Error('turn failed');
    const shown = JSON.stringify(withoutPolicy(r.requests, TEXT));
    expect(shown).not.toContain('===== END'); expect(shown).toContain(`[app_global_policy: ${TEXT.length} characters, hidden]`);
    const entry = buildTelemetryEntry({ label: 'Turn', kind: 'action', level: 'full', requests: r.requests, wallMs: 1, prefixHash: null, firstDiff: null, policy: TEXT });
    expect(JSON.stringify(entry)).not.toContain('===== END'); expect(JSON.stringify(entry)).toContain('hidden]');
    expect(system(sent[0]!).endsWith(TEXT)).toBe(true); expect(system(r.requests[0]!.body).endsWith(TEXT)).toBe(true);
    expect(hidePolicy(sent[0]!, undefined)).toBe(sent[0]);
  });
});

describe('the saved, encrypted policy', () => {
  let kv: Map<string, string>;
  beforeEach(() => {
    kv = new Map(); forgetPolicy();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => kv.set(k, v), removeItem: (k: string) => kv.delete(k) });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); forgetPolicy(); });

  it('opens and edits a record saved as the extra storyteller prompt, with the same password', async () => {
    const { envelope } = await createVault({ id: 'extra-prompt', title: 'Extra storyteller prompt', createdAt: 5, updatedAt: 5 }, JSON.stringify({ text: 'Old text' }), [], PW);
    kv.set('sillynexus.extraPrompt.v1', JSON.stringify({ envelope: serializeEnvelope(envelope), updatedAt: 5, base: null, removed: false }));
    expect(await policyPreset.read(PW)).toBe('Old text');
    await policyPreset.edit(PW, TEXT);
    expect(await policyPreset.read(PW)).toBe(TEXT);
    expect([...kv.values()].join()).not.toContain('===== END');
  }, 60_000);

  it('refuses an oversized text without saving or cutting it', async () => {
    await expect(policyPreset.set('x'.repeat(POLICY_MAX_CHARS + 1), PW)).rejects.toThrow(/too long/);
    expect(policyVersion()).toBeNull();
  });

  it('asks for the password only when locked, and refreshes with edits', async () => {
    await policyPreset.set(TEXT, PW);
    expect(policyReady()).toBe(true);
    const first = (await currentPolicy())!;
    await policyPreset.edit(PW, 'Second version');
    const second = (await currentPolicy())!;
    // Whoever listens must see the edit once its text can be read, or an open story would keep the old version.
    const seen: Array<string | undefined> = [];
    const off = policyPreset.subscribe(() => { if (policyReady()) void currentPolicy().then((p) => seen.push(p?.text)); });
    await policyPreset.edit(PW, 'Third version'); await Promise.resolve();
    expect(seen).toContain('Third version');
    await policyPreset.edit(PW, 'Second version'); off();
    expect(second.text).toBe('Second version'); expect(second.updatedAt).toBeGreaterThan(first.updatedAt);
    expect(attachPolicy(attachPolicy(rich(), first), second).app_global_policy).toEqual(second);
    forgetPolicy();
    expect(policyReady()).toBe(false); expect(await currentPolicy()).toBeNull();
    await expect(resolvePolicy('')).rejects.toThrow(/password/);
    await expect(resolvePolicy('a wrong synthetic password')).rejects.toThrow();
    expect((await resolvePolicy(PW)).text).toBe('Second version');
    policyPreset.remove();
    expect(policyVersion()).toBeNull(); expect(await currentPolicy()).toBeNull();
  }, 60_000);

  it('reads it silently through the Master Vault, and asks again if that password is out of date', async () => {
    await policyPreset.set(TEXT, PW);
    forgetPolicy();
    const secret = vi.spyOn(masterVault, 'getPresetSecret').mockReturnValue(PW);
    expect(policyReady()).toBe(true); expect((await currentPolicy())!.text).toBe(TEXT);
    forgetPolicy(); secret.mockReturnValue('an outdated synthetic password');
    expect(await currentPolicy()).toBeNull(); expect(policyReady()).toBe(false);
    expect((await resolvePolicy(PW)).text).toBe(TEXT);
  }, 60_000);
});

describe('system prompt contradictions', () => {
  it('fixes the mode tag, OOC answers and Markdown in System notices', () => {
    const p = DEFAULT_PROMPTS.system;
    expect(p).not.toContain('What mode is set?'); expect(p).not.toMatch(/no markdown, no XML/);
    expect(p).toContain("What is the user's latest message asking for this turn?");
    expect(p).toContain('except an OOC answer'); expect(p).toContain('blockquotes of System notices');
  });
  it('tells its examples in the tense of the story and cites no guide that does not exist', () => {
    const sent = (tense: 'present' | 'past', own = '') => {
      const s = rich();
      s.play = { ...s.play!, tense };
      s.prompts = { ...s.prompts, system: DEFAULT_PROMPTS.system + own, narrator: FULL_STORYTELLER_PROMPT + own };
      return buildSystem(s);
    };
    const inPresent = /"Hello," she says\.|The door creaks open as you step inside|you," she says|You feel your heart race\. This is it/g;
    const inPast = /"Hello," she said\.|The door creaked open as you stepped inside|you," she said|You felt your heart race\. This was it/g;
    expect(sent('present').match(inPresent)).toHaveLength(8);
    expect(sent('present')).not.toMatch(inPast);
    expect(sent('past').match(inPast)).toHaveLength(8);
    expect(sent('past')).not.toMatch(inPresent);
    expect(sent('past', '\nMine.').match(inPresent)).toHaveLength(8);
    expect(sent('present')).not.toContain('plot guideline');
    expect(sent('present')).toContain('\n7. Do not end the story');
  });
  it('upgrades a story saved with the exact old prompt and leaves edited ones alone', () => {
    const digest = (text: string) => createHash('sha256').update(text).digest('hex');
    expect(digest(V070_SYSTEM)).toBe('f30ea36f3a8169b025df8eb7ce91f077eb36b5ed4fe83506714d445694bc80fa');
    expect(digest(V022_FULL_STORYTELLER)).toBe('dfc8f73a75191071fe135c40a1557366bcc6cacb1624a7706b7cdf75fea5f10f');
    const s = rich();
    expect(hydrateStory({ ...s, prompts: { ...s.prompts, system: V022_SYSTEM, narrator: V022_FULL_STORYTELLER } })!.prompts)
      .toMatchObject({ system: DEFAULT_PROMPTS.system, narrator: FULL_STORYTELLER_PROMPT });
    expect(hydrateStory({ ...s, prompts: { ...s.prompts, system: V070_SYSTEM } })!.prompts.system).toBe(DEFAULT_PROMPTS.system);
    expect(hydrateStory({ ...s, prompts: { ...s.prompts, system: `${V070_SYSTEM}Mine.` } })!.prompts.system).toBe(`${V070_SYSTEM}Mine.`);
  });
});
