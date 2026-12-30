import type { CastReference, ChatBody, ChatMessage, Character, CodexBaseEntry, CodexEntry, FateRoll, ProfileBase, ResponseLength, SceneCast, Settings, Story, Turn } from './types.ts';
import { DEFAULT_PROMPTS, PARAGRAPH_BUDGET, POLICY_MAX_CHARS, PRE_PACING_ADVANCE, V015_AVOID, V050_ADVANCE, WORLD_ADVANCE, paragraphBounds, paragraphRange, defaultPlay, FULL_STORYTELLER_PROMPT, withPastExamples } from './defaults.ts';
import { parseNarration } from './markdown.ts';
import { latestNotes, notesOn, ongoingNotes, planOn, retryNotes, visibleProseOnly, withNotes } from './notes.ts';
import { sceneCastAt, sceneCastNames, sceneTracking } from './sceneCast.ts';
import { narrationMenus } from './menus.ts';
import { reasoningParameters } from './reasoning.ts';
import { callableTools, canForbidTools, providerParameter } from './providers.ts';
import { NARRATOR_SHEET_FORMAT, selectSceneSheets, type SceneSheetsSelection } from './sheets.ts';
import { buildMemoryText, hasMemoryContent, memoryEndTurn } from './chapters.ts';
import {
  cleanLanguage,
  cleanUnitSampler,
  effectiveAntiSlop,
  effectiveFlavor,
  effectiveFraming,
  effectiveFriction,
  effectiveProse,
  effectiveTonalStability,
  isStylePromptEdited,
  resolveStylePrompt,
} from './playStyle.ts';
import { formatFateCue } from './fate.ts';
import { isOpenCode, isOpenRouter } from './endpoint.ts';
import { narrationModel, noModelReason, settingsOnConnection, storyOnConnection } from './modelChoice.ts';
import { renderLore, resolveCodexUser, triggeredLoreEntries } from './lore.ts';
import { expandMacros, namesIn } from './macros.ts';
import { isPackEnabled, resolveStoryPacks } from './packs.ts';
import { auxiliaryCast, blocked, DEFAULT_DYNAMIC_CAST, matchesTrigger } from './contextSettings.ts';
import { describeProfiles, planCast, type CastPlan, type CastReport } from './castContext.ts';
import { fnv1a } from './ids.ts';
import { callsFirst, codexDirectory, lateCalls, narratorCatalogue, toolInstructions, undoneCalls } from './narratorTools.ts';

export { describeProfiles, fnv1a };

export function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (m, k: string) => (Object.hasOwn(vars, k) ? (vars[k] as string) : m));
}

export function describeCast(story: Story): string {
  return planCast(story, [], '')?.profiles ?? describeProfiles(auxiliaryCast(story), story.play?.perspective);
}

export function profilesOf(cast: readonly Character[]): ProfileBase[] {
  return cast.map((c) => ({ id: c.id, name: c.name, role: c.role, appearance: c.appearance, personality: c.personality, notes: c.notes, isPlayer: c.isPlayer }));
}

function protagonistNameOf(story: Story): string | undefined {
  return story.cast.find((c) => c.isPlayer)?.name?.trim() || undefined;
}

function pinnedBlock(e: CodexEntry, protagonistName?: string): string {
  return `### ${resolveCodexUser(e.title, protagonistName)}\n${resolveCodexUser(e.content.trim(), protagonistName)}`;
}

/** How each entry renders in the system message: only pinned entries ride in full; there is no index. */
export function codexOf(codex: readonly CodexEntry[], protagonistName?: string): CodexBaseEntry[] {
  return codex.map((e) => ({ id: e.id, slug: e.slug, title: e.title, line: null, pinned: e.pinned ? pinnedBlock(e, protagonistName) : null }));
}

/** The oldest codex an undo, retry, rewind or swipe can still return to. */
export function stableCodex(story: Story): CodexEntry[] {
  return story.turns.slice(liveFrom(story)).find((t) => t.snapshot)?.snapshot?.codex ?? story.codex;
}

/** The pinned entries as they were at the first generated turn or the last packaged chapter. Later requests only report what left. */
export function codexBaseOf(story: Story): CodexBaseEntry[] {
  return story.codexBase ?? codexOf(stableCodex(story), protagonistNameOf(story));
}

/** Text the narrator can rewrite while playing. It travels with the current state, never in the cached system message. */
const narratorEdits = (story: Story, e: CodexEntry): boolean => !!story.packs?.narratorTools && e.writable;

const pinnedText = (story: Story, editable: boolean): string => {
  const protag = protagonistNameOf(story);
  return story.codex.filter((e) => e.pinned && narratorEdits(story, e) === editable).map((e) => pinnedBlock(e, protag)).join('\n\n');
};

/** The pinned entries the narrator may edit, and the ones that left since the base. */
export function codexChanges(story: Story): string {
  const base = codexBaseOf(story);
  const pinned = pinnedText(story, true);
  const current = new Map(story.codex.map((e) => [e.id, e]));
  const removed = base.filter((b) => !current.has(b.id) && b.pinned !== null).map((b) => `${b.title} (${b.slug})`);
  const unpinned = base.filter((b) => b.pinned !== null && current.get(b.id)?.pinned === false).map((b) => b.title);
  return [
    removed.length ? `Removed from the codex: ${removed.join(', ')}` : '',
    pinned ? `Pinned codex entries, current text:\n${pinned}` : '',
    unpinned.length ? `No longer pinned: ${unpinned.join(', ')}` : '',
  ].filter(Boolean).join('\n');
}

