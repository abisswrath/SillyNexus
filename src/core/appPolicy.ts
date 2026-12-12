import type { AppGlobalPolicy, ChatBody, Story } from './types.ts';
import { KNOWN_STORYTELLERS, POLICY_MAX_CHARS } from './defaults.ts';
import { masterVault } from './masterVault.ts';
import { createProtectedPreset } from './protectedPreset.ts';
import type { RunRequest } from './runTurn.ts';

/**
 * App global policy: one optional text, encrypted once for the whole app, that any story can carry.
 *
 * A story holds its own copy in `app_global_policy`, sent verbatim as the last text of the system message. The copy is
 * refreshed when a newer version can be read, so editing the policy reaches every story that has it and a locked policy
 * never blocks play. The app never renders, rewrites or summarizes the text.
 */

/** Also the storage and server id. It predates the policy (the extra storyteller prompt) so saved records keep working. */
export const POLICY_ID = 'extra-prompt';
export const POLICY_TITLE = 'App global policy';
export { POLICY_MAX_CHARS };
const STORAGE_KEY = 'sillynexus.extraPrompt.v1';

type HasNarrator = { prompts: { narrator: string }; app_global_policy?: AppGlobalPolicy };

const store = createProtectedPreset<string>({
  id: POLICY_ID, title: POLICY_TITLE, storageKey: STORAGE_KEY,
  pack: text => JSON.stringify({ text }),
  unpack(text) {
    let v: unknown;
    try { v = JSON.parse(text); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    if (v && typeof v === 'object' && 'text' in v && typeof v.text === 'string') return v.text;
    throw new Error('The app global policy is damaged.');
  },
});

let seen: { raw: string | null; at: number | null } | null = null;
/** When the saved policy last changed, or null without one. Cheap enough to call on every render. */
export function policyVersion(): number | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(STORAGE_KEY); } catch { /* storage unavailable: no policy */ }
  if (seen?.raw !== raw) seen = { raw, at: raw === null ? null : store.status().updatedAt };
  return seen!.at;
}

/** Why a text cannot be saved as the policy, or null. An oversized text is refused, never cut. */
export function policyIssue(text: string): string | null {
  const n = text.trim().length;
  return !n ? 'The app global policy is empty.'
    : n > POLICY_MAX_CHARS ? `The app global policy is too long: ${n.toLocaleString('en-US')} of ${POLICY_MAX_CHARS.toLocaleString('en-US')} characters.` : null;
}
function check(text: string) {
  const issue = policyIssue(text);
  if (issue) throw new Error(issue);
}

// Decrypted text of the saved version, in memory only, until the app locks or signs out.
let cached: AppGlobalPolicy | null = null;
// The saved version the Master Vault password failed to open (changed on another device).
let vaultFailed: number | null = null;
// The saved record announces a change before its new text is in memory, so readability has its own signal.
const readers = new Set<() => void>();
const announce = () => readers.forEach((f) => f());

async function remember(text: string, password: string) {
  const at = policyVersion();
  cached = at === null ? null : { text, updatedAt: at };
  vaultFailed = null;
  announce();
  if (!masterVault.getSnapshot().unlocked || masterVault.getPresetSecret('extraPrompt') === password) return;
  // Without it the policy still works; it only asks for its password again after a reload.
  try { await masterVault.putPresetSecret('extraPrompt', password); } catch { /* optional convenience */ }
}

export const policyPreset: typeof store = {
  ...store,
  /** Fires when the saved policy changes and when it becomes readable or locked. */
  subscribe(f) {
    const off = store.subscribe(f);
    readers.add(f);
    return () => { off(); readers.delete(f); };
  },
  async set(text, password) { check(text); await store.set(text, password); await remember(text, password); },
  async read(password) { const text = await store.read(password); await remember(text, password); return text; },
  async edit(password, text, next) { check(text); await store.edit(password, text, next); await remember(text, next ?? password); },
  remove() {
    store.remove();
    cached = null;
    if (masterVault.getSnapshot().unlocked) void masterVault.putPresetSecret('extraPrompt', null).catch(() => undefined);
  },
};

