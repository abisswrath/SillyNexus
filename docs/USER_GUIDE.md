# User guide

This guide assumes the app is running and connected to a provider ([setup guide](SETUP.md)).

## The idea

You play the protagonist; the AI narrator plays the world and everyone else. How you share the writing is up to you (see [Play styles](#play-styles)). You can steer, rewind and edit at any moment.

## Play styles

People roleplay in different ways, so each story has a **play style**. Pick one of the presets, then fine-tune it if you like:

| Preset | How it plays | Viewpoint |
| --- | --- | --- |
| **Director** (default) | Say what your character does or what happens; the AI writes it as a full scene, without adding major choices for your character. | 2nd person ("you"), present tense |
| **Classic roleplay** | You write your character's part as a post; the AI continues with the world and the other characters and never retells, controls or speaks for your character. | 3rd person, past tense |
| **Text adventure** | Short commands ("open the door"); the AI writes only what you state and what happens next. Short replies. | 2nd person, present tense |
| **Co-written novel** | The AI also plays your character and makes everyday choices for them; important decisions stay yours. Long replies. | 3rd person, past tense |
| **First person** | The story is told through your character's eyes ("I"). You direct; the AI writes the scene. | 1st person, past tense |

**Fine-tune** lets you set each part on its own:

- **Perspective:** 1st person ("I"), 2nd person ("you") or 3rd person (your character's name).
- **Tense:** present or past.
- **Who writes your character:** *You direct, the AI writes it*; *You write your character* (your text stays as you wrote it and is shown as part of the story); *Only what you state*; or *The AI plays your character too* (it acts, speaks and makes everyday choices in keeping with who your character is, and stops where an important decision comes up: accepting a commitment, choosing a side, trusting or falling for someone, anything hard to undo).
- **Narration length:** short, medium, long, **AI decides** (each reply is as long as the moment needs) or **Own range**, where you type the paragraphs you want, such as `3-6` or `2-8`.
- **Narrative framing:** chooses how the narrator frames the session in the cached system prompt — **Uncensored collaborative fiction** (default; equal narrative authority without helpful-assistant deference), **World simulation** (causal world-running and strong friction against positivity bias), **Serialized novel**, **Classic roleplay** or **Unframed (minimal)**.
- **Anti-slop slider (`0`–`3`):** **Off** (0 tokens), **Light · Positive craft** (no blacklist, avoids the "pink elephant" effect on smaller models), **Balanced** (default; curated ban on top LLM habits) or **Strict** (full list). Editing **Custom prompts → Writing to avoid** overrides the slider until you click **Use slider**.
- **Prose clarity & vocabulary slider (`0`–`3`):** **Easy & plain** (simple everyday words and clear sentences), **Direct & grounded**, **Natural · Model default** or **Literary & vivid**, each previewed with a real public-domain prose excerpt.
- **Narrative flavor:** **Story-led** (default), **Expressive / Light Novel**, **Cinematic & punchy** or **Gritty & restrained**, also previewed with real public-domain excerpts.
- **World friction (`0`–`3`) & Tonal stability:** dial how guarded and consequential the world is (**Forgiving**, **Balanced**, **High friction**, **Harsh**), prevent cozy/playful stories from drifting into melodrama (**Lighthearted · Anti-melodrama**), or keep **Steady tension**.
- **Craft & reasoning switches:** **Earned romance & conditional intimacy**, **Profiles as a starting floor**, **Concise reasoning** (prevents reasoning models from drafting prose in `<think>`), **Minimal turn reminder**, and **Compact system core** (about 300 tokens instead of about 1,700; only while the System prompt is the untouched default).
- **Live editable prompt boxes:** every slider, selector and switch in **Play style → Fine-tune** opens a live editable **Prompt sent** disclosure showing the exact default instruction and token count for the selected step, so you can read or customize any option per story (or globally) and click **Reset to default** anytime.
- **Story language:** the language the narrator writes in, whatever language you type in. Pick one or type any other; non-English languages automatically ask for native idioms and dialogue punctuation instead of literal English translations.

Set your usual style in **Settings → Play Style → How you like to play**. New stories start with it, and so do imported story packages that do not choose a style themselves. Each story can change its own style at any time in **Story settings → Writing → Play style**; the change applies from the next reply.

## The library

The library is the home screen. Switch between the library, characters, creator, models, settings and changelog on the left, or along the bottom on a phone. You can search by title across stories with and without a password.

With two or more stories, the library has two lists:

- **Continue playing** holds the stories you have played, the latest first. Only a new reply moves a story up: importing, editing or opening it does not. Stories you have not played yet are left out, even when their author wrote the first turns.
- **All stories** holds everything. **Sort by** last played, name, story size, tokens used, turns or date created, and use the button beside it to reverse the order. This device remembers your choice.

**Story size** estimates everything a story holds: its world and what has been written in the open [playthrough](#playthroughs). **Tokens used** is what was sent to and received from the AI in all of them, as your provider reported it. For stories saved before 0.20.0 it is recovered from the replies they still have. A protected story gets its numbers when you first open it on this device, and they stay on this device.

- **New story** creates a story from a title, a premise, a play style and an optional opening.
- **Create Storyline** builds a story in steps. On a wide screen, write the premise and the opening side by side. Use **Media** and **Casts** to add art and characters, **Advanced** to choose packs, and **Save** to review the story and its protection. If you open a story or reload the page before saving, your text is there when you come back; **Start over** deletes it. Images are not kept. When your stories are encrypted, the text is kept only until you close or reload the page.
- **Import stories…** (or drag `.zip`, `.json` or character card `.png` files, or a folder that holds them, onto the button) adds story packages and SillyTavern character cards. Choose one file or [many at once](#import-many-stories-at-once).
- Click a cover, or **Unlock**, to open a story. **More** holds **Export**, **Duplicate**, password options and **Delete…**.
- **Writing resources** hold optional tools: **App global policy**, **Saved protagonist** and **Write a story with another AI**.
- **Test lab** (at the bottom) is a separate shelf of password-less stories for experiments. See [Test lab](#test-lab).

## Your first story

1. Click **New story**.
2. **Title** and **Premise**: who your character is, where the story starts and what is at stake. The premise is sent to the model with every reply, so keep the essentials there.
3. **How do you want to play?**: pick a [play style](#play-styles). It starts on your default from **Settings**.
4. **Your character's name** (optional): creates your character in the cast, which matters most in 3rd person.
5. **Opening text** (optional): your own first passage. Leave it empty and the narrator writes the opening.
6. **AI background & foreground picker**: leave it on if you plan to add art (see [Art](#art-backgrounds-and-sprites)).
7. **Story protection (optional)**: defaults to **No password (synced)** so the story opens in one click across your devices. Choose **Master Vault** or **Story password** (12+ characters, with an optional recovery key) if you want AES-256-GCM encryption at rest. You can encrypt or remove passwords from any story later via **Library → More**.
8. Click **Create story**.

For password-protected stories, the password stays only in the open tab; reloading, signing out or clicking **Lock** locks the story again.

**Before you disable the Master Vault:** it holds the only key of the stories you put in it. Press **Convert vault stories to passwordless…** first, or give each one its own password. Your Character Library needs nothing: it is kept without a password.

**Already branched a protected story?** Earlier versions could save the branch without a password. Check its own card in **Library**. If it says **Ready · No password**, use **More → Encrypt with password…** or, with your vault unlocked, **Encrypt into Master Vault**. Protecting the original does not change an existing branch.

## The reader

In **Reader**, the narration, shortcuts and input share one column. On a wide screen the illustration sits next to the text. With no art on stage, the text and input recenter together. On a phone, read over the scene and use **View scene** to hide the text until you tap the image or choose **Show story**. The phone's Back button closes whatever is open on top, then returns to the Library.

With a protagonist sheet, **Character** opens a full-height panel on the left in Reader at 1200 pixels and wider. The panel scrolls independently. Its filters reflect the sections in your sheet. Collapse it to make more room, or open **All sheets** to see the roster. On narrower screens and in **Theater**, the same control opens a drawer; press Escape or tap outside to close it.

The header shows the story title and an optional usage meter:

| Field | Meaning |
| --- | --- |
| **CTX** | Size of the last request's context. |
| **CACHE** | How much of it the provider served from its prompt cache (cheaper), when reported. |
| **LAST / SESSION / TOTAL** | Cost of the last reply, this session and the whole story, in **US dollars**. **Show cost ($) in header** and **Show context & cache in header** are independent in **Story settings → UI / UX**. Local and LAN connections always hide header dollar amounts, even if a previous provider billed the story. The totals are not erased. Open the metrics below a reply or the request inspector to see reported costs. |

Select the meter to open **Request inspector**. You can also open it from **/ → Inspect request**, even with the meter hidden. The header includes **Lock** for protected stories, **Models** and **Settings** for the current story.

**Models → Compare providers** (**Use this model** where the service has no providers to choose from) shows input, output and cached-input prices in USD/M beside quantization, time to first token, output speed and uptime when reported. Picking a row applies that exact model and route; **Back to models** cancels the tentative pick. The same browser is used for defaults, narration, the media picker and summaries. Logos and fallback emblems are local.

On the Library's **Models** page, the **Catalogue** selector also lets you inspect NanoGPT, OpenRouter, OpenCode or Venice while keeping your current connection. Switching the actual connection requires a separate confirmation and clears the previous temporary API key.

OpenRouter and NanoGPT expose selectable providers. On OpenRouter, authenticated latency and throughput use your regular inference key with OpenRouter only (never your management key). On NanoGPT an explicit provider is pay-as-you-go. Choose a **Flex** endpoint, or **Auto · Flex** if the model advertises a model-level tier; Flex can trade latency or availability for price. Ordinary Auto sends no tier. Venice exposes model-level speed and uptime, not a choice of upstreams; a generic endpoint may publish neither. Dash means unreported, not zero. Only the visible route panel refreshes; browsing makes no inference requests.

### Writing a turn

Type in the box at the bottom (its hint changes with your play style) and press **Send**. On a computer you can also use **Ctrl + Enter**; Enter alone adds a new line. To send with Enter instead (Shift + Enter then adds a line), turn on **Send on Enter** in **UI / UX**.

What you type waits for you if you visit the Library or reload the page. Each story has its own text. In a story with a password it is only kept in memory: reloading the page or locking the story forgets it.

- Write actions and intentions: *I search the captain's cabin.*
- Write dialogue with quotes: *"Who saw her last?"* Use the quotation mark or asterisk inside the input to wrap selected text in quotes or *emphasis*.
- Direct the world: *A second ferry appears out of the fog.*

What the narrator does with your text depends on **Who writes your character** in the story's [play style](#play-styles). By default it writes your character's chosen actions, not new ones you didn't ask for. With **You write your character**, write your character's part as you want it to read; the narrator continues from it.

### Composer buttons

| Button | What it does |
| --- | --- |
| **Character** | Opens the collapsible **Protagonist Side Panel** (or **Sheets** when no protagonist sheet exists) to inspect vitals, spend points, equip/unequip gear, mark items to sell or drop items. |
| **Story settings** (sliders) | Opens the same panel as **Settings** in the header. On the smallest screens use the header shortcut. |
| **Continue** | A new turn where the narrator advances the story without sending your draft. Choose in **Writing → Chat settings → Continue behavior** whether the narrator briefly acts for your protagonist or advances **World & NPCs only**. The built-in Continue request follows that choice; if you have a custom one, check its wording under **Writing → Custom prompts → Continue request**. |
| **Impersonate** | Opens a compact menu and generates 3 suggested protagonist actions/lines from the last 3 turns and protagonist profile (can be toggled per story under **Packs**). Pick one to drop it into the input box so you can edit it before sending, click **New ideas** to re-roll, or close the menu to keep your draft untouched. |
| **Retry** / **Retry+** | With the box empty, **Retry** writes the last reply again. Type what to change ("shorter", "she lies instead") and it becomes **Retry+**: the narrator gets your last message, the reply on screen and your text, and rewrites the same scene with that change. The sheet and LIVE changes of the old version are undone, and the narrator is told which ones, so it saves again those that still happen. Dice already rolled stand. Your text stays in the box if the request fails or you stop it. |
| **OOC** | Sends your draft as an out-of-character note: `[OOC: …]`. Use it for questions or instructions to the narrator. |
| **Erase** | Deletes the latest message. Your input and the reply are two messages: the first click removes the reply, the next one your input. |
| **/** | Quick commands: **Scene direction…** (next reply or until cleared), **Gallery**, **Chapters and memory**, **Inspect request**, **Send OOC direction**. Tab moves through the commands; Escape returns to the button. |
| **⤢** | Expands the input box for long text. |
| **Hold to view scene** (picture, bottom right) | Hold with the mouse, touch, Space or Enter to see the artwork across the entire window. Release to return to your draft. |
| **■** | Stops a reply in progress. A stopped request may still be billed. If part of the reply had already arrived, choose **Keep what arrived** or **Discard**. The same choice appears when the connection is lost and does not come back. What you keep is marked **Reply cut**, and **Extend** goes on from there. |

### Message actions

Your message and the narrator's reply are two messages. Click or tap either one (or focus it and press Enter) to open its own actions:

- **Extend** adds more prose to the latest reply. If the provider cut a reply, at the output token limit or with its own filter, the text you got is saved and marked **Reply cut**: Extend continues it from there.
- **Retry** and **Retry from here** write a new reply. **Retry with guidance…** rewrites the same scene with the changes you ask for. Earlier alternatives are kept; switch with **Next alternative** or by swiping on a phone.
- **New playthrough from here** copies the story up to that point so you can try something different. See [Playthroughs](#playthroughs).
- **Edit** changes the text of that message only. To get a new reply for an edited input, edit it and then use **Retry**.
- **Delete message** removes that message only: the reply, or your input. **Delete from here** removes it and everything after it.
- **Usage details** (inside the expandable metrics row under a turn) opens a structured breakdown modal with per-request tabs (*Narration*, *Media Picker*, *Sheet AI*) showing prompt, output, reasoning, cached tokens (%) and reported USD cost.

**Story settings → History** also has **Undo last turn** and **Edit last input**. After an undo, a notice offers **Put it back** for a few seconds.

Undo, Retry and Delete take back what the reply did to the scene, the sheets and **LIVE** entries. Characters and sheets that you added or deleted since that reply stay as you left them.

## Story settings

Open **Settings** inside a story. Choose a section in the side menu on desktop, or swipe the tab strip horizontally on smaller screens. With the keyboard, use the arrow keys to move between tabs, or Home and End to jump to the first and last.

![Writing and Systems in the story settings panel](images/story-settings.jpg)

### Overview

- **Narrator:** select the model (**Browse models, prices & capabilities**) and provider route. **Next context** estimates the size of the next request. When the provider says how much the model takes at a time, it shows that too, and warns you when the story almost fills it. Select **Inspect request** to see usage and configure [telemetry](#request-inspector).
- **Memory:** chapters and summaries for long stories. See [Long stories](#long-stories).
- **Protagonist & cast:** characters with name, role, appearance, personality and notes. Mark your character as **Protagonist (you)**. Open **Context for the narrator** to choose [which details travel](#dynamic-cast). Sending a profile does not place a character in the scene.
- **Codex & lore:** world facts, quests, achievements, living records and secrets with a built-in **"What can the Codex be used for?"** guide, category tabs, discovery counter, per-entry token counts and **Author edit / Player view** toggle.
  - **Pinned** always includes the entry, with its current text. Pins sit near the start of the request, where the provider can cache them, so pinning, editing or unpinning one means the next reply reads the whole story at full price, once. **LIVE** is a separate edit permission for [Narrator Tools](#narrator-tools). Unpinned entries can use automatic **trigger words**, **negative keywords** to block false positives, a **Call when** cue, or both automatic and on-demand lookup.
  - There is no limit on the number of entries, on their length or on their trigger words, and every entry a message mentions goes with it. Each one adds its tokens to the story from then on, so what fits depends on your model. The count is on each entry.
  - Supports **Read once** (one-shot events), **Unlockable (`???`)** discoveries, **Hidden (AI only)** GM notes, **Spoiler** tap-to-reveal shields, **locked-row teaser hints** (never sent to the AI), and `{{user}}` protagonist resolution.

### Writing

- **Play style:** choose a [preset](#play-styles), perspective, tense, language, who writes your character, narration length, narrative framing, the Anti-slop slider, prose clarity and narrative flavor.
- **App global policy:** attach, update or detach the [policy saved in the library](#saved-protagonist-and-app-global-policy). This option is not available for lab stories.
- **Custom prompts:** edit the narrator's rules, writing to avoid and reminders, including the instructions used by **Continue**.
- **Chat settings:** control **Continue behavior**, streaming, **Narrator's notes** (with **After reply `<notes>`** or **Before & after `<plan>` + `<notes>`** placement, plus automatic self-repair of unclosed tags on save), **Fate roll button (d20)** for local RNG risky-action rolls, reasoning, temperature, **Top-P**, **Min-P** and output token limit. Quick commands (`/`) also include **Plot nudge (next reply)** and **Roll fate (d20)**, while **Impersonate** offers both **Protagonist** actions and **Scene pivots**.
- **Core memories:** in **Memory**, pin up to 16 permanent core memories that stay intact even when older chapters fold into Parts, alongside chapter summaries that retain who knows which secrets and relationship texture.

### Systems

- **Character sheets:** enable tracking, choose direct narrator edits or a separate Sheet AI, and [open the roster](#character-sheets).
- **Menus:** enable **Game-style menus**, then choose **Templates…** to select built-in formats or define your own. For example, a `[quest]` block can show a checklist in the narration.
- **Expansion Packs:** see the active count and estimated prompt tokens. Choose **Toggle packs** to switch features on or off without removing their saved content.

### Packs (Expansion Packs)

Use **Story settings → Packs** or **Systems → Toggle packs** to choose **Memory & Chapters**, **Codex & Lorebook**, **Dynamic Cast**, **Character Sheets & Inventory**, **Game-Style Menus**, **Visual Scene & Media Picker**, **Director's Private Notes**, **Local Rules & Custom Functions**, **Narrator Tools** and **Protagonist Coach (Impersonate)**. Choose a preset (*Pure Story*, *Visual Novel*, *RPG / Isekai*, *Romance & Social*) or toggle packs individually. Turning a pack off keeps its data.

**Narrator guide** adds a short description of enabled features to the system message. Turn it off to omit the explanation, not the features. It is separate from the editable System and Storyteller prompts. Under **Local rules**, give each rule a name and a short instruction. Leave the triggers blank for a standing rule, or add words that apply or block it for the next request. Rules are plain text, not scripts or callable tools.

### Narrator Tools

Turn on **Packs → Narrator Tools** for a story using a model and provider that support native tools. All four presets leave it off. It is independent of Local Rules and the **Fate** button. An ordinary turn can still finish in one request. Each round of calls adds a narrator request, up to 12 in one turn. There is no quota on corrections, only that backstop against an endless loop. No arbitrary scripts or Story Architect integrations run during play.

- **Dice:** the narrator can ask the app to roll before resolving an uncertain action, e.g. `2d6+1` against a target of 9. The app supplies the faces, total and result. An identical request in the same passage does not roll again.
- **Look up lore:** enable **Codex** too. Under **Overview → Codex & lore → Author edit**, leave an entry unpinned and put “The prisoner offers to name a witness” in **Call when**. The narrator sees its title, slug and cue, not its body, until it requests the entry or a keyword brings it in. This is a judgement by the model, not guaranteed string detection. Use trigger words for deterministic matches. The trigger note and player teaser are not lookup cues.
- **Living records:** turn on **Pinned / In context** and **LIVE / Living record** together for a quest ledger that is always visible and editable. An unpinned entry needs a call cue and must be read before editing. The model can change the content, not create, delete or change permissions. Check existing LIVE flags before enabling tools. Player view is not a privacy boundary against the model or the Inspector.

All calls for a new passage happen **before** narration. The app supplies each call's result and returns the provider's available reasoning to the same turn, so the scene is not planned twice. A refused edit tells the narrator why, and it can correct it. If a reply fails or is stopped before final narration, no staged changes are committed.

**Slow models:** a thinking model can take minutes in a complex scene. Lowering the reasoning effort only helps if the provider honours it. If your API key has a spending limit, set **Chat settings → Output token limit** (for example 32000): without it, the provider reserves the price of the longest possible answer. Requests already sent may still cost money. **Extend** and direct OOC questions never run narrator tools. They still send the list of functions, marked as not to be called, because leaving it out would make the provider charge the whole story again. The coach sends none. Retry, undo and selecting another alternative restore that version's outcomes.

**Caching:** tool definitions and the system prefix stay stable across rounds. Tool results are appended, not inserted into earlier messages. The compact Codex directory, mutable pinned text and current sheet values travel near the end. Tool exchanges and their reasoning do not become part of the next turn's prompt. Switching packs or models may cause a cache miss. See **Mechanical outcomes**, **Usage details** and the Inspector for the actual calls.

### Dynamic Cast

New stories, the four presets and v3 packages start with Dynamic Cast on unless you opt out. Existing stories and v1/v2 packages keep their original behavior. To try it, turn it on in **Packs**, then open a character under **Overview → Protagonist & cast → Context for the narrator**. The same controls are available in Create Storyline and the Character Library.

![Dynamic Cast defaults in Packs, alongside Captain Odalys's identity, aliases and trigger words in the example story](images/dynamic-cast.jpg)

| Setting | What the narrator receives |
|---|---|
| **Always sent** | Ordinary details stay in the fixed roster. This is the protagonist's default. |
| **Automatic** | A short identity, plus details when the opening marks someone present or their name, first name, alias or keyword appears. This is the default for other characters. |
| **Chapter** | Details remain relevant while a mention is in the live history sent for the current chapter. |
| **Manual** | The short identity remains; **Active now** controls the details. |
| **Dormant** | No profile or linked sheet. Earlier prose, summaries and independently written lore are not erased. |

Under **Advanced**, add a **Compact identity**, aliases and trigger or blocking keywords, one per line. Under **Fields**, set each part of the profile to **Always**, **When active**, **When a keyword appears**, **Manual** or **Never**. Use **Add custom field** for dialogue samples, mannerisms or backstory. Keep a secret in **Never** or an unchecked manual field, not in the public role or identity.

A first name works on its own unless two characters share it. Articles, titles and words like *Old* are skipped: for *Captain Rourke* it is *Rourke*. A first name that is also an ordinary word, such as *Will* or *Rose*, counts only when it is clearly a name: *I ask Will*, not *I will ask*. The full name and any alias always count.

For example, give Ada the role *Ferrymaster*, the alias *the skipper* and a voice sample set to **When active**. “I ask the skipper” brings in her voice; an unrelated conversation does not have to carry it from the start. A field with its own keyword, such as *fare*, can appear without the name.

**Packs → Dynamic Cast settings** controls what happens next:

- **Keep in history** adds a reference to one turn and reuses it without repeating the profile in every new message. Once a chapter summary or history limit removes that turn, mentioning the character brings the current profile back. Disable **Send details again** for a one-time insertion. **Temporary** sends details only while relevant, without a history reference.
- **Keep details for turns** is a mention window (default 3, range 0–20), not an expiry timer for references already in history. Set **Token budget for new details** to limit estimated new detail text per request. Zero means unlimited. Direct mentions take priority over future plans. Existing history, fixed fields and sheets do not use this budget.
- **Prepare characters with notes** is on by default when notes are enabled. The narrator can write `Prepare: Ada Vale; Jo` in its latest private notes to request profiles for the next reply only. Set the slider to 0–5 characters (default 2) or opt a character out under **Advanced**. This makes no extra call, does not mark anyone present, and does not reveal Codex entries or activate sheets.

With Dynamic Cast off, ordinary base profiles return, so the prompt can get longer. Custom fields stay saved but are not sent. Dormant characters, hidden base fields and inactive manual details remain restricted. Changing a field does not remove copies of the same fact from past prose, logs or other story material.

### Visuals

The scene shows **one background and one foreground** (a character sprite, a prop or an effect).

- **AI media picker:** after each reply, a separate, small, text-only request chooses the background and foreground from your image labels. It never generates or sends images. It has its own model, provider, output limit and prompts. Turn it off to save that request.
- **Background now / Foreground now:** choose by hand. Without images, simple built-in illustrations are used.

### Gallery

Add the story **cover**, **character covers** (portraits), **backgrounds** and **foregrounds**.

- Labels come from file names, and the picker chooses by label, so name files clearly: `harbor_night.webp`, `mira_smile.png`.
- Start a foreground's file name with a character's name (`mira_smile.png`) to link it to that character.
- Covers and backgrounds work best in a vertical 2:3 frame; portraits in 3:4. Use transparent PNG or WebP for sprites.
- Each story can hold up to 1 GB of images. Large uploads are shrunk automatically (you can turn that off in **UI / UX**).

### UI / UX

Choose **Classic reader** or **Theater VN**. **Clear stage while generating** scrolls the previous passage out of the way while you wait for new prose. Scroll up to read it again. **Narration backdrop tint** controls the veil on desktop; **Text backdrop on phones** controls it when the scene sits behind the text. Lower the value to see more of the artwork.

Use **Reading colors** for presets or custom colors with a live preview. You can also adjust reveal speed, auto-scroll, Send on Enter, font size, background visibility and motion. These settings stay on this device. With gradual reveal on, use **Show available text** during streaming or **Show full reply** once generation finishes. Auto-scroll keeps the last line in view when the window or character panel changes size. Scroll up to pause it and return to the bottom to resume.

### History

**Undo last turn** and **Edit last input**.

### Connection

Manage provider credentials and connection defaults. To change just this story's narrator, use **Overview** instead.

NanoGPT, OpenRouter and OpenCode are ready to pick, and any other OpenAI-compatible address works too. With OpenCode you can sign in with your account instead of using a key. The [setup guide](SETUP.md#opencode) explains how, and the rules of its Go subscription.

## Request inspector

Open **Overview → Inspect request** or **/ → Inspect request**. **Telemetry & message logging** is here, alongside spending, request previews and the log. Choose **Off** for no extra logging, **Metrics** for usage and performance, or **Full messages** to include message content. Saving a server JSONL copy is a separate opt-in: those files are plain text even for encrypted stories.

Set the level **before** playing. The story log keeps up to 200 exchanges by default, with full text only for the most recent 20 that fit the 2 MiB log budget. It cannot reconstruct earlier requests. Use **Export JSONL** for detailed analysis or **Export Markdown report** for a readable summary. Full logs can contain character secrets, the conversation, model reasoning and tool results. Review the file before sharing. Metrics is enough for most cost and cache comparisons.

With Dynamic Cast on, type a name or alias without sending it, then open **Next request (preview) → Character context → Why these profiles?** Compare the fixed roster, profiles still in history, new references and temporary details. The full/selected comparison covers character text only. A profile in history still occupies space. Cached reads can cost less than new input, so fewer tokens do not guarantee the same percentage off your bill. The preview uses approximate counts and catalogue prices when available; **Usage Details** shows what the provider reported.

## Character sheets

Open **Story settings → Systems → Character sheets**. Turn sheets on, then choose who updates them. Existing stories keep their current mode. Use **Open sheets → New sheet**, or select a character and choose **Edit sheet**. The same field editor is available on the protagonist panel and when creating characters.

| Group | What belongs here |
|---|---|
| **Stats** | Vitals such as HP and Focus, attributes, and active conditions. Give a gauge its current value and maximum separately. |
| **Inventory** | Items with quantities and rarity, equipped slots, money and resources. |
| **Abilities** | Separate lists for skills, spells and special actions, with a rank, effect and cost. |

Use **Add** beside the section, enter the fields, then **Save**. Select an existing row to edit it, remove it or **Lock against AI edits**. For example, a spell can have name *Mist*, rank *II* and effect and cost *3 MP, hide for one turn*. Closing with **Cancel** discards your draft.

**Where did my notes go?** Sheets track gameplay, not biographies, dialogue, quests or relationships. **Unfiled text** retains unsupported lines from older sheets for reference without sending them as sheet data. Copy important story facts to the character profile, Codex or memory. **Edit text** remains available for bulk pasting and legacy formatting. A leading `!` on a line or section locks it against automatic edits.

### Who edits the sheets?

| Update mode | What happens in a normal turn |
|---|---|
| **Narrator edits sheets directly** (`direct`) | The narrator changes rows with `update_sheets`, starts a new record with `create_character_sheet` and can look at someone off scene with `read_character_sheet`, all before writing. No changes: one narrator request. One batch: two. Each correction adds one more. **No Sheet AI request** in any case. |
| **When the narrator calls Sheet AI** (`narrator`) | The narrator calls `sheet_ai` before writing. The auxiliary model receives only the affected sheets, not the entire roster. One batch: two narrator requests and one Sheet AI request, even if both use the same model ID. |
| **After every reply**, **Every N replies**, **Only when I ask** | The separate Sheet AI reads the completed passages on the selected schedule or on your request. |

The first two modes require native tool support, not the general Narrator Tools pack. Neither schedules an update after narration. Images and other tools are independent of the counts above. Select a Sheet AI mode to use **Build sheets from the story** or **Reconcile**. Switching modes keeps your auxiliary settings.

Direct edits require a sheet with **AI updates** enabled. **Each row is saved on its own.** If one is locked, ambiguous or unreadable, the others are kept and the narrator is told exactly what was wrong, with the current value, so it can correct that row as many times as it needs. For example, `Iria → Vitals → MP: 118/120` replaces the earlier MP value; other rows stay in place. Hidden fields are never quoted back. If narration fails or is stopped, staged changes are discarded.

Under the reply, **Mechanical outcomes** shows each change before and after, what was not saved and why. Attempts the narrator corrected are folded. If it finishes the passage and only then asks for a change, the passage is kept and the change is offered again at the start of the next turn.

**Create sheets for other characters** lets the narrator start a sheet for someone whose numbers or belongings will matter again. It supplies the name and the confirmed starting values. A unique profile or alias links the sheet; without a profile the sheet can stand alone. Creating a sheet does not put anyone in the scene. Turn the switch off to prevent new NPC sheets without disabling edits to existing ones.

### Who is present?

With **Character sheets** and **Narrator's notes** on, SillyNexus asks for the **complete** list of NPCs present at the end of every narrated reply, even when nobody moved. The protagonist is handled separately. The last non-empty line of the final notes block looks like this:

```text
<notes>
Now: dusk at the gate.
Prepare: Arlan
Scene cast: ["Iria", "Kuro"]
</notes>
```

**How the narrator knows:** the system message gives the exact format, the active function describes how to edit sheets, and the newest message includes **NPCs at start** plus a reminder to check arrivals, exits and silent characters. These instructions are independent of the optional **Narrator guide** and your writing prompts. The app builds the reminder from the saved roster, not from raw notes. In **Overview → Inspect request → Next request (preview)** you can see the system message and the reminder.

The model can still miss a change. Lists without quotes, in bold or naming the protagonist are understood. A missing line keeps the last valid cast; `Scene cast: []` clears it. The app strips the line from forwarded notes and does not ask another model or retry the reply.

On the **next** request, Auto sends the present characters' eligible fields under **Sheets now**. Iria stays there while silent and leaves when the roster changes. Someone present also keeps their **profile** in context even if nobody says their name. A letter from Arlan can bring in his profile without bringing his sheet. The names of other characters with a sheet are listed, so the narrator can look one up. Keywords and `Prepare:` are not evidence of presence. A profile and its linked sheet share names and aliases. You need to enter each alias only once.

**NPCs need no profile or sheet to be present.** If Iria is joined by Mara and Arlan, `Scene cast: ["Iria", "Mara", "Arlan"]` keeps all three. If only Iria and Arlan have sheets, Auto sends those two NPC sheets. Mara appears as **Mara (name only)** until her name uniquely matches a profile or sheet. No record is created just for being present. If only Mara stays, neither of the other two Auto sheets is sent.

In **Overview → Inspect request → Scene and sheets**, compare **NPCs at end**, **Sheets sent** and **Sheets edited**. The inspector distinguishes a fresh report from a carried-over roster. A list that cannot be read or an ambiguous name leaves the previous roster intact and shows a warning. **Next sheets** previews the following request. Undo and switching alternatives also restore the corresponding roster. Before the first valid report, or with Notes off, Auto still uses mentions, recent turns and active linked profiles.

### Recovering missed changes with Sheet AI

**Reconcile** is for a late start or incorrect records. **Update now** reads only waiting turns and **Build sheets from the story** uses the most recent ten plus memory. Instead, **Reconcile → Review all turns** reads the opening and every selected turn in order, even those covered by chapters or outside the chat history limit. It excludes alternate versions, private plans and reasoning. Long histories use multiple paid requests (up to 40,000 passage characters per request). Check the count and model before starting.

Each pass compares with the previous proposal, using final totals rather than repeating inventory gains. If you stop it or a pass fails, the parts already read stay available to review; nothing is applied until you say so. **Discard** leaves all sheets intact. Compare **Current** and **Proposed** values for the changed rows, expand **Full sheets** for the originals and check skipped edits before **Apply corrections**. Applying marks the story read for Sheets and adds one undoable record per changed sheet in **All sheets → Changes**. Resolve any other pending sheet review first. If the story changes, start again. No method can recover an event absent from the saved story.

**Menu cards show events; sheets store current values.** For example, the narrator can show this change with a game-style menu:

```text
> [status] Ada
> HP 8/10 => 6/10
```

Sheet AI reads that as one change, even if the prose also mentions it. It should write `HP: 6/10` under `Vitals:` on Ada's sheet, not paste the card or take two more points away. A shop price or a possible quest reward is not a completed transaction.

The narrator gets a short example for each enabled template. Custom templates use the layout of their base. A formatting mistake in a card does not cancel or regenerate the scene.

Write one fact per line. Keep labels consistent and use `x2` for an item count. When updating totals the app keeps the existing headings, spacing, maximum, item tags and descriptions. Sheet AI skips malformed edits and keeps valid ones without repeating the update. If it cannot read any changes, **Try again** below the reply requests only a new sheet update.

Open a sheet's **Sheet options → Sheet context**. The protagonist stays available in **Auto**. **Always** includes a sheet even off scene; **Never** hides it from the narrator and coach. **AI updates** controls direct edits and auxiliary access separately from visibility: switch it off too to exclude a sheet from both writers. Archived sheets are omitted. Field rules still apply to present characters without changing saved values.

For `Vitals:` followed by `Health: 8/8`, enter **Vitals** as the section and **Health** as the line label. Leave the label empty to cover an entire section. A line rule takes priority over the section rule. For example, keep Inventory out of the prompt except when *bag* appears. Only current values travel, at the end of the newest message. A `!` lock prevents edits, not disclosure.

In the **Character** panel, changes to attributes and gear are queued for your next turn. Review or undo them before sending. **Update now** reads pending replies; **Up to date** means there is nothing new to read. With **Only when I ask**, use **New sheet** to write one yourself, **Create now** when replies are waiting, or **Build sheets from the story** to review a proposal based on recent turns. **All sheets → Changes** shows the history.

Expand the sheet changes below a reply to review the full list. **Undo** (one change) or **Undo all** (several) reverses the changes it can still undo from that reply without calling the model. To undo just one line, use **All sheets → Changes**. If an update fails, **Try again** requests a new sheet update, not a new narration.

Each reply is read once. After **Extend**, the next update reads only what was added. If Undo, Retry or Delete takes back an update that had also covered earlier replies, the next one reads those replies again.

## Long stories

Every reply sends the story so far, so long stories cost more per turn. Two tools help:

- **Memory:** turns older parts of the story into short chapter summaries. A new story does this by itself: at turn 40 the first 20 turns become a chapter, and so on, while the latest 20 always travel word for word. Stories started with **New story** before version 0.22.0 stay on **Manual** until you switch on **Chapter summaries** in **Memory**. Each summary is one extra request, visible in the Inspector, with its own model. An answer that is refused, filtered, cut or far too short is not used: the turns stay as they were and **Memory** says what happened. Deleting the newest chapter switches automatic chapters to **Manual**, so its turns are not summarized again until you say so.
- **History sent per request** (library **Settings → Connection**): send only the last N turns. Older ones are left out without a summary, so prefer Memory unless you want the narrator to forget. The app never sends more than N, and at times up to a quarter fewer: it drops old turns in groups, because dropping one every turn would make the provider charge the whole history again each time.

A model takes only so many tokens at a time, and a provider refuses a longer request. The message then says how many it takes. Package the chapters that are ready in **Memory**, send fewer turns, or choose a model with a larger context. A high **Output token limit** counts too.

Use pinned Codex entries or **Always** fields for facts the narrator must never forget.

## Importing and exporting

- **Export** (**More** on the cover) saves the story in one file, with its images and every playthrough, ready to import again. Keep exports as backups.
  - A story with **No password** becomes a readable file: anyone who has it can read it.
  - A protected story becomes an encrypted file that opens with the story's password or recovery key. The password of a story in your **Master Vault** is only in that vault, and deleting the story deletes it there too. That is why **Export** shows it to you: keep it with your backup.
  - A file holds up to 256 MB. The app tells you when a story with many images does not fit.
- **Import stories…** accepts:
  - **Story packages** (`.zip` with `story.json` and images, or a bare `.json`) written for SillyNexus. A package can offer several openings to choose from; choosing one costs nothing.
  - **Exports** from SillyNexus, readable or encrypted.
  - **SillyTavern character cards** (`.png` or `.json`, V1 to V3). Alternative greetings become openings. The character book becomes Codex entries: constant ones are pinned, and the rest wait for their trigger words, which match whole words. The system prompt, the post-history instructions and the Character's Note become one pinned entry, **Card instructions**. `{{char}}` becomes the character's name, and `{{user}}` the name of your protagonist, or “you” without one. Long descriptions and dialogue examples stay with the character instead of becoming a second pinned biography. The main character starts as **Always sent**; change it to **Automatic** if you reuse it in a larger cast. Before you save, the app lists what the card has that it does not use, such as disabled entries or regular expressions as trigger words.
  - Not a lorebook on its own (World Info), a chat (`.jsonl`) or a `.charx` card. The app recognises them and says what to import instead.
- An imported package defaults to **No password (synced)** — or choose **Master Vault** / **Story password** if you want it encrypted. You can also apply your **Saved protagonist** (below) and copy its cast + sprites into your **Character Library**, which holds up to 1,000 characters. A character you already have there is not added twice; a different one with the same name gets a number, such as *Alice (2)*. An encrypted export opens with its original password.

### Playthroughs

A story can hold several runs, so you never need a second copy of it to play it another way. Open the story, then **Story settings → Overview → Playthroughs…**. Once there are two or more, a button with the name of the current one also appears at the top of the reader.

- **New playthrough…** starts the story again from its opening. It keeps the prompts, settings, profiles and artwork you have now, and returns turns, sheets, Codex, memory and scene to their starting point. You can give it a name and use your **Saved protagonist**. If you added characters or Codex entries while playing, choose whether to keep them.
- **Play** switches to another one. Everything is exactly as you left it. An unsent draft in the message box is not kept.
- **New playthrough from here**, in the menu of a message, copies the story up to that point so you can try something different. It makes no model request. It is available while the app still keeps the state that turn left, which covers about the last 20.
- **Bring in another story…** is for a story you have twice. It becomes a playthrough of the open one, with its turns, sheets and images, and leaves the library once it is saved. If your server cannot confirm that both copies are up to date, the separate copy is kept and the app says why. Bringing a protected story into one without a password removes its protection, and the app says so first.
- **Rename** and **Delete** act on one playthrough. A story always keeps at least one.
- **Played on two devices or tabs at once?** In a story without a password, the first one to save wins and the other shows a notice. **Reload** opens the saved version and keeps the turns played only there as another playthrough, named “… (unsynced turns)”.

All of them share the title, the cover, the password and the total spent. Later changes to prompts or settings, and **Update from package**, affect only the open one. They are encrypted, synced and exported with the story. Deleting the story deletes them all.

### Import many stories at once

Click **Import stories…** and select several files, or drop them together. You can also drop a folder: the app opens it, and any folder inside, and takes the `.zip`, `.json` and `.png` files.

1. **Check.** Every file is checked first, and nothing is saved yet. The list shows each title, what it contains and why a file cannot be imported. Pictures that are not character cards are left out.
2. **Choose.** Untick what you do not want. A story whose title is already in your library starts unticked, so you do not add it twice by accident.
3. **Set the options once.** Protection, app global policy, saved protagonist and Character Library apply to all of them. With **Story password** they share one password. With **Master Vault** each story gets its own key. Encrypted exports keep the password they had.
4. **Import.** Stories are saved one by one. If one fails, the rest continue. **Stop after this file** pauses the import, and **Import the rest…** goes on with whatever is missing, without repeating the ones already saved.

Keep the tab open until it finishes. To review the prompts of a story or adjust each protagonist field before saving, import that file on its own.

### Update an open story

To start a **new** story, use Library import. To install a revised edition in the **same** story, open it first, then **Story settings → Overview → Update from package…**. Choose a single story JSON or ZIP, review the proposed title, premise, prompts, enabled packs, artwork counts and protected sheets, then **Apply update** or **Cancel**. No model is called for the comparison. Back up the original before a major revision. Only the open [playthrough](#playthroughs) is updated.

Use a **complete revised package**, not a patch. Characters match by name, Codex entries by slug, rules by name and artwork by label. Keep these identifiers stable. A character or entry you renamed is still recognized when the previous edition is known. Your protagonist keeps their identity. Existing turns and alternatives, chapters, Parts, threads, scene, spending, telemetry, model routes, app policy and protection stay with this save. Incoming gameplay does not replace your history.

When the previous edition is known, the app compares it with your save and the incoming edition. New defaults replace untouched fields. Your edits to prompts, play preferences, profiles, rules and sheet rows win over conflicting template edits. Unchanged rules and Codex entries dropped from the new edition can be removed. The preview lists removals and preserved edits. Discoveries, consumed entries and changed LIVE text are kept. For older saves without a baseline the app cannot tell your edits from the template, so it asks what to keep: **writing, characters, rules, Codex, settings or images**. Nonempty sheets are always kept.

For example, if the template changes HP from 10 to 20 and adds Stamina, a wounded character at 4 HP keeps 4 and gains the Stamina field. If something was missed in play, run **Reconcile** separately after updating. That step uses the sheet model and always shows a proposal.

### Write your own package with another AI

In the library, open **Writing resources → Write a story with another AI**. You can also download the **Story Authoring Kit** from the [release page](https://github.com/abisswrath/SillyNexus/releases/latest). Extract the kit first. The file to import for a demo is `example-package.zip` inside it, not the whole kit.

Give the assistant the [Authoring guide](../public/story-authoring/SKILL.md), [JSON schema](../public/story-authoring/story.schema.json), [Example story](../public/story-authoring/example.story.json) and your own material. The [Example package](../public/story-authoring/example-package.zip) includes the artwork. Try this instruction:

> Build a SillyNexus v3 story. Choose the ten pack switches explicitly. Give each supporting character a short public identity, aliases, an on-demand voice sample and a starting sheet if needed. Use `writing.storyteller` in append mode for style. Leave play mode, tools and pack instructions to the app. Tell me which triggers to try and which features make extra requests.

Import a standalone JSON for stories without images, or a ZIP containing `story.json` and every referenced image. Each non-player character in a new story package requires a portrait. In **Writing & packs**, review or edit each story's **System prompt** and **Storyteller prompt** before saving. **Reset to package** restores the imported text; **Use app defaults** resets only these two blocks. `writing.system` and `writing.storyteller` support **append** or **replace**. The importer flags common conflicts with app-managed instructions and rejects two overrides of the same block.

## Saved protagonist and app global policy

- **Saved protagonist:** keep one character profile (name, role, appearance, personality, notes) behind its own password. When you create or import a story, choose **Use my saved protagonist** to make it that story's player character.
- **App global policy:** one text of your own, encrypted with its own password, that you can attach to any story. It is sent exactly as you write it, at the very end of the system message. Stories without it send nothing extra. It replaces the earlier *Extra storyteller prompt*; text saved there is still available with the same password.
  - **Attach it** with **Attach my app global policy** when you create or import a story, or under **Story settings → Writing → App global policy** in an existing one. The same place detaches it.
  - **Edits** reach an attached story when you open it with the policy unlocked. Otherwise the story keeps playing with the version it has and offers the update.
  - **Where it is stored:** each story keeps its own copy, protected like the rest of that story. A story with **No password** keeps it readable, on your devices and on your SillyNexus server, and the app says so before you attach it. Readable exports leave it out; an encrypted export contains it, sealed with the story's password.
  - The limit is 20,000 characters. A longer text is refused, never cut. The inspector and the logs show only its length.

## Test lab

Lab stories have **no password**. They are stored readable in the app's `data/lab` folder, and every request, reply and reasoning is logged so you can inspect or download the full log. Use the lab to test prompts, models or packages with content you don't mind being readable. Never put private stories there. Protected stories are never copied into the lab.

## Costs, in practice

- You pay your provider per token: the whole context (prompts, premise, pinned codex, cast, history) plus the reply. The picker adds one small request per reply.
- **Inspect request** shows exactly what was sent and what each call cost.
- Reasoning models write hidden "thinking" that is also billed. Lower or turn off reasoning if replies are slow or expensive.
- Prompt caching (shown as **CACHE**) makes repeated context cheaper on providers that support it. The app keeps the prompt order stable so caching can work.
- With NanoGPT, choosing a fixed provider route is billed pay-as-you-go, even with a subscription. **Auto** lets NanoGPT choose.
- With OpenCode Go or Go Plus, a reply shows how much of the 5-hour limit it used instead of a price, or what OpenCode charged to your balance. The limit closest to running out is at the top of the screen, and **Settings → Connection** lists all three.

## Install as an app

SillyNexus can be installed like an app. In Chrome or Edge on the computer, use **Install** in the address bar; on a phone, **Add to Home screen** in the browser menu. It opens in its own window and still needs the SillyNexus server running.

## Playing on other devices

Run SillyNexus on one computer and play from your phone, tablet or laptop. In **Settings → Sync & Devices → Play on your phone or other devices**, turn on **At home, on the same Wi‑Fi**, **Anywhere, with Tailscale**, or both, and choose **No password (instant open)** for private networks or an optional access passphrase. The card then shows the address and a QR code to scan with the phone. Both passwordless and encrypted stories sync automatically through your server. Step-by-step help and troubleshooting: [remote access](REMOTE_ACCESS.md).

While a reply is being written, the app keeps the screen on, if the browser allows it. If the connection is lost, the phone sleeps or you switch to another app, SillyNexus goes on receiving the reply for up to five minutes, and you get the rest when you come back. Closing the page ends the reply.

## Tips

- Short, concrete inputs work best. One action or one line of dialogue per turn keeps the narrator focused.
- Use **Retry with guidance…** instead of arguing with the narrator in the story.
- Use **OOC** for questions ("What does my character know about the captain?").
- Put permanent world rules in pinned **Codex** entries, not in your turns.
- Export your favourite stories regularly.
