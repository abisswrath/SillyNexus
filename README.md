# SillyNexus

A local AI roleplay app for one player. Write what your character does, or what should happen next, and an AI narrator continues the story. Play the way you like: direct the scene, write your own character's posts while the AI plays the world, issue text-adventure commands or co-write a novel, in first, second or third person.

![The reader: narration on the left, the scene on the right, the composer at the bottom](docs/images/reader.jpg)

- **Runs on your own PC.** The app is a small local server plus a web page. Your stories never leave your computer except as the text sent to the AI provider you choose.
- **Bring your own AI.** Works with [NanoGPT](https://nano-gpt.com), [OpenRouter](https://openrouter.ai), a model on your own PC (Ollama, LM Studio, KoboldCpp, llama.cpp…) or any OpenAI-compatible API. The first start walks you through connecting it. You pay the provider directly; the app shows the cost of every reply when the provider reports it.
- **Your play style.** Presets for director play, classic roleplay, text adventures, co-written novels and first person, or fine-tune perspective, tense, who writes your character and reply length, per story.
- **Updates itself.** The app tells you when a new release is out and installs it with one click.
- **Stories are encrypted — with optional Master Vault.** Each story has its own independent Argon2id + AES-256-GCM encryption; enable the optional **Master Vault** to unlock your entire library with one master password while keeping every story and keyring encrypted at rest and during sync.
- **Integrated Story Studio.** Launch from 0-token starter blueprints or draft a complete story (premise, cast, keyword lorebook, selectable openings, art prompts and optional on-demand BYOK artwork) with your configured AI.
- **Scenes with art & Theater VN mode.** Keep the clean one-background, one-foreground stage in classic Reader mode or switch to **Theater VN** mode with glassmorphic narration, atmospheric lighting, Focus header and full-screen scene preview.
- **Everything is editable — including Custom Functions.** Narrator prompts, reminders, cast, keyword-triggered lorebook (codex), character sheets, dice, and a declarative **Custom Functions & Tables** creator (standalone tables, character-attached tables and text blocks, opt-in with zero cost when disabled). **Inspect request** shows exactly what is sent.
- **Shareable story packages.** Import and export `.zip` stories with their images.
- **Use it from your phone** (optional): turn it on in Settings and scan a QR code, at home over Wi‑Fi or anywhere through Tailscale.

The interface is in English.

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
