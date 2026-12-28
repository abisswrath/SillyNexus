# SillyNexus

**Interactive fiction with an AI narrator, on your own PC.** You say what your character does; the narrator answers with the world, the cast and the next scene, with backgrounds and character art beside the text. Your stories stay on your computer, every prompt is yours to read and edit, and every reply shows what it cost.

[![Latest release](https://img.shields.io/github/v/release/abisswrath/SillyNexus?label=release)](https://github.com/abisswrath/SillyNexus/releases/latest)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

![The reader: a full-height character sheet on the left, narration and input in the center, and scene art on the right](docs/images/reader.jpg)

## Why SillyNexus

- **Scene-first storytelling.** Stories are scenes, not chat logs. Each one has a background, the character on stage, a time of day and a cast, and the reader shows them next to the prose. Switch to **Theater** mode for a visual-novel layout, or open the full scene on its own.
- **Story settings by task.** Open **Writing** for play style, global policy, prompts and chat settings. **Systems** groups character sheets and game menus. Use **Request inspector** for telemetry and message logging.
- **Play your way.** Direct the scene, write your own character's lines while the AI plays everyone else, type text-adventure commands or co-write a novel. Pick perspective, tense, story language (with native non-English idiom fidelity), reply length, **narrative framing** (*Uncensored collaborative fiction*, *World simulation*, *Serialized novel*, *Classic roleplay* or *Unframed*), the **Anti-Slop slider**, **prose clarity** (*Easy & plain* to *Literary*), **narrative flavor**, **World friction**, **Tonal stability**, **Compact core**, **Concise reasoning**, **pre-prose `<plan>`** and optional **Top-P / Min-P** samplers, per story or globally.
- **Nothing hidden.** Narrator prompts, reminders, the cast, the keyword lorebook (codex) and the play rules are all plain text you can edit. **Inspect request** shows each request exactly as it was sent to the AI.
- **Cost you can see — or hide completely.** Context size, prompt cache use and exact provider-reported costs appear in the header and inside an expandable tab below each reply. Running a free local model (Ollama, LM Studio, llama.cpp, KoboldCpp, LAN)? Dollar figures disappear automatically from the title bar, and **Show cost ($)** and **Show context & cache** are independent toggles.
- **Zero-friction local first — encryption when you want it.** The app is a small server on your PC. Stories and your **Character Library** work **passwordless by default** and sync automatically across your PC, tablet and phone via your server. Whenever you want encryption at rest, enable per-story AES-256-GCM passwords or a unified **Master Vault** (Argon2id + AES-256-GCM) — and convert stories freely in either direction anytime.
- **Any AI you like.** [NanoGPT](https://nano-gpt.com), [OpenRouter](https://openrouter.ai), [OpenCode](https://opencode.ai) (sign in with your Go or Go Plus subscription, or pay as you go), a model on your own PC (Ollama, LM Studio, KoboldCpp, llama.cpp…) or any OpenAI-compatible API. You pay the provider directly, or nothing at all with a local model.

![The library: the stories you have played, latest first, and below them every story with a menu to sort them](docs/images/library.jpg)

## What's inside

- **Per-story Expansion Packs:** choose **Memory & Chapters**, **Codex & Lorebook**, **Dynamic Cast**, **Character Sheets**, **Game Menus**, **Visual Scene & Media Picker**, **Director Notes**, **Local Rules/Functions**, **Narrator Tools** and **Impersonate** per story, or start from one of four presets. Switching a pack off keeps its saved data.
- **[Narrator Tools](docs/USER_GUIDE.md#narrator-tools):** opt in to dice, on-demand Codex lookups and LIVE edits before prose. Independently, choose direct sheet edits by the narrator, saved row by row with clear feedback, or a separate Sheet AI. **Overview → Inspect request** distinguishes the NPCs present, the sheets sent and the sheets edited.
- **[Dynamic Cast](docs/USER_GUIDE.md#dynamic-cast):** keep a short roster, bring in voice and backstory by mention or alias, and let private notes prepare a likely arrival without placing anyone on stage. Control delivery by character, profile field, sheet section or line. The Inspector explains each selection and separates estimated context from actual provider usage.
- **Sheer immersive reader & live customization:** translucent narration backdrop over full artwork, bottom-right **Hold-to-Peek Scene** button, optional **Clear stage while generating**, transparent **Reasoning** tabs, customizable **Reading Colors** presets with live preview, and a per-turn **Usage Details** modal breaking down Narration, Media Picker and Sheet AI tokens/cache.
- **Codex v2 lorebook & living ledgers:** category tabs, discovery counter, per-entry token badges, **Author edit / Player view**, negative keywords, one-shot (`Read once`) events, unlockable (`???`) discoveries, AI-only hidden notes, spoiler shields, locked-row teaser hints and `{{user}}` resolution.
- **Roleplay controls:** choose whether **Continue** acts for your protagonist, set a temporary direction or one-tap **Plot nudge**, arm a local RNG **Fate d20** roll for risky actions, switch **Impersonate** between **Protagonist** actions and **Scene pivots**, and **Branch story from here** at any retained turn snapshot without a model call. Branches of encrypted stories use a new password or the original story's unlocked Master Vault.
- **Workspace navigation:** switch between **Library**, **Characters**, **Create Storyline**, **Models**, **Settings** and the searchable **Changelog** on the left on desktop or along the bottom on a phone.
- **AI Story Architect, MCP Hub & Internal Browser:** inside **Create Storyline**, chat with a streaming, reasoning-aware Story Architect agent that drafts premise, cast, keyword lorebook, openings and custom mechanics in a single batch call, imports reusable characters + sprites from your **Character Library**, searches the web and grabs art via an SSRF-protected internal browser, and connects to local (`stdio`) or remote (Streamable HTTP) **MCP servers** — or scaffolds new local MCP servers behind an explicit code-review prompt.
- **Character Library & Story Packages:** reuse NPCs, personas, portraits, sprites and context rules. Import `.zip` or `.json` stories and SillyTavern cards (`.png`/`.json`, V1–V3), one by one or [many at once](docs/USER_GUIDE.md#import-many-stories-at-once). Keep several [playthroughs](docs/USER_GUIDE.md#playthroughs) of a story inside it and switch between them. [Update an open story](docs/USER_GUIDE.md#update-an-open-story) without replaying its opening or losing progress. The [v3 authoring guide](public/story-authoring/SKILL.md) covers all ten packs, structured character records and writing settings.
- **Game-style system menus:** choose from 17 built-in templates, including `[status]`, `[quest]`, `[attack]` and `[inventory]`, four tones and your own custom cards. The narrator gets a short formatting example for each enabled layout.
- **[Character sheets](docs/USER_GUIDE.md#character-sheets) and Protagonist Panel:** edit stats, inventory, skills, spells and special actions by field. Auto sheets follow the last reported scene cast, not every name mentioned. **Reconcile** can use Sheet AI to review your playthrough from the beginning.
- **Multi-level chapter memory:** automatic or manual chapter summaries that fold every 10 loose chapters into 5-chapter Parts (Arcs), track numbered **Open Threads**, and propose unpinned keyword **Codex** entries at zero extra requests.
- **A model browser:** search models by price, context size, reasoning and creator, keep favorites and compare provider routes.
- **Updates itself:** the app tells you when a release is out, lets you browse the full **Changelog** inside the app, and installs updates with one click (Windows launcher).
- **On your phone, too:** turn on remote access in **Settings → Sync & Devices** and scan a QR code, at home over Wi‑Fi or anywhere through Tailscale — with an optional login passphrase or instant **No password** access on your private tailnet/Wi‑Fi. The reader is built for phones, with the scene one tap away.

<p align="center"><img src="docs/images/phone.jpg" width="560" alt="The same story on a phone: the narration with the scene behind it, and the scene opened full screen"></p>

The interface is in English. The screenshots show a demo story; its art is not bundled with the app.

## Quick start (Windows)

1. Download the latest **SillyNexus ZIP** from the [Releases page](https://github.com/abisswrath/SillyNexus/releases) and unzip it into a folder of your own, such as `Documents\SillyNexus`.
2. Double-click **`Start SillyNexus.bat`**.
   - The first run installs Node.js (if missing) and the app's components. It takes a few minutes.
   - It creates a **SillyNexus** shortcut on your desktop and opens the app in your browser.
   - **Connect your AI** appears in the library: pick your provider, paste a key if it needs one, test the connection and choose a model.
3. Keep the black window open while you play. Close it to stop the app.

## Quick start (Docker — Linux & servers)

Pre-built multi-architecture images (`linux/amd64` and `linux/arm64`) are published to GitHub Container Registry on every release:

1. Download [`docker-compose.yml`](docker-compose.yml) into an empty folder.
2. Create a `.env` file next to it with a login passphrase (12+ characters):
   ```
   SILLYNEXUS_PASSPHRASE=replace-with-a-long-passphrase
   ```
3. Run `docker compose up -d` and open `http://127.0.0.1:5173`.
4. To update later without losing stories or saved keys: `docker compose pull && docker compose up -d`.

The full walkthrough, including macOS/Linux without Docker, reverse proxies, API keys and updating, is in **[docs/SETUP.md](docs/SETUP.md)**.

## Learn the app

- **[Setup guide](docs/SETUP.md):** install, get an API key, choose a model, update, troubleshoot.
- **[User guide](docs/USER_GUIDE.md):** your first story, the reader, prompts, cast and codex, art, character sheets, importing and exporting, costs.
- **[Remote access](docs/REMOTE_ACCESS.md):** play from your phone or another computer.
- **Write a story with another AI:** in the app's library, **Writing resources → Write a story with another AI** has the authoring guide, the JSON schema and an example package. Give them to any AI chat to get a story you can import.

## Privacy, in short

- **Local-first storage with optional encryption.** By default, stories and characters are stored in your browser and synced to your own PC's `data/` folder with no password prompts. Turn on per-story AES-256-GCM passwords or a **Master Vault** (Argon2id + AES-256-GCM) anytime — or convert stories between encrypted and passwordless in either direction. For encrypted stories, passwords stay only in tab memory and **a forgotten password cannot be recovered** without a recovery key.
- While you play, the open story's context is sent to your AI provider. That is how the narrator works. Read your provider's privacy policy (or run a local model on your PC).
- API keys typed in **Settings** stay in memory. A key you choose to remember is saved in `.env.local` on your PC, and an OpenCode sign-in in `.env.opencode.json`. Neither is ever sent back to the browser.
- Local `stdio` MCP commands and passwordless host admin settings (`/api/remote`, `/api/server-key`, `/api/update`) stay restricted to direct `localhost` access on the host PC.
- Update checks ask GitHub for the latest release through the app's own server. Nothing about you or your stories is sent.
- The **Test lab** stores separate unencrypted stories with full request/response logs for prompt and model testing.

## Changelog

See **[CHANGELOG.md](CHANGELOG.md)** or open the searchable **Changelog** tab directly inside the app.

## For developers

Requires Node.js 24 or newer.

```
npm install
npm run dev           # development server at http://127.0.0.1:5173
npm run serve         # build + production server
npm run check         # typecheck + unit tests + build
npm run test:browser  # build + desktop/mobile browser tests (Microsoft Edge; SN_BROWSER_CHANNEL=chrome for Chrome)
```

`PORT` changes the port. By default the server listens on `127.0.0.1` only. Configuration goes in `.env.local`; see `.env.example`. Never commit `.env.local`.

The browser tests use synthetic content and a local mock provider. They never read `.env.local` or contact paid APIs.

## Limitations

- Not a full RPG engine: local rules are text guidance, not executable scripts or guaranteed transactions.
- Only OpenAI-compatible chat APIs. Native Anthropic and Gemini APIs are not supported (use them through NanoGPT or OpenRouter).
- Costs and token counts are shown only when the provider reports them; the app never estimates a bill. A stopped request may still be billed.
- Encryption protects stories at rest. It does not protect an unlocked story on a compromised device.

## Contributing

Bug reports, story packages and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

SillyNexus is licensed under the [Apache License 2.0](LICENSE). The bundled model brand marks keep their own terms (MIT, LobeHub; the marks are trademarks of their owners). [NOTICE](NOTICE) has the details.
