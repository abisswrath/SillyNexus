---
name: sillynexus-story-authoring
description: Authors and updates importable SillyNexus v3 stories (v2 still accepted) from the user's material, including the ten Expansion Packs, Dynamic Cast, structured character sheets, narrator tools, local rules, Codex, writing prompts, openings and artwork.
---

# SillyNexus Story Authoring Skill

Use this guide to deliver a playable SillyNexus story in the language the user wants. Download the matching **JSON schema**, **Example story** and **Example package** from *Library → Writing resources → Write a story with another AI*. The schema lists the fields you can author; the importer also checks references and combinations. `example.story.json` shows a version 3 story with prior history, configured packs, Dynamic Cast profiles, structured records and local rules; `example-package.zip` supplies its referenced artwork. For a first message or a choice of first messages instead, use the complete examples in section 9.

**Deliverable:** use an ordinary ZIP (stored or deflated entries, no encryption or multi-volume, UTF-8 names). Put `story.json` (format `sillynexus.story`, numeric `version: 3`; version 2 files are still imported with their earlier behavior) at the root or inside one top-level folder, with all referenced image files relative to it. For example: `zip -r story.zip story.json images/`. If the story needs **no images**, a single `.json` file is also importable. A JSON file that references images needs its ZIP. Neither format is an encrypted save or a way to install code.

## 1. Purpose

SillyNexus is a roleplay theatre: the user directs a protagonist and a narrator model writes the story, with character profiles and reference text. You produce a creator template with `format: "sillynexus.story"` from material the user gave you; the user reviews it, chooses storage protection and plays it. It is not an encrypted backup. The app's interface is English; write the story itself in the language the user wants.

**Prefer the lightweight architecture.** A good package is mostly:

- the story **premise**, and optionally a fixed first message (`opening`), selectable first messages (`openings`), or imported history (`turns`);
- **character profiles** with covers;
- rules and abilities as text; optional starting values in text character sheets (`cast[].sheet`);
- **codex** entries for lore and rules;
- character and scene **images**;
- narrative **prompts**, **play** preferences and, in version 3, **Expansion Pack** switches, **Dynamic Cast** settings, per-character **context** and **local rules**.

**What travels with the story:** prose, openings, profiles, codex, art, the listed prompts, play preferences, and (version 3) pack switches, Dynamic Cast settings, character context, gameplay records and their sending rules, local rules and writing customization. **What stays with the player:** credentials, model routing/reasoning, storage protection, app global policy, history limits, presentation and chapter contents. A Codex entry about a quest or an inventory is reference text, not a mechanical balance. Do not invent top-level clocks, flags or relationship meters. The retired `world`, `relationships`, `scene.situation`, `scene.location` and legacy tools configuration are ignored on import with a warning.

## 2. Rules of engagement

- Work only from material the user provides, owns or has permission to use. Never ask for logins, API keys, passwords (including story passwords) or endpoints. Do not copy proprietary platform code, default prompts or assets.
- **Source vs invention:** copy facts, names, voice and history from the source faithfully. Fill gaps only when the story needs it, keep inventions small, and list them for the user afterwards in chat (not in the JSON). Never invent mechanics, stats or trackers that the original story does not have.
- Never embed base64 or data: URLs and never fetch URLs. Every image is a real file inside the package (section 10). Never ship placeholders: if you cannot produce or obtain an image the user may use, say so instead of importing an empty slot.
- Return a real downloadable `<short-title>.zip` (or `<short-title>.json` for a deliberately image-free story). The manifest contains only the JSON object: no Markdown fences, comments, trailing commas or explanations. If you cannot deliver a file, say so; do not claim that a snippet is an importable ZIP.

## 3. Workflow

1. Read the source. Identify the premise, protagonist, cast, setting, tone, rules, stats, history and any prompts the user wants kept.
2. Choose one starting format (section 9). Put stable facts in the premise or Codex, voice and motivation in profiles, current values in `cast[].sheetRecords` (section 8), and writing style in `writing`. Never use the retired `rpg` or `tools`.
3. Build the minimal document, then add only sections the source supports, keeping in mind what each costs per reply. Decide the packs (section 6) and whether characters need Dynamic Cast context (section 8).
4. Include every referenced image (section 10); for a new story each non-player cast member needs a real cover.
5. Run the checklist (section 13). Deliver the ZIP, or the standalone JSON for an image-free story.
6. In chat, give the user the import steps (section 12), your inventions, anything you could not carry over and a short handoff: packs enabled, custom writing blocks, models that might incur extra calls, one trigger to try, and the fields intentionally kept out of context.

### Faithful conversion

Preserve the source: characters, personalities, setting, narrative tone, plot and established history, rules, stats and inventory (as text), codex and lore, media and custom prompts.

- Important relationships are written naturally, in the profiles (`personality`, `notes`), in the premise, or in a codex entry. There is no relationship tracker.
- Do not turn every narrative event into a persistent record. Narration already holds what happened; history goes in `opening` or `turns`, and long earlier history goes in the premise or a codex entry.
- Do not add dice, stats, levels, quests or clocks that the original lacks.
- If the source relies on something SillyNexus cannot do (scripts, macros other than `{{user}}` and `{{char}}`, regex or recursive lorebook rules), convert its *intent* into plain text (prompts, codex, profiles) and tell the user what was not carried over.

## 4. Document shape and limits

```json
{ "format": "sillynexus.story", "version": 3, "story": { "title": "…", "premise": "…" } }
```

The outer object requires `format`, `version` and `story`; its optional `$schema` string (≤200) is for editors. Inside `story`, only `title` and `premise` are required. Unknown fields are rejected except for specifically retired inputs. Use `story.schema.json` (JSON Schema draft 2020-12) for exact types and limits. Do **not** include endpoints, API keys, passwords, runtime IDs, usage, costs, snapshots, alternatives from a save, chapters, reasoning or provider settings, or function code. Write new stories as **version 3**. The schema accepts versions 2 and 3; a version 2 document keeps its earlier behavior (no Expansion Pack switches, Dynamic Cast, narrator guide or other fields marked *version 3* below, which are **rejected** in version 2). Legacy v1 text imports are a compatibility path, not a way to use old image placeholders. Any other `version` is rejected.

**Version 3 defaults.** A new version 3 story has **Dynamic Cast on** and `narratorGuide` **true** unless it opts out (`packs.dynamicCast: false`, `narratorGuide: false`). Version 1 and 2 stories behave as before when those fields are absent. Settings you omit take the app defaults listed here.

| Field | Contents and limits |
|---|---|
| `title`, `premise` | Nonblank strings: title 1..200, premise 1..20000. Write the persistent setup in `premise`, not the text of every possible opening. |
| `opening` | string ≤100000; the first narration, shown immediately. Use only one of `opening`, `openings` or `turns` (section 9). |
| `openings` | 1..20 starting scenarios to choose from. Each has a `title` (1..80), a `narration` (1..100000), and optionally `scene` and `present` (section 9). |
| `prompts` | Only the package-editable templates in section 6; each is a string ≤20000. Do not put runtime mechanics templates here. |
| `writing` | *Version 3.* `{ system?, storyteller? }`, each `{ mode: "append"\|"replace", text: 1..20000 }`. Customizes only the System and Storyteller prompts (section 6). |
| `packs` | *Version 3.* Optional partial map of the ten Expansion Pack switches: `memory`, `codex`, `dynamicCast`, `sheets`, `menus`, `theatre`, `notes`, `functions`, `narratorTools`, `impersonate` (booleans; section 6). |
| `dynamicCast` | *Version 3.* `matchNames`, `reinject`, `prepare` (booleans, default true), `keepTurns` (0..20, default 3), `maxPrepare` (0..5, default 2), `budgetTokens` (0..64000, default 0 = unlimited, counted per new request), `delivery` (`history` default or `temporary`) (section 8). |
| `narratorGuide` | *Version 3.* Boolean, default true: whether the narrator receives the app's short built-in guide on using the cast, sheets and notes. It is separate from the Storyteller prompt; do not restate it there (section 6). |
| `localRules` | *Version 3.* ≤32 `{ name 1..100, text 1..4000, keywords?, negativeKeywords? }`: narrative rules, never code (section 6). |
| `coreMemories` | *Version 3.* ≤16 short pinned memory lines (≤300 chars each) that survive chapter and Part compression intact under `### Core memories`. |
| `scene` | `time`: `dusk`/`night`/`dawn`/`storm`; `scenery`: `harbor`/`woods`/`rooftops`/`hall`. Unknown sky words (≤40) warn and fall back. `background` (≤80) and `foreground` (≤120) must resolve to labels in their own galleries (labels themselves ≤80), not paths or cast names; omit for no selected image. This is visual setup, not narration context: put plot-relevant details in the prose. |
| `cast` | ≤40 characters (sections 7 and 8). Each cast entry may include `sheetRecords` (v3) or a compatible `sheet` string, plus `sheetOptions` and `context` (v3). |
| `turns` | 1..2000 history items `{kind?: "opening"\|"action", input?: ≤20000, narration: 1..100000}`; omit rather than sending `[]`. No runtime `continue` kind in a package (section 9). |
| `codex` | As many `{slug ≤60, title, description, content, category, writable, origin author/ai, pinned, revealed, keywords}` as the world needs, plus `callWhen` and the other version 3 flags in section 8. No limit on entries, texts or words; categories: lore, character, location, faction, item, event, rule, record, quest, creature, ability, and (version 3) achievement |
| `play` | model ≤200, temperature ≤10 chars, `topP` (version 3: 0.01..1), `minP` (version 3: 0..1), maxTokens ≤10 chars, perspective first/second/third, tense present/past, language ≤60 chars, protagonistControl directed/own/free/player, `continueControl` (version 3: protagonist/world), `framing` (version 3: fiction/simulation/novel/roleplay/unframed), `antiSlop` (version 3: 0..3), `prose` (version 3: 0..3), `flavor` (version 3: neutral/expressive/cinematic/gritty), `friction` (version 3: 0..3), `earnedRomance` (version 3), `tonalStability` (version 3: adaptive/lighthearted/steady), `profilesAsFloor` (version 3), `conciseReasoning` (version 3), `minimalReminder` (version 3), `compactCore` (version 3), `notesMode` (version 3: after/plan), `fateRoll` (version 3), `stylePrompts` (version 3: per-option prompt overrides ≤4000 chars), responseLength auto/short/medium/long or a number/range such as `4` or `3-6`, streaming, `notes`, `menus` (`enabled`, `off`, `uses`, `custom`), `sheets` (`enabled`, `updates`, `every`, `others`, `narrate`; version 3 adds `model`, `temperature`, `maxTokens`), `media` `{enabled, model ≤200, prompt ≤20000, turnTemplate ≤10000, maxOutputTokens (version 3)}` (section 11) |
| `memory` | Optional chapter summary preferences: `auto` (automatic background chapters, default true on new imports), `chapterTurns` (5..100), `reservedTurns` (5..100 newest turns kept word-for-word, default 20), `compression` (`high` / `medium` / `detailed`), `customMaxWords` (optional 100..6000 chapter word budget override), `suggestCodex` (propose unpinned codex entries when a chapter closes); version 3 adds `model` (≤200) and `maxTokens` (string ≤10) for the summary requests. |
| `cover`, `coverPrompt` | Optional story cover file path (1..240); optional art prompt (≤2000) documents how it was made but is not saved. |
| `backgrounds` | ≤200 `{label ≤80, image path, prompt? ≤2000}` (section 10) |
| `foregrounds` | ≤200 `{label ≤80, image path, character? ≤120, prompt? ≤2000}` (section 10) |

