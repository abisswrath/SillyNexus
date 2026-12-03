# Changelog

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
