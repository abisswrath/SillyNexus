# User guide

This guide assumes the app is running and connected to a provider ([setup guide](SETUP.md)).

## The idea

You are the **director** and the **protagonist**. Write what your character does or says, or what should happen in the world ("the storm breaks"). The narrator turns it into prose in the second person ("you…") and plays everyone else. You can steer, rewind and edit at any moment.

## The library

The library is the home screen. Each story is a book cover.

- **New story** creates a story from a title, a premise and an optional opening.
- **Import a story…** (or drag a `.zip` or `.json` onto the page) adds a story package.
- Click a cover, or **Unlock**, to open a story. **More** holds **Export**, **Duplicate**, password options and **Delete…**.
- **Writing resources** hold optional tools: **Extra storyteller prompt**, **Saved protagonist** and **Write a story with another AI**.
- **Test lab** (at the bottom) is a separate shelf of password-less stories for experiments. See [Test lab](#test-lab).

## Your first story

1. Click **New story**.
2. **Title** and **Premise**: who you are, where the story starts and what is at stake. The premise is sent to the model with every reply, so keep the essentials there.
3. **Opening text** (optional): your own first passage. Leave it empty and the narrator writes the opening.
4. **AI background & foreground picker**: leave it on if you plan to add art (see [Art](#art-backgrounds-and-sprites)).
5. **Password**: at least 12 characters. The story is encrypted with it.
   - Tick **Also create a recovery key** if you might forget it, and store that key safely. Without it, **a forgotten password means the story is lost**.
6. Click **Create story**.

The password stays only in the open tab. Reloading the page, signing out or clicking **Lock** locks the story again.

## The reader

The header shows the story title and a cost meter:

| Field | Meaning |
| --- | --- |
| **CTX** | Size of the last request's context. |
| **CACHE** | How much of it the provider served from its prompt cache (cheaper), when reported. |
| **LAST / SESSION / TOTAL** | Cost of the last reply, this session and the whole story, in **SA** (1 SA = 1 US cent). A dash means the provider did not report it; the app never guesses. |

Then **Lock**, **Models** (the model browser) and **Settings** (this story's settings).

### Writing a turn

Type in **What do you do?** and press Enter (Shift+Enter adds a new line; you can turn Enter-to-send off in **UI / UX**).

- Write actions and intentions: *I search the captain's cabin.*
- Write dialogue with quotes: *"Who saw her last?"* The **"** button inserts quotes, and the **✳** button inserts *emphasis*.
- Direct the world: *A second ferry appears out of the fog.*

The narrator writes your character's chosen actions, not new ones you didn't ask for. You can change that in **Story settings → Overview → Chat settings → Protagonist control**.

### Composer buttons

| Button | What it does |
| --- | --- |
| **⚒** | Story shortcuts: **Sheets**, **Roll dice**, OOC. |
| **Continue** | A new turn where the narrator decides what your character does next. Your draft is not sent. |
| **Retry+** | Retry with guidance: type what to change ("shorter", "she lies instead") and send. The last reply is rewritten; your normal draft is kept. |
| **OOC** | Sends your draft as an out-of-character note: `[OOC: …]`. Use it for questions or instructions to the narrator. |
| **Erase** | Deletes the latest reply. Your input stays. |
| **/** | Quick commands: **Gallery**, **Chapters and memory**, **Inspect request**, **Send OOC direction**. |
| **⤢** | Expands the input box for long text. |
| **■** | Stops a reply in progress. A stopped request may still be billed. |

### Message actions

Click or tap a message (or focus it and press Enter) to open its actions:

- **Extend** adds more prose to the latest reply.
- **Retry**, **Retry with guidance…**, **Retry from here** rewrite a reply. Earlier alternatives are kept; switch with **Next alternative** or by swiping on a phone.
- **Edit** changes the text of a message by hand.
- **Delete message** removes that reply and keeps your input. **Delete from here** also removes your input and everything after it.

**Story settings → History** also has **Undo last turn** and **Edit last input**.

## Story settings

Open **Settings** inside a story. The tabs:

### Overview

- **Connection:** this story's narrator model (**Browse models, prices & capabilities**) and provider route. **Next context** estimates the size of the next request; **Inspect request** shows the exact request and every past request with its usage.
- **Custom prompts:** the **Storyteller** prompt (the narrator's rules and style), the per-turn **Reminder**. Everything the app sends to the model is here and editable.
- **Chat settings:** **Protagonist control** (*Your direction*, *AI may act* or *Explicit actions*), **Perspective** (1st, 2nd or 3rd person), **Narration length** (1–2, 3–5 or 6–8 paragraphs), streaming and reasoning.
- **Sheets & dice:** see [Sheets and dice](#sheets-and-dice).
- **Memory:** chapters and summaries for long stories. See [Long stories](#long-stories).
- **Protagonist & cast:** characters with name, role, appearance, personality and notes. Mark your character as **Protagonist (you)**. Characters marked present are in the scene.
- **Codex & lore:** world facts, places, rules and secrets. **Pinned** entries are always sent to the narrator. Unpinned entries are reference for you.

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

Reading speed and gradual reveal, auto-scroll, Send on Enter, font size, background visibility, motion. These are saved on this device only.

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
- An imported package becomes a new protected story, so you choose its password. You can also apply your **Saved protagonist** (below). An encrypted export opens with its original password.

### Write your own package with another AI

In the library, open **Writing resources → Write a story with another AI**. It offers the **Authoring guide**, the **JSON schema**, an **Example story** and an **Example package**. Give the guide to any capable AI chat together with your idea or an existing character card, ask it for a `story.json`, then zip it with your images and import it.

## Saved protagonist and extra storyteller prompt

- **Saved protagonist:** keep one character profile (name, role, appearance, personality, notes) behind its own password. When you create or import a story, choose **Use my saved protagonist** to make it that story's player character.
- **Extra storyteller prompt:** one extra block of text, encrypted with its own password, that you can add to the storyteller prompt of any story (for example, your personal style preferences).

## Test lab

Lab stories have **no password**. They are stored readable in the app's `data/lab` folder, and every request, reply and reasoning is logged so you can inspect or download the full log. Use the lab to test prompts, models or packages with content you don't mind being readable. Never put private stories there. Protected stories are never copied into the lab.

## Costs, in practice

- You pay your provider per token: the whole context (prompts, premise, pinned codex, cast, history) plus the reply. The picker adds one small request per reply.
- **Inspect request** shows exactly what was sent and what each call cost.
- Reasoning models write hidden "thinking" that is also billed. Lower or turn off reasoning if replies are slow or expensive.
- Prompt caching (shown as **CACHE**) makes repeated context cheaper on providers that support it. The app keeps the prompt order stable so caching can work.
- With NanoGPT, choosing a fixed provider route is billed pay-as-you-go, even with a subscription. **Auto** lets NanoGPT choose.

## Playing on other devices

Run SillyNexus on one PC and open it from your phone or laptop through Tailscale (recommended) or your home network. Stories sync between devices as encrypted copies. See [remote access](REMOTE_ACCESS.md).

## Tips

- Short, concrete inputs work best. One action or one line of dialogue per turn keeps the narrator focused.
- Use **Retry with guidance…** instead of arguing with the narrator in the story.
- Use **OOC** for questions ("What does my character know about the captain?").
- Put permanent world rules in pinned **Codex** entries, not in your turns.
- Export your favourite stories regularly.
