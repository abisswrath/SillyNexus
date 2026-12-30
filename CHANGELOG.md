# Changelog

## 0.22.1 — A Codex without limits

- **Every Codex entry a message mentions is sent.** Only the first six were, and nothing told you about the rest.
- **As many entries and trigger words as you want, as long as you want.** A story could have 500 entries, and an entry 20 trigger words. Cards with a larger lorebook lost the rest, and packages were refused.
- **Chapters propose every entry worth keeping**, not three at most. Nothing enters your Codex without your click. If you changed that prompt, yours stays as it is.
- **The AI writes as much Codex as it needs.** The Story Architect and **Create Storyline** took 40 entries at a time, and Narrator Tools could not take a **LIVE** entry past 20,000 characters.
- **A large Codex stays quick.** On a PC slowed to a phone's speed, Story settings open in 0.6 seconds with 300 entries instead of 1.6, and in 0.7 with 1,000.

What fits now depends only on your model. Every entry sent costs tokens and stays in the story, so a very common trigger word can be expensive. You are still warned before a story outgrows its model. SillyNexus also refused requests of more than 2 MB, about 500,000 tokens; now it takes up to 32 MB.

**Also in this version**

- **The base prompt matches your story.** Its examples were always in the past tense, while a story is told in the present by default. They now follow the tense of your story. It also cited a plot guideline that does not exist. Nothing else in it has changed, and a prompt you edited stays as it is.
- **A correction.** The notes of 0.22.0 said that long stories cost less. That is true only in some cases, and they now say which.

## 0.22.0 — Smooth long stories, and what you play is kept

The whole app was reviewed, from importing a card to reply number 600, and this version fixes what was found. Most of these problems had been there for several versions. It also contains 0.21.1, which was never published on its own.

**What you play and write is kept**

- **A lost connection no longer loses the reply.** If your phone sleeps or changes networks, the reply goes on for up to five minutes and you get the rest when you are back. It is paid for once. The screen also stays on while a reply is being written, if your browser allows it.
- **Keep what arrived.** If you stop a reply or it fails halfway, you can keep that part. It is marked **Reply cut**, and **Extend** goes on from there. Replies that the provider cuts, at the output limit or with its filter, get the same mark.
- **Undo, Retry and Delete only take back what the reply did.** They also removed characters and sheets you had added since, and brought back the ones you had deleted. Sheet changes are no longer lost after Undo or Retry, or counted twice after Extend.
- **Undo has a way back.** The notice offers **Put it back**.
- **What you type waits for you.** Each story keeps its unsent message when you visit the Library or reload. So do **New story**, until you reload, and **Create Storyline**. In stories with a password, the text is kept only until you lock them or reload. On a computer, the key that sends is shown next to the button.
- **Touching something while a reply is being written no longer costs you the reply.** It was lost if you changed the character panel, or pressed Send while Impersonate was thinking.
- **The model's thinking stays out of the story**, the sheets and the chapters, also when it arrives mixed with the text.

**Long stories**

- **They open at the end, and stay smooth.** Measured with 600 replies on a PC slowed to a phone's speed: the story opens in 0.9 seconds instead of 2.4, and text arrives twice as smoothly.
- **New stories summarize their older chapters by themselves**, so they keep fitting in the model. Your existing stories do not change: turn it on in **Memory → Chapter summaries**.
- **You are warned before a story outgrows its model**, and a request that is too long says what to do.
- **Some cost less.** An existing story with the default settings costs the same. With a history limit of 20 turns, a test story was charged about 2,900 tokens per reply at full price instead of 8,300. Extend and OOC with Narrator Tools are much cheaper too. If you pin a Codex entry in the middle of a story, the next reply costs more and the following ones less. New stories write chapters by themselves, so they cost more at first and less later: in a test, 14% more after 40 turns and 29% less after 200.
- **A bad summary no longer replaces part of your story.** Refused, filtered, cut or far too short ones are not used.
- **Words like "the" or "captain" no longer bring in a character's profile or sheet.** The coach no longer believes that every story takes place at a harbor at dusk.

**On your phone**

- **The Back button closes what is open, then returns to the Library.** It used to leave the app.
- **A new phone shows your library at once**, and you can open any story while the rest arrives. With 6 stories and 48 images it said "Start your first story" for 14 seconds.
- **It stays signed in** when SillyNexus restarts, and the app opens with less than a third of the download.
- **A model that runs on your PC works from your phone**, once you have used it on the PC.
- **iPhones no longer zoom in when you tap a field.** The images you add are made smaller there too, and nothing hides under the notch when the phone is on its side. Checked with Safari's engine, not with a real iPhone.

**Several devices and backups**

- **The Character Library is merged.** Characters you add or edit on one device no longer replace those from another.
- **Exporting a Master Vault story shows its password.** That password was only in the vault, so once you deleted the story its backup could not be opened.
- **Disabling the Master Vault keeps your characters.** Their key was only in it, so the whole Character Library was lost without a warning, and a new vault could not use it. They now stay, without a password. If it already happened to you, **Characters** offers to start a new library.
- **Deleting a story without a connection no longer erases what you played later on another device.** That story stays and comes back. The dialog now says that deleting also removes the story from your server and your other devices.
- **The library says whether your server has the latest version of each story.** An image that cannot be sent no longer holds back your turns.
- **Reload** names what the newer version replaced. If the browser cannot read its storage, the library says so instead of looking empty.
- **Remove password…** never replaces a story you already have, and Codex entries without a title are no longer lost.

**Create and import**

- **SillyTavern cards bring their lorebook.** In cards exported by SillyTavern itself, every entry was left out. Before saving, the app lists what a card has that is not used.
- **What SillyNexus exports can be imported again**, up to 256 MB. Large stories could be saved to a file that was then refused.
- **The Character Library keeps everything.** It holds 1,000 characters instead of 200, no longer cuts long texts, and two characters with the same name stay separate.
- **Create Storyline** accepts commas and spaces in keywords, asks before a template or an AI draft replaces your text, and keeps a draft you paid for even if it was cut. The Architect says what it really changed.
- **`{{user}}` and `{{char}}` work the same everywhere**: premise, openings, profiles and Codex.
- Lorebooks on their own, chats and `.charx` cards are recognized, with advice on what to import instead.

**Your PC and updates**

- **If an update fails, your version is put back**, and the message says why. Unzipping a new version over the old one works again: since 0.11.0 it went on showing the old interface.
- **Slow images and updates are no longer cut off after 30 seconds.** If the provider refuses an image, you see its reason.
- **A full disk or a read-only folder is explained.** Stories are safely on the disk before the old version is replaced, and on Linux and macOS only your user can read them.
- **Without a passphrase, other devices can no longer start MCP programs on your PC.** Saved tokens are forgotten when a server's address changes.
- Deleting a story also deletes its log. An OpenCode sign-in is no longer lost if SillyNexus closes while it is being renewed.

**From 0.21.1**

- **A notice no longer covers the Send button.** On a computer, notices in a story appeared over it for 4 to 12 seconds. They now sit beside the text, above the message box.
- **Small shares of an OpenCode limit are visible**: `0.03% of 5 h` instead of `<0.1%`. Your email no longer appears twice when the workspace is named after it.
- For contributors: every pull request runs the types, the unit tests and the browser tests in Chromium and Safari's engine, and a Docker image is only published if they pass. The browser tests take 5 to 6 minutes instead of 25. See [CONTRIBUTING](CONTRIBUTING.md).

## 0.21.0 — Your OpenCode subscription, connected

**Sign in with your OpenCode account**

- **Use OpenCode Go or Go Plus without an API key.** Press **Sign in with OpenCode** in the first setup or in **Settings → Connection**, approve it on OpenCode's page and choose the workspace that has your subscription. It stays connected until you disconnect it.
- **Your limits are in sight.** The one closest to running out is at the top of the screen and is checked after each reply. Each reply shows how much of the 5-hour limit it used instead of $0.00.
- **You know when it is no longer covered.** If OpenCode goes on by charging your balance, SillyNexus says so when it starts and marks those replies.
- **A refusal says what to do.** A used-up limit tells you which one it is and when it resets, with a link to OpenCode's own page. So do a subscription that is paused or unpaid, an empty balance and a model your workspace does not allow.
- **The sign-in stays on the computer that runs SillyNexus.** The browser never receives it, and it is only sent to OpenCode. Without a passphrase, only that computer can connect or disconnect an account.
- **SillyNexus uses its own name.** OpenCode only knows its own programs, so it calls SillyNexus an unknown app when you approve it. Go is still designed for coding agents, and OpenCode may limit your access. The app says so before you use it.
- Tested from start to finish against a stand-in for OpenCode. With the live service, only the parts that need no account were checked.