Each `cast` member has `name` (required, ≤120), `role` (≤200), `appearance` and `personality` (≤2000 each), `notes` (≤4000), `present` and `isPlayer` (booleans), `hue` (number 0..360), `cover` (image path 1..240) and `coverPrompt` (≤2000). A cover is required for every non-player character and optional for the protagonist. `sheetOptions` configures the character's gameplay records and `context` configures Dynamic Cast (both version 3). Do **not** generate `expressions`, standalone inventory or spell arrays, or an object-valued `sheet`. Use `sheetRecords` for structured starting values.

Limits are enforced: oversized values cause an import error, never silent truncation. Text limits count UTF-16 code units (an emoji counts as 2). Split or shorten long text yourself, keeping the most important facts.

## 5. What reaches the model, and what it costs

By default each generated passage makes **one narration request without functions**. Native calls are opt-in (section 6). Picking an authored opening needs **zero** requests to supply the prose. Dynamic Cast, field rules and notes preparation are local selections, not extra calls. Sheet AI, visual selection, chapter summaries and requested action suggestions can make separate requests. The narrator receives:

1. **Stable prefix (system message):**
   1. `prompts.system`: universal principles. When notes are on, `prompts.notes` follows.
   2. `prompts.narrator`: the **Storyteller prompt** in the app, your story's voice and style, followed by `prompts.avoid`.
   3. `prompts.control`: narrative preferences filled from `play`, then (when on) the app's **narrator guide** and the always-applicable **local rules** (section 6).
   4. Menu instructions if enabled, then the story context (`prompts.context`: title and premise).
   5. Character profiles (`prompts.characters`). With Dynamic Cast on, only the fields each character's `context` selects are sent, and later details join the newest messages as the scene calls for them (section 8); with it off, every non-private base profile is sent as before.
   6. Pinned Codex entries, except editable LIVE pins while Narrator Tools is enabled (section 8).
   7. When sheets are on: instructions for reading them, not their changing values.
   8. Frozen chapters (`prompts.memory`, created during play). The player's optional global policy comes last and is never authored in the package.

   Identical prefixes may qualify for caching; actual hits, prices and thresholds depend on the provider. Changing prompts, tools or chapter memory can break reuse from the first changed part.
2. **History:** the player's input wrapped in `prompts.turn`, an opening request, or the saved Continue direction, followed by that turn's selected visible narration (section 9). A keyword Codex entry or on-demand character reference can travel with that turn. Previous reasoning, private plans and old copies of sheet values do not.
3. **Newest message:** current input and any newly triggered references, panel actions, conditional local rules, the optional Codex directory, LIVE pins and pinned-Codex changes, the selected **current** sheet values, temporary scene direction, `prompts.reminder` and, if enabled, the narrator's latest private plan.
4. **Within this passage only:** the app appends native assistant calls, the available provider reasoning and a result per call ID, without rebuilding the original prefix. These exchanges are not added to future turns. The provider decides what reasoning and cached tokens it can reuse. The Inspector shows the actual rounds and their reported costs.

Editing a profile invalidates its old reference. Past narration, authored openings and chapter summaries are historical text, not prompt versions; they are not rewritten. A cached profile still occupies context. A shorter request can cost **more** if new details replace cheap cache reads. **Inspect request → Character context** compares approximate character tokens and catalogue scenarios, not guaranteed savings. Actual usage depends on the model, route, cache reads and writes.

### Where each kind of information lives

| Source of truth | Holds |
|---|---|
| Narration (history) | What was actually said and done, not the narrator's future plans. |
| Codex | Lore, rules and reference you pin. |
| Profiles | Personality, appearance, background and dialogue samples. Do not repeat these in the premise. |
| Character sheets | Stats, inventory and abilities only. Start with `cast[].sheetRecords`; a number printed by the narrator does not itself change the sheet. |

### Runtime caps (silent limits)

Keep authored content within these runtime bounds so nothing important is clipped or skipped silently:

- **Codex keyword triggers:** no limit. Every unpinned entry whose words are mentioned joins that message in full, so give common words only to entries that are worth their tokens. Pins and on-demand lookups are separate.
- **Narrator private `<notes>`:** only the newest `<notes>` block is fed back on the next turn, truncated to **`2,000`** characters (the default prompt asks for ≤100 words).
- **Sheet AI context:** scheduled updates batch up to **`5` turns**, targeting **`40,000` characters**. Reconcile pages through the entire playthrough in passages of up to **`40,000` characters**. When initializing the protagonist sheet, reconciling or building from story, `WORLD` holds the first **`8,000` characters** of the premise and every pinned `rule` Codex entry in full, and `PROFILES` is capped at **`5` characters × `1,200` characters** each. Put sheet-critical rules near the front of `premise` or in pinned `rule` entries.
- **Character Library summary preview:** `cast[].context.summary` accepts up to `600` characters for story play, but saving/importing a character into the reusable **Character Library** truncates its preview `summary` to **`280` characters**.
- **Menu template descriptions:** `play.menus.uses[*]` and `play.menus.custom[].use` are truncated to **`120` characters** at runtime (see section 11).

## 6. Prompts you can put in the package

Omit `prompts`, or individual keys, to keep the app defaults. An authored override replaces the template, not just its last paragraph. Keep its placeholders: missing required content prompts warnings; `turn` without `{{input}}` is rejected. An intentionally empty override generally omits that instruction; an empty `advance` prevents Continue. Never paste other platforms' proprietary prompts. App-only mechanics templates are listed separately in section 7.

**Which to override.** Leave `prompts.system` alone unless asked. New stories use the compact Storyteller preset by default; the full and compact presets are available in the app. Put permanent facts in the premise or codex. Override `prompts.narrator` only when you mean to supply the story's writing style in place of its default; in version 3, prefer `writing` (below) to add a short style note or to replace only the System or Storyteller prompt.