/** Drops the decrypted policy from memory (lock, sign-out). Stories keep their own copy. */
export function forgetPolicy(): void { cached = null; announce(); }

/** Whether the saved policy can be read without asking for its password. */
export function policyReady(): boolean {
  const at = policyVersion();
  return at !== null && (cached?.updatedAt === at || (vaultFailed !== at && !!masterVault.getPresetSecret('extraPrompt')));
}

/** The saved policy if it is already unlocked or the Master Vault holds its password; otherwise null. */
export async function currentPolicy(): Promise<AppGlobalPolicy | null> {
  const at = policyVersion();
  if (at === null) return null;
  if (cached?.updatedAt === at) return cached;
  const secret = masterVault.getPresetSecret('extraPrompt');
  if (!secret || vaultFailed === at) return null;
  try { await policyPreset.read(secret); return cached; } catch {
    // Saved again with another password while this was reading: the new text is already here.
    if (cached?.updatedAt === at) return cached;
    vaultFailed = at;
    announce();
    return null;
  }
}

/** Reads the policy with a typed password, or without one when it is already available. */
export async function resolvePolicy(password: string): Promise<AppGlobalPolicy> {
  if (password) await policyPreset.read(password);
  const policy = await currentPolicy();
  if (!policy) throw new Error('Enter the policy password.');
  return policy;
}

/** Adds or replaces the story's policy. An identical copy an older version left in the storyteller prompt is removed. */
export function attachPolicy<T extends HasNarrator>(story: T, policy: AppGlobalPolicy): T {
  const text = policy.text.trim();
  if (!text) return story;
  const narrator = story.prompts.narrator.trimEnd();
  const prompts = narrator.endsWith(`\n\n${text}`) ? { ...story.prompts, narrator: narrator.slice(0, -text.length).trimEnd() } : story.prompts;
  return { ...story, prompts, app_global_policy: { text, updatedAt: policy.updatedAt } };
}

export function detachPolicy<T extends HasNarrator>(story: T): T {
  const { app_global_policy: _, ...rest } = story;
  return rest as T;
}

/** Copies the policy onto a duplicate: import parsing drops it on purpose. */
export function carryPolicy(copy: Story, from: Story): Story {
  return from.app_global_policy ? { ...copy, app_global_policy: { ...from.app_global_policy } } : copy;
}

/** A storyteller prompt made of a built-in one plus more text, which may be an older copy of the policy. */
export function storytellerTail(narrator: string): { base: string; tail: string } | null {
  for (const known of KNOWN_STORYTELLERS) {
    const base = known.trimEnd();
    if (!narrator.startsWith(`${base}\n\n`)) continue;
    const tail = narrator.slice(base.length).trim();
    if (tail) return { base: known, tail };
  }
  return null;
}

const hidden = (policy: string) => `[app_global_policy: ${policy.length.toLocaleString('en-US')} characters, hidden]`;

/** A copy of a request body safe to show or log: the policy at the end of the system message becomes a placeholder. */
export function hidePolicy(body: ChatBody, text: string | undefined): ChatBody {
  const policy = text?.trim();
  if (!policy) return body;
  return { ...body, messages: body.messages.map((m) =>
    m.role === 'system' && m.content.endsWith(policy) ? { ...m, content: m.content.slice(0, -policy.length) + hidden(policy) } : m) };
}

/** Sent requests as the inspector keeps them: the body and the raw JSON text, both without the policy. */
export function withoutPolicy(requests: RunRequest[], text: string | undefined): RunRequest[] {
  const policy = text?.trim();
  if (!policy) return requests;
  const raw = JSON.stringify(policy).slice(1, -1);
  return requests.map((r) => ({
    ...r,
    body: hidePolicy(r.body, policy),
    response: r.response.ok ? { ...r.response, request: { ...r.response.request, body: r.response.request.body.split(raw).join(hidden(policy)) } } : r.response,
  }));
}