function tidy(s: string): string {
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

/** Lines that are only a template heading or rule, with nothing under them, are dropped with the empty state (linear time, ReDoS-safe). */
function isEmptyState(s: string): boolean {
  for (const line of s.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^-{3,}$/.test(trimmed) || /^#/.test(trimmed)) continue;
    return false;
  }
  return true;
}

/**
 * Volatile per-turn state, only ever appended to the final user message. A custom template without {{codex}} gets
 * the codex changes after the block. Nothing is sent when there is nothing to report.
 */
export function buildStateBlock(story: Story): string {
  if (!isPackEnabled(story, 'codex')) return '';
  const codex = codexChanges(story);
  if (!codex) return '';
  const template = story.prompts.state;
  const block = tidy(render(template, { cast: '', codex }));
  const out = tidy([block, template.includes('{{codex}}') ? '' : codex].filter(Boolean).join('\n\n'));
  return isEmptyState(out) ? '' : out;
}

const CAST_POINTER = '(see the character profiles in this message)';

function narrationLength(length: ResponseLength): string {
  const bounds = paragraphBounds(length);
  if (!bounds) {
    return 'Narration length: you choose it for every reply, from what is happening. A quick exchange, a short answer or a small action may need only a paragraph or two; a fight, a revelation, an arrival somewhere new or an emotional turn can take as many as it earns. Let the length change from one reply to the next, never pad a small moment and never cut a big one short. Separate paragraphs with blank lines.';
  }
  return `Narration length: write ${paragraphRange(length)} paragraph${bounds[1] === 1 ? '' : 's'} of new prose, separated by blank lines. On Continue count only the new passage. This budget is for narration, not reasoning, System notices or a direct OOC answer.`;
}

export function narrativePreferences(story: Story): string {
  const p = story.play ?? defaultPlay(false);
  const tense = p.tense ?? 'present';
  const perspectives = {
    first: `Narrate in first person, ${tense} tense, from the protagonist's viewpoint ("I").`,
    second: `Narrate in second person, ${tense} tense, addressing the protagonist as "you".`,
    third: `Narrate in third person, ${tense} tense. Refer to the protagonist by name, or by the pronouns the story establishes; never as "you".`,
  };
  const continueOverride = p.continueControl === 'world'
    ? ' On an explicit Continue turn, advance ONLY the world and other characters—never write actions, dialogue, thoughts or decisions for the protagonist.'
    : ' On an explicit Continue turn, you temporarily play the protagonist freely for that turn only—narrating their actions, thoughts, full spoken dialogue in double quotes and ordinary choices true to their personality and established voice, pausing only at an important decision for the user.';
  const controls = {
    directed: `Protagonist control: the user decides, you write. The user's message says what the protagonist does, says or means to do. Narrate those actions in full on the page and render their speech as direct spoken dialogue in double quotes—never summarize, paraphrase away or skip past what the user directed to jump straight to other characters reacting. Keep their lines and intent with the connective detail and passing feelings it naturally implies, then show how the world and the other characters respond. Add no major choice, commitment or line of consequence the user did not give. Writing the protagonist's directed actions and dialogue is your job here, so rules about never writing the user's character do not apply to them.${continueOverride}`,
    free: "Protagonist control: you also play the protagonist. Put the user's directions and lines on the page in full—rendering their speech as direct spoken dialogue in double quotes rather than summarizing—and actively play the protagonist through the scene in keeping with who they are: actions, reactions, full spoken dialogue, thoughts and everyday choices. Important decisions stay with the user: accepting or refusing a commitment, choosing a side, trusting, fighting or falling for someone, and anything hard to undo. When the scene reaches one, bring it to that point and stop without choosing. End on another character or the world rather than on the protagonist's own reaction, so the user can step in.",
    own: `Protagonist control: the user writes the protagonist. Their message is already part of the story exactly as written: do not retell, quote, paraphrase or summarize it. Continue from where it ends with how the world and the other characters respond, and never write the protagonist's actions, dialogue, thoughts or feelings. This replaces any instruction to bring the user's action onto the page.${continueOverride}`,
    player: `Protagonist control: the user decides, and you write only what they state. Narrate the actions and write the lines the user gives as direct spoken dialogue on the page in full—never summarize them away or skip to reactions—briefly and without additions; add no other action, line, thought or feeling for the protagonist and do not prompt for one. Then show how the world and the other characters respond.${continueOverride}`,
  };
  const language = cleanLanguage(p.language);
  const preferences = render(story.prompts.control, {
    perspective: perspectives[p.perspective],
    protagonistControl: controls[p.protagonistControl] + (p.protagonistControl === 'free' && p.continueControl === 'world' ? continueOverride : ''),
    responseLength: narrationLength(p.responseLength),
  }).trim();
  const framing = resolveStylePrompt(p, `framing:${effectiveFraming(p)}`).trim();
  const prose = resolveStylePrompt(p, `prose:${effectiveProse(p)}`).trim();
  const flavor = resolveStylePrompt(p, `flavor:${effectiveFlavor(p)}`).trim();
  const friction = resolveStylePrompt(p, `friction:${effectiveFriction(p)}`).trim();
  const romance = p.earnedRomance ? resolveStylePrompt(p, 'earnedRomance').trim() : '';
  const tonal = resolveStylePrompt(p, `tonal:${effectiveTonalStability(p)}`).trim();
  const floor = p.profilesAsFloor ? resolveStylePrompt(p, 'profilesAsFloor').trim() : '';
  const reasoningDiscipline = p.conciseReasoning ? resolveStylePrompt(p, 'conciseReasoning').trim() : '';
  const nonEnglish = !!language && !/^english\b/i.test(language);
  const langLine = language
    ? `Story language: write all narration, dialogue, System notices and OOC answers in ${language}, whatever language the user or these instructions use. Keep names as the story established them.${nonEnglish ? ` Use native idioms, cadence, and dialogue punctuation for ${language}; never translate English phrasing or clichés literally.` : ''}`
    : '';
  // Part of the cached system message: changes only when the player changes writing settings.
  const choices = [framing, friction, romance, tonal, floor, prose, flavor].some(Boolean)
    ? 'The player also chose the following. Where these differ from anything above, these win; protagonist control stays as stated.' : '';
  return [preferences, choices, framing, friction, romance, tonal, floor, prose, flavor, reasoningDiscipline, langLine].filter(Boolean).join('\n\n');
}

/** True when the user customized `prompts.avoid` (including clearing it manually), overriding the Anti-Slop slider. */
export function isCustomAvoid(story: Story): boolean {
  return story.prompts.avoid !== DEFAULT_PROMPTS.avoid && story.prompts.avoid !== V015_AVOID;
}

/** Effective anti-slop block sent in the cached system message: custom text if edited, otherwise the Anti-Slop slider tier (with optional per-tier override). */
export function resolveAvoidBlock(story: Story): string {
  if (isCustomAvoid(story)) return story.prompts.avoid.trim();
  return resolveStylePrompt(story.play, `antiSlop:${effectiveAntiSlop(story.play)}`).trim();
}

/**
 * The cached prefix, in layers: System prompt (universal principles), narrator's notes (if on), Storyteller prompt (style), narrative
 * preferences, story context, current character profiles, pinned reference, chapter memory, app global policy. Editing a profile
 * deliberately changes this prefix: sending an old profile alongside a correction is worse than a cache miss.
 * Continue turns keep this prefix byte-identical so prompt caching never invalidates on Continue.
 */
export function menusSection(story: Story): string {
  const m = story.play?.menus;
  if (!m?.enabled) return '';
  return narrationMenus(story.prompts.menus, m);
}

export function sheetPrompt(story: Story): string {
  const mode = story.sheets?.settings.updates;
  return (mode === 'direct' || mode === 'narrator') && story.prompts.sheets === DEFAULT_PROMPTS.sheets
    ? '## Character sheets\n“Sheets now”, in the newest message, holds the current rows of the protagonist and the NPCs present. Characters do not know these numbers. Show a readout only when the scene calls for one.'
    : story.prompts.sheets;
}

export function sheetsSection(story: Story): string {
  if (!story.sheets?.settings.enabled || story.packs?.sheets === false) return '';
  const { updates, others } = story.sheets.settings;
  const native = updates === 'direct' ? 'update_sheets' : updates === 'narrator' ? 'sheet_ai' : '';
  return [
    sheetPrompt(story).trim(), NARRATOR_SHEET_FORMAT,
    native && `You keep the sheets up to date with ${native}; nothing else updates them. Before writing, save what this passage settles: damage, costs, gains, losses, items, conditions, levels and abilities. Leave out plans, offers and anything Sheets now already shows. If Sheets now is behind something you already narrated, save that too.`,
    native && (others ? `Give a new NPC a sheet only when their numbers or belongings will matter again${updates === 'direct' ? ', with create_character_sheet' : ''}.` : 'Do not create sheets for other characters.'),
    updates === 'direct' && 'If something happens to a character whose sheet is not shown, look at it first with read_character_sheet.',
  ].filter(Boolean).join('\n');
}

function narratorGuide(story: Story): string {
  const packs = resolveStoryPacks(story);
  if (!(story.narratorGuide ?? packs.dynamicCast)) return '';
  const cfg = { ...DEFAULT_DYNAMIC_CAST, ...story.dynamicCast };
  const lines = ['SillyNexus handles context. Narrate the fiction, never its settings or reference blocks.'];
  if (packs.dynamicCast) lines.push(`A profile is background, not proof of presence or knowledge. ${cfg.matchNames ? 'Names, aliases and keywords' : 'Keywords'} in visible prose can bring character details into a later turn. Dialogue examples are style, not events.`);
  if (packs.codex) lines.push('Relevant Codex references can follow mentions. Do not force keywords or reveal secrets.');
  if (packs.memory) lines.push('Earlier events may arrive as chapter summaries.');
  if (packs.sheets && !['direct', 'narrator'].includes(story.sheets?.settings.updates ?? '')) {
    lines.push('“Sheets now” gives current values. Omitted fields are unknown, not zero. The app handles updates.');
  }
  if (packs.menus) lines.push('Use the configured menu formats only when appropriate.');
  if (packs.theatre) lines.push('The app selects scene artwork from the finished prose.');
  if (packs.functions) lines.push('Local rules guide the narration; they are not functions.');
  if (packs.impersonate) lines.push('Action suggestions are not decisions until the player sends them.');
  if (packs.notes) lines.push('Private notes are tentative, not established facts.');
  if (packs.dynamicCast && packs.notes && notesOn(story) && cfg.prepare && cfg.maxPrepare) {
    const example = cfg.maxPrepare === 1 ? 'Full Name' : 'Full Name; Other Name';
    lines.push(`Inside <notes> only, optionally add one line "Prepare: ${example}" for likely arrivals next reply (limit: ${cfg.maxPrepare}). This requests context, not an entrance. Omit when unsure.`);
  }
  return `## Narrator guide\n${lines.join(' ')}`;
}

function localRules(story: Story, scan?: string): string {
  if (!story.localRules?.length || !isPackEnabled(story, 'functions')) return '';
  const rules = story.localRules.filter((r) => {
    if (!r.name.trim() || !r.text.trim()) return false;
    if (scan === undefined) return !r.keywords?.length && !r.negativeKeywords?.length;
    return !!(r.keywords?.length || r.negativeKeywords?.length) && (!r.keywords?.length || matchesTrigger(r, scan)) && !blocked(r, scan);
  });
  return rules.length ? `## Local rules\n${rules.map((r) => `${r.name}: ${r.text}`).join('\n')}` : '';
}

function preProsePlanSection(story: Story): string {
  if (!planOn(story)) return '';
  const fields = ['Intent (what each active NPC wants this beat)', 'Knowledge (what characters here actually know vs. do not)', 'Pacing (quiet beat, tension or turn handoff)'];
  if (story.play?.menus?.enabled) fields.push('Menus (none, or which enabled card is justified)');
  if (story.sheets?.settings.enabled) fields.push('Sheets (confirmed state changes to make clear in prose, or none)');
  return [
    '## Pre-prose scene plan',
    'Before writing the first narration line, open each narrated reply with a brief private `<plan>...</plan>` block (hidden from the reader, stripped from history, not counted as length). Keep it to 3–5 single-line bullets with no blank lines covering only:',
    fields.map((f) => `- ${f}`).join('\n'),
    'Immediately after `</plan>`, write the complete narrated reply and close with `<notes>...</notes>`. Never stop after `<plan>` without writing the story. Skip `<plan>` on direct OOC answers.',
  ].join('\n');
}

/** The app's own prompts tell their examples in the tense of the story. One the player edited is sent as written. */
const inStoryTense = (story: Story, prompt: string, stock: string): string => (prompt === stock && story.play?.tense === 'past' ? withPastExamples(prompt) : prompt);
export const systemPrompt = (story: Story): string => inStoryTense(story, story.prompts.system, DEFAULT_PROMPTS.system);
export const storytellerPrompt = (story: Story): string => inStoryTense(story, story.prompts.narrator, FULL_STORYTELLER_PROMPT);

export function buildSystem(story: Story, cast?: CastPlan): string {
  const systemBase = story.play?.compactCore && story.prompts.system === DEFAULT_PROMPTS.system
    ? resolveStylePrompt(story.play, 'compactCore').trim()
    : systemPrompt(story).trim();
  const parts: string[] = [systemBase, notesOn(story) ? story.prompts.notes.trim() : '', preProsePlanSection(story), storytellerPrompt(story).trim(), resolveAvoidBlock(story)];
  parts.push(narrativePreferences(story));
  parts.push(narratorGuide(story), localRules(story));
  if (sceneTracking(story) && story.sheets?.settings.enabled && story.packs?.sheets !== false) {
    parts.push('End every narrated reply’s <notes> with one last line in this exact format, even if unchanged: Scene cast: ["Name", "Other name"]. Keep the label in English. List ALL NPCs physically present at the end, including silent ones. Use exact profile or sheet names when available; otherwise use their name in the story. Never create a sheet just to report presence. Exclude the protagonist, mere mentions, letters and possible arrivals. Use Scene cast: [] for none. Put any profile preparation before this line. Never include it in prose or an OOC answer.');
  }
  const tools = narratorCatalogue(story);
  if (tools.length) parts.push(toolInstructions(tools));
  parts.push(menusSection(story));
  parts.push(
    render(story.prompts.context, {
      title: story.title,
      premise: expandMacros(story.premise, namesIn(story)),
      cast: CAST_POINTER,
    }).trim(),
  );
  if (story.cast.length) {
    const profiles = cast?.profiles ?? describeCast(story);
    if (profiles) parts.push(render(story.prompts.characters, { profiles }).trim());
  }
  // Like the profiles, a pin the player changes updates this prefix: its old text beside the new one, or its text again at full price
  // in every message, costs more than one cache miss.
  if (isPackEnabled(story, 'codex')) {
    const pinned = pinnedText(story, false);
    if (pinned) parts.push(tidy(render(story.prompts.codex, { pinned })));
  }
  parts.push(sheetsSection(story));
  if (isPackEnabled(story, 'memory') && hasMemoryContent(story)) {
    const chapters = buildMemoryText(story);
    if (chapters) parts.push(render(story.prompts.memory, { chapters }).trim());
  }
  // Always last and exactly as written: no template variables, no wrapper. Nothing may be added after it.
  parts.push(story.app_global_policy?.text.trim() ?? '');
  return parts.filter(Boolean).join('\n\n');
}

export function userText(story: Story, input: string | null): string {
  return input === null ? render(story.prompts.opening, {}) : render(story.prompts.turn, { input });
}

const STOCK_CONTINUE: ReadonlySet<string> = new Set([DEFAULT_PROMPTS.advance, WORLD_ADVANCE, V050_ADVANCE, PRE_PACING_ADVANCE]);

/** The app's own Continue message follows the current control setting, also when an older turn is retried. Never rewrite a custom request. */
export function continueRequest(story: Story, request = story.prompts.advance): string {
  if (!STOCK_CONTINUE.has(request)) return request;
  return story.play?.continueControl === 'world' ? WORLD_ADVANCE : DEFAULT_PROMPTS.advance;
}

/** A stock Continue order is valid for its own reply only. Later requests keep the fact, not the order. */
export function pastContinue(input: string): string {
  return STOCK_CONTINUE.has(input) ? '[The player asked to continue.]' : input;
}

/** Index of the first turn not covered by a frozen chapter, arc, or middle deleted verbatim range. */
export function liveFrom(story: Story): number {
  return memoryEndTurn(story);
}

/**
 * Turns still sent verbatim: those after the last frozen chapter/arc, then at most `limit`. The start moves a quarter of the limit at
 * a time: moving it every turn would change the history from its first message, and the provider would charge all of it again.
 */
export function historyTurns(story: Story, limit: number): Turn[] {
  const live = story.turns.slice(liveFrom(story));
  if (limit <= 0 || live.length <= limit) return live;
  const step = Math.max(1, Math.floor(limit / 4));
  return live.slice(Math.ceil((live.length - limit) / step) * step);
}

/** lore: keyword-lore blocks attached to the newest message; sceneSheets: inspector diagnostics for sheets sent. */
export type BuildResult = { ok: true; body: ChatBody; sceneSheets?: SceneSheetsSelection; lore?: string[]; triggeredCodexIds?: string[]; toolScan?: string; castRefs?: CastReference[]; castReport?: CastReport } | { ok: false; reason: string };

export function sheetsBlock(story: Story, sceneSheets?: SceneSheetsSelection): string {
  if (!story.sheets?.settings.enabled || !sceneSheets?.text) return '';
  const template = story.prompts.sheetsTurn.trim();
  if (!template || template.includes('{{sheets}}')) return render(template, { sheets: sceneSheets.text }).trim();
  return `${template}\n${sceneSheets.text}`;
}

function previousOverrun(story: Story, max: number): string {
  const last = story.turns.at(-1);
  // An authored opening, a direct OOC exchange or a reply built up through Extend is not an overlong single passage.
  if (!last?.narration || last.source !== 'api' || /^\s*\[OOC:/i.test(last.input)
    || last.rounds.filter(r => r.purpose !== 'media' && r.purpose !== 'sheets' && !r.toolCalls).length !== 1) return '';
  const count = parseNarration(visibleProseOnly(last.narration)).filter(b => b.kind === 'paragraph').length;
  return count > max ? `Previous passage: ${count} prose paragraphs. ` : '';
}

export function outputReminder(story: Story, advancing = false): string {
  const length = story.play?.responseLength ?? 'medium';
  const max = paragraphBounds(length)?.[1];
  const framing = effectiveFraming(story.play);
  const control = story.play?.protagonistControl ?? 'directed';
  // An explicit Continue lends the protagonist to the narrator, unless only the world may move.
  const safeguard = (framing === 'novel' || framing === 'simulation') && !(advancing && story.play?.continueControl !== 'world')
    ? (control === 'own'
      ? 'Write only the world and other characters; never write the protagonist.'
      : control === 'player'
        ? 'Write only the actions and lines the user stated for the protagonist, nothing extra.'
        : '')
    : '';
  if (story.play?.minimalReminder) {
    const custom = isStylePromptEdited(story.play, 'minimalReminder');
    const minLine = custom
      ? render(resolveStylePrompt(story.play, 'minimalReminder'), {
        paragraphRange: paragraphRange(length) || 'as many as the moment needs',
        paragraphMax: max === undefined ? 'of your choice' : String(max),
      }).trim()
      : max === undefined
        ? 'Fit reply length to the moment.'
        : max === 1
          ? '1 short prose paragraph.'
          : `${paragraphRange(length)} short prose paragraphs max.`;
    return [minLine, safeguard].filter(Boolean).join(' ').trim();
  }
  const budget = max === undefined ? 'as many short prose paragraphs as this moment needs, one or many. Do not pad it, and do not copy the length of earlier replies.'
    : max === 1 ? '1 short prose paragraph for this passage.' : PARAGRAPH_BUDGET;
  const template = story.prompts.reminder.replace(PARAGRAPH_BUDGET, () => budget);
  const base = render(template, {
    paragraphRange: paragraphRange(length) || 'as many as the moment needs', paragraphMax: max === undefined ? 'of your choice' : String(max),
    previousOverrun: max !== undefined && template.includes('{{previousOverrun}}') ? previousOverrun(story, max) : '',
  }).trim();
  return [base, safeguard].filter(Boolean).join(' ').trim();
}

/** Only the most recent plan and the roster of the selected version travel with the new request. */
function notesTail(story: Story, ooc: boolean): string {
  if (!notesOn(story)) return '';
  const notes = ongoingNotes(story, latestNotes(story));
  const plan = render(story.prompts.notesTurn, { notes: notes || '(none yet)' }).trim();
  if (ooc || !sceneTracking(story) || !story.sheets?.settings.enabled || story.packs?.sheets === false) return plan;
  const cast = sceneCastAt(story);
  const start = cast ? JSON.stringify(sceneCastNames(story, cast)) : 'not yet reported';
  const check = `[NPCs at start: ${start}. Check arrivals and departures. End <notes> with the complete Scene cast line, including silent NPCs; [] if none.]`;
  return [plan, check].filter(Boolean).join('\n\n');
}

const castLine = (story: Story, cast?: SceneCast) => (cast ? `Scene cast: ${JSON.stringify(sceneCastNames(story, cast))}` : '');
const reportsCast = (story: Story) => sceneTracking(story) && !!story.sheets?.settings.enabled && story.packs?.sheets !== false;

/** The closing instructions are far behind by the time a function answers. Repeat what a passage must end with. */
export function afterCalls(story: Story): string {
  const reply = notesOn(story)
    ? `write your reply now. It has two parts and both are required: the whole passage, then <notes>…</notes> with your updated private notes${reportsCast(story) ? ' and, as their last line, Scene cast: [every NPC present]' : ''}.`
    : 'write the whole passage now.';
  return `[Everything saved above is done; do not send it again. If nothing else is missing, ${reply} You already planned this turn: use those decisions and write it out, without drafting it again first.]`;
}

/**
 * Replies travel without their old notes, which teaches the narrator to stop writing them. Show the current ones once, in their
 * real place, at the end of the latest narrated reply. The roster is rebuilt from the saved scene, never copied from the raw line.
 */
function showCurrentNotes(story: Story, history: readonly Turn[], messages: ChatMessage[]): void {
  const notes = notesOn(story) ? ongoingNotes(story, latestNotes(story)) : '';
  if (!notes) return;
  const last = history.findLast(t => t.narration && !/^\s*\[OOC:/i.test(t.input) && visibleProseOnly(t.narration));
  const prose = last && visibleProseOnly(last.narration);
  const message = messages.findLast(m => m.role === 'assistant' && m.content === prose);
  if (!message) return;
  const cast = reportsCast(story) ? sceneCastAt(story) : undefined;
  message.content = withNotes(message.content, [notes, castLine(story, cast)].filter(Boolean).join('\n'));
}

function sceneDirectionTail(story: Story): string {
  const dir = story.sceneDirection?.text?.trim();
  if (!dir) return '';
  return `[Temporary scene direction: ${dir}]`;
}

export function closingParts(story: Story, sceneSheets?: SceneSheetsSelection, ooc = false, advancing = false): string[] {
  return [buildStateBlock(story), sheetsBlock(story, sceneSheets), ooc ? '' : sceneDirectionTail(story), outputReminder(story, advancing), notesTail(story, ooc)].filter(Boolean);
}

/**
 * Builds the cached system message + append-only history prefix shared by normal turns, Continue and Impersonate.
 * Keeping this prefix byte-identical preserves prompt caching across all three actions.
 */
function castBlock(blocks?: readonly string[]): string {
  return blocks?.length ? `[Character reference]\n${blocks.join('\n\n')}` : '';
}

export function buildHistoryPrefix(story: Story, settings: Settings, pending = ''): {
  messages: ChatMessage[];
  history: Turn[];
  appendUser: (content: string) => void;
  cast?: CastPlan;
} {
  const history = historyTurns(story, settings.historyLimit);
  const cast = planCast(story, history, pending);
  const loreOn = isPackEnabled(story, 'codex');
  const messages: ChatMessage[] = [{ role: 'system', content: buildSystem(story, cast) }];
  const appendUser = (content: string) => {
    const previous = messages.at(-1);
    // A deleted reply leaves consecutive player inputs. Keep both without inventing an assistant turn.
    if (previous?.role === 'user') previous.content += `\n\n${content}`;
    else messages.push({ role: 'user', content });
  };
  for (const t of history) {
    const text = t.kind === 'continue'
      ? pastContinue(t.input)
      : (t.kind === 'action' && t.input === '' && t.panelNote ? '' : userText(story, t.kind === 'opening' ? null : t.input));
    appendUser([loreOn ? renderLore(t.lore) : '', text, t.panelNote ?? '', castBlock(cast?.replay.get(t.id))].filter(Boolean).join('\n\n'));
    // Notes stay out of the history: old plans would pile up, and a notes-only reply must never leak private notes as prose (F21).
    const cleanProse = t.narration ? visibleProseOnly(t.narration) : '';
    if (cleanProse) messages.push({ role: 'assistant', content: cleanProse });
  }
  return { messages, history, appendUser, cast };
}

/** Validates model/policy/routing settings and wraps `messages` into a ready-to-send ChatBody. `callable: false` sends the functions but forbids calling them. */
export function finalizeChatBody(
  story: Story,
  settings: Settings,
  messages: ChatMessage[],
  tools?: ChatBody['tools'],
  callable = true,
): { ok: true; body: ChatBody } | { ok: false; reason: string } {
  const play = storyOnConnection(story, settings.baseUrl).play;
  const defaults = settingsOnConnection(settings);
  const model = narrationModel(story, settings);
  if (!model) return { ok: false, reason: noModelReason(settings) };
  // A hard stop, never a cut: part of a policy could mean something else than the whole.
  if ((story.app_global_policy?.text.length ?? 0) > POLICY_MAX_CHARS) {
    return { ok: false, reason: 'This story\'s app global policy is too long to send. Shorten it under Writing resources, or detach it in Story settings.' };
  }
  const body: ChatBody = { model, messages };
  const inherits = !play?.model?.trim();
  const ownReasoning = play?.reasoning;
  const reasoningChoice = ownReasoning ?? (inherits ? defaults.reasoning : undefined);
  const reasoning = reasoningParameters(reasoningChoice, model, settings.baseUrl);
  if (!reasoning.ok) {
    return ownReasoning || !reasoningChoice
      ? reasoning
      : { ok: false, reason: 'The default reasoning in Settings belongs to another model or connection. Choose it again in Settings or reset it to Provider default.' };
  }
  Object.assign(body, reasoning.params);
  const ownProvider = play?.provider;
  const providerChoice = ownProvider === null ? undefined : ownProvider ?? (inherits ? defaults.provider : undefined);
  const fixed = providerParameter(providerChoice, model, settings.baseUrl, callable || canForbidTools(model, settings.baseUrl) ? tools : undefined);
  if (!fixed.ok) {
    return ownProvider || !providerChoice
      ? fixed
      : { ok: false, reason: 'The default provider in Settings belongs to another model or connection. Choose it again in Settings or switch it to Auto.' };
  }
  Object.assign(body, fixed.params, !callable && fixed.params.tools ? { tool_choice: 'none' } : {});
  if (story.play?.streaming !== false) {
    body.stream = true;
    if (settings.includeUsage) body.stream_options = { include_usage: true };
  }
  const temp = (story.play?.temperature || settings.temperature).trim();
  if (temp !== '' && Number.isFinite(Number(temp))) body.temperature = Number(temp);
  const topP = cleanUnitSampler(story.play?.topP || settings.topP || '', 0.01);
  if (topP !== '') body.top_p = Number(topP);
  let isStrictOpenAi = false;
  try {
    isStrictOpenAi = new URL(settings.baseUrl).hostname.toLowerCase() === 'api.openai.com';
  } catch { /* ignore invalid baseUrl */ }
  const minP = cleanUnitSampler(story.play?.minP || settings.minP || '', 0);
  if (minP !== '' && !isStrictOpenAi) body.min_p = Number(minP);
  const max = (story.play?.maxTokens || settings.maxTokens).trim();
  if (max !== '' && Number.isInteger(Number(max)) && Number(max) > 0) body.max_tokens = Number(max);
  if (settings.includeUsage) body.include_usage = true;
  if (story.id) {
    // The server sends OpenCode's as a header.
    if (isOpenRouter(settings.baseUrl) || isOpenCode(settings.baseUrl)) {
      body.session_id = conversationOf(story);
    } else if (isStrictOpenAi) {
      body.prompt_cache_key = conversationOf(story);
    }
  }
  return { ok: true, body };
}

/** Each playthrough has its own context, so each keeps its own cache. */
const conversationOf = (story: Story): string => `sn_${story.id}${story.playthrough ? `_${story.playthrough.id}` : ''}`.slice(0, 128);

/** OpenCode asks which conversation every request belongs to, so chapters, sheets and pictures go under their story's. */
export const inConversation = (story: Story, endpoint: string, body: ChatBody): ChatBody =>
  (story.id && !body.session_id && isOpenCode(endpoint) ? { ...body, session_id: conversationOf(story) } : body);

/**
 * Builds the exact chat body for a pending turn (action input, or null for an opening).
 * Layout: [system: stable] → history (append-only) → [user: lore + turn + panelNote + volatile state/sheets/reminder/notes].
 */
export function buildRequest(
  story: Story,
  settings: Settings,
  input: string | null,
  options: { continue?: boolean; advance?: string; panelNote?: string; fate?: FateRoll } = {},
): BuildResult {
  if (!narrationModel(story, settings)) return { ok: false, reason: noModelReason(settings) };
  if (!story.prompts.turn.includes('{{input}}')) {
    return { ok: false, reason: 'The turn template must contain {{input}}.' };
  }
  if ((story.app_global_policy?.text.length ?? 0) > POLICY_MAX_CHARS) {
    return { ok: false, reason: 'This story\'s app global policy is too long to send. Shorten it under Writing resources, or detach it in Story settings.' };
  }
  const autonomous = options.advance !== undefined;
  if (autonomous && !options.advance?.trim()) return { ok: false, reason: 'Set a Continue request in Custom prompts before using Continue.' };
  const pendingText = options.advance === undefined ? (input ?? '') : '';
  const pending = [pendingText, options.panelNote, story.sceneDirection?.text].filter(Boolean).join('\n');
  const { messages, history, appendUser, cast } = buildHistoryPrefix(story, settings, pending);
  if (!options.continue) showCurrentNotes(story, history, messages);
  const sceneSheets = selectSceneSheets(story, pending, cast?.active, history);
  const newest = autonomous ? continueRequest(story, options.advance)
    : options.continue ? story.prompts.continue : input === '' && options.panelNote ? '' : userText(story, input);
  // Extend adds to the latest reply instead of starting a turn, so it brings no lore of its own.
  const scan = options.continue ? '' : [pendingText, visibleProseOnly(story.turns.at(-1)?.narration ?? '')].join('\n');
  const triggered = isPackEnabled(story, 'codex')
    ? triggeredLoreEntries(story.codex, history, scan, protagonistNameOf(story))
    : { blocks: [], ids: [] };
  const lore = triggered.blocks;
  // Extend is already inside the passage. It and direct OOC requests cannot change the world, so they only carry the functions along.
  const ooc = /^\s*\[OOC:/i.test(pendingText);
  const catalogue = narratorCatalogue(story);
  const tools = options.continue || ooc ? [] : catalogue;
  appendUser([renderLore(lore), newest, options.panelNote ?? '', options.fate ? formatFateCue(options.fate) : '', castBlock(cast?.insert), castBlock(cast?.temporary),
    localRules(story, `${pending}\n${visibleProseOnly(history.at(-1)?.narration ?? '')}`),
    tools.length ? codexDirectory(story, scan) : '', tools.length ? lateCalls(story) : '', ...closingParts(story, sceneSheets, ooc, autonomous), callsFirst(tools, notesOn(story))].filter(Boolean).join('\n\n'));
  const done = finalizeChatBody(story, settings, messages, catalogue, !!tools.length);
  if (!done.ok) return done;
  return {
    ok: true,
    body: done.body,
    ...(tools.length ? { toolScan: scan } : {}),
    ...(cast ? { castReport: cast.report } : {}),
    ...(cast?.refs.length ? { castRefs: cast.refs } : {}),
    ...(story.sheets?.settings.enabled ? { sceneSheets } : {}),
    ...(lore.length ? { lore } : {}),
    ...(triggered.ids.length ? { triggeredCodexIds: triggered.ids } : {}),
  };
}

/**
 * Turns the request of a turn into its Retry+: the reply being rewritten goes back as the narrator's own message, then the
 * guidance. Everything before stays byte-identical to the original request. Without a reply to rewrite (it was erased),
 * the guidance is one more direction next to the player's input. The calls of that reply were undone with it, so they travel too.
 */
export function guidedRetry(story: Story, body: ChatBody, old: Pick<Turn, 'narration' | 'receipts' | 'sceneCast'>, guidance: string): ChatBody {
  const reply = notesOn(story) ? retryNotes(old.narration, reportsCast(story) ? castLine(story, old.sceneCast) : '') : visibleProseOnly(old.narration);
  if (!reply.trim()) {
    const last = body.messages.at(-1) as ChatMessage;
    return { ...body, messages: [...body.messages.slice(0, -1), { ...last, content: `${last.content ?? ''}\n\n[${guidance}]` }] };
  }
  const tools = callableTools(body);
  const functions = tools.length ? undoneCalls(old.receipts) : '';
  const template = story.prompts.retry;
  const inline = template.includes('{{functions}}');
  const request = [render(template, { guidance, functions }).replace(/\n{2,}/g, '\n').trim(),
    functions && !inline ? `[${functions}]` : '', callsFirst(tools, notesOn(story))].filter(Boolean).join('\n\n');
  return { ...body, messages: [...body.messages,
    { role: 'assistant', content: reply }, { role: 'user', content: request }] };
}

/** Volatile sheets/results do not change this hash; model, system rules, catalogue and choice do. */
export function prefixHash(body: ChatBody): string {
  const sys = body.messages[0];
  return fnv1a(JSON.stringify({ model: body.model, system: sys && sys.role === 'system' ? sys.content : null, tools: body.tools, tool_choice: body.tool_choice }));
}

/** Where `body` first departs from `prev`, in cache order. "identical" when byte-equal. */
export function firstDiff(prev: ChatBody, body: ChatBody): string {
  if (prev.model !== body.model) return 'model';
  const n = Math.max(prev.messages.length, body.messages.length);
  for (let i = 0; i < n; i++) {
    if (i === 1) {
      if (JSON.stringify(prev.tools) !== JSON.stringify(body.tools)) return 'tools';
      if (prev.tool_choice !== body.tool_choice) return 'tool_choice';
    }
    const a = prev.messages[i];
    const b = body.messages[i];
    if (!a || !b) return `messages[${i}] (${a ? 'removed' : 'added'})`;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (a.role !== b.role) return `messages[${i}].role`;
    if (JSON.stringify(a.content) === JSON.stringify(b.content)) {
      const field = [...new Set([...Object.keys(a), ...Object.keys(b)])].find((k) =>
        JSON.stringify(Reflect.get(a, k)) !== JSON.stringify(Reflect.get(b, k)));
      return `messages[${i}].${field ?? b.role}`;
    }
    const ac = typeof a.content === 'string' ? a.content : JSON.stringify(a.content) ?? '';
    const bc = typeof b.content === 'string' ? b.content : JSON.stringify(b.content) ?? '';
    let c = 0;
    while (c < ac.length && c < bc.length && ac[c] === bc[c]) c++;
    return `messages[${i}].${b.role} content @${c}`;
  }
  return [...new Set([...Object.keys(prev), ...Object.keys(body)])].find((k) =>
    JSON.stringify(Reflect.get(prev, k)) !== JSON.stringify(Reflect.get(body, k))) ?? 'identical';
}

export const estimateTokens = (s: string): number => Math.ceil(s.length / 4);

/** Live turns (not yet in a chapter) rendered as plain text for the summary prompt. */
export function summaryTurnsText(story: Story, from: number = liveFrom(story), to: number = story.turns.length): string {
  return story.turns
    .slice(from, to)
    .map((t, i) => {
      const director = t.kind === 'action' && t.input ? ` Director: ${t.input}` : '';
      const prose = visibleProseOnly(t.narration);
      const narration = prose ? `${director ? '\n' : ' '}Narration: ${prose}` : '';
      return `[${from + i + 1}]${director}${narration}`;
    })
    .join('\n\n');
}

/** Summary of every live turn with the narration model, for diagnostics scripts. Chapter packaging uses chapters.ts. */
export function buildSummaryRequest(story: Story, settings: Settings): BuildResult {
  const model = settings.model.trim();
  if (!model) return { ok: false, reason: 'Set a model ID in Settings first.' };
  const from = liveFrom(story);
  const count = story.turns.length - from;
  if (count <= 0) return { ok: false, reason: 'There are no new turns to summarize.' };
  const vars = { turns: summaryTurnsText(story), fromTurn: String(from + 1), toTurn: String(story.turns.length), maxWords: String(Math.round(count * 15)), previousChapter: '(none)' };
  const body: ChatBody = { model, messages: [{ role: 'user', content: render(story.prompts.summary, vars) }] };
  const max = settings.maxTokens.trim();
  if (max !== '' && Number.isInteger(Number(max)) && Number(max) > 0) body.max_tokens = Number(max);
  if (settings.includeUsage) body.include_usage = true;
  return { ok: true, body };
}