| Key | Sent | Placeholders |
|---|---|---|
| `system` | Start of the system message: universal principles. | — |
| `narrator` | System, after `system`: this story's voice, style and rules. | — |
| `avoid` | System, after `narrator`: phrases, words and habits the narrator avoids. Leave it out to follow the app's `play.antiSlop` slider (0..3, default 2 Balanced); a custom string overrides the slider, and an empty string sends nothing. | — |
| `control` | System: viewpoint, protagonist control, prose length, tone, System notices and the pace of player-led scenes. | `{{perspective}}` `{{protagonistControl}}` `{{responseLength}}` (text chosen by `play`) |
| `context` | System: story context. | `{{title}}` `{{premise}}` |
| `characters` | System: fixed identities and fields, or the ordinary base profiles with Dynamic Cast off. The app inserts on-demand details separately. | `{{profiles}}` |
| `turn` | Wraps every user input, in history and in the newest message. | `{{input}}` (**required**) |
| `opening` | When the user asks the narrator to open a story. It also stays in the history before the opening narration, so every later request repeats it. | — |
| `codex` | System, for fixed pins. Editable LIVE pins travel with the latest state when Narrator Tools is on. | `{{pinned}}` |
| `memory` | System, once chapters exist. | `{{chapters}}` |
| `state` | Newest message only; pinned-codex changes. They are appended even if a custom template omits their slot. | `{{codex}}`; legacy `{{cast}}` renders empty |
| `reminder` | Newest message only, after the state. The default repeats the selected paragraph budget close to the action. | Optional: `{{paragraphRange}}`, `{{paragraphMax}}`, `{{previousOverrun}}` (a count when the previous generated passage exceeded this maximum; empty otherwise) |
| `summary` | Separate request when SillyNexus packages turns into a chapter (Balanced level). | `{{turns}}`, `{{fromTurn}}`, `{{toTurn}}`, `{{maxWords}}`, `{{earlierMemory}}` |
| `summaryHigh` | Same, for the High compression level. | same as `summary` |
| `summaryDetailed` | Same, for the Detailed level. | same as `summary` |
| `summaryExtras` | Appended to chapter summary requests to return title, open threads and codex suggestions in the same call. | `{{threads}}`, `{{knownLore}}` |
| `summaryArc` | Folds 5 loose chapters into one Part summary (turns `{{fromTurn}}`–`{{toTurn}}`). | `{{fromTurn}}`, `{{toTurn}}`, `{{maxWords}}`, `{{chapters}}` |
| `summaryGuidance` | Appended when the user rewrites a chapter or Part with direction. | `{{guidance}}` |
| `advance` | Composer **Continue**: a separate turn governed by `play.continueControl`. This instruction, not the editor draft, stays with the turn in history and Retry. | — |
| `impersonate` | Composer **Impersonate**: dedicated protagonist-coach system instructions asking for 3 editable suggestions using only the protagonist/scene context and the last 3 turns, without adding a turn. | — |
| `continue` | Inline **Extend**: append to the current reply without starting another turn. Existing packages keep their extension instruction. | — |
| `retry` | **Retry+**: sent right after the reply it rewrites, so the scene stays and only the user's guidance changes it. | `{{guidance}}` |
| `notes` | System, when Narrator's notes are on: asks for a short private plan (`<notes>…</notes>` including a `Now:` line). | — |
| `notesTurn` | Newest message only, carrying the previous turn's private note back to the narrator. | `{{notes}}` |
| `menus` | System, when game-style menus are on: lists available `[template]` cards (`[status]`, `[quest]`, `[inventory]`, etc.). | `{{templates}}` |
| `sheets` | System, when character sheets are on: explains how the narrator reads them. | — |
| `sheetsTurn` | Newest message only, carrying selected sections and lines (protagonist first). No aggregate text cap. | `{{sheets}}` |
| `panelNarrated` | Appended to the user message when protagonist panel changes should be narrated. | `{{name}}`, `{{changes}}` |
| `panelSettled` | Appended to the user message when protagonist panel changes are already settled off-screen. | `{{name}}`, `{{changes}}` |
| `sheetUpdate` | System prompt for the separate Sheet AI, shared by scheduled, manual, narrator-requested and Reconcile passes. Keep custom text to story-specific tracking scope only—do not repeat edit syntax or examples (the app always appends them). | `{{sections}}`, `{{name}}`, `{{maxNew}}` |
| `sheetUpdateTurn` | User prompt for the background Sheet AI. | `{{memory}}`, `{{world}}`, `{{sheets}}`, `{{profiles}}`, `{{recorded}}`, `{{passage}}` |

**Keep the two formats separate.** The narrator writes prose and optional display cards. Sheet AI reads visible events and returns plain sheet edits, not cards. Do not tell either model to copy the other's syntax. When the corresponding pack is on, the app supplies the format rules even with custom writing prompts. For `prompts.sheetUpdate`, the app **always appends** its own `SHEET_FORMAT`, menu-value rule, worked `## Character name / Vitals: / Inventory:` example, and `+` / `-` / `!` / 300-character edit syntax (~500 tokens)—never repeat those rules or invent a second example when customizing `sheetUpdate`, or you will waste tokens and risk contradictory instructions. It also fills in missing template IDs, section names, protagonist and new-sheet limit. A nonempty `sheetsTurn` without `{{sheets}}` still receives the selected fields; an intentionally blank one omits that block. `sheetUpdateTurn` requires `{{passage}}`; the app supplies missing selected sheets and already-recorded changes separately. Keep the placeholders to control placement.