**Better with OpenCode, signed in or with a key**

- **Each model gets only the settings it takes.** OpenCode lists several that take no temperature, or no order to stop calling functions. SillyNexus sent both.
- **Chapters, sheets and pictures belong to the conversation of their story.** OpenCode asks for one id per conversation, and different stories could share one.
- **Missing models are explained.** The model list names the ones your workspace does not allow, such as DeepSeek V4 Pro, and the permission they need.
- **Prices tell the whole story.** Each model shows how much use a month the plans cover. DeepSeek costs twice as much at certain hours, which now appear in your own time; the app used to blame long contexts.
- The older OpenCode address found in many SillyTavern guides is recognized as Go.

**Fixed for every provider**

- **Top-P and Min-P work again.** Since 0.17.0, setting either of them made every reply fail.

## 0.20.0 — Playthroughs, bulk import, OpenCode and a tidier library

**A library in order**

- **Continue playing** comes first: the stories you have played, the latest on top. Only a new reply counts. Importing, editing or opening a story no longer moves it up, and stories you have not played yet are left out.
- **All stories** is one list, with and without a password. Sort it by last played, name, story size in tokens, tokens used, turns or date created, in either direction. Your choice is remembered.
- **Each card says more.** When it was last played, turns, playthroughs and approximate size. **Request inspector → Spending** also shows the tokens a story has used.
- Protected stories get their numbers when you first open them on a device. The numbers stay there and are never sent to the server.
- Saving a story no longer reads the whole library again, twice. With 60 long stories that was about 130 MB for every save.

**Several playthroughs in one story**

- **Start again without losing where you were.** **Story settings → Overview → Playthroughs…** keeps every run of a story inside it: one cover, one password, and each image stored once. Switch between them at any time.
- **Each run is complete.** Turns, characters, sheets, Codex, memory, scene and settings never mix. A new one starts from the opening with your current prompts and artwork, and can use your saved protagonist.
- **New playthrough from here** on any message whose state is kept replaces **Branch story from here**. It used to add another story to the library, with its own password and a copy of all its images.
- **Bring in another story** turns a duplicate you already have into a playthrough. The separate copy is removed only once everything is saved here and your server confirms that no other device has newer turns.
- The state before the first turn is no longer discarded after 20 turns, so starting again is exact in long stories.
- A page left open from before this update cannot save a story over its playthroughs. Reload it. For the same reason, 0.19.0 and earlier cannot open a protected story once it has several.

**Nothing is lost between devices and tabs**

These problems are older than this version and affected stories without a password.

- **Playing on two devices at once keeps both.** Only the version saved first survived **Reload**. The turns played on the other device now stay as a playthrough. If the story was deleted elsewhere in the meantime, your version is kept.
- **Two tabs with the same story no longer erase each other.** A tab you come back to shows what you played in the other one. If both play at the same time, both versions are kept.
- **A reply being written is kept**, and no longer erases what arrives from another device meanwhile.
- **Adding a password no longer deletes turns played elsewhere.** A device that is behind catches up first, and says so if it cannot.
- **Changes made without a connection are no longer replaced in silence.** You get the notice instead. A device whose clock runs ahead no longer causes false conflicts.
- **Discard my changes and reopen** works when the browser cannot save, for example because its storage is full. It did nothing.

**Import many stories at once**

- **Choose or drop several files, or a whole folder.** Story packages, JSON stories, character cards and encrypted exports can be mixed.
- **Everything is checked before anything is saved.** The list shows each title, its characters and images, and the exact reason when a file cannot be imported. Stories already in your library start unticked, and importing one of them suggests a new playthrough instead.
- **One set of options for all of them.** Protection, app global policy, saved protagonist and Character Library. With the Master Vault, each story gets its own key.
- **One failure does not stop the rest.** Stories are saved one by one, so large packages do not pile up in memory. You can stop halfway and go on later without duplicates.
- Dropping several files used to import only the first one without a word.

**OpenCode**

- **Connect with an OpenCode key**, on the Go subscription or pay as you go. It is in the first-run setup, **Settings → Connection** and **Models**, with real prices, context sizes, reasoning levels and data policy for every model.
- **What it costs is what you see.** Replies covered by Go show $0, and the connection page shows how much of the 5-hour, weekly and monthly limits is used.
- **Your stories do not need changes.** Models, providers and reasoning chosen on another service step aside while OpenCode is connected and your default model is used, for narration, pictures, sheets and chapters. Every choice returns when you switch back.
- **Each service remembers its default model**, provider and reasoning. When a Go limit is reached, change the provider and go on playing.
- **Go was designed for coding agents.** SillyNexus says so before you use it and always identifies itself by its own name, so OpenCode may limit your access. Not tested with a real key yet; the model lists and error messages were checked against the live service.

**Choosing a model**

- Services without a choice of provider no longer show an extra step with a single option: **Use this model** is enough.
- **Connect your AI** no longer closes while you are filling it in because stories arrive from your server.

## 0.19.0 — Functions that work in real play

Tested by playing a long RPG story with a real thinking model, reading its reasoning whenever something went wrong.

**Narrator functions**

- **Every row is saved on its own.** A locked or misspelled row no longer cancels the whole batch. The narrator gets the exact reason and the current value, and can correct it as often as it needs. The old limit of one batch per passage is gone.
- **Smaller, clearer functions.** `update_sheets` edits, `create_character_sheet` starts a record and `read_character_sheet` looks at someone off scene. The instructions now say plainly that calls come first and the passage follows once the results are back.
- **The narrator keeps its reasoning between a call and the passage on NanoGPT.** It was sent in a field NanoGPT ignores, so the model worked out the whole scene again. In a test fight, the second request went from about four minutes to between 33 and 89 seconds.
- **Nothing is lost at the edges.** Text before a call is a draft, a finished passage with late calls is kept, repeated call IDs and slightly broken JSON are repaired, and a loop ends by asking for the passage.
- **Retry+ saves the changes again.** It used to undo sheet changes without telling the narrator. It now knows which ones were undone, and keeps the dice and the scene cast.
- **Notes and scene cast survive function calls.** The narrator is reminded of both when the results come back.

**Reliability and cost**

- **Good replies are no longer thrown away as "repeated text"** because the model quoted the same sheet row several times while thinking.
- **Sheet AI, Reconcile, chapters and the image picker work with slow thinking models.** They now stream, so a silent connection is not cut, and Sheet AI waits up to five minutes instead of one.
- **Keys with a spending limit.** With no output limit set, the provider reserved the price of the longest possible answer and refused requests long before the money ran out. The app now asks for less and, if it still does not fit, explains the limit in plain words. Requests refused before generating no longer make your total unknown.

**Sheets, scenes and stories**

- **Characters in the scene keep their profile in context** even when nobody says their name. Scene lists with loose formatting or naming the protagonist are understood.
- **Update from package** asks what to keep when it cannot tell your edits from the old template, and recognizes renamed characters and entries.
- **Reconcile** keeps the parts already read if you stop it or one fails.
- **Stories without a password sync even if one image was lost** on the device, and can still be exported. One missing file used to keep the whole story off the server without a word.
- **Cards show their values in rows** when the narrator writes them in one line. Loot is listed item by item.
- **Mechanical outcomes** shows each change before and after, and why something was not saved.
- Fate rolls and scene directions survive Retry. A past Continue no longer gives orders to later turns. Story Architect can choose who updates the sheets.

## 0.18.1 — Direct sheet edits and scene presence

- Choose **Narrator edits sheets directly** for one native `update_sheets` batch before prose, without Sheet AI. **When the narrator calls Sheet AI** remains a separate, targeted helper request. Both return only the final visible changes.
- Both tools can create sheets for recurring NPCs in the same batch when **Create sheets for other characters** is on.
- Auto sheets follow the last valid NPC roster from narrator notes. NPCs without profiles or sheets are tracked by name without blocking other arrivals or departures. The Inspector separates presence, sent sheets and edits, and flags missing or invalid reports. Auto still uses mentions before the first report or with Notes off.
- Undo and switching alternatives restore the corresponding roster and sheet changes. Stopping a turn before narration finishes discards staged edits.

## 0.18.0 — Structured sheets, Narrator Tools and story updates

