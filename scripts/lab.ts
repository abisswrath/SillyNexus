// Test lab CLI: plays password-less lab stories against a running SillyNexus server.
// Usage: node scripts/lab.ts <command> [args]   (run without arguments for help)
import { readFile } from 'node:fs/promises';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { newId } from '../src/core/ids.ts';
import { authoredOpening, defaultRpg } from '../src/core/factory.ts';
import { openingTurn } from '../src/core/openings.ts';
import { DEFAULT_PROMPTS, defaultPlay } from '../src/core/defaults.ts';
import { runTurn } from '../src/core/runTurn.ts';
import type { Transport } from '../src/core/runTurn.ts';
import { defaultMechanics, mechanicsOn, renderRecord, renderSheetsBlock, rollDice } from '../src/core/mechanics/index.ts';
import { renderSheet } from '../src/core/mechanics/render.ts';
import { parseRolls } from '../src/core/mechanics/records.ts';
import { streamLines } from '../src/core/stream.ts';
import { applySpend, fmtSA, fmtTotal, ledgerTotal } from '../src/core/spend.ts';
import { parseStoryImport } from '../src/core/storyImport.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { commitEvent, errorEvent, roundEvents, turnStartEvent } from '../src/core/labTypes.ts';
import type { LabEvent } from '../src/core/labTypes.ts';
import { isReasoningEffort, reasoningProfile } from '../src/core/reasoning.ts';
import type { Catalog } from '../src/core/models.ts';
import type { DiceResult, GenerateFrame, GenerateResponse, GenerationAccounting, Story } from '../src/core/types.ts';
import { fromBase64 } from '../src/core/media.ts';
import { providerChoice } from '../src/core/providers.ts';
import type { ProviderDiscovery, ProviderResult } from '../src/core/providers.ts';

export interface LabEnv {
  base: string;
  passphrase: string;
  /** Provider base URL sent with each generation. Defaults to the app's NanoGPT URL. */
  upstream?: string;
  out: (line: string) => void;
}

class Fail extends Error {}

const USAGE = `Usage: node scripts/lab.ts <command> [options]
  list
  new --title T --premise P [--opening O]
  import <file.zip|file.json> [--title T]
  set <id> [--model M] [--reasoning default|off|<effort>]   [--stream on|off] [--provider P|auto] [--temperature T|default]
           [--mechanics off|sheets|functions] [--dice off|dm|rules|player] [--journal on|off] [--budget N]
  providers <id> | providers --model M   (NanoGPT or OpenRouter upstream providers of the story's model, or of any model)
  opening <id> [--pick N]   (pick an authored opening, starting at 1; omit to generate)
  turn <id> "<input>" | play <id> "<input>"
  sheet <id> [name]
  roll <id> <notation> [--check text] [--target N]   (stage a roll for the next turn)
  show <id> [--last N]
  log <id>
Options: --base http://127.0.0.1:5173   --upstream <provider API base URL>`;

function parseArgs(argv: string[]): { pos: string[]; opt: Record<string, string> } {
  const pos: string[] = [];
  const opt: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Fail(`Option ${a} needs a value.`);
      opt[a.slice(2)] = v;
      i++;
    } else pos.push(a);
  }
  return { pos, opt };
}

async function login(env: LabEnv): Promise<string> {
  const res = await fetch(`${env.base}/api/login`, { method: 'POST', headers: { origin: env.base, 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: env.passphrase }) });
  if (!res.ok) throw new Fail(`Sign-in failed (HTTP ${res.status}). Check SILLYNEXUS_PASSPHRASE in .env.local.`);
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  if (!cookie) throw new Fail('Sign-in returned no session cookie.');
  return cookie;
}

type Call = (method: string, path: string, body?: unknown, raw?: Uint8Array) => Promise<Response>;