**Where `{{user}}` and `{{char}}` expand (and where they do not).** `{{user}}` becomes the protagonist's name in `premise`, authored `opening` / `openings[].narration`, Codex `title`, `content` and `callWhen`, and the profile texts of `cast[]` (`role`, `appearance`, `personality`, `notes`, `context.summary` and `context.fields[].text`). Without a named protagonist it becomes `you`, and `{{user}}'s` becomes `your`; with `play.perspective` set to `third`, the premise, openings and profiles say `the protagonist` instead. `{{char}}` is the character itself in those profile texts, and the only non-player character in the premise and openings; with a larger cast, or in the Codex, write the name. Neither is expanded in `prompts.*` (`system`, `narrator`, `reminder`, `avoid`, `control`, etc.), `story.writing`, `story.localRules`, `keywords`, titles of openings or `cast[].sheet`: there they reach the model literally, so use `"the protagonist"`, `"you"` or the character's name.

**Narrator's notes** (`play.notes`, default on for new imports) ask the narrator to close each reply with `<notes>…</notes>` including a `Now:` line; the reader hides it, and `prompts.notesTurn` feeds only the newest one back (`{{notes}}`). Do not write prompts that ask for notes, hidden blocks or plans of their own.

The image picker has its own prompts (section 10).

### Expansion Packs (`packs`, version 3)

`story.packs` is an optional partial map of ten on/off switches; omit a key to keep the app's default for it (for a version 3 story that is **on for `dynamicCast`** and **off for `narratorTools`**). It holds only booleans: no credentials, runtime IDs or executable content. The importer applies each authored switch with the same function as the in-app Expansion Packs panel, so the underlying setting follows it and turning a pack **off keeps its stored data and settings**.

| Pack | When on | Setting it follows |
|---|---|---|
| `memory` | Chapter summaries (section 5). | `memory.auto`. An authored `memory.auto: false` (manual schedule) is kept when `memory` is true. |
| `codex` | Pinned and keyword-triggered codex entries reach the narrator (section 8). | — |
| `dynamicCast` | Context-aware character profiles (section 8). | `dynamicCast`, `cast[].context` |
| `sheets` | Character stats, inventory and abilities are tracked and sent (section 8). | `play.sheets.enabled` |
| `menus` | Game-style menus (`prompts.menus`). | `play.menus.enabled`; menu choices are kept when off |
| `theatre` | The AI background and foreground picker (section 10). | `play.media.enabled` |
| `notes` | The narrator's private notes. Dynamic Cast preparation needs them (section 8). | `play.notes` |
| `functions` | Text-only local rules (below). Does not grant the narrator tools, dice or database access. | — |
| `narratorTools` | Native dice, plus on-demand lookup and LIVE edits when `codex` is also on. Requires a tool-capable narrator. | — |
| `impersonate` | Composer **Impersonate** suggestions. | — |

If a switch disagrees with the setting it controls (for example `packs.menus: false` with `play.menus.enabled: true`), the switch wins and the importer warns. Keep the two consistent.

**Defaults on a new v3 import:** Memory is automatic unless configured otherwise. Codex, Dynamic Cast, notes, menus, the picker and Impersonate start on; Sheets starts on when supplied with character records unless explicitly disabled. Functions and Narrator Tools start off. For an image-free story set `packs.theatre` to `false`. For an exact setup include all ten switches, as in the example. The in-app presets are starting points, not extra package fields.

### Native tools before narration (version 3)

Enable these only when requested. The following is a **fragment inside `story`**, not a complete file:

```json
{
  "packs": { "narratorTools": true, "codex": true, "sheets": true },
  "play": { "sheets": { "enabled": true, "updates": "narrator" } },
  "codex": [
    { "title": "Harbor charter", "slug": "charter", "callWhen": "Someone disputes a toll", "content": "Rescue vessels are exempt." },
    { "title": "Toll ledger", "slug": "tolls", "pinned": true, "writable": true, "content": "No outstanding fees." }
  ]
}
```

`packs.narratorTools` gives the narrator `roll_dice` for uncertain checks and, with Codex on, `read_codex` and `update_codex`. Sheet functions are independent of this switch. Choose **one** `play.sheets.updates` mode:

- `"narrator"` offers `sheet_ai`. The narrator names only affected `characters` and describes confirmed `changes` for a **separate model request** before writing. An affected character can be off scene. Only the targeted AI-enabled sheets are included. The auxiliary model never receives the full roster merely because the narrator called it.
- `"direct"` offers `update_sheets` (edit, add or remove rows), `create_character_sheet` and `read_character_sheet` instead. Use `"play": { "sheets": { "enabled": true, "updates": "direct" } }` and enable `packs.sheets`. The narrator edits existing records without a separate updater or scheduled pass. Keep the initial values in `sheetRecords`. A turn needs one narration request without a change, two with one batch, one more per correction, and **zero** Sheet AI requests. Other tools and the media picker are separate.

The following shows a **runtime call argument**, not a field to include in a package. Rows carry final values, never a delta. One call can hold rows of several characters.

```json
{
  "changes": [
    { "character": "Iria", "section": "Vitals", "line": "MP: 118/120" },
    { "character": "Kuro", "section": "Inventory", "line": "Vial x2" }
  ]
}
```

Use `remove: true` and the bare field name to remove a whole row. Every row is saved independently: one that is ambiguous, unavailable, locked or not permitted returns the exact reason and its current value while the others are kept, and the narrator can correct it. The continuation keeps the original history and appends only the final visible changed rows, which supersede the earlier ones. Neither tool runs during or after prose, and neither mode schedules an after-reply update.

With `play.sheets.others: true`, `direct` offers `create_character_sheet` with a name and rows, and `sheet_ai` accepts `"create": ["Kuro"]`, for a recurring NPC without a sheet. They supply confirmed initial values, not plans or a biography. A unique profile or alias is linked automatically; a new NPC can also have a standalone sheet. The app rejects duplicate sheets, excluded characters and dormant profiles. With `others: false` neither is offered. This permission does not grant presence, activate a profile or override a field rule.

Calls are optional and native. Each answer is either calls or the passage: the calls run, the narrator is asked again with the results, and then it writes, including `<plan>` and `<notes>`. Do not author tool schemas, trigger scripts, reasoning, receipts or fake calls in prompts or openings. There is no quota on corrections, only a backstop against an endless loop. Repeated identical rolls are rejected. Failed operations return feedback. Text before a call is treated as a draft; a finished passage followed by calls is kept and those calls are offered again next turn. A stopped or failed turn discards staged outcomes; billed requests still count. Extend, direct OOC questions and Impersonate have no tools.

### Local rules (`localRules`, version 3)

Up to 32 narrative rules `{ name 1..100, text 1..4000, keywords?, negativeKeywords? }` (up to 32 words of ≤120 characters each; names unique, case-insensitively). They are plain text guidance, never executable and never callable by the narrator, and are sent **only while the `functions` pack is on**; the importer warns when rules are saved with it off. A rule without keywords always applies. A rule with keywords applies to the newest message when a keyword matches the pending player input or the latest visible narration, and any matching `negativeKeywords` blocks it. Legacy `tools` and `rpg` stay inert and are not a way to write rules.

### Customizing the System or Storyteller (`writing`, version 3)

Use `story.writing` to add to, or replace, **only** the System prompt (`system`) or the Storyteller prompt (`storyteller`), without writing a whole `prompts` template. Each part is `{ "mode": "append" | "replace", "text": … }` (1..20000). `append` adds your text after the app's current default for that prompt; `replace` uses your text instead of it. It is applied at import to `story.prompts.system` and `story.prompts.narrator` and nothing else. The result is an ordinary saved prompt that the player can keep editing. The import dialog shows the resulting System and Storyteller blocks on their own before the player confirms, and lets them edit each one or reset it to the package or the app default, so keep these texts self-contained and readable.

```text
"writing": { "storyteller": { "mode": "append", "text": "Keep scenes short; end each on a concrete detail." } }
```

Rules for this fragment:

- Do not also set `prompts.system` / `prompts.narrator` for the same target: that is **rejected**. Setting the other prompt there is fine.
- Prefer `append`. `replace` discards that block's defaults and the importer warns. It does not replace the app's play settings, pack instructions, global policy or other templates.
- Write voice, style and world conventions only. Do not restate what the app already controls: play mode and style (`play`: perspective, tense, protagonist control, response length), menus, `<notes>`, sheets, functions, the narrator guide or its examples. The importer warns when your text mentions them, because it is likely to conflict.
- Leave `writing` out when the default voice is enough; do not use it for premise, lore or rules (use the premise, profiles or codex).

**Conflict check:** “Write in third person, always give exactly five paragraphs, update the inventory, and print a quest menu” mixes unrelated settings. Use `play.perspective`, `play.responseLength`, `play.sheets` and `play.menus` for those choices. A useful `writing.storyteller.text` is “Give each witness a different rhythm. Convey tension through what they avoid saying.” Leave `prompts.control`, `prompts.notes`, `prompts.sheets`, `prompts.menus` and the rest of the app templates alone unless the player explicitly wants a template change.

**Pace, tone and endings.** Give the player the action they chose and its immediate consequence. Arriving at the guild can put an offer on the table; accepting it, buying supplies and leaving are separate decisions unless the player asked for that sequence. Leave an answerable moment in the fiction, not an options menu. More paragraphs mean more detail, not more plot. In a romantic or intimate exchange, let a gesture or line carry into another turn instead of summarizing the encounter. Respect a pause, a boundary or a natural change of subject without requiring the player to type an end command. The default tone follows the premise and the moment: plain in everyday scenes, epic when the stakes earn it, never edgy by default. To give a story a set tone (for example anime or noir), write it in `prompts.narrator` or the premise; keep a custom `control` only if you also keep its pacing rules.

**How replies display.** The reader renders a small Markdown subset in every reply, so the storyteller prompt may ask for it:

- `**bold**`, `*italic*`, `***both***`, `~~strike~~`, `` `chips` `` for short tags such as skill names, dialogue in "…" (highlighted), `#` to `######` headings, `---` scene breaks, `- ` and `1. ` lists, and backslash escapes.
- **In-world System notices:** start with the scene, not a routine date, location or status sheet. In a world with a System, put a compact notice **where a confirmed change happens**, including at the first beat only if something there calls for it. No change or request for a readout means no notice. Group the consequences of one event (XP and the level it unlocks); a later, separate event gets a new notice in the same reply. State the mechanical facts in the notice **instead of** restating them in prose; use prose for action and reaction. Do not invent values or events to fill a panel.
- **Panel markup:** consecutive `>` lines form a panel. Use a `### Heading` or bold title, `**Label:** value` rows, `> - ` list items and `>>` for a nested section. Separate distinct notices with the narration that occurs between them. For example, in a story that has established the following rewards:

  ```
  The last brass pin clicks into place.

  > ### Level up
  > **XP:** +20 · **Level:** 3 → 4

  On the far side of the door, the archivist guides your hand through a new sign.

  > ### Skill learned
  > **Skill:** `Read Seal` · **Effect:** Recognize the maker's mark.
  ```
- **Panels are narration, not functions.** A fictional `>` status panel does not change a stat. The app separately records Sheet AI changes below a reply. Do not have the narrator output fake receipts, JSON or a second inventory display.
- Avoid contradicting the timing rule in `prompts.narrator`, `prompts.reminder`, or a pinned codex entry with “begin every reply with a status panel.” A fixed `opening` is displayed verbatim, not generated: remove any boilerplate panel there too. `<t>` changes font size, not the position or number of notices.
- **Compact replies:** `<t>` makes the rest of the reply, or the part up to `</t>`, read smaller. The size is the user's "Compact replies (<t>)" setting.
- **Not rendered inside narration:** Markdown tables, code blocks, links, images and HTML other than `<t>`. Use panel rows in prose; this restriction does not apply to the app's own result tables.

## 7. Plain roleplay, optional tracking and old packages

For pure prose leave Sheets, Functions and Narrator Tools off. To track changing values, put *“Lamp oil costs 5 Marks”* in a rule, give the hero a `sheet` with `Resources:\nMarks: 6` and put stock on the merchant's sheet. Use **Story settings → Systems → Character sheets** to choose the writer. Neither direct edits nor a separate Sheet AI is a transaction engine: do not promise that a payment, transfer, spell or reward will be verified or applied exactly once. The player can edit the sheet or undo a change.

**Turn boundaries:** **Extend** adds prose to the same reply. **Continue** starts a new turn without sending the draft. **Retry/Retry+** regenerate a version from the pre-turn state. Only the selected version supplies visible history, profile references and the latest private plan. The narrator gets current sheet values, never a series of old inventories.

**Legacy reference only.** Older documentation described “Sheets only” and “Sheets + DM functions”. Do not instruct the player to find those modes. The new `roll_dice` belongs to Narrator Tools. `create_sheet`, `edit_sheets`, `read_sheet` and `update_journal` remain retired. `packs.functions` enables narrative local rules, not those calls. The following historical prompt names and placeholders are **not valid keys in an authored package's `prompts`**:

| Retired key | Former purpose | Legacy placeholders |
|---|---|---|
| `mechanics` | Campaign rules | `{{rules}}` |
| `mechanicsTools`, `diceDm`, `diceRules`, `dicePlayer` | Dice instructions | `{{dice}}` |
| `mechanicsState` | Legacy state | `{{sheets}}` `{{others}}` `{{journal}}` |
| `mechanicsFinal` | Function limit | — |
| `mechanicsRolls` | Player rolls | `{{rolls}}` |
| `mechanicsRecord` | Historical results | `{{applied}}` `{{rejected}}` |

Older packages may carry `rpg`, `tools`, an object-valued `cast[].sheet`, `prompts.rpg`, `prompts.functionsFirst` or `prompts.finalRound`. These are **ignored with a warning** and retained only as inert legacy data. They do not initialize live sheets. A `sheet` written as **text** is the current format (section 8) and is not retired. New unrecognized fields such as `story.mechanics` are **rejected**, not quietly imported. Neither mechanism is an authoring shortcut.

Packages cannot install custom functions, scripts, plugins, regex scripts, macros, vector memory, group-chat engines, image-generation backends or connection profiles.

## 8. Cast and codex

**Cast:** `cast` can be omitted. If you include it, mark one character `isPlayer: true`; no player or several players in a nonempty cast produces a warning. Cast names must be distinct even after trimming and ignoring case. With default `play`, the user directs the protagonist and the narrator writes in second person. A protagonist can have a portrait, but cannot be the character link for a foreground. `present` sets initial presence (with Dynamic Cast it also selects the opening cast); it does not hide a profile from the narrator. Write character knowledge and important relationships in the relevant profiles or codex, not in a nonexistent relationship field.

