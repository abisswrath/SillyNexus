# SillyNexus

**Interactive fiction with an AI narrator, on your own PC.** You say what your character does; the narrator answers with the world, the cast and the next scene, with backgrounds and character art beside the text. Your stories stay on your computer, every prompt is yours to read and edit, and every reply shows what it cost.

[![Latest release](https://img.shields.io/github/v/release/abisswrath/SillyNexus?label=release)](https://github.com/abisswrath/SillyNexus/releases/latest)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

![A story in the reader: narration on the left, the current scene with a character on the right, the composer at the bottom](docs/images/reader.jpg)

## Why SillyNexus

- **Scene-first storytelling.** Stories are scenes, not chat logs. Each one has a background, the character on stage, a time of day and a cast, and the reader shows them next to the prose. Switch to **Theater** mode for a visual-novel layout, or open the full scene on its own.
- **Play your way.** Direct the scene, write your own character's lines while the AI plays everyone else, type text-adventure commands or co-write a novel. Pick first, second or third person, past or present tense, and how long each reply should be, per story.
- **Nothing hidden.** Narrator prompts, reminders, the cast, the lorebook (codex) and the play rules are all plain text you can edit. **Inspect request** shows each request exactly as it was sent to the AI.
- **Cost you can see.** Context size, cache use and the price of each reply and session sit in the header, straight from the provider. When the provider does not report something, the app says so instead of guessing.
- **Private by default.** The app is a small server on your PC. Stories are encrypted with Argon2id + AES-256-GCM, each with its own password, or all together under an optional **Master Vault**. Only the text of the open story goes to the AI you chose.
- **Any AI you like.** [NanoGPT](https://nano-gpt.com), [OpenRouter](https://openrouter.ai), a model on your own PC (Ollama, LM Studio, KoboldCpp, llama.cpp…) or any OpenAI-compatible API. You pay the provider directly, or nothing at all with a local model.

![The library: three stories with their covers, a Continue reading card and the Story Studio button](docs/images/library.jpg)

## What's inside

- **Story Studio:** start from free, ready-made blueprints, or let your AI draft a complete story with premise, cast, keyword lorebook, several openings and art prompts.
- **Story packages:** import and export stories as `.zip` files with all their images. In the library, **Writing resources → Write a story with another AI** gives any AI chat the guide, the schema and an example, so it can write a story you import in one step.
- **Character sheets, dice and Custom Functions:** optional sheets, dice rolls with targets and a creator for your own tables and text blocks. They cost nothing when they are off.
- **A model browser:** search models by price, context size, reasoning and creator, keep favorites and compare providers.
- **Updates itself:** the app tells you when a release is out and installs it with one click.
- **On your phone, too:** turn on remote access in Settings and scan a QR code, at home over Wi‑Fi or anywhere through Tailscale. The reader is built for phones, with the scene one tap away.

<p align="center"><img src="docs/images/phone.jpg" width="560" alt="The same story on a phone: the narration with the scene behind it, and the scene opened full screen"></p>

The interface is in English. The screenshots show a demo story; its art is not bundled with the app.

## Quick start (Windows)

1. Download the latest **SillyNexus ZIP** from the [Releases page](https://github.com/abisswrath/SillyNexus/releases) and unzip it into a folder of your own, such as `Documents\SillyNexus`.
2. Double-click **`Start SillyNexus.bat`**.
   - The first run installs Node.js (if missing) and the app's components. It takes a few minutes.
   - It creates a **SillyNexus** shortcut on your desktop and opens the app in your browser.
   - **Connect your AI** appears in the library: pick your provider, paste a key if it needs one, test the connection and choose a model.
3. Keep the black window open while you play. Close it to stop the app.

The full walkthrough, including macOS/Linux, API keys and updating, is in **[docs/SETUP.md](docs/SETUP.md)**.

## Learn the app

- **[Setup guide](docs/SETUP.md):** install, get an API key, choose a model, update, troubleshoot.
- **[User guide](docs/USER_GUIDE.md):** your first story, the reader, prompts, cast and codex, art, sheets and dice, importing and exporting, costs.
- **[Remote access](docs/REMOTE_ACCESS.md):** play from your phone or another computer.
- **Write a story with another AI:** in the app's library, **Writing resources → Write a story with another AI** has the authoring guide, the JSON schema and an example package. Give them to any AI chat to get a story you can import.

## Privacy, in short

- Story text, images and exports are encrypted with the story's password (Argon2id + AES-256-GCM). The password lives only in the open tab. **A forgotten password cannot be recovered** unless you created a recovery key.
- While you play, the open story's context is sent to your AI provider. That is how the narrator works. Read your provider's privacy policy.
- API keys typed in **Settings** stay in memory. A key you choose to remember is saved in the `.env.local` file on your PC and is never sent back to the browser.
- Update checks ask GitHub for the latest release through the app's own server. Nothing about you or your stories is sent.
- The **Test lab** is the exception: lab stories have no password and are stored readable on your PC, with full logs. Use it only for content you don't mind being readable.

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

- Not a full RPG engine: sheets and dice are optional helpers for the narrator.
- Only OpenAI-compatible chat APIs. Native Anthropic and Gemini APIs are not supported (use them through NanoGPT or OpenRouter).
- Costs and token counts are shown only when the provider reports them; the app never estimates a bill. A stopped request may still be billed.
- Encryption protects stories at rest. It does not protect an unlocked story on a compromised device.

## Contributing

Bug reports, story packages and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

SillyNexus is licensed under the [Apache License 2.0](LICENSE). The bundled model brand marks keep their own terms (MIT, LobeHub; the marks are trademarks of their owners). [NOTICE](NOTICE) has the details.