function caller(env: LabEnv, cookie: string): Call {
  return (method, path, body, raw) => fetch(`${env.base}${path}`, {
    method,
    headers: { cookie, origin: env.base, ...(raw ? { 'content-type': 'application/octet-stream' } : body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: (raw as unknown as BodyInit | undefined) ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

const checkId = (id: string | undefined): string => {
  if (!id || !/^[\w-]{1,64}$/.test(id)) throw new Fail('Give a lab story id (see `list`).');
  return id;
};

async function load(call: Call, id: string): Promise<{ story: Story; updatedAt: number; pendingRolls: DiceResult[] }> {
  const r = await call('GET', `/api/lab/${encodeURIComponent(id)}`);
  if (r.status === 404) throw new Fail(`No lab story "${id}".`);
  if (!r.ok) throw new Fail(`Could not read the lab story (HTTP ${r.status}).`);
  const j = await r.json() as { story: unknown; updatedAt: number; pendingRolls?: unknown };
  const story = hydrateStory(j.story);
  if (!story) throw new Fail(`The lab story "${id}" could not be read (invalid or unsupported data).`);
  return { story, updatedAt: j.updatedAt, pendingRolls: parseRolls(j.pendingRolls) ?? [] };
}

async function save(call: Call, story: Story, base: number | null, pendingRolls?: DiceResult[]): Promise<number> {
  const r = await call('PUT', `/api/lab/${encodeURIComponent(story.id)}`, { base, story, pendingRolls });
  if (r.status === 412) throw new Fail('The lab story changed elsewhere meanwhile. Nothing was saved; run the command again.');
  if (!r.ok) throw new Fail(`Could not save the lab story (HTTP ${r.status}).`);
  return ((await r.json()) as { updatedAt: number }).updatedAt;
}

function blank(title: string, premise: string, opening: string): Story {
  const now = Date.now();
  return {
    id: newId('s'), title, engine: 'api', premise,
    prompts: { ...DEFAULT_PROMPTS },
    scene: { time: 'dusk', scenery: 'harbor' },
    cast: [],
    turns: opening.trim() ? [authoredOpening(opening.trim(), now)] : [],
    codex: [], rpg: defaultRpg(false), chapters: [],
    play: defaultPlay(false), backgrounds: [], foregrounds: [],
    createdAt: now, updatedAt: now,
  };
}

async function loadCatalog(env: LabEnv, call: Call): Promise<Catalog | null> {
  const r = await call('POST', '/api/models', { baseUrl: env.upstream ?? DEFAULT_SETTINGS.baseUrl, apiKey: '' });
  const j = await r.json().catch(() => null) as { ok?: boolean; catalog?: Catalog } | null;
  return j?.ok && j.catalog ? j.catalog : null;
}

async function loadProviders(env: LabEnv, call: Call, model: string): Promise<ProviderDiscovery> {
  const r = await call('POST', '/api/model-providers', { baseUrl: env.upstream ?? DEFAULT_SETTINGS.baseUrl, model });
  const j = await r.json().catch(() => null) as ProviderResult | null;
  if (!j?.ok) throw new Fail(`Could not list the providers of ${model}${j && !j.ok ? `: ${j.message}` : ''}.`);
  return j.discovery;
}

export function makeLabTransport(env: LabEnv, cookie: string, storyId: string, turnId: string): Transport {
  let round = 0;
  return async (body, signal, onDelta) => {
    let accounting: GenerationAccounting | undefined;
    let streaming = false;
    try {
      const res = await fetch(`${env.base}/api/generate`, {
        method: 'POST',
        headers: { cookie, origin: env.base, 'content-type': 'application/json' },
        body: JSON.stringify({ baseUrl: env.upstream ?? DEFAULT_SETTINGS.baseUrl, apiKey: '', body, lab: { storyId, turnId, round: ++round, source: 'cli' } }),
        signal,
      });
      if (res.headers.get('content-type')?.includes('application/x-ndjson') && res.body) {
        streaming = true;
        for await (const line of streamLines(res.body, 8 * 1024 * 1024, 5 * 1024 * 1024)) {
          if (!line.trim()) continue;
          const frame = JSON.parse(line) as GenerateFrame;
          if (frame.type === 'start') continue;
          if (frame.type === 'delta' && frame.delta) onDelta?.(frame.delta);
          else if (frame.type === 'accounting' && frame.accounting && 'usage' in frame.accounting && frame.accounting.providerExtras) accounting = frame.accounting;
          else if (frame.type === 'result' && frame.response) {
            return !frame.response.ok && !frame.response.accounting && accounting ? { ...frame.response, accounting } : frame.response;
          } else throw new Error('Invalid response frame.');
        }
        throw new Error('The response stream ended without a final result.');
      }
      const json = await res.json() as GenerateResponse;
      return json;
    } catch (e) {
      if (signal?.aborted) return { aborted: true, accounting };
      env.out(`transport error: ${e instanceof Error ? e.message : String(e)}`);
      return { ok: false, error: streaming ? { code: 'stream_interrupted', message: 'The response stream was interrupted or invalid.' }
        : { code: 'local_server_unreachable', message: 'Could not reach the SillyNexus server.' }, accounting };
    }
  };
}

async function postLog(call: Call, id: string, events: LabEvent[]): Promise<void> {
  await call('POST', `/api/lab/${encodeURIComponent(id)}/log`, { source: 'cli', events }).catch(() => undefined);
}

async function playTurn(env: LabEnv, cookie: string, call: Call, id: string, input: string | null): Promise<void> {
  const { story, updatedAt, pendingRolls } = await load(call, id);
  const consumeRolls = input !== null && mechanicsOn(story) && pendingRolls.length > 0;
  const turnId = newId('t');
  const started = Date.now();
  await postLog(call, id, [turnStartEvent(turnId, input === null ? 'opening' : 'new', input)]);
  const settings = { ...DEFAULT_SETTINGS, ...(env.upstream ? { baseUrl: env.upstream, provider: undefined, reasoning: undefined } : {}) };
  const res = await runTurn(story, settings, input, makeLabTransport(env, cookie, id, turnId), { baseUrl: settings.baseUrl, turnId,
    playerRolls: consumeRolls ? pendingRolls : undefined });
  const ledgerBefore = ledgerTotal(story.spend);
  if (!res.ok) {
    await postLog(call, id, [...roundEvents(turnId, res.requests), errorEvent(turnId, res.aborted ? 'Stopped.' : res.message, res.aborted ? undefined : res.detail)]);
    const spent = applySpend(story, res.requests, res.aborted && res.inFlight);
    if (spent !== story) await save(call, spent, updatedAt);
    throw new Fail(res.aborted ? 'The turn was stopped.' : `The turn failed: ${res.message}${res.detail ? ` — ${res.detail}` : ''}`);
  }
  res.requests.forEach((r, i) => {
    const rr = r.response;
    if (!rr.ok) return env.out(`round ${i + 1}: error ${rr.error.code}`);
    env.out(`round ${i + 1}${r.purpose === 'media' ? ' (media)' : ''}: reasoning=${(rr.reasoning ?? '').length} chars content=${rr.content.length} chars finish=${rr.finishReason ?? 'unknown'}`);
  });
  const next = applySpend({ ...res.story, updatedAt: Date.now() }, res.requests);
  const total = ledgerTotal(next.spend);
  const spent = total.usd - ledgerBefore.usd;
  // Only this turn's requests decide whether its cost is known; an earlier unknown request does not.
  const unknown = total.unknown - ledgerBefore.unknown;
  await postLog(call, id, roundEvents(turnId, res.requests));
  await save(call, next, updatedAt, consumeRolls ? [] : undefined);
  await postLog(call, id, [commitEvent(res.turn, Date.now() - started, unknown ? null : spent)]);
  env.out(`cost: ${unknown ? fmtTotal({ usd: spent, requests: res.requests.length, unknown }) : fmtSA(spent)} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  env.out('');
  env.out(res.turn.narration);
}

async function transcript(call: Call, id: string): Promise<string> {
  const r = await call('GET', `/api/lab/${encodeURIComponent(id)}/transcript`);
  if (r.status === 404) throw new Fail(`No lab story "${id}".`);
  if (!r.ok) throw new Fail(`Could not read the transcript (HTTP ${r.status}).`);
  return r.text();
}

async function importFile(env: LabEnv, call: Call, file: string, title: string | undefined): Promise<void> {
  const bytes = await readFile(file);
  let parsed;
  if (/\.zip$/i.test(file)) {
    const { readStoryPackage } = await import('../src/core/storyPackage.ts');
    parsed = await readStoryPackage(new Blob([bytes]), { optimize: false });
  } else parsed = parseStoryImport(bytes.toString('utf8'));
  if (!parsed.ok) throw new Fail(`${parsed.reason}${parsed.errors.length ? ` ${parsed.errors.slice(0, 3).join(' ')}` : ''}`);
  for (const w of parsed.warnings.slice(0, 5)) env.out(`warning: ${w}`);
  for (const s of parsed.stories) {
    const story = { ...s, ...(title ? { title } : {}) };
    await save(call, story, null);
    let n = 0;
    for (const m of parsed.media.filter((x) => x.id)) {
      const r = await call('PUT', `/api/lab/${encodeURIComponent(story.id)}/media/${encodeURIComponent(m.id)}`, undefined, fromBase64(m.data) ?? undefined);
      if (!r.ok) throw new Fail(`Could not save image ${m.id} (HTTP ${r.status}).`);
      n++;
    }
    env.out(`imported ${story.id} "${story.title}" (${n} images)`);
  }
}

async function dispatch(env: LabEnv, cookie: string, call: Call, argv: string[]): Promise<void> {
  const { pos, opt } = parseArgs(argv);
  if (opt.upstream) env = { ...env, upstream: opt.upstream };
  const [cmd, ...rest] = pos;
  switch (cmd) {
    case 'list': {
      const r = await call('GET', '/api/lab');
      const j = await r.json() as { stories: Array<{ id: string; title: string; turns?: number; updatedAt: number }> };
      if (!j.stories.length) env.out('No lab stories.');
      for (const s of j.stories) env.out(`${s.id}\t${s.title}\t${s.turns ?? 0} turns\t${new Date(s.updatedAt).toISOString()}`);
      return;
    }
    case 'new': {
      if (!opt.title?.trim() || !opt.premise?.trim()) throw new Fail('new needs --title and --premise.');
      const story = blank(opt.title.trim(), opt.premise.trim(), opt.opening ?? '');
      await save(call, story, null);
      env.out(`created ${story.id}`);
      return;
    }
    case 'import': {
      if (!rest[0]) throw new Fail('import needs a file path.');
      return importFile(env, call, rest[0], opt.title);
    }
    case 'set': {
      const id = checkId(rest[0]);
      const { story, updatedAt } = await load(call, id);
      const play = { ...(story.play ?? defaultPlay(false)) };
      const catalog = opt.model || opt.reasoning ? await loadCatalog(env, call) : null;
      if (opt.model) {
        if (!catalog) throw new Fail('Could not load the model catalogue to validate the model.');
        if (!catalog.models.some((m) => m.id === opt.model)) throw new Fail(`Model "${opt.model}" is not in the live catalogue.`);
        play.model = opt.model;
        delete play.reasoning;
      }
      if (opt.reasoning) {
        const model = catalog?.models.find((m) => m.id === (play.model || DEFAULT_SETTINGS.model));
        if (!model) throw new Fail('The story model is not in the live catalogue, so reasoning cannot be validated.');
        const profile = reasoningProfile(model, env.upstream ?? DEFAULT_SETTINGS.baseUrl);
        if (opt.reasoning === 'default') play.reasoning = { ...profile, mode: 'default', effort: '' };
        else if (opt.reasoning === 'off') {
          if (!profile.efforts?.includes('none')) throw new Fail('This model does not advertise an Off reasoning mode.');
          play.reasoning = { ...profile, mode: 'off', effort: '' };
        } else if (isReasoningEffort(opt.reasoning) && opt.reasoning !== 'none') {
          if (!profile.efforts?.includes(opt.reasoning)) throw new Fail(`This model does not advertise the "${opt.reasoning}" effort.`);
          play.reasoning = { ...profile, mode: 'on', effort: opt.reasoning };
        } else throw new Fail('--reasoning must be default, off or an advertised effort.');
      }
      if (opt.stream) {
        if (opt.stream !== 'on' && opt.stream !== 'off') throw new Fail('--stream must be on or off.');
        play.streaming = opt.stream === 'on';
      }
      if (opt.temperature) {
        if (opt.temperature === 'default') play.temperature = '';
        else {
          const t = Number(opt.temperature);
          if (!/^\d+(\.\d+)?$/.test(opt.temperature) || t > 2) throw new Fail('--temperature must be default or a number from 0 to 2.');
          play.temperature = String(t);
        }
      }
      // A fixed provider belongs to one model.
      const model = play.model || DEFAULT_SETTINGS.model;
      if (play.provider && play.provider.model !== model) delete play.provider;
      if (opt.provider === 'auto') delete play.provider;
      else if (opt.provider) {
        const found = (await loadProviders(env, call, model)).providers.find((p) => p.id === opt.provider);
        if (!found) throw new Fail(`Provider "${opt.provider}" does not serve ${model}. List them with: providers ${id}`);
        play.provider = providerChoice(found.id, found.name, model, env.upstream ?? DEFAULT_SETTINGS.baseUrl);
      }
      if (['mechanics', 'dice', 'journal', 'budget'].some((k) => Object.hasOwn(opt, k))) {
        const m = story.mechanics ??= defaultMechanics();
        if (opt.mechanics !== undefined) {
          if (!['off', 'sheets', 'functions'].includes(opt.mechanics)) throw new Fail('--mechanics must be off, sheets or functions.');
          m.settings.enabled = opt.mechanics !== 'off';
          m.settings.functions = opt.mechanics === 'functions';
        }
        if (opt.dice !== undefined) {
          if (opt.dice !== 'off' && opt.dice !== 'dm' && opt.dice !== 'rules' && opt.dice !== 'player') throw new Fail('--dice must be off, dm, rules or player.');
          m.settings.dice = opt.dice;
        }
        if (opt.journal !== undefined) {
          if (opt.journal !== 'on' && opt.journal !== 'off') throw new Fail('--journal must be on or off.');
          m.settings.journal = opt.journal === 'on';
          if (m.settings.journal) m.journal ??= { situation: '', objectives: [], quests: [], rev: 0 };
        }
        if (opt.budget !== undefined) {
          const n = Number(opt.budget);
          if (!Number.isInteger(n) || n < 1 || n > 100000) throw new Fail('--budget must be an integer from 1 to 100000 characters.');
          m.settings.contextBudget = n;
        }
      }
      await save(call, { ...story, play, updatedAt: Date.now() }, updatedAt);
      env.out(`updated ${id}${play.provider ? ` (provider ${play.provider.id})` : ''}`);
      return;
    }
    case 'providers': {
      const model = opt.model ?? ((await load(call, checkId(rest[0]))).story.play?.model || DEFAULT_SETTINGS.model);
      const d = await loadProviders(env, call, model);
      const usd = (n: number | null) => (n === null ? '?' : `$${n}`);
      env.out(`${model}: ${d.providers.length} providers${d.supportsProviderSelection ? '' : ' (selection not supported)'}`);
      for (const p of d.providers) {
        env.out([p.id, p.name, `quant=${p.quantization ?? '?'}`, `in=${usd(p.prices.input)}/M`, `cached=${usd(p.prices.cacheRead)}/M`, `out=${usd(p.prices.output)}/M`,
          `caching=${p.supportsPromptCaching ?? '?'}`, `cacheRate=${p.cacheReadRate ?? '?'}`, `available=${p.available ?? '?'}`, `efforts=${p.reasoningEfforts?.join('/') ?? '?'}`].join('\t'));
      }
      return;
    }
    case 'opening': {
      const id = checkId(rest[0]);
      if (opt.pick === undefined) return playTurn(env, cookie, call, id, null);
      if (!/^[1-9]\d*$/.test(opt.pick)) throw new Fail('--pick needs an opening number starting at 1.');
      const { story, updatedAt } = await load(call, id);
      const openings = story.openings ?? [];
      const pick = Number(opt.pick);
      if (!openings.length) throw new Fail('This story has no authored openings.');
      if (pick > openings.length) throw new Fail(`--pick must be between 1 and ${openings.length}.`);
      const result = openingTurn(story, openings[pick - 1]!.id);
      if (typeof result === 'string') throw new Fail(result);
      await save(call, result.story, updatedAt);
      env.out(result.turn.narration);
      return;
    }
    case 'sheet': {
      const { story } = await load(call, checkId(rest[0]));
      if (!mechanicsOn(story)) throw new Fail('Sheets are disabled for this story.');
      const ref = rest.slice(1).join(' ').trim().toLowerCase();
      if (!ref) return env.out(renderSheetsBlock(story.mechanics, story.prompts).text);
      const matches = story.mechanics.sheets.filter((s) => [s.id, s.name, ...s.aliases].some((v) => v.toLowerCase() === ref));
      if (matches.length !== 1) throw new Fail(matches.length ? 'Several sheets match. Use a sheet id.' : 'No sheet matches that name or id.');
      return env.out(renderSheet(matches[0]!));
    }
    case 'roll': {
      const { story, updatedAt, pendingRolls } = await load(call, checkId(rest[0]));
      if (!mechanicsOn(story)) throw new Fail('Enable sheets before rolling.');
      if (!rest[1]) throw new Fail('roll needs a notation, for example 2d6+1.');
      const result = rollDice({ notation: rest[1], check: opt.check ?? 'Player roll', ...(opt.target !== undefined ? { target: Number(opt.target) } : {}) }, story.mechanics.settings);
      if (typeof result === 'string') throw new Fail(result);
      await save(call, story, updatedAt, [...pendingRolls, result]);
      return env.out(renderRecord([], [result], story.prompts));
    }
    case 'play':
    case 'turn': {
      if (!rest[1]?.trim()) throw new Fail(`${cmd} needs an input.`);
      return playTurn(env, cookie, call, checkId(rest[0]), rest[1]);
    }
    case 'show': {
      const text = await transcript(call, checkId(rest[0]));
      if (!opt.last) return env.out(text);
      const n = Number(opt.last);
      if (!Number.isInteger(n) || n < 1) throw new Fail('--last needs a positive number.');
      const parts = text.split(/\n(?=## )/);
      env.out([parts[0]!, ...parts.slice(1).slice(-n)].join('\n'));
      return;
    }
    case 'log': {
      const r = await call('GET', `/api/lab/${encodeURIComponent(checkId(rest[0]))}/log`);
      if (!r.ok) throw new Fail(`Could not read the log (HTTP ${r.status}).`);
      env.out((await r.text()).trimEnd());
      return;
    }
    default:
      env.out(USAGE);
      if (cmd) throw new Fail(`Unknown command "${cmd}".`);
  }
}

/** Runs one command; returns the process exit code. */
export async function runLab(argv: string[], env: LabEnv): Promise<number> {
  let cookie = '';
  try {
    cookie = await login(env);
    await dispatch(env, cookie, caller(env, cookie), argv);
    return 0;
  } catch (e) {
    env.out(e instanceof Fail ? e.message : `Unexpected failure: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    if (cookie) await fetch(`${env.base}/api/logout`, { method: 'POST', headers: { cookie, origin: env.base } }).catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href) {
  try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
  const argv = process.argv.slice(2);
  const bi = argv.indexOf('--base');
  const base = bi >= 0 && argv[bi + 1] ? argv.splice(bi, 2)[1]! : 'http://127.0.0.1:5173';
  const passphrase = process.env.SILLYNEXUS_PASSPHRASE ?? '';
  if (!passphrase) { console.error('Set SILLYNEXUS_PASSPHRASE (for example in .env.local).'); process.exit(1); }
  process.exitCode = await runLab(argv, { base: base.replace(/\/+$/, ''), passphrase, out: (s) => console.log(s) });
}