- **Edit character records by field.** Stats, inventory and abilities have separate controls. Skills, spells and special actions each get their own list. Existing sheet text still imports; notes and unsupported fields stay available under **Unfiled text** but are no longer sent as gameplay records.
- **Reconcile from the beginning.** Compare the selected playthrough with current sheets, including turns already summarized. Review changes by field, expand the full sheets, then apply or discard. Long stories can require multiple paid Sheet AI requests.
- **Run tools before narration.** The optional Narrator Tools pack adds dice, Codex lookup by slug or cue, and edits to LIVE records. Sheets can independently use **When the narrator calls Sheet AI**. The app replays available reasoning only within the current turn, rejects calls mixed with prose and commits staged changes only with a completed reply. A tool-capable narrator is required; extra requests can cost money.
- **Update an open story from a JSON or ZIP package.** Preview a revised edition without restarting. Keep turns, alternatives, chapters, saved progress and protection. With a known previous edition, local edits take priority over conflicting defaults.
- **Inspect costs and context.** Find Telemetry under **Story settings → Overview → Inspect request**. Tool rounds and Sheet AI are identified separately, without mixing the sheet model into narrator cache percentages.
- **Continue respects World & NPCs only.** The stock request no longer tells the narrator to play the protagonist in this mode. Custom requests are preserved.

## 0.17.1 — Open, editable prompt disclosures on every Play style control

- **See and customize the exact prompt behind every slider, selector and switch.** Every control inside **Play style → Fine-tune** (Narrative framing, Anti-Slop slider, Prose clarity slider, Narrative flavor, World friction slider, Tonal stability, and all five Craft & reasoning switches) now includes an open, collapsible **Prompt sent** editor showing the exact built-in instruction and live token estimate for the currently selected option.
- **Per-option overrides & one-click reset (`play.stylePrompts`, v3).** Editing a step saves cleanly to that specific option (so moving a slider to another level never leaks your edit onto other levels), persists per story, in global **Settings → Play Style**, and in v3 story packages, and resets cleanly with **Reset to default**.

No extra API calls are added and prompt caching stays intact across turns.

## 0.17.0 — World friction, reasoning discipline, pre-prose planning, Core memories & Fate d20

- **World friction (`0`–`3`) & tonal stability (`play.friction`, `play.tonalStability`).** Dial world resistance from **Forgiving** through **Balanced** (default, 0 extra tokens), **High friction** (guarded NPCs, less positivity bias, no therapy-speak) to **Harsh & unforgiving**. Pair with **Lighthearted · Anti-melodrama** to keep playful or cozy stories from drifting into grim angst, or **Steady tension** to hold a dramatic register.
- **Craft, reasoning & compact-core switches (`play.earnedRomance`, `play.profilesAsFloor`, `play.conciseReasoning`, `play.minimalReminder`, `play.compactCore`).** Guard against unsolicited instant romance with **Earned romance & conditional intimacy**, let characters grow past their card with **Profiles as a starting floor**, curb overthinking on MiMo / Kimi / GLM-5 / DeepSeek via **Concise reasoning** and **Minimal turn reminder**, or swap the ~1,080-token untouched default System prompt for a **Compact system core** (~290 tokens, saving ~790 cached tokens). Non-English `play.language` stories automatically request native idioms, cadence and dialogue punctuation instead of literal English calques.
- **Optional `top_p` / `min_p` samplers & reasoning tips.** Configure optional **Top-P** (`0.01–1`) and **Min-P** (`0–1`) globally or per story (`min_p` is omitted automatically on strict `api.openai.com` endpoints), with contextual pacing tips on MiMo / Kimi / GLM-5 / DeepSeek models.
- **Pre-prose `<plan>`, self-repairing markup & psychological chapter memory.** Under **Chat settings → Director planning placement**, choose **Before & after (`<plan>` + `<notes>`)** to give low/off-reasoning models a brief hidden pre-prose plan stripped from history. Completed replies automatically repair unclosed `<plan>`, `<notes>`, `<hidden>` and `<t>` tags before saving. **Memory** adds up to 16 pinned **Core memories** (`story.coreMemories`) that survive Part compression intact, while upgraded chapter summary defaults preserve who knows which secrets, relationship texture and off-screen world motion.
- **Opt-in Fate d20, Plot nudge & Scene pivots.** Arm a local RNG **Fate roll (d20)** from `/` or the optional toolbar button (`play.fateRoll`) to inject a cache-safe volatile outcome cue for risky actions and display the roll badge on the turn. Use **Plot nudge (next reply)** in `/` for zero-LLM momentum shifts, or switch **Impersonate** to its new **Scene pivots** tab for 3 bracketed `[Direction]` world steers grounded in open threads.
- **Story packages v3 & Story Architect.** All new `play.*` options and `story.coreMemories` are validated in `story.schema.json`, documented in `SKILL.md` and `USER_GUIDE.md`, and supported by Story Architect.

No extra API calls are added on normal turns; prompt caching remains intact across turns, and untouched `summary`/`summaryDetailed` defaults upgrade cleanly while custom prompts stay byte-exact.

## 0.16.1 — Authoring guide & importer alignment with runtime limits

- **Importer warnings for silent truncation and sheet-edit limits.** Importing a story package now warns without blocking when `play.menus.uses[*]` or `play.menus.custom[].use` exceeds 120 characters (truncated to 120 at runtime), when a `cast[].sheet` line exceeds 300 characters while `aiUpdates` is enabled (uneditable by Sheet AI), or when a `sheetOptions.context.rules[].section` exceeds 40 characters (free-text `Heading:` lines are recognized only up to 40 characters before `:`).
- **Accurate `SKILL.md` and `story.schema.json` runtime documentation.** Documented all runtime caps (6 keyword Codex triggers/turn, 2,000-char `<notes>` return cap, 5-turn / 40,000-char Sheet AI batch limit, 8,000-char Sheet AI `WORLD` cap, 5 × 1,200-char Sheet AI `PROFILES` cap, 280-char Character Library summary preview, 120-char menu `use` limit), clarified `cast[].sheet` `40`/`60`/`300`-char parser limits, warned against repeating auto-appended format/example blocks inside custom `prompts.sheetUpdate`, and documented exact `{{user}}` expansion scope (Codex `title`/`content` and authored openings only).

No behavior changes for existing stories; v2 and v3 packages remain fully compatible.

## 0.16.0 — Narrative framing, Anti-Slop slider and prose clarity

- **Narrative framing.** Choose how the narrator frames the collaboration in **Play style**: **Uncensored collaborative fiction** (new default), **World simulation**, **Serialized novel**, **Classic roleplay** or **Unframed (minimal)**. Neutralized default `System` and `Narrative preferences` prompts keep stories vivid, driven and consequential without helpful-assistant deference or pleasing-the-user bias. In **Serialized novel** and **World simulation**, `own` and `player` protagonist modes receive a compact end-of-turn reminder so the model never writes for your character.
- **Anti-Slop slider (`0`–`3`).** Adjust cliché suppression per story or globally: **0 · Off** (`0` tokens), **1 · Light · Positive craft** (no phrase blacklist, avoiding the "pink elephant" effect on smaller models), **2 · Balanced** (default, ~50% fewer tokens than Strict) or **3 · Strict** (full cliché list). Editing **Custom prompts → Writing to avoid** overrides the slider until you click **Use slider**.
- **Prose clarity & narrative flavor with real public-domain previews.** Tune vocabulary simplicity with the **Prose clarity & vocabulary** slider (**Easy & plain**, **Direct & grounded**, **Natural · Model default**, **Literary & vivid**) independently of **Narrative flavor** (**Story-led**, **Expressive / Light Novel**, **Cinematic & punchy**, **Gritty & restrained**). Every step previews a verbatim public-domain passage (Baum, Hemingway, London, Fitzgerald, Stevenson, Wodehouse, Wells, Crane) so you can judge the register at a glance. **Easy & plain** also guides **Impersonate** toward everyday wording.
- **Story packages v3 & Story Architect.** Version 3 packages and Story Architect now accept `play.framing`, `play.antiSlop`, `play.prose` and `play.flavor` (with schema validation and `SKILL.md` documentation), while omitting them inherits the player's default play style.

No new model calls are required; prompt caching stays intact across turns, and the new defaults save ~133 tokens per turn vs 0.15.1. Existing stories keep custom prompts unchanged; only untouched default copies of `system`, `control` and `avoid` upgrade automatically.

## 0.15.1 — Menu templates and sheet updates