**Player-supplied protagonist:** the player can keep one password-protected profile in **Stories → Saved protagonist**, then opt in to **Use my saved protagonist** when creating or importing a protected story. It supplies name, role, appearance, personality and notes; it adds a protagonist if none exists or replaces the designated player's profile without rewriting first messages, codex or artwork. For a story intended to work with different protagonists, prefer “you” to a fixed name in authored passages. This is a private choice in the app, not a JSON field. Never ask for the profile password or add it to a package.

### Dynamic Cast and character context (version 3)

With the `dynamicCast` pack on (the default for a new version 3 story), the app sends each character in layers instead of pasting every full profile into every request: a short identity line always (the name plus `context.summary`), `always` fields in that line, and the remaining details only when the scene calls for them. Without it, the cast is sent as before: all base fields (`role`, `appearance`, `personality`, `notes`) of every character, except that a `never` rule, a `dormant` mode and a `manual` character that is not switched on keep their privacy; extra `context.fields` stay dormant.

`story.dynamicCast` sets story-wide defaults. Omit any key to keep its default:

| Key | Default | Behavior |
|---|---|---|
| `matchNames` | `true` | Match full names, unambiguous first names and aliases, including aliases on linked, non-archived sheets when Sheets is enabled. If false, explicit keywords can still trigger profiles. |
| `keepTurns` | `3` | Look back 0..20 visible turns for mentions. Zero uses current input only for automatic matching. This is **not** a deletion timer. |
| `delivery` | `history` | Attach ordinary active details once to the triggering turn. Reuse them while that turn is sent. `temporary` sends relevant details at the end of each request instead, so they can disappear sooner. Conditional fields, manually activated profiles and preparations are temporary. |
| `reinject` | `true` | Once an anchor has left the actual history (e.g. a summary or shorter history window), a new mention can load it again. False permits the first insertion only for that unchanged profile. Does not limit temporary delivery. |
| `prepare` / `maxPrepare` | `true` / `2` | Allow the last private plan to request 0..5 possible next arrivals. Zero disables preparation. |
| `budgetTokens` | `0` | 0..64000 approximate new detail tokens per request; zero means unlimited. Direct matches and manually active profiles come first, then conditional fields, recent matches and finally preparations. A block that does not fit is skipped, not truncated. Identities, permanent fields, history and sheets are not limited by this budget. |

Each `cast[].context` is a `CharacterContext`:

| Key | Meaning |
|---|---|
| `summary` | ≤600 chars; always sent with the character's name. Keep it to one useful line. |
| `mode` | `permanent` (default for the protagonist; ordinary active details join the fixed roster), `auto` (default for others; use opening presence or mentions), `chapter` (match anywhere in the current live history window), `manual` (details only when `manualActive` is true) or `dormant` (omit the entire profile and linked sheet). |
| `manualActive` | Boolean, for `manual` characters. |
| `preload` | Boolean, default true: lets a `Prepare:` request from the narrator's notes (below) pre-load this character. `false` opts out. |
| `delivery` | `history` or `temporary`; overrides the story default for this character. |
| `keepTurns` | 0..20; overrides the story default. |
| `aliases` | ≤20 names of ≤80 characters (nicknames, titles) that count as a mention. |
| `keywords`, `negativeKeywords` | ≤32 words of ≤120 characters each. A keyword counts as a mention; a negative keyword blocks activation while it appears. |
| `rules` | `{ role?, appearance?, personality?, notes? }`: one rule per base profile field (below). |
| `fields` | ≤32 extra profile fields `{ label ≤80, text ≤20000, mode, enabled?, keywords?, negativeKeywords? }`; labels unique per character. |

