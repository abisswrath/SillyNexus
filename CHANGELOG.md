# Changelog

## Unreleased

- **Better-paced narration.** The default storyteller prompt and narrative preferences were rewritten. The pace follows the story's own prompts; otherwise scenes linger on what matters, move briskly through routine, and stop where an important decision for the protagonist comes up. Replies don't reuse earlier lines, gestures or descriptions. Characters act from their own goals and limits. The tone follows the story: epic when the stakes call for it, never edgy by default. Content stays unfiltered. Stories that kept the previous default prompts get the new ones automatically; prompts you edited are left alone.
- **Writing to avoid:** a new editable prompt lists the stock phrases, words, gestures and names language models overuse in fiction ("barely above a whisper", "a testament to", Elara…). Add your own or clear it.
- **Clearer protagonist control.** Each mode now says plainly who decides and who writes the protagonist, and states that it takes priority over the general writing modes. Before, the Director mode said both that the narrator had no control of the protagonist and that it should write their actions. When the AI plays your character too, it makes everyday choices but leaves the important decisions to you.
- **Story language:** choose the language the narrator writes in (Play style → Story language).
- **Keyword codex entries:** an unpinned codex entry with trigger words is sent once, with the message that mentions one of them. It then stays in the story's history until that part leaves the context, so it is never repeated.
- **SillyTavern character cards:** import a card as a story from a PNG or JSON file (V1, V2 and V3), including alternative greetings and the character book.
- **Install on your phone:** SillyNexus can be added to the home screen and opens like an app.
- **Faster start:** panels load on demand, and React stays cached between updates.
- Built with Vite 8, Vitest 5 and TypeScript 7.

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