- **Menu templates.** The narrator gets short row examples for enabled templates. Custom cards use their own ID and the layout of their base. An imperfect card does not cancel or regenerate the scene.
- **Sheet AI.** The updater receives only the relevant menu definitions. It keeps valid edits even if another line is unreadable. If no edits can be read, **Try again** updates the sheets without rewriting the narration.
- **Sheet formatting.** Changing a total preserves the surrounding layout, gauge maximum, item tags and notes unless explicitly changed. Hidden fields, locks and concurrent manual edits are respected.

No new model calls are required. Existing stories keep edited prompts; only unchanged defaults are upgraded. See [Character sheets](docs/USER_GUIDE.md#character-sheets) for a worked example.

## 0.15.0 — Dynamic Cast and story packages v3

- **Dynamic Cast.** Keep a short roster and load details by name, alias, keyword, manual choice or the narrator's next-scene plan. Control delivery, reinjection and new-detail budgets per story. Inspect why a profile was selected before sending.
- **Field-level context.** Choose when individual profile fields, sheet sections and lines travel. Save these choices in the Character Library and reuse them in Create Storyline. Live sheet values stay out of old turns.
- **Story packages v3.** Configure all nine Expansion Packs, local narrative rules, sheet settings and writing blocks. Review System and Storyteller prompts before import without changing play style. Earlier packages keep their previous defaults.
- **One undo per reply.** Reverse a group of sheet changes with one action, use the Changes tab for a single line, or retry a failed sheet update without regenerating the prose.
- **English interface and guides.** Language selectors and dates use English labels without changing the language of your stories. The earlier product audit, cost study and interface research are now archived in English under `docs/research/v0.12.1`.

**Upgrading an existing story?** Your current cast stays as it was. To try Dynamic Cast, open **Story settings → Packs**, then choose **Overview → Protagonist & cast → Context for the narrator**. New stories and v3 packages start with it on unless you opt out. Character selection adds no model call. Fewer context tokens do not guarantee a lower bill: cache pricing varies by provider.

## 0.14.0 — A redesigned reader, library and story settings

- **Read and write in one column.** On wide screens the character sheet fills the left side, the narration and input stay aligned, and the full scene fits beside them. Hide the sheet for more space. Without artwork, the text and input recenter together.
- **Keep your place on a phone.** Hold the picture button beside Send to see the scene without covering the last line. The reveal button stays still as words arrive. Auto-scroll follows the last line when the keyboard opens, the font size changes or you rotate the device, unless you have scrolled back.
- **Find a story faster.** The library puts covers, title search and Continue reading together. Use the navigation on the left on desktop or at the bottom on mobile to reach Characters, Create Storyline, Models, Settings and Changelog.
- **Find the right story settings.** Writing groups play style, global policy, prompts and chat settings. Systems groups character sheets and menus. Open Request inspector for telemetry, logging and spending. The controls in Systems and Packs now agree, and manual sheet updates only appear when there is something to read.
- **Use the keyboard throughout.** Tab and Shift+Tab stay inside the open drawer, skip collapsed sections and work while panels load. Escape returns from Quick commands to the button that opened them.
- **Keep protected branches protected.** Branching a password-protected story asks for a new password. Branches of stories linked to an unlocked Master Vault stay in that vault. Branching copies the artwork and makes no model request.

**Already branched a protected story in 0.13.0?** Check the branch's own Library card. This update does not change existing copies. If it says **Ready · No password**, choose **More → Encrypt with password…** or **Encrypt into Master Vault**.

## 0.13.0 — Per-story Expansion Packs, Codex v2 overhaul, sheer immersive reader & audit integrity hardening

- **Per-story Expansion Packs (`Packs` tab & Storyline Creator presets).**
  - Modular per-story toggles for 8 capabilities: **Memory & Chapters**, **Codex & Lorebook**, **Character Sheets & Inventory**, **Game-Style Menus**, **Visual Scene & Media Picker**, **Director's Private Notes**, **Local Rules & Custom Functions**, and **Protagonist Coach (Impersonate)** — plus 4 one-click presets (*Pure Story*, *Visual Novel*, *RPG / Isekai*, *Romance & Social*).
  - Live per-pack token and extra-call summary plus a collapsible **"How Expansion Packs work"** guide. Disabling a pack adds **0 prompt tokens and 0 extra calls** while keeping all saved story data safely preserved for re-enabling anytime.
- **Codex v2 overhaul.**
  - Added **negative keywords** (suppress false-positive triggers), **one-shot (`Read once`)** events that consume themselves after firing, **Unlockable (`???`)** discovery entries, **Hidden (AI only)** GM notes, **Spoiler** tap-to-reveal shields, **Auto-expand** reveal flags, **locked-row teaser hints** (never sent to the AI), `{{user}}` resolution to the protagonist's name, and the `achievement` category.
  - Added category filter tabs (`All`, `quest`, `achievement`, `record`, …), discovery counter (`X/Y discovered`), per-entry and in-context token counters, **Author edit / Player view** toggle, and a built-in **"What can the Codex be used for?"** reference guide.
- **Sheer immersive reader, Hold-to-Peek scene, transparent Reasoning & Reading Colors.**
  - Upgraded the narration backdrop to a sheer translucent veil (`Narration backdrop tint`, default `52%`) with crisp text shadow so background & character artwork stay clearly visible behind prose on both desktop and mobile.
  - Added a bottom-right **Hold-to-Peek Scene** button (`👁`) that smoothly hides header, narration, panels and composer while pressed, plus an optional **Clear stage while generating** toggle in **UI / UX** (scrolls prior turns above the fold during generation while keeping full history accessible by scrolling up).
  - Redesigned **Reasoning** disclosures with a transparent airy header, refined translucent compact button/bar proportions, added **Reading Colors** presets (*Classic Lilac*, *Ember*, *Moonlight*, *Monochrome*) + 5 color pickers with live preview in **UI / UX**, and added a structured **Usage Details** modal with per-request tabs (*Narration*, *Media Picker*, *Sheet AI*) under each turn.
- **Zero-inference roleplay controls.**
  - Added independent **Continue behavior** (*Play protagonist briefly* vs *World & NPCs only*), **Temporary scene direction** (`Composer → / → Scene direction…`, volatile tail with *Next reply only* auto-clear or *Until cleared* scope), and **Branch story from here** (`Turn menu → Branch story from here`) to fork any story at a retained snapshot with zero inference cost.
- **Audit integrity, accessibility & accounting hardening (F01–F25).**
  - **F01:** Durable `pending` revision tracking and strict revision-matched ACK in `localStories.ts` so failed uploads (`503`) followed by newer remote edits or deletions never overwrite or delete unconfirmed local edits.
  - **F02 & F03:** Broke the 8-second deadlock between fast sends and finishing Sheet AI commits (`waitingForSheetRef`), reconciled Sheet AI review proposals 3-way with `mergeManualEdits` so manual edits survive Apply, stopped premature history logging before approval, and displayed the full review diff list.
  - **F04, F05, F07, F08, F09, F12:** Unified primary-number stat diffing (`Strength 12 (+1 melee)`), respected locked (`!`) duplicate slots and multi-unit dropped quantities, rewound `readToTurn` on `Extend`, preserved per-swipe `lore` and guarded failed `sheetUpdate` cursor advances on swipe switches, retained the newest 200 history logs and protected the protagonist during cast caps, and checked full chapter content/bounds before committing a Part.
  - **F13, F15, F17, F20, F21, F22, F25:** Counted cancelled/timed-out Sheet AI calls exactly once, shared `useFocusTrap` across `Drawer`, mobile `CharacterPanel` (`tabIndex={-1}`), and `UsageDetailsModal` plus accessible `Player Persona` checkbox naming, added `prompt_cache_hit_tokens` and `x_nanogpt_pricing.cacheReadInputTokens` cache aliases without double summing, expanded `{{user}}` in authored openings, prevented notes-only replies from leaking into subsequent history, surfaced partial Part errors & manual vs automatic labels cleanly, and based local-model header dollar hiding on the active connection.

## 0.12.1 — Reasoning token counter & parenthetical stat support

- **Show token count instead of word count on the Reasoning disclosure.** Both the narrator turn **Reasoning** tab (`TurnView`) and **Story Architect** thinking/reasoning disclosures now display exact provider-reported `reasoning_tokens` (e.g. `· 312 tokens`), falling back to a live estimate (`· ~180 tokens`) while streaming or when a provider does not report reasoning token usage separately.
- **Recognize space-separated stats with parenthetical modifiers in Character Panel.** Lines like `Strength 12 (+1 melee)` now parse as structured stats so their values and `−`/`+` attribute point steppers work seamlessly alongside colon-separated stats.

## 0.12.0 — Full-codebase audit hardening, prompt-cache diagnostics, streaming bundle export & UI performance

- **Persistence, Master Vault & Sync hardening.**
  - Removed blind offline Master Vault keyring auto-pruning in `StoriesPanel` so signing out or opening a fresh device never deletes story keys; added a Master Vault conflict-backup recovery UI (`mergeConflictBackup` / `discardConflictBackup`) and rotated data-key + recovery-key display on password change.
  - Serialized all Master Vault mutations across tabs (`withCrossTabLock` + coalesced sync), decoupled IndexedDB autosave from background plain-story uploads with conflict-copy protection (`base`), added HTTP `412` decrypt-and-merge to Character Library sync plus full plain-mode sync, and added zero-copy streaming bundle exports (`serializeBundleBlob`) plus `verifiedKey` fast autosave encryption.
  - Fixed schema-aware media reference walking (`collectStoryMediaRefs`), v1–v3 legacy hydration, >8 MB PNG upload optimization (`sniffImageFormat` pre-check before downscaling), and LAN non-HTTPS ID generation (`crypto.getRandomValues` fallback).
- **Prompt caching, Sheet AI, Memory & Inspector clarity.**
  - Separated **Last exchange** (narration/impersonate) from **Last background exchange** (Sheet AI & chapter summaries) in the Request Inspector with accurate round purpose labels (`narration`, `media selection`, `sheet update`, `chapter summary`, `impersonate`), and stopped Media Picker 0%-cache calls from diluting narration cache ratios (`statsOf`).
  - Added optional sticky cache affinity keys (`session_id` on OpenRouter, `prompt_cache_key` on `api.openai.com`), fixed exponential ReDoS in `prompts.ts`, hardened `App.tsx` live `getSnapshot()` reads + double-submit `busyRef` locking + Sheet AI write deferral during in-flight turns + reload spend-abort race.
  - Hardened Sheet AI & Protagonist Panel (`sheets.ts`, `panelActions.ts`): inventory stacking strictly matches `xN`/`Nx` quantities without mutating numbers in item descriptions (e.g. `Health Potion - restores 25 HP`), supports bold headings, leading `2x` equip decrements, anchored stat numbers ignoring parenthetical bonuses like `Strength 12 (+1 melee)`, locked-slot enforcement, dual-wield counts, `section`-aware Undo, and `mergeManualEdits` deletion/metadata preservation.
  - Hardened multi-level chapters (`chapters.ts`): strips `<notes>` in verbatim ranges, requires explicit `T<n>` for thread closing, handles pipe-table `## Lore` rows, bounds open threads sent to summarizer, compacts 5-chapter Arcs mid-batch, and rewinds `sheets.readToTurn` cleanly on Retry/Delete/Swipe.
- **Server security, SSRF/DNS-pinning, Windows FS & Launcher.**
  - Unified network egress protection in `server/netGuard.ts` (strict IPv4/IPv6 CIDR checks covering NAT64/6to4/Teredo/ULA without false-blocking public domains like `ffmpeg.org`, FQDN dot normalization, fail-closed DNS resolution + pinned socket lookup, and strict MCP header/CRLF sanitization).
  - Hardened Windows atomic writes (`renameWithRetry` on `EPERM`/`EBUSY`), JSON/URI-aware secret redaction (`server/fsStore.ts`), HTTP MCP localhost/own-port guards + safe scaffolding, Playwright browser egress limits, SSE stream tool-call caps, `lab.ts` O(1) log stat + quota enforcement, `remote.ts` serialized TLS/Tailscale setup, and `Start SillyNexus.bat` port/update safety.
- **Authoring schemas, Story Architect, Import/Cards & Models.**
  - Synchronized `story.schema.json` + regenerated `storyValidator.generated.js` (`play.menus` modern & legacy templates, `play.sheets.every` 2–5), fixed Story Studio `sheetsEnabled: false` & language propagation, Story Architect `customMechanics` schema + web-image matching + tool-history closure, Character Card `$&` macro safety, ZIP64 bounds validation, accent-insensitive lorebook matching, fenced code blocks in Markdown, Impersonate scene-NPC detection & leading-user turn normalization, and model-browser version grouping (preserving parameter sizes like `0.5b`/`1.5b` and never hiding stable releases behind previews).
- **Streaming performance, UI polish, dead code removal & 25-turn soak CI tests.**
  - Memoized `TurnView` and `Markdown` with referentially stable turn action callbacks in `App.tsx` and eliminated idle 60 Hz reveal ticks in `Narration.tsx` so long stories stream at O(1) render work per token.
  - Synced protagonist toggles across `CastWing` & `SheetsPanel`, enabled passwordless Character Library access in `CastWing`, hardened async unmount/abort/validation handling across 23 Home/Settings/Vault/Models/Authoring panels, removed dead `DiceRoller.tsx`, and added a 25-turn soak + schema-contract regression test suite (`tests/v012-audit-soak.test.ts`).

## 0.11.3 — 36 MB Vault v2 story ceiling, snapshot bloat fix & compact save-error banner

- **Raised Vault v2 story text limit from 4 MB → 36 MB (9× larger).** The old 4 MB cap was a legacy Vault v1 constraint from when images shared the same 50 MB envelope. In Vault v2 images live in separate blobs, so encrypted stories now accept up to **36 MB** of story JSON (`50 MB` envelope, matching the server ceiling) without blocking long campaigns.
- **Eliminated ~70–88% of hidden per-turn snapshot bloat.** Modern v0.11+ snapshots no longer duplicate unchanged `codex` lorebooks into every turn/swipe snapshot, no longer store redundant `preReplySheets` or duplicate `sheetUpdate.sheets` copies, automatically prune non-latest swipe/sheet caches (and recover old bloated saves on the next turn), and enforce a 6 MB snapshot byte budget while always keeping at least the 5 newest undo turns.
- **Non-blocking save-error banner.** Compacted the save-error banner on desktop and mobile so it never takes over the screen, added a direct **Retry save** button, and added a **Hide (`✕`)** button while keeping the header save status visible.

## 0.11.2 — Character Panel & game menu redesign, Impersonate, protagonist reconciliation, unlimited sheets, cleaner model browser & Master Vault fixes

- **Redesigned Character Panel, Sheets viewer & 17 distinct game menus.** Fixed the `.pp-*` CSS collision with `ProviderPicker` by isolating the Protagonist Side Panel in its own `.cp-*` namespace with fixed header/footer, smooth native scroll, 2-column Attributes grid (with `−`/`+` point spenders for both `:` and space syntax), horizontal Wealth bar, compact gear/inventory rows, and a true left sidebar drawer on mobile with section filter tabs (hiding the floating HUD on phones). Fixed oversized SVG icons in `SheetsPanel` with explicit `16×16` sizes and a structured `RenderedTextSheet` view. Gave all 17 RPG menu templates distinct palettes/headers and split consecutive `> [template]` blocks into separate cards.
- **Impersonate composer menu.** Added the **✎ Impersonate** button next to Continue: opens a compact menu that streams 3 distinct, editable protagonist action/dialogue suggestions using a dedicated protagonist-coach prompt with only the latest 3 turns and immediate protagonist/scene context (fast, low-cost, never advances the story). Pick one to edit before sending, click **New ideas** to re-roll, or close to keep your draft untouched.
- **Protagonist conflict reconciliation on story import.** When importing a story that already defines its own protagonist and opting into **Use my saved protagonist**, you can now **Reconcile for this story** (or replace completely): applies your saved name/traits, keeps story-specific context (role, renamed story sheet with the old name as alias), archives replaced story details inside `Notes` (`[Story original protagonist]`) only for that story, and lets you preview & edit every field before importing without modifying the saved server protagonist.
- **No character length cap on Character Sheets.** Removed the 8,000-character limit across sheet creation/editing, Character Library, Saved Protagonist, Story Studio/Creator, Story Architect, and story package import/schema validation (keeping only the non-blocking token-size hint above 1,500 chars).
- **Realistic chapter memory compression & editable verbatim reserve.** Added editable **Recent turns kept verbatim** (`reservedTurns`, default `20`, range `5–100`) and optional **Custom summary word cap** (`100–6,000`), and raised chapter compression budgets to realistic roleplay ratios (`high`: 15 words/turn = 300 words per 20 turns, `medium`: 35 = 700, `detailed`: 75 = 1,500; Part arcs: `0.33×`).
- **Cleaner Model Browser without subversion bloat.** Automatically hides older dated snapshots and minor subversions within the same model family by default (e.g. non-`latest` `4.1-flash`/`4.1-pro` snapshots, older `v3.1`/`0324` builds when `v3.2` exists) while keeping distinct tiers (`flash`/`pro`/`:free`), favorites, and your active model visible — with a one-click **Show all versions (+N)** toggle and automatic reveal on direct search.
- **Master Vault ghost cleanup & reader navigation polish.** Fixed the Master Vault linked-story counter so deleting or converting a linked story updates immediately with zero ghost entries, and added safe automatic keyring pruning once the library finishes syncing. Fixed the top-left `<` button to return directly to the full Home Library (without locking encrypted stories in RAM), centered no-art reading columns over a subtle full-bleed ambient sky, and fixed Theater Mode / mobile `All sheets` overlay layering.

## 0.11.1 — unlimited scene sheets, full Sheet AI settings & live 0%-cache cost pre-calculation

- **No total character cap on loaded sheets.** Removed the 6,000-character scene sheet cap (and the 10-sheet Sheet AI prompt cap), so every active character sheet matching the scene (`Always` or mentioned in your input / last 2 visible turns) loads in full without truncation or omission. Hidden narrator `<notes>` no longer pull off-screen characters into the scene, and unnumbered `+ Item` additions now stack cleanly onto existing inventory items.
- **Full Sheet AI configuration.** Configure the background Sheet AI model via the model browser, a direct Model ID input (for local/custom endpoints), or reset to inherit the narration model, plus independent provider routing, reasoning controls, **temperature** (defaults to `0.2`), and output token limit.
- **Live next-call token & 0%-cache cost pre-calculation.** Both **Story settings → Character sheets** and the **Inspector** show the exact estimated input/output tokens and USD baseline cost (plus output-limit ceiling) for the next Sheet AI call using the live fixed-provider or model-catalog rate, calculated strictly at **0% prompt cache**.

## 0.11.0 — game-style menus, free-text character sheets, Protagonist Panel & multi-level memory

- **Game-style system menus (17 templates + 4 tones + custom templates).** Narration blockquotes tagged with `[status]`, `[quest]`, `[inventory]`, `[combat]`, `[message]`, `[shop]`, `[relationship]`, `[craft]`, `[level]`, `[loot]`, `[diary]`, `[calendar]`, `[lore]`, `[map]`, `[dialogue]`, `[system]`, or `[stats]` render as RPG/system cards with color-coded progress bars, badges, checkboxes, rarity pills, and compact inline icons — plus 4 tone modifiers (`warning`, `urgent`, `rare`, `success`) and user-defined custom templates in **Settings → Menus**. A unified line grammar powers both menus and character sheets, and Narrator's notes now carry a short `Now:` line.
- **Free-text character sheets updated by a cheap background Sheet AI.** Replaces DM function calling and dice rollers during narration so every turn stays a single, fast, 95%+ KV-cacheable narration request. Character sheets live as editable plain text with `!` line/section locks, smart numeric/quantity/currency updates, concurrent manual-edit merging, per-line Undo, a 6,000-char in-scene budget for non-protagonists, and automatic lossless migration from legacy mechanics sheets, journals, rules, and custom stores.
- **Interactive Protagonist Side Panel.** Collapsible left panel on wide desktop (slide-over drawer on tablet/Theater, full-screen on phone) to spend unspent attribute points, equip/unequip gear, mark items to sell, or drop items. Pending changes accumulate as undoable pills, replay cleanly against background Sheet AI updates, attach cleanly to your next turn (narrated or already settled), and preserve two-baseline snapshots so Undo reverts panel clicks while Retry keeps them.
- **Multi-level chapter memory, Open Threads & Codex suggestions.** Chapter summaries can now run automatically in the background (or stay manual). When 10 loose chapters accumulate, the oldest 5 automatically fold into a **Part** (Arc) while keeping the original chapters intact for inspection or splitting. Each chapter summary also extracts **Open Threads** (`T#`, up to 30 newest sent to the narrator) and up to 3 unpinned keyword **Codex suggestions** at zero extra requests — keeping prompt caching intact. Chapters and Parts can be edited, rewritten with side-by-side comparison, deleted (with verbatim fallback ranges), or split.
- **Security, sync & performance hardening.** Fixed proxy/DNS SSRF checks on remote endpoints and HTTP MCP servers, locked down unauthenticated `/api/health` metadata, enforced Character Library media quotas + symlink protection, added `mtime` metadata caching and orphan media GC to passwordless server sync, prevented in-flight save/sync races and silent 409 clobbering, fixed fractional-DPI scroll loops and Story Architect multi-round reasoning accumulation, and sped up `Start SillyNexus.bat` launches.

## 0.10.1 — Docker deployment and automated GHCR images

- **Pre-built Docker images.** Multi-architecture images (`linux/amd64` and `linux/arm64`) are now published automatically to GitHub Container Registry (`ghcr.io/abisswrath/sillynexus`) on every release, so Linux and self-hosted setups can pull updates with `docker compose pull && docker compose up -d` instead of building from source.
- **Single persistent volume.** Added `SILLYNEXUS_ENV_FILE` and `SILLYNEXUS_TLS_DIR` so stories, characters, media, and API keys saved from **Settings** (`/data/.env.local`) persist cleanly inside `/data` across container updates.
- **Docker-aware updates & graceful shutdown.** Running inside the Docker image runs as non-root (`node`), includes a built-in `/api/health` health check, closes idle sockets cleanly on `SIGTERM`, and shows Docker update instructions instead of the Windows launcher updater.

## 0.10.0 — narrator's notes and a Retry+ that keeps the scene

- **Narrator's notes.** After each reply the narrator can leave itself a short private plan, so a story keeps its direction from one reply to the next instead of starting its thinking over. Only the newest notes go back, the plan follows what you do, and characters do not know it. The reader hides it; edit a reply to read or change it. On in new stories; in existing ones turn it on in **Settings → Chat settings**.
- **Retry+ rewrites the same scene.** The narrator now gets your last message, the reply on screen and your guidance, and changes only what you ask for. Before, it got the guidance alone and started over.
- **One Retry button in the composer.** It is **Retry** with the box empty and **Retry+** with text in it. The text stays if the request fails or you stop it.
- **Your message and the reply have their own menus.** Edit, retry and delete each one on its own: for example, edit what you wrote and retry to get a reply for the new text.
- **Erase works message by message.** It removes the reply first and your input next. Before, the button switched off after the reply and your input could not be removed.
- **Scrolling stays where you leave it.** The animation that follows a new reply never quite finished, so it could pull the text back down afterwards and kept working in the background. It now ends.

## 0.9.0 — app global policy and your own reply length

- **App global policy.** One text of your own, encrypted with its own password, that you can attach to any story: when you create or import it, or later in its settings. It is sent exactly as written, at the end of the system message. Stories without it send nothing extra. It replaces the **Extra storyteller prompt**; text saved there opens with the same password.
- **Edits reach your stories.** A story with the policy takes your changes the next time you play it with the policy unlocked, and keeps playing with the version it has otherwise. The inspector and the logs show only its length, and readable exports leave it out.
- **Two new narration lengths.** **AI decides** lets the model fit each reply to what is happening, and **Own range** takes the paragraphs you type, such as `3-6` or `2-8`. Both are available wherever a play style is chosen, and story packages accept them.
- **Clearer system prompt.** It no longer asks about a mode tag that does not exist, allows OOC answers where it forbade anything outside the story, and allows the `>` blockquotes of System notices where it forbade all Markdown. Stories with the unedited earlier prompt get the new one; edited prompts stay as they are.

## 0.8.1 — sync, vault, mechanics, Story Architect & UI hardening

- **Server & multi-device sync hardening:** separated passwordless sync access from host admin controls (`/api/remote`, `/api/server-key`, `/api/update` require direct localhost when no server passphrase is set), added IPv6 `[::1]` Host/Origin support, checked `unserveOnTailnet` failures before clearing Tailscale config, added case-insensitive plain-story locks, `409` delete-tombstone anti-resurrection guards, total media quotas, symlink rejection, and a 10-minute GC grace window + strict `mediaIndex` validation for the Character Library.
- **Safer vaults & migrations:** added `pendingDeletes`, generation guards (`clearGen`/`editGen`), and strict media+story ACK checks to passwordless sync; verified complete media integrity before Encrypted ↔ Passwordless migration; added cross-tab locking + `.conflict` backups for Master Vault password changes; and added IPv6 private/link-local detection for local model endpoints.
- **Mechanics & Custom Functions fixes:** persisted Custom Function receipts across reloads, fixed deduplication so distinct `reason` parameters never collide, matched `character_table` rows by `sheetId` across NPC renames, blocked roll-bearing custom functions when `dice: 'off'`, budgeted Journal separately from Custom Stores, and remapped literal `customFunctions[].actions[].sheet` IDs on import.
- **Story Architect reliability:** defined explicit `customStores` and `customFunctions` tool schemas in `apply_story_edits` (plus top-level core field & JSON-Schema parameter tolerance), remapped author store ID aliases to generated `cs_*` IDs, preserved `codex` keywords/pinned flags on partial edits, kept `tools` on the final round for proxy compatibility, fixed `reasoningOverride: 'off'`, and improved composer padding and smart auto-scroll.
- **UI & UX polish:** isolated nested modal form submits (`Escape`/`Tab` dialog stack so unlocking Master Vault inside New Story/Import never submits the parent form passwordless), filtered multi-story package media per story, auto-closed the Story settings drawer on **History → Edit last input**, fixed Create Storyline tab specificity, and cleaned punctuation from duplicated bookplate monograms.

## 0.8.0 — passwordless by default, multi-device server sync, local-model header & refined UI motion

- **Passwordless stories by default — synced across all your devices.** New and imported stories now default to **No password** and sync automatically with your SillyNexus server (`/api/plain-stories` and `/api/plain-characters`), including every cover, background and foreground sprite. Open SillyNexus on your PC or phone and play immediately without passwords. Optional AES-256-GCM encryption and **Master Vault** stay one click away, and you can toggle **Encrypt new stories with a password by default** in **Settings → Play Style**.
- **Two-way migration (Encrypted ↔ Passwordless).** Any existing encrypted story can now be converted to passwordless from **Library → More → Remove password…** (decrypts the story and all its images, syncs it to the server, and removes the encrypted copy). With an unlocked Master Vault, **Convert vault stories to passwordless…** migrates all linked stories in one step. Encrypting any passwordless story into a password or Master Vault still works in the other direction anytime.
- **Passwordless server hosting (including Tailscale & home Wi-Fi).** Choose whether you want a server login password during first start (**Connect your AI**) or change/remove it anytime in **Settings → Sync & Devices → Play on your phone or other devices**. Setting **No password (instant open)** writes `SILLYNEXUS_NO_AUTH=on` so private networks (such as a Tailscale tailnet or trusted home Wi-Fi) open straight into your library with zero login screens. Local MCP `stdio` commands remain restricted to this computer.
- **No `$$$$` on local models + decoupled header toggles.** When connected to a local model server (`localhost`, `127.0.0.1`, or home LAN) that reports no USD cost, dollar indicators never appear in the title bar — only your context (`ctx`) and cache (`cache`) remain visible. In **Story Settings → Interface** (and **Settings → Play Style**), **Show cost ($) in header** and **Show context & cache in header** are now completely independent, while per-message cost stays inside the expandable tab under each reply.
- **Refined Story Creator, Architect & menu animations.** Added a live readiness indicator and completion dots on the Create Storyline step tabs, smooth exponential ease-out (`cubic-bezier(0.16, 1, 0.3, 1)`) transitions across Home pages, Story Creator tabs, Settings sections, Story Architect messages/quick prompts, pop-up menus, disclosures, and the gameplay sidebar Drawer — all honoring system and in-app reduced motion.

## 0.7.0 — a Story Architect you can watch think

- **Live replies.** The Story Architect streams its answer as it writes it. While the model thinks or calls a tool, a status line says so ("Thinking…", "Calling web_search…") instead of a fixed "Thinking & executing batch tools…".
- **Reasoning above the reply.** The model's reasoning streams live and then folds above its reply, with a word count, like narration. Turns that call tools keep the reasoning from every round, not only the last one.
- **Choose the Architect model with the model browser.** The free-text model and provider fields are replaced by the same browser narration uses, with filters, favorites and provider routes. **Use default model** goes back to the model in Settings.
- **Real Markdown.** Architect replies render headings, lists, bold, italics and chips like the reader, instead of showing `**` and `#` as text.

## 0.6.2 — local MCP commands stay on this computer

- **New `CONTRIBUTING.md`** with the project's principles, setup, checks, code guidelines and how to report bugs and security issues.
- **Security: local MCP commands are only set up on this computer.** `tailscale serve` and `cloudflared` connect to SillyNexus from `127.0.0.1`, so 0.6.0 took every device signed in through them for this computer and let it add stdio MCP commands or build Node.js MCP scripts that run here. Requests carrying the forwarding headers these proxies add (`X-Forwarded-*`, `Forwarded`, `Via`, `CF-Connecting-IP`, `Tailscale-User-*`) now count as remote. Open SillyNexus at `localhost` on the computer to manage local MCP commands. Servers already set up keep working from other devices, remote HTTP MCP servers can still be added from anywhere, and `SILLYNEXUS_ALLOW_REMOTE_MCP=1` remains the explicit opt-in.

## 0.6.1 — public npm registry for every dependency

- **Dependencies download from the public npm registry.** 0.6.0 recorded 90 packages in `package-lock.json` from a private npm mirror, so installs and updates depended on a server outside the project. All 196 entries now point to `registry.npmjs.org`. Each file was checked against the hashes npm publishes before the switch; package versions are unchanged.
- **Stronger integrity checks.** Every locked package is verified with SHA-512 (105 were only checked with SHA-1).
- **Project `.npmrc`** pins the public registry, so a machine with a different global npm registry cannot write a private mirror into the lockfile again.
- **Parallel browser tests** give each shard its own Playwright compile cache; a shared one could fail with `EPERM` on Windows.

## 0.6.0 — Story Architect Agent, MCP Hub, Internal Browser & Ordered Workspace

- **AI Story Architect Agent:** batch-optimized multi-tool creator inside **Create Storyline** that patches your live draft, imports from Character Library, reads existing stories (via Master Vault or local-only password prompt), and optionally adjusts app defaults while preserving KV prompt caching with high-water-mark compaction.
- **MCP Hub & Local MCP Server Builder:** connect local `stdio` or remote `Streamable HTTP` MCP servers with lazy tool discovery, parallel batch calls, resource reads, and autonomous local Node.js MCP scaffolding gated behind local code review and secret entry.
- **Internal Web Browser & Artwork Importer:** SSRF-protected web search, fast `@eN` HTML snapshots, optional Playwright JS rendering, CSP-safe same-origin image previews (`/api/web/image-preview`), and one-click Cover/Background/Foreground import.
- **Ordered Top-Level Navigation & In-App Changelog:** dedicated full-page **Settings** (categorized into Connection, Play Style, Sync & Devices, Updates & Privacy) and searchable **Changelog** workspaces right in the top bar; slide-over sidebars now appear only while reading/playing a story.
- **Live-Play & Mechanics Fixes:** `RunawayGuard` monitors reasoning/thinking streams to stop infinite thinking loops; Custom Functions support conditional `when: "always" | "roll_pass" | "roll_fail"` actions; `update_journal` accepts 1,000-char situations and optional `title` when updating by `id`; `set_status: archived` resolves `not_deletable`; chapter summary timeout raised to 5 minutes with `{{language}}` and unconstrained default output tokens.
- **Security & Stability Audit Hardening:** IPv6 hex SSRF protection (`[::ffff:7f00:1]`, `[::ffff:a9fe:a9fe]`) + DNS-pinned outbound sockets, loopback-only `stdio`/scaffold guard, atomic `0o600` MCP config persistence, secret redaction in MCP logs, bounded upstream/telemetry/lab buffers, streamed telemetry downloads, and NFC ZIP duplicate rejection.

## 0.5.0 — better-paced stories, story language and character cards

- **Better-paced narration.** The default storyteller prompt and narrative preferences were rewritten. The pace follows the story's own prompts; otherwise scenes linger on what matters, move briskly through routine, and stop where an important decision for the protagonist comes up. Replies don't reuse earlier lines, gestures or descriptions. Characters act from their own goals and limits. The tone follows the story: epic when the stakes call for it, never edgy by default. Content stays unfiltered. Stories that kept the previous default prompts get the new ones automatically; prompts you edited are left alone.
- **Writing to avoid:** a new editable prompt lists the stock phrases, words, gestures and names language models overuse in fiction ("barely above a whisper", "a testament to", Elara…). Add your own or clear it.
- **Clearer protagonist control.** Each mode now says plainly who decides and who writes the protagonist, and states that it takes priority over the general writing modes. Before, the Director mode said both that the narrator had no control of the protagonist and that it should write their actions. When the AI plays your character too, it makes everyday choices but leaves the important decisions to you.
- **Story language:** choose the language the narrator writes in (Play style → Story language).
- **Keyword codex entries are sent once.** An unpinned entry with keywords now goes with the message that mentions one of them and stays in the story history until that part leaves the context. In 0.4.0 it was re-sent with every turn while a keyword appeared in the last three turns, and could also send secret (unrevealed) entries. Story packages use the same `keywords` field.
- **Create Storyline:** lorebook entries left without keywords are always sent, as the form says. Before, they were saved unpinned and never reached the narrator.
- **SillyTavern character cards:** import a card as a story from a PNG or JSON file (V1, V2 and V3), including alternative greetings and the character book.
- **Install on your phone:** SillyNexus can be added to the home screen and opens like an app.
- **Faster start:** panels, Story Studio, Create Storyline and the character library load on demand, and React stays cached between updates.
- **Phones:** going back from **View scene** to the text keeps your reading position instead of jumping to the start.
- **Settings** no longer requests the other-device setup from servers that do not offer it, which left a failed request in the browser console.
- Built with Vite 8, Vitest 5 and TypeScript 7.
- Developers: `npm run test:browser:parallel` runs the browser suite in parallel shards, each with its own test server.

## 0.4.0 — encrypted character libraries, Story Studio and model routing

### Master Vault & Character Library
- Optional **Master Vault** encrypted keyring (`Argon2id` + `AES-256-GCM` + optional 256-bit recovery key) synced as opaque ciphertext via `/api/master-vault`.
- Unlock once per session to open linked stories in 1 click, automatically protect new/imported/Studio stories with unique 256-bit per-story keys, link existing stories on unlock, rotate the master password, or lock the entire vault from RAM in one click.
- Keep reusable characters, player personas and named sprites in an encrypted library. Import a story package's cast or link a character and its artwork into another story.

### Custom Functions, Custom Tables & Keyword Lorebook
- **Tables & Notes** tab in Sheets: create standalone tables, character-attached tables (e.g. relationships/affinity) and simple text blocks with live inline editing and optional narrator context inclusion.
- **Custom Functions** creator (100% opt-in, zero token cost when disabled): define deterministic declarative DM functions with typed parameters, multi-step atomic actions across custom tables, text blocks, character sheets and dice, 1-click starter presets, and a 0-token live sandbox tester.
- **Keyword-triggered Lorebook** in Codex: unpinned entries with comma-separated keywords auto-inject into the volatile tail only when mentioned in recent turns (zero extra LLM calls, prompt-cache safe).

### Integrated Story Studio
- Built-in **Story Studio** in the library with 3 zero-token starter blueprints and an **AI Story Architect** that drafts title, premise, cast, keyword lorebook, selectable openings, art prompts and optional mechanics packs for review and editing before creation.
- **Create Storyline** brings the story, media, cast, advanced settings and save preview into one workspace on desktop and mobile.
- Optional manual on-demand BYOK image generation (`/api/generate-image`, never called automatically per turn).

### Visual & Performance Upgrade
- Show costs, balances and model price filters in US dollars, including sub-cent charges. Existing story totals keep their original value.
- Choose a model before its serving route. Text catalogues omit dedicated vision/batch variants; all cards have local artwork. Compare reported route telemetry and select advertised service tiers, including Flex.
- **Theater VN** layout toggle alongside Classic Reader (preserving the 1 background + 1 foreground model) with glassmorphic reading column, atmospheric time-of-day lighting, airy Focus header, full-screen desktop scene view, compact **Protagonist HUD**, and inline confirmed mechanical outcome chips.
- Isolated `Composer` component so typing never re-renders the story transcript; accurate play-style and DM-function indicator in the toolbar.

### Security & Reliability Hardening
- Bounded Test Lab logs, symlink-safe bounded file reads (`lstat`), and read/delete serialization in `server/lab.ts`.
- Malformed URI decoding returns `400` in static serving, selective eviction in login `RateLimiter` preserves active lockouts, single atomic fsynced multi-key writes in `.env.local`, remote SSRF guard for private/loopback targets, stricter ZIP local-header and overlap validation in `zipReader.ts`, and `vaultController.ts` sync flush / lock fixes.

## 0.3.0 — play from your phone

- **Settings → Play on your phone or other devices** sets up other devices without editing files: choose an access passphrase, turn on the home network and/or Tailscale, and SillyNexus restarts itself with the launcher.
- **At home, on the same Wi‑Fi:** a second, HTTPS address for the home network with a certificate SillyNexus makes on your computer, so protected stories work on the phone (one certificate warning on the first visit). Virtual adapters (WSL, Hyper-V, VPNs) are left out of the addresses shown.
- **Anywhere, with Tailscale:** detects Tailscale, explains each missing step, and publishes SillyNexus with `tailscale serve` on a free HTTPS port without replacing anything else you publish.
- Each address comes with a QR code to scan with the phone and a copy button.
- New settings `SILLYNEXUS_LAN`, `SILLYNEXUS_LAN_PORT` and `SILLYNEXUS_TAILSCALE_HOST`; the remote access guide is rewritten around the new card.

## 0.2.0 — play your way, any AI, automatic updates

### Play styles

- Five presets for different ways of roleplaying: **Director**, **Classic roleplay**, **Text adventure**, **Co-written novel** and **First person**, each fully adjustable.
- New **Tense** setting (present or past) and a new way to play, **You write your character**: your text stays as written and is shown as part of the story, and the narrator continues with the world and the other characters without retelling or controlling your character.
- Third-person play refers to your character by name, and the cast labels your character to match the perspective.
- Default play style in **Settings → How you like to play**, a style picker and optional character name in **New story**, and a **Play style** section in each story's settings.
- The composer hint and the empty-story hint follow the play style.
- Story packages can set `tense` and the `own` protagonist control; packages that leave the style out use your default.

### Any AI provider

- First start shows **Connect your AI**: NanoGPT, OpenRouter, a model on this PC (Ollama, LM Studio, KoboldCpp, llama.cpp, text-generation-webui) or any OpenAI-compatible service, with a connection test and the provider's model list.
- Keys for custom endpoints can be saved on the server (`CUSTOM_BASE_URL` / `CUSTOM_API_KEY`) and are sent only to that exact address. Local model servers work without a key.
- Chapter summaries no longer use a NanoGPT-only model on other providers; they use the story's model unless you choose one.
- The model browser hides NanoGPT's subscription filter for providers that have no subscription.
- The Windows launcher no longer asks for a NanoGPT key.

### Updates

- The app checks this project's GitHub releases and shows a notice in the library when a new version is out. **Settings → Updates** shows your version, **Check now** and the release notes.
- With the Windows launcher, **Install and restart** downloads the release, keeps your data, keys and stories, reinstalls components, rebuilds and reloads the page. Git checkouts are told to `git pull` instead.
- `SILLYNEXUS_UPDATES=off` in `.env.local` turns the check off.

## 0.1.0 — first shared release

The first version of SillyNexus prepared for other people to install and play.

### Play

- Narration-first reader with one background and one foreground, a compact composer and per-message actions: Extend, Retry (with guidance), alternatives, Edit and Delete.
- Continue (the narrator plays your next move), OOC directions, Undo last turn and Edit last input.
- Perspective (1st, 2nd or 3rd person), protagonist control and narration length per story.
- Streaming narration with optional readable reasoning, gradual reveal and reduced motion.

### Stories

- Library of story covers; create, duplicate, import and export.
- Per-story password encryption (Argon2id + AES-256-GCM) with optional recovery keys and encrypted exports.
- Story packages (`.zip` / `.json`) with art, several openings, cast, codex and prompts, plus an authoring guide, schema and example for writing packages with another AI.
- Saved protagonist and extra storyteller prompt, each behind its own password.
- Optional character sheets, DM functions and dice, with a Mechanical outcomes record per turn.
- Manual chapter compression for long stories.
- Password-less Test lab with full request logs.

### Models and cost

- NanoGPT, OpenRouter and custom OpenAI-compatible endpoints.
- Model browser with prices, context sizes, capabilities and filters; per-story model and provider route.
- Optional AI media picker with its own model, which chooses scene art by label after each reply.
- Cost meter and request inspector that show only what the provider reports.
- Keys in memory, or saved permanently to `.env.local` on the server PC.

### Setup

- One-click Windows launcher (`Start SillyNexus.bat`) that installs Node.js and the app, asks for a key and creates a desktop shortcut.
- Optional access from other devices through Tailscale, Cloudflare Tunnel or the home network, with a passphrase and encrypted sync.
