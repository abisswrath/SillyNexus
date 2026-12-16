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
- **Story language:** the language the narrator writes in, whatever language you type in. Pick one or type any other.

Set your usual style in **Settings → How you like to play**. New stories start with it, and so do imported story packages that do not choose a style themselves. Each story can change its own style at any time in **Story settings → Overview → Play style**; the change applies from the next reply.

## The library

The library is the home screen. Each story is a book cover.

- **New story** creates a story from a title, a premise, a play style and an optional opening.
- **Import a story…** (or drag a `.zip`, `.json` or character card `.png` onto the page) adds a story package or a SillyTavern character card.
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

## The reader

The header shows the story title and an optional telemetry meter:

| Field | Meaning |
| --- | --- |
| **CTX** | Size of the last request's context. |
| **CACHE** | How much of it the provider served from its prompt cache (cheaper), when reported. |
| **LAST / SESSION / TOTAL** | Cost of the last reply, this session and the whole story, in **US dollars**. Automatically hidden when using a free local model endpoint (Ollama, LM Studio, llama.cpp, LAN) that reports no USD cost, and independently toggleable via **Show cost ($) in header** and **Show context & cache in header** in **Story Settings → UI / UX**. Per-message cost remains inside the expandable metrics tab below each reply. |

Then **Lock**, **Models** (the model browser) and **Settings** (this story's settings).

**Models → Compare providers** shows input, output and cached-input prices in USD/M beside quantization, time to first token, output speed and uptime when reported. Picking a row applies that exact model and route; **Back to models** cancels the tentative pick. The same browser is used for defaults, narration, the media picker and summaries. Logos and fallback emblems are local.

On the Library's **Models** page, the **Catalogue** selector also lets you inspect NanoGPT, OpenRouter or Venice while keeping your current connection. Switching the actual connection requires a separate confirmation and clears the previous temporary API key.

OpenRouter and NanoGPT expose selectable providers. On OpenRouter, authenticated latency and throughput use your regular inference key with OpenRouter only (never your management key). On NanoGPT an explicit provider is pay-as-you-go. Choose a **Flex** endpoint, or **Auto · Flex** if the model advertises a model-level tier; Flex can trade latency or availability for price. Ordinary Auto sends no tier. Venice exposes model-level speed and uptime, not a choice of upstreams; a generic endpoint may publish neither. Dash means unreported, not zero. Only the visible route panel refreshes; browsing makes no inference requests.

### Writing a turn

Type in the box at the bottom (its hint changes with your play style) and press Enter (Shift+Enter adds a new line; you can turn Enter-to-send off in **UI / UX**).

- Write actions and intentions: *I search the captain's cabin.*
- Write dialogue with quotes: *"Who saw her last?"* The **"** button inserts quotes, and the **✳** button inserts *emphasis*.
- Direct the world: *A second ferry appears out of the fog.*

What the narrator does with your text depends on **Who writes your character** in the story's [play style](#play-styles). By default it writes your character's chosen actions, not new ones you didn't ask for. With **You write your character**, write your character's part as you want it to read; the narrator continues from it.

### Composer buttons

| Button | What it does |
| --- | --- |
| **Character** | Opens the collapsible **Protagonist Side Panel** (or **Sheets** when no protagonist sheet exists) to inspect vitals, spend points, equip/unequip gear, mark items to sell or drop items. |
| **⚒** | Story shortcuts: **Sheets**, OOC, gallery, memory and request inspector. |
| **Continue** | A new turn where the narrator advances the story without sending your draft. Choose in **Chat settings → Continue behavior** whether the narrator briefly acts for your protagonist or advances **World & NPCs only**. |
| **Impersonate** | Opens a compact menu and generates 3 suggested protagonist actions/lines from the last 3 turns and protagonist profile (can be toggled per story under **Packs**). Pick one to drop it into the input box so you can edit it before sending, click **New ideas** to re-roll, or close the menu to keep your draft untouched. |
| **Retry** / **Retry+** | With the box empty, **Retry** writes the last reply again. Type what to change ("shorter", "she lies instead") and it becomes **Retry+**: the narrator gets your last message, the reply on screen and your text, and rewrites the same scene with that change. Your text stays in the box if the request fails or you stop it. |
| **OOC** | Sends your draft as an out-of-character note: `[OOC: …]`. Use it for questions or instructions to the narrator. |
| **Erase** | Deletes the latest message. Your input and the reply are two messages: the first click removes the reply, the next one your input. |
| **/** | Quick commands: **Scene direction…** (set a temporary 1-turn or scene-long direction note without breaking prompt caching), **Gallery**, **Chapters and memory**, **Inspect request**, **Send OOC direction**. |
| **⤢** | Expands the input box for long text. |
| **👁** *(bottom-right)* | **Hold to view scene:** press and hold (mouse, touch or Space/Enter) to smoothly hide the header, text, panels and composer so the full background and character art shine clearly; release to return immediately. |
| **■** | Stops a reply in progress. A stopped request may still be billed. |

### Message actions

Your message and the narrator's reply are two messages. Click or tap either one (or focus it and press Enter) to open its own actions:

- **Extend** adds more prose to the latest reply.
- **Retry** and **Retry from here** write a new reply. **Retry with guidance…** rewrites the same scene with the changes you ask for. Earlier alternatives are kept; switch with **Next alternative** or by swiping on a phone.
- **Branch story from here** forks a standalone copy of the story up through that turn (preserving exact world state and resetting spend) with **zero extra inference calls**.
- **Edit** changes the text of that message only. To get a new reply for an edited input, edit it and then use **Retry**.
- **Delete message** removes that message only: the reply, or your input. **Delete from here** removes it and everything after it.
- **Usage details** (inside the expandable metrics row under a turn) opens a structured breakdown modal with per-request tabs (*Narration*, *Media Picker*, *Sheet AI*) showing prompt, output, reasoning, cached tokens (%) and reported USD cost.

**Story settings → History** also has **Undo last turn** and **Edit last input**.

## Story settings

Open **Settings** inside a story. The tabs:

### Overview

- **Connection:** this story's narrator model (**Browse models, prices & capabilities**) and provider route. **Next context** estimates the size of the next request; **Inspect request** shows the exact request and every past request with its usage.
- **Custom prompts:** the **Storyteller** prompt (the narrator's rules and style), **Writing to avoid** (stock phrases, words, gestures and names language models overuse in fiction; add your own or clear it) and the per-turn **Reminder**. Everything the app sends to the model is here and editable.
- **Play style:** this story's [play style](#play-styles): preset, perspective, tense, who writes your character and narration length.
- **Chat settings:** streaming, **Narrator's notes**, reasoning and temperature.
  - **Narrator's notes:** after each reply the narrator leaves itself a short private plan: where the story is heading, what people want and what is still open. It gets only the newest one back and rewrites it every turn, so it follows what you do. The reader hides it; **Edit** a reply to read or change it, between `<notes>` and `</notes>`. New stories start with it on, stories from before with it off. Each reply gets about 100 words longer, which you pay for.
- **Sheets & dice:** see [Sheets and dice](#sheets-and-dice).
- **Memory:** chapters and summaries for long stories. See [Long stories](#long-stories).
- **Protagonist & cast:** characters with name, role, appearance, personality and notes. Mark your character as **Protagonist (you)**. Characters marked present are in the scene.
- **Codex & lore:** world facts, quests, achievements, living records and secrets with a built-in **"What can the Codex be used for?"** guide, category tabs, discovery counter, per-entry token counts and **Author edit / Player view** toggle.
  - **Pinned / LIVE** entries always travel in context. Unpinned entries with **trigger words** inject once when mentioned and can define **negative keywords** to block false positives.
  - Supports **Read once** (one-shot events), **Unlockable (`???`)** discoveries, **Hidden (AI only)** GM notes, **Spoiler** tap-to-reveal shields, **locked-row teaser hints** (never sent to the AI), and `{{user}}` protagonist resolution.

### Packs (Expansion Packs)

Turn capabilities on or off per story without cluttering stories that do not need them: **Memory & Chapters**, **Codex & Lorebook**, **Character Sheets & Inventory**, **Game-Style Menus**, **Visual Scene & Media Picker**, **Director's Private Notes**, **Local Rules & Custom Functions**, and **Protagonist Coach (Impersonate)**. Pick one of 4 one-click presets (*Pure Story*, *Visual Novel*, *RPG / Isekai*, *Romance & Social*) or toggle any individual pack. Turning a pack off drops its prompt tokens and extra calls to **0** while keeping all saved data intact.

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

Stage layout (*Classic reader* / *Theater VN*), **Clear stage while generating**, **Narration backdrop tint** (sheer dark veil opacity behind text), **Reading colors** presets (*Classic Lilac*, *Ember*, *Moonlight*, *Monochrome*) + custom colors with live preview, reading speed and gradual reveal, auto-scroll, Send on Enter, font size, background visibility, and motion. These are saved on this device only.

### History

**Undo last turn** and **Edit last input**.

## Sheets and dice

By default the narrator only writes prose. In **Overview → Sheets & dice → Story mechanics**:

- **Off:** plain roleplay.
- **Sheets only:** the narrator can read character sheets (HP, level, items…) but not change them.
- **Sheets + DM functions:** the narrator can also create and update sheets as the story confirms changes. Changes are saved only if the reply succeeds.

Dice can be rolled by the narrator, by fixed rules or by you (**⚒ → Roll dice**). Each turn's mechanical results appear in a collapsed **Mechanical outcomes** row above the narration. Open **Sheets** from **⚒** to view or edit sheets yourself.

## Long stories

Every reply sends the story so far, so long stories cost more per turn. Two tools help:

- **History sent per request** (library **Settings → Connection**): send only the last N turns.
- **Memory:** compress finished chapters into summaries. Summaries run only when you choose; each is one extra request, visible in the Inspector, with its own model.

Pinned codex entries and cast notes are the best place for facts the narrator must never forget.

## Importing and exporting

- **Export** (**More** on the cover) saves an encrypted copy of the story. Only someone with the password can open it. Keep exports as backups.
- **Import a story…** accepts:
  - **Story packages** (`.zip` with `story.json` and images, or a bare `.json`) written for SillyNexus. A package can offer several openings to choose from; choosing one costs nothing.
  - **Encrypted exports** from SillyNexus. You need their password.
  - **SillyTavern character cards** (`.png` or `.json`, V1 to V3). The character becomes the story's cast, alternative greetings become openings, and the character book becomes keyword codex entries.
- An imported package defaults to **No password (synced)** — or choose **Master Vault** / **Story password** if you want it encrypted. You can also apply your **Saved protagonist** (below) and copy its cast + sprites into your **Character Library**. An encrypted export opens with its original password.

### Write your own package with another AI

In the library, open **Writing resources → Write a story with another AI**. It offers the **Authoring guide**, the **JSON schema**, an **Example story** and an **Example package**. Give the guide to any capable AI chat together with your idea or an existing character card, ask it for a `story.json`, then zip it with your images and import it.

## Saved protagonist and app global policy

- **Saved protagonist:** keep one character profile (name, role, appearance, personality, notes) behind its own password. When you create or import a story, choose **Use my saved protagonist** to make it that story's player character.
- **App global policy:** one text of your own, encrypted with its own password, that you can attach to any story. It is sent exactly as you write it, at the very end of the system message. Stories without it send nothing extra. It replaces the earlier *Extra storyteller prompt*; text saved there is still available with the same password.
  - **Attach it** with **Attach my app global policy** when you create or import a story, or under **Settings → App global policy** in an existing one. The same place detaches it.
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

## Install as an app

SillyNexus can be installed like an app. In Chrome or Edge on the computer, use **Install** in the address bar; on a phone, **Add to Home screen** in the browser menu. It opens in its own window and still needs the SillyNexus server running.

## Playing on other devices

Run SillyNexus on one computer and play from your phone, tablet or laptop. In **Settings → Sync & Devices → Play on your phone or other devices**, turn on **At home, on the same Wi‑Fi**, **Anywhere, with Tailscale**, or both, and choose **No password (instant open)** for private networks or an optional access passphrase. The card then shows the address and a QR code to scan with the phone. Both passwordless and encrypted stories sync automatically through your server. Step-by-step help and troubleshooting: [remote access](REMOTE_ACCESS.md).

## Tips

- Short, concrete inputs work best. One action or one line of dialogue per turn keeps the narrator focused.
- Use **Retry with guidance…** instead of arguing with the narrator in the story.
- Use **OOC** for questions ("What does my character know about the captain?").
- Put permanent world rules in pinned **Codex** entries, not in your turns.
- Export your favourite stories regularly.
