/**
 * What OpenCode asks of a client, in one place: its own name, one id per conversation, only the settings the chosen model takes,
 * and a plain explanation when it refuses (https://opencode.ai/docs/console/go/#where-can-i-use-it).
 */
import { createHash } from 'node:crypto';
import { parseModelList } from '../src/core/models.ts';
import { redactSecrets } from './fsStore.ts';

type Dict = Record<string, unknown>;
const isObj = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v);
const dict = (v: unknown): Dict => (isObj(v) ? v : {});
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** SillyNexus never claims to be another program. */
export const clientName = (version?: string): string => `SillyNexus/${version ?? 'dev'}`;

export interface ModelFacts {
  /** False when the model refuses the setting. */
  temperature: boolean;
  topP: boolean;
  /** How the model lets functions be asked for, or null when OpenCode does not say. */
  toolChoice: string[] | null;
  /** US dollars of use each Go plan covers in a month when only this model is used. */
  monthly: Record<string, number> | null;
}

/** Reads one entry of OpenCode's model list (https://opencode.ai/docs/console/api/models#fields). */
export function modelFacts(raw: unknown): ModelFacts {
  const m = dict(raw), caps = dict(m.capabilities), apis = dict(m.api);
  const choice = dict(dict(dict(apis['chat-completions'] ?? Object.values(apis)[0]).capabilities).tools).choice;
  const monthly = Object.entries(dict(dict(m.go).monthly_usage)).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0);
  return {
    temperature: caps.temperature !== false,
    topP: caps.top_p !== false,
    toolChoice: Array.isArray(choice) ? choice.filter((c): c is string => typeof c === 'string') : null,
    monthly: monthly.length ? Object.fromEntries(monthly) : null,
  };
}

const LIST_TTL_MS = 60 * 60_000;
const RETRY_MS = 60_000;

/** `names` holds the models a story can use, by id. */
interface PublicList { facts: Map<string, ModelFacts>; names: Map<string, string>; until: number; loading: Promise<void> | null }

/** What every model takes, from OpenCode's public list. A reply waits for it once and briefly, and never fails without it. */
export class OpenCodeModels {
  private readonly lists = new Map<string, PublicList>();
  private readonly name: () => string;
  private readonly waitMs: number;
  constructor(name: () => string, waitMs = 3000) {
    this.name = name;
    this.waitMs = waitMs;
  }

  async facts(root: string, model: string): Promise<ModelFacts | undefined> {
    return (await this.list(root)).facts.get(model);
  }

  /** The models OpenCode offers that are not in a workspace's own list, which leaves out what its settings do not allow. */
  async missing(root: string, allowed: readonly string[]): Promise<string[]> {
    const mine = new Set(allowed);
    return [...(await this.list(root)).names].filter(([id]) => !mine.has(id)).map(([, name]) => name);
  }

  private async list(root: string): Promise<PublicList> {
    const list: PublicList = this.lists.get(root) ?? { facts: new Map(), names: new Map(), until: 0, loading: null };
    this.lists.set(root, list);
    if (Date.now() >= list.until && !list.loading) list.loading = this.load(root, list).finally(() => { list.loading = null; });
    if (!list.facts.size && list.loading) await Promise.race([list.loading, new Promise((r) => setTimeout(r, this.waitMs).unref())]);
    return list;
  }