A **field rule** is `{ mode, enabled?, keywords?, negativeKeywords? }` with `mode` one of `always` (in the fixed identity), `active` (with an active profile), `keyword` (on a keyword in the current input or latest visible reply, even without the character's name), `manual` (only when `enabled` is true) or `never`. `role` defaults to `always`; `appearance`, `personality` and `notes` default to `active`. `negativeKeywords` can suppress active or keyword fields. A character's blocking word prevents new matches, not a reference already in history. Use `never` or manual-off for secrets. Do not also put the secret in the public identity, premise, dialogue, pinned Codex or an already written summary. A context rule filters a source, not every occurrence of the same words.

**Activation** uses the pending player input and visible turns, never a private thought or a past reference block. **Preparation** is optional and needs the `notes` pack: the narrator may add one line `Prepare: Name; Other Name` (up to `maxPrepare` unambiguous full names or aliases) before any `Scene cast:` line. A preparation loads eligible `auto` or `chapter` details for the **next** request only. It does not set presence, leave a history anchor, wake a sheet, unlock a secret or trigger a Codex entry. The app removes the instruction from the ongoing plan. Do not write `Prepare:` lines into authored turns or prompts: `narratorGuide` supplies the explanation when enabled. Disabling the guide removes that explanation, not the separate preparation setting.

**Scene presence** is separate. With Sheets and Notes enabled, SillyNexus asks for a final line such as `Scene cast: ["Iria", "Kuro"]` in every narrated reply's `<notes>`, even if unchanged. The system message defines the format; the newest message supplies the starting roster and a closing reminder. These are built in even when `narratorGuide: false` or the story has custom prompts. Do not duplicate or translate the `Scene cast:` label in story prompts.

Only the last non-empty line of the final `<notes>` block in a completed response counts. Use a complete JSON list of NPCs physically present at the end, including silent characters. Omit the protagonist and anyone merely mentioned, remembered, writing a letter or being prepared. No line keeps the previous cast; `Scene cast: []` means no NPCs. The protagonist is ignored if listed. Unreadable lists and ambiguous names leave the last valid roster intact and appear in the Inspector.

Use exact names or unique aliases when possible. NPCs without a profile or sheet stay in the roster by name only. They do not block other arrivals or departures and never require creating records. If a unique match becomes available later, the app can use it while the NPC remains present. The app saves resolved IDs and unmatched names with the selected version before notes are truncated, and strips the line from forwarded notes. It never makes an extra call for the roster.

**Example character fragment** (supply the portrait in the ZIP):

```json
{
  "name": "Ada Vale", "role": "Ferrymaster", "cover": "images/ada.png",
  "personality": "Speaks in questions when nervous.",
  "context": {
    "mode": "auto", "summary": "Runs the night crossing.", "aliases": ["the ferrymaster"],
    "keywords": ["night ferry"], "negativeKeywords": ["model boat"],
    "rules": { "appearance": { "mode": "active" }, "notes": { "mode": "never" } },
    "fields": [
      { "label": "Voice sample", "text": "Missed the tide again, have we?", "mode": "active" },
      { "label": "Trade", "text": "Accepts a silver token.", "mode": "keyword", "keywords": ["fare"] }
    ]
  },
  "sheetRecords": [
    { "section": "Resources", "name": "Tokens", "value": 3 },
    { "section": "Inventory", "name": "Pier key", "quantity": 1 }
  ],
  "sheetOptions": {
    "send": "auto", "status": "active", "aiUpdates": true,
    "context": { "rules": [
      { "section": "Inventory", "mode": "never" },
      { "section": "Inventory", "field": "Pier key", "mode": "keyword", "keywords": ["pier"] }
    ] }
  }
}
```

“I take the night ferry” requests Ada's profile and current resources. “I ask the ferrymaster about the fare at the pier” also requests the trade field and the Pier key. A later chapter does not need to repeat Ada's biography: her short identity stays, and a new mention can request the current details again.

### Character sheets (`cast[].sheetRecords`, `cast[].sheet`, `cast[].sheetOptions`)

Prefer `sheetRecords` for a version 3 story. It is a nonempty array of fields for **one character**. Each needs a `section` from the list below and a unique `name` (≤60 characters within the section). Use `locked: true` to prevent automatic changes, not to hide a field. Keep each rendered row within 300 characters. Do not include prose, memories, quests, relationships or a biography. Put those in the cast profile, Codex or story memory.

| Group | Exact sections | Fields |
|---|---|---|
| Stats | `Vitals`, `Attributes`, `Conditions` | A numeric `value` and optional positive `max` for gauges. Use `Conditions` for active effects with optional `tag` (duration) and `detail` (modifier). |
| Inventory | `Inventory`, `Equipment`, `Money`, `Resources` | Items take `quantity` (1–999999, default 1), optional `tag` (rarity) and `detail`. Equipment uses the slot as `name` and the equipped item as `value`. Balances use `value`. |
| Abilities | `Skills`, `Spells`, `Special actions` | Use `tag` for rank and `detail` for effect, cost or cooldown. Keep different abilities on different rows. |

Example **inside a character**:

```json
{
  "sheetRecords": [
    { "section": "Vitals", "name": "HP", "value": 8, "max": 10 },
    { "section": "Attributes", "name": "Strength", "value": 12 },
    { "section": "Inventory", "name": "Vial", "quantity": 2, "tag": "Rare", "detail": "Sealed" },
    { "section": "Equipment", "name": "Weapon", "value": "Spear" },
    { "section": "Skills", "name": "Tracking", "tag": "II" },
    { "section": "Spells", "name": "Mist", "tag": "I", "detail": "2 MP, conceal a small boat" },
    { "section": "Special actions", "name": "Vault", "detail": "3 Focus, clear one obstacle" }
  ]
}
```

**Compatibility:** instead of `sheetRecords`, `sheet` can still be a string with a `Section:` heading and one entry per line. Never supply both. A leading `!` locks a heading or row against automatic edits. Old notes and unsupported sections remain local under **Unfiled text**, not in the active records supplied to models. Named records are rendered compactly on the **newest message only**. An object-valued `sheet` is the retired format and is ignored with a warning.

Use stable labels, one fact per line. Keep section headings (`Heading:`) to **≤40 characters** before `:` (longer lines ending in `:` are parsed as plain text, not section headings), key-value labels (`Label: value`) to **≤60 characters** before `:`, and every starting line that Sheet AI may later update to **≤300 characters** (Sheet AI rejects any edit line over 300 characters, leaving longer lines uneditable by Sheet AI). For example, `"sheet": "Vitals:\nHP: 8/10\nInventory:\n[Rare] Vial x2 - sealed\nEquipment:\nWeapon: Spear"`. Do not put `## Character name`, `> [status]`, change arrows or edit operators in that string.

During play, Sheet AI answers `No changes` or starts each block with `## Exact name` (`## Name (new)` only to create a sheet). Under `Section:`, a bare row sets the **final total**, `+` adds an entry or extra units and `- Name` removes an entry. Never use `-` as a bullet in edits. Limit each edit to 300 characters. Only initialize empty or new sheets. Skip hidden fields. Malformed edits do not discard valid ones or cancel narration.

`sheetOptions` (version 3, requires `sheetRecords` or a non-blank `sheet` on the same character) configures how that sheet behaves:

| Key | Meaning |
|---|---|
| `aliases` | ≤20 names of ≤80 characters. Linked profiles and sheets share aliases; no need to duplicate them. |
| `status` | `active` (sent when relevant), `waiting` or `archived`. Default: `active` for the protagonist and for characters with `present: true`, otherwise `waiting`. |
| `send` | `auto` (default: the protagonist and reported scene cast, with field rules), `always` (even off scene) or `never` (no narrator or coach delivery). Before a valid cast report or with Notes off, Auto falls back to current mentions, recent turns and active linked characters. Archived sheets are omitted. |
| `aiUpdates` | Boolean, default true: permission for direct narrator edits and Sheet AI. Set false as well as `send: "never"` to keep a sheet out of both flows. A line's `!` lock prevents automatic edits, not reading. |
| `context` | `{ keywords?, negativeKeywords?, keepTurns? (0..20), rules? }`. `keywords` and `negativeKeywords` (≤32×120) decide mentions; `rules` (≤64) each `{ section ≤120 (keep ≤40 to match recognized Heading: lines), field? ≤120, mode, enabled?, keywords?, negativeKeywords? }` with the same modes as field rules. A specific line overrides its section, which overrides the sheet default. Use a label such as `Health`, not its value. Do not duplicate a target. An `always` line in an active automatic sheet can travel without the rest. |

`play.sheets` configures the Sheets pack as a whole: `enabled`, `updates` (`every` turn by default, `interval`, `manual` or, in version 3, `narrator` or `direct` **instead of** scheduled updates), `every` (2..5, default 3), `others` (also create other characters' sheets) and `narrate` (narrate panel changes), both true by default. Version 3 also accepts `model` (ID ≤200, empty to follow the narrator), `temperature` (0..2, default 0.2) and `maxTokens` (1..1000000, empty = 8192, thinking included) for the separate Sheet AI. These are strings, e.g. `"0.2"` and `"8192"`. Those settings stay saved but unused in `direct`. Switch to a Sheet AI mode to run Reconcile, the full-roster pass.

If tracking started late or the model missed a change, use **Reconcile → Review all turns**. This is a player action, not a JSON flag. It reads the opening and every selected reply in order, including turns already summarized, not alternate versions, private plans or reasoning. Each paid pass compares the visible events with the current proposal. Use absolute totals, not repeated gains. Archived sheets, disabled AI updates, hidden fields and `!` locks remain protected. Compare **Current** with **Proposed** before applying, or discard. Corrections are undoable per sheet under **Changes**.

**Codex:** lore and rules you want kept as reference. Each entry has a `title` (required), an optional `slug` (derived from the title, unique), a short `description`, `content` and a `category`, plus these flags:

- `pinned` (default false): the narrator receives pinned content with every request. Reserve pinning for what it needs to know throughout play.
- `keywords` (optional, as many trigger words or phrases as needed): an unpinned entry with keywords is sent once, with the message whose text (the player's input or the latest reply) mentions one of them as a whole word, any capitalisation. Every entry mentioned is sent. It then stays in that turn's history and is sent again only after that turn leaves the context. Use keywords for places, factions, people and items that matter only when they come up. Both `title` and `content` expand `{{user}}` to the protagonist's name, or to `you` without one.
- `revealed` (default true): `false` alone marks an undisclosed entry. A pinned entry always reaches the model; `unlockable` or `hiddenFromPlayer` also permit keyword activation. Neither a spoiler cover nor hiding from the player is a way to hide data from the model.
- `callWhen` (version 3): a brief situation, not a command. With Codex and Narrator Tools enabled, the directory gives the narrator a slug, title, cue and flags, not the body. It can call `read_codex` by slug, exact title or exact cue. Use unique slugs. Negative keywords, disclosure eligibility and one-shot limits also apply to lookups. The model decides whether a situation fits. Combine with `keywords` for automatic matches or pin indispensable text.
- `writable` (default false): LIVE edit permission, independent of `pinned`. Combine both for an always-present, editable record. An unpinned LIVE entry needs a cue and must be read before editing. `update_codex` changes content only, not identity or permissions. `origin` describes authorship, not edit access.
- *Version 3 flags* (optional): `negativeKeywords` (a match blocks the keyword trigger), `autoExpand` (shown as an expanded reveal card when triggered), `readOnce` (triggers only the first time), `unlockable` (locked as "???" in the player's codex browser until discovered), `hiddenFromPlayer` (AI-only: the player sees only the title and optional hint), `spoiler` (content behind a tap-to-reveal warning) and `lockedHint` (a one-line riddle for locked or hidden rows, never sent to the model). `consumed` is runtime state and is rejected. The extra category `achievement` is available too.

Each cue costs some context even without a lookup. Keep cues short, and do not reveal secrets in titles or cues. A SillyTavern lorebook or a card's `character_book` maps to unpinned entries with `keywords`; constant entries map to pinned ones, the secondary keys of a "NOT ANY" entry map to `negativeKeywords`, and disabled entries are left out. A key is a regular expression only when it is written between slashes, as in `/storm|gale/i` (SillyTavern sets `use_regex` on every entry it exports): write plain words instead of those. Matching is by whole word, so add plurals and other forms that matter.

## 9. First messages and prior history: choose one start

| What the player should see | What to author | Model call to supply the first text |
|---|---|---|
| An exact first message, already on the page | `story.opening`: the prose itself | None |
| A choice of distinct first messages | `story.openings`: one titled scenario per choice | None when selecting |
| An ongoing story that already has dialogue/actions | `story.turns`: its history, oldest first | None for imported turns |
| A newly written opening on demand | Omit all three; optionally set `story.prompts.opening` | Yes, when the player requests generation |

Never combine `opening`, `openings` and `turns`. **`opening` is a passage; `prompts.opening` is an instruction.** Put words the reader should see verbatim in a passage. Keep the instruction short: it also represents the opening request in later model history. Each example below is a complete image-free version 3 file you can import as written.

**A. Fixed first message.** Use this for one canonical beginning. It creates the first authored turn immediately.

```json
{
  "format": "sillynexus.story", "version": 3,
  "story": {
    "title": "The Last Collection", "premise": "You sort letters at the town's last night post office.",
    "packs": { "theatre": false },
    "opening": "A rain-soaked envelope slides under the shutter. The return address is your own."
  }
}
```

**B. Selectable first messages.** Provide 1–20 scenarios. Give each a useful nonblank `title` (up to 80) and a complete nonblank `narration` (up to 100000). The title is a chooser label, not a prompt. Only the **selected** passage enters model history. Even a one-entry list shows the chooser. From the chooser, **Generate an opening instead** asks the model rather than picking authored prose.

```json
{
  "format": "sillynexus.story", "version": 3,
  "story": {
    "title": "After the Last Bell", "premise": "Rowan sorts undelivered letters on the night shift.",
    "packs": { "theatre": false },
    "cast": [{ "name": "Rowan", "isPlayer": true, "present": true }],
    "scene": { "time": "night", "scenery": "hall" },
    "openings": [
      { "title": "The sorting room", "narration": "Under the lamp, a letter addressed to tomorrow waits in your tray." },
      { "title": "The roof at dawn", "narration": "From the roof you see a paper kite snagged on the weather vane. Someone has sealed it like a letter.",
        "scene": { "time": "dawn", "scenery": "rooftops" }, "present": ["Rowan"] }
    ]
  }
}
```

Omitting a scenario's `scene` keeps the starting scene. Supplying it **replaces** the visual scene; repeat any gallery labels you want to retain. Omit `present` to keep starting presence, use `[]` for nobody, or list up to 40 **cast names**, not IDs. Names match after trimming and ignoring case; duplicates count once, unknown names are errors. These choices do not create characters or give anyone equipment. When the first turn is still the latest live turn, switching its alternatives restores that version's opening scene/presence. Undoing back to the beginning restores the chooser.

**C. Imported history.** To include an opening *and* later turns, put the opening in the array, not beside it. `kind` defaults to `action`. Give actions their actual player `input` and the narrator's `narration`; an opening needs no input. Imported prose does not replay dice or reconstruct sheet changes.

```json
{
  "format": "sillynexus.story", "version": 3,
  "story": {
    "title": "The Return Address", "premise": "A night clerk has found a letter the town cannot deliver.",
    "packs": { "theatre": false },
    "turns": [
      { "kind": "opening", "narration": "One envelope remains in the sorting tray." },
      { "kind": "action", "input": "I turn it over.", "narration": "The wax is still warm. A single blue thread runs beneath the seal." }
    ]
  }
}
```

**D. Generated opening.** Leave out all three starting fields. This imports with zero turns; the narrator writes the first passage only when asked. Omit `prompts.opening` too if the default opening direction is suitable.

```json
{
  "format": "sillynexus.story", "version": 3,
  "story": {
    "title": "Night Delivery", "premise": "The night clerk finds one letter in a locked postbox every dawn.",
    "packs": { "theatre": false },
    "prompts": { "opening": "Open at the postbox just before dawn. Let a detail on today's envelope break the routine." }
  }
}
```

For long source material import only the turns needed to establish voice and continuity. Put older events in the premise or a pinned “Story so far” entry. During play the user can limit **History sent per request**, or package chapters automatically or manually outside the reserved turns (default 20). The chapter summary enters model context instead of those verbatim turns; reducing the history limit alone does not write a summary. Do not author `chapters` in a creator package.

## 10. Visuals and images

**Keep the original canvas and transparency when converting existing art.** Ratios below are width:height. Do not crop every image to one size.

| `story.json` field | Recommended artwork | How it is displayed |
|---|---|---|
| `story.cover` (optional) | **2:3** vertical, e.g. 667×1000 | Fills the story-cover frame. Also supplies the optional thumbnail visible while locked on the importing browser. No separate thumbnail field is needed. |
| `cast[].cover` (required for each non-player character) | **3:4** portrait, e.g. 750×1000 or 667×889 | Fills the character portrait frame. |
| `backgrounds[].image` | **2:3** vertical, e.g. 667×1000; keep original near-3:4 backgrounds too | Fills the scene frame; a wider source can lose some of its sides. |
| `foregrounds[].image` | **Any ratio**; square 1000×1000 and tall 666/667×1000 sprites can coexist | The whole sprite fits, centred horizontally and anchored to the bottom, without stretching or cropping. Keep its alpha channel (e.g. PNG or WebP). Opaque sprites also work. |

Covers, character portraits and backgrounds from **2:3 through 4:5** (allowing pixel rounding) import without an aspect-ratio warning. A much wider background such as 1600×900 still imports, with a warning that its frame may crop it. **Sprites never receive an aspect-ratio warning**: do not flatten transparency, pad, or trim a sprite to fit the background.

Images are files inside the package, referenced by a relative path (1..240 characters): `/` separators, case-sensitive, Unicode NFC, no `..`, no leading `/`, no backslash or drive letter. Formats: PNG, JPEG, WebP or GIF (identified by content, not extension). Aim for at most 8 MiB per image; when *Optimise uploaded images* is on, the importer can optimize supported images, but anything still above 8 MiB fails. A story holds at most 2048 images and 1 GiB of image data. The ZIP allows up to 4096 entries, 64 MiB per entry and 1 GiB uncompressed.

- `backgrounds`: `{ "label": "harbor dusk", "image": "images/backgrounds/harbor-dusk.png" }`; `scene.background` names the starting one.
- `foregrounds`: `{ "label": "captain stern", "image": "images/foregrounds/odalys-stern.png", "character": "Captain Odalys" }`; `character` ties the sprite to a non-player cast name. `scene.foreground` names the foreground label shown at the start (omit it for none).
- `prompt` / `coverPrompt` fields document how an image was made. They are validated but never stored.
- Labels are unique per list, case-insensitively, ≤80 characters.
- Images that two entries share may use the same path; unreferenced files only produce a warning.
- Import is all-or-nothing: a missing, unreadable or oversized image fails the whole package and nothing is created.

**AI background & foreground picker** (`play.media`) is **on by default**. After generated narration it can make one extra text-only request with the passage, current selection and available options. It neither sees nor generates image pixels. Label images by what they show (“harbor at night”); link a character's foregrounds with `character`. Set `"media": { "enabled": false }` inside `play` to avoid that request. Choosing an authored opening does not call the picker. If the picker fails, previous visuals are kept; it does not invalidate a completed narrative turn. Its settings are editable:

- `model`: empty uses the narration model. If omitted on import, NanoGPT uses its default picker; OpenRouter and other connections use the narration model. An explicitly chosen picker stays independent. In an existing story, **Visuals → Use narration model for the picker** changes this choice.
- `prompt` (system message): uses `{{foregroundOptions}}` and `{{backgroundOptions}}`, JSON lists of `{key, description}`; foregrounds also carry `character`.
- `turnTemplate`: uses `{{currentForeground}}`, `{{currentBackground}}` and `{{narration}}`.
- Ask for exactly this reply: `{"foreground":"a foreground key, none or unlisted","background":"a background key","name":"short name for unlisted, otherwise empty"}`. If a custom template omits the catalogues, current keys, passage or response example, the app supplies the missing data in the request, without rewriting the saved template.

**Picker budget:** **Story settings → Visuals → Picker output limit** defaults to **4096 output tokens**; a version 3 package can set it with `play.media.maxOutputTokens`. A reasoning model can spend tokens before it emits the short JSON object. The player can choose 512–8192 independently of the narrator. More headroom can allow more spend; it does not trigger a retry. If the provider stops at its limit, only a complete, valid selection is applied. An incomplete selection leaves the previous art in place.

## 11. Play settings

`play` sets how this story is played; omit any key for its default:

- `model`: a model id for this story, as listed in the app's model browser; empty uses the user's Settings. `temperature` and `maxTokens` are strings ("0.8", "900"); empty uses Settings.
- `perspective`: `second`, `first` or `third`. `tense`: `present` or `past`.
- `language`: the language the narrator writes in, as a name (`"Spanish (Spain)"`, `"Japanese"`). Set it when the openings and prompts are written in that language; leave it out for English stories, so each player can choose.
- `protagonistControl`:
  - `directed`: the narrator fully writes the actions, dialogue and thoughts the user directs, without major choices beyond them.
  - `own`: the user writes their character's part of the story; the narrator continues from it with the world and other characters and never retells or writes the protagonist.
  - `free`: the narrator plays the protagonist actively, including plausible decisions.
  - `player`: the narrator writes only what the user requested for the protagonist.
- Set `perspective`, `tense` and `protagonistControl` only when the story needs them (for example, openings written in second person). Leave them out to let each player use the play style they chose in the app (by default second person, present tense, `directed`).
- `responseLength`: `short` (1–2 paragraphs), `medium` (default, 3–5), `long` (6–8), `auto` (the narrator fits each reply to the moment) or a range of your own such as `"3-6"` (1 to 99). A range asks for short prose paragraphs within that range; dialogue separated into paragraphs counts too. Extend counts only the new passage. A direct OOC answer, reasoning, a System panel or a fixed authored opening is not subject to the prose budget. The app does not cut a paid reply or make another call to shorten it.
- `streaming` (default true): replies appear as the provider sends them. The reader can display provider-returned reasoning separately from the narration.
- `notes` (default true) and `menus.enabled` (default true) can also be set through `packs`. Do not include contradictory values.
- `continueControl` (version 3): who acts when the player presses **Continue**: `protagonist` (default; the narrator plays the protagonist for that turn) or `world` (only the world and other characters act). It is independent of `protagonistControl`.
- `framing` (version 3): how the narrator frames the collaboration in the cached system message — `fiction` (default, **Uncensored collaborative fiction**), `simulation` (World simulation), `novel` (Serialized novel), `roleplay` (Classic roleplay) or `unframed` (omits format labels). Leave it out to follow the player's default style.
- `antiSlop` (version 3): Anti-Slop slider level `0` (Off, 0 tokens), `1` (Light positive craft, no phrase blacklist), `2` (Balanced, default) or `3` (Strict full list). Overridden if `prompts.avoid` is customized.
- `prose` (version 3): Prose clarity & vocabulary slider `0` (Easy & plain everyday language), `1` (Direct & grounded), `2` (Natural / model default, 0 extra tokens) or `3` (Literary & vivid). Note that the opening passage and first turns strongly anchor the model's prose density, so match your opening to the intended readability.
- `flavor` (version 3): Narrative flavor layered independently of vocabulary simplicity — `neutral` (Story-led, default), `expressive` (Expressive / Light Novel), `cinematic` (Cinematic & punchy) or `gritty` (Gritty & restrained).
- `friction` (version 3): World friction slider `0` (Forgiving), `1` (Balanced, default, 0 extra tokens), `2` (High friction — guarded NPCs, less positivity bias) or `3` (Harsh & unforgiving).
- `earnedRomance` (version 3, boolean): Slow-burn attraction and conditional explicit intimacy only once an intimate scene begins.
- `tonalStability` (version 3): `adaptive` (default), `lighthearted` (prevents drift into forced melodrama) or `steady` (sustained dramatic tension).
- `profilesAsFloor` (version 3, boolean): Treats character profiles as a starting floor so characters grow beyond their card (leave false for strict fandom canon).
- `conciseReasoning` (version 3, boolean): Guides reasoning models to keep internal thinking brief and bulleted without drafting prose inside `<think>`.
- `minimalReminder` (version 3, boolean): Replaces the verbose post-history reminder with a compact length cue for models prone to re-checking rules.
- `compactCore` (version 3, boolean): Swaps the ~1,080-token untouched default System prompt for a ~290-token compact core (ignored if `prompts.system` is customized).
- `notesMode` (version 3): `after` (default `<notes>`) or `plan` (adds a hidden pre-prose `<plan>` stripped from history before prose, plus `<notes>` after).
- `fateRoll` (version 3, boolean): Shows the quick local d20 Fate Roll button in the composer toolbar for risky actions (volatile tail cue, zero extra calls).
- `stylePrompts` (version 3, object): Optional per-option custom text overrides (≤4,000 chars each) for any Play style slider, selector or switch (`framing:*`, `antiSlop:0..3`, `prose:0..3`, `flavor:*`, `friction:0..3`, `tonal:*`, `earnedRomance`, `profilesAsFloor`, `conciseReasoning`, `minimalReminder`, `compactCore`). In the app, each control displays an open, editable prompt box showing its exact default text and a one-click **Reset to default**.
- `topP` and `minP` (version 3): Optional probability sampler strings (`"0.9"`, `"0.05"`). Blank omits them; `min_p` is automatically omitted on strict `api.openai.com` endpoints.
- Non-English `language`: When set to a language other than English, the app automatically instructs the narrator to use native idioms, cadence and dialogue punctuation rather than literal English translations.
- `media`: the image picker (section 10); version 3 adds `maxOutputTokens` (one of 512, 1024, 2048, 4096, 8192; default 4096), the output cap for the picker request only.
- `sheets`: the text-sheet settings (section 8), including the version 3 `model`, `temperature` and `maxTokens` for the Sheet AI. `memory` (section 4) can set `model` and `maxTokens` for chapter summaries in version 3.

**Menu templates (`play.menus`).** Use `off` to exclude built-in IDs and `uses` to give individual templates new use instructions (**≤120 characters** each). IDs: `attack`, `defense`, `enemy`, `skill`, `effect`, `status`, `stats`, `levelup`, `item`, `loot`, `inventory`, `shop`, `quest`, `place`, `notice`, `message`, `generic` (fallback, cannot be switched off individually). `custom` accepts up to 20 templates. Give each a unique `name` of 2..20 lowercase letters, digits or hyphens, a nonblank `use` (**≤120 characters**), and optional `base`, `icon` and `color` from the schema. Do not reuse built-in names or tones. Legacy `look`, `tone` and `hint` are compatibility fields; prefer `use` and `base` in new packages.

The schema accepts `uses[*]` and `custom[].use` up to 200 characters for compatibility, but anything over 120 characters warns on import and is truncated to 120 characters at runtime so keep every use description within 120 characters. Use `> [id] Title` or `> [id quiet] Title` (tones: `corrupted`, `holy`, `danger`, `quiet`). Prefix every row with `> ` and separate cards with a blank line. For a custom card use its name, not its base: `> [dispatch] Orders` in the example below. The base chooses the layout. After `> A -> B`, the values refer to B. `> HP 8/10 => 6/10` means B ends with `HP: 6/10`; prose describing the same hit is not another hit. Offers, prices and prospective rewards do not authorize sheet changes.

```json
{
  "enabled": true,
  "off": ["shop"],
  "uses": { "quest": "Only when a delivery has been accepted." },
  "custom": [
    { "name": "dispatch", "use": "An incoming sealed letter.", "base": "message", "icon": "envelope", "color": "teal" }
  ]
}
```

Reasoning (“thinking”), endpoint, provider selection, credentials, history limit, presentation and chapter contents are **not package fields**; neither are API keys, arbitrary tools, private device settings, provider routing or protected data. Leave them to the player. Omit model IDs unless the player has chosen them. A model ID in `play`, `play.media`, `play.sheets` or `memory` does not pin an endpoint or guarantee availability.

## 12. Importing into SillyNexus (tell the user)

1. Open SillyNexus over HTTPS (for example its Tailscale address), or at `localhost` on the server computer. On a plain `http://` network address, protected stories cannot be created or opened.
2. Library → **Import stories…** → choose the `.zip` package (or image-free `.json`). Several files can be chosen at once.
3. SillyNexus checks the whole package, with progress and a summary of images and sizes, before anything is created. If it is rejected, the report lists each problem by field and package path; it never repeats your text. Fix those and import again. Warnings do not block the import: for example a landscape background, unused files, a scene word without a painted sky, prompts missing placeholders, or retired fields that were ignored.
4. Expand **Writing & packs** for each story. Review active packs and the resulting System and Storyteller prompts. **Reset to package** discards manual changes. **Use app defaults** restores just those two writing prompts. Neither button changes `play`, other templates, enabled features or the source file.
5. Choose **No password** and **Import story**, or use an unlocked Master Vault or **Story password** and **Import and protect**. For a story password use at least 12 characters, confirm it and keep the optional recovery key separately. Never give the password to an AI. The starting passage, chooser, history or empty start should match section 9.
6. Open **Story settings → Packs** to review the switches. Type a character alias in the composer, then use **Overview → Inspect request → Character context** to see why details will travel. Clear the draft to compare before sending. Review current sheet lines in the newest message. **Test lab** is deliberately readable and logs requests and narration; use only shareable material there.

### Updating an existing playthrough

Send a complete revised edition, not a partial patch. Keep character names, Codex slugs, rule names, sheet headings and labels, and artwork labels stable. Do not copy the player's history or current inventory into the initial template. Back up the original, then use **Story settings → Overview → Update from package…** in the open story, not Library import. Select one JSON or ZIP, compare the proposed changes and warnings, and choose **Apply update** or **Cancel**. This comparison is local and makes no model calls.

The selected story keeps its identity and protection, protagonist, existing turns and alternatives, chapters, threads, current scene, spending and model routes. Incoming history never replaces played turns. With a known previous edition, the app updates unchanged defaults while keeping player edits to prompts, play preferences, profiles, rules and sheet rows. Removing a rule or Codex entry from the package can retire it if it is still untouched. Check the preview for removals and conflicts. Spent items and locked rows are protected. For a save without a known template the player chooses which groups to keep, and nonempty sheets always stay. If needed, run **Reconcile** separately after the update. Use **Overview → Inspect request → Telemetry & message logging** before playing to collect subsequent calls. **Metrics** excludes story text; **Full messages** exports can contain private text and reasoning.

## 13. Checklist

- Escape `"` as `\"`, backslash as `\\`, line breaks as `\n`; no raw tabs or control characters.
- Don't use keys named `__proto__`, `constructor` or `prototype` anywhere.
- `format` is exactly `sillynexus.story`; `version` is the number `3` (or `2` for a deliberately earlier-format file).
- `title` and `premise` present; every field name matches `story.schema.json`; no unknown fields; every limit respected.
- No retired fields: nothing about a world, relationship tracker, scene situation or location.
- If there is a cast, designate one protagonist with `isPlayer: true`. Character names, background labels and foreground labels are unique in their lists. Every non-player character has a `cover`.
- `scene.background` is one of the `backgrounds` labels; `scene.foreground`, if set, is one of the `foregrounds` labels.
- Exactly the intended start: **at most one** of `opening`, `openings`, `turns`; none for a generated start. Each selectable first message has its own title, actual prose and valid optional scene/presence references.
- Overridden prompts keep their placeholders; `prompts.turn` contains `{{input}}`; no prompt is an empty string; `prompts.system` left alone unless the user asked. Customize only the System or Storyteller prompt through `writing`, never both `writing` and `prompts` for the same one.
- Version 3 fields are used only with `version: 3`; `packs` agree with the settings they control; character `sheetOptions` always have `sheetRecords` or `sheet`; `context.fields` labels and `localRules` names are unique; `localRules` have the `functions` pack on; no `Prepare:` lines, keys, endpoints or provider settings.
- No `rpg`, `tools`, object-valued `cast[].sheet`, `mechanics`, live receipts or runtime-only prompt keys in new stories. Confirm opt-in for `narratorTools`, LIVE edits and narrator-triggered Sheet AI. Never promise a roll, a transaction or custom function execution. The image picker is a deliberate choice (`play.media.enabled`).
- For a large cast, test one quiet turn, one alias, a negative match and a return after a chapter. Check which fields remain public and which values belong only to the current sheet. Do not use made-up past dialogue to force activation.
- Hidden codex entries (`revealed: false`) are pinned only when the narrator must know them.
- The reply format uses `>` panels and lists, not tables or code blocks.
- Every image path resolves to a real PNG/JPEG/WebP/GIF file (target ≤8 MiB, no placeholders). Prefer **2:3** for story covers and backgrounds and **3:4** for character portraits. Keep foreground sprites at their **original ratio and transparency**, square or tall; never crop them to match a frame.
- The package is a plain ZIP (stored or deflate, no password) with `story.json` at the root or in one top-level folder.
- No secrets, URLs to fetch, base64, usage or code.
- `story.json` parses as one JSON object, with nothing before or after it.