  private async load(root: string, list: PublicList): Promise<void> {
    list.until = Date.now() + RETRY_MS;
    try {
      const r = await fetch(`${root}/models`, { headers: { accept: 'application/json', 'user-agent': this.name() }, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      if (!r.ok) return void await r.body?.cancel();
      const json: unknown = await r.json(), { data } = dict(json);
      if (!Array.isArray(data)) return;
      list.facts = new Map(data.map((m) => [text(dict(m).id), modelFacts(m)]));
      list.names = new Map(parseModelList(json, '', '', 'opencode')?.models.map((m) => [m.id, m.name]));
      list.until = Date.now() + LIST_TTL_MS;
    } catch { /* The request goes out as it is. */ }
  }
}

/**
 * The request as OpenCode takes it. The conversation id travels as a header, and `include_usage` and `min_p` are other services' settings.
 * A request that belongs to no story has no id of its own. How it opens stays the same on every turn, so that names it.
 */
export function openCodeRequest(body: Dict, facts: ModelFacts | undefined, name: string): { body: Dict; headers: Record<string, string> } {
  const { session_id: id, include_usage: _nano, min_p: _other, ...rest } = body;
  if (facts && !facts.temperature) delete rest.temperature;
  if (facts && !facts.topP) delete rest.top_p;
  // "none" ends the function round. Models that only take "auto" are told so in words already.
  if (rest.tool_choice === 'none' && facts?.toolChoice && !facts.toolChoice.includes('none')) rest.tool_choice = 'auto';
  const opening = Array.isArray(rest.messages) ? JSON.stringify(rest.messages.slice(0, 2)) : '';
  const session = typeof id === 'string' ? id : `sn_${createHash('sha256').update(opening).digest('hex').slice(0, 32)}`;
  return { body: rest, headers: { 'user-agent': name, 'x-opencode-session': session } };
}

const GO_PAGE = 'https://opencode.ai/console/go';
const PLANS: Record<string, string> = { 'go-plus': 'Go Plus', 'go-teams': 'Go Teams' };
const LIMITS: Record<string, string> = { '5 hour': '5-hour ', weekly: 'weekly ', monthly: 'monthly ' };

/** Any provider could name any address in an error, so only OpenCode's own pages are passed on. */
function ownPage(v: unknown): string {
  try {
    const u = new URL(text(v));
    return u.protocol === 'https:' && !u.username && !u.password && (u.hostname === 'opencode.ai' || u.hostname.endsWith('.opencode.ai')) ? u.href : '';
  } catch { return ''; }
}

/** "in about 1 h 12 min". The browser may be in another time zone than this server, so no clock time is given. */
function inAbout(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  if (min < 60) return `in about ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `in about ${h} h${min % 60 ? ` ${min % 60} min` : ''}`;
  return `in about ${Math.round(h / 24)} days`;
}

/** Why OpenCode refused, in words that say what to do. Null when its answer cannot be read. */
export function explainRefusal(status: number, raw: string, retryAfter: string | null, secrets: readonly (string | undefined)[], now = Date.now()): string | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  const body = dict(parsed), error = dict(body.error), meta = dict(body.metadata);
  const type = text(error.type), said = redactSecrets(text(error.message), secrets).slice(0, 300);
  const plan = `OpenCode ${PLANS[text(meta.product)] ?? 'Go'}`;
  const page = ownPage(dict(meta.action).url) || GO_PAGE;
  const until = (...at: unknown[]) => at.map((v) => Date.parse(text(v)) - now).find((ms) => ms > 0);
  const wait = until(meta.resetsAt, error.resetsAt, body.resetsAt) ?? (Number(retryAfter) > 0 ? Number(retryAfter) * 1000 : undefined);

  if (type === 'GoUsageLimitError') {
    return `Your ${plan} ${LIMITS[text(meta.limitName)] ?? ''}limit is used up${wait ? ` and resets ${inAbout(wait)}` : ''}. All Go models share it. To go on now, choose another provider in Settings → Connection, or turn on “Use balance” or change your plan in OpenCode: ${page}`;
  }
  if (type === 'RegionError') {
    return 'OpenCode runs this model outside Europe and the United States, for example in China, and asks for permission first. An owner or admin of the workspace can give it at https://opencode.ai/console under Settings › Privacy › Regions › Global.';
  }
  const standing: Record<string, string> = {
    none: 'This OpenCode workspace has no Go subscription', upcoming: `${plan} has not started yet`, lapsed: `The last ${plan} payment did not go through`,
    paused: `${plan} is paused`, ended: `${plan} has ended`,
  };
  const reason = Object.hasOwn(standing, text(meta.reason)) ? text(meta.reason) : '';
  if (status === 403 && (reason || type === 'EntitlementError')) {
    const why = reason ? standing[reason]! : said ? `OpenCode: ${said.replace(/\.$/, '')}` : standing.none!, resumes = until(meta.resumesAt);
    const elsewhere = !reason || reason === 'none' ? ' If you subscribed in another workspace, use a sign-in or key from that one.' : '';
    return `${why}${resumes ? `. It starts again ${inAbout(resumes)}` : ''}.${elsewhere} See ${page}`;
  }
  if (status === 402) {
    return `${meta.source === 'go_balance' ? `Your ${plan} limit is used up, and the balance that covers the rest is empty` : 'Your OpenCode balance is empty'}. Add credit in the OpenCode Console: ${ownPage(dict(meta.action).url) || 'https://opencode.ai/console'}`;
  }
  if (type === 'BudgetLimitError') {
    return `Your OpenCode workspace has a spending limit${meta.coverage === 'models' ? ' for this model' : ''}, and it is used up${wait ? `. It resets ${inAbout(wait)}` : ''}.`;
  }
  if (status === 401) return 'OpenCode did not accept this API key. Create another one in the OpenCode Console, or sign in with your account in Settings → Connection.';
  return said ? `OpenCode: ${said}` : null;
}
