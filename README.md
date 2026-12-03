# SillyNexus

A local AI roleplay app for one player. You are both director and protagonist: write what your character does, or what should happen next, and an AI narrator continues the story in the second person.

![The reader: narration on the left, the scene on the right, the composer at the bottom](docs/images/reader.jpg)

- **Runs on your own PC.** The app is a small local server plus a web page. Your stories never leave your computer except as the text sent to the AI provider you choose.
- **Bring your own AI.** Works with [NanoGPT](https://nano-gpt.com), [OpenRouter](https://openrouter.ai) or any OpenAI-compatible endpoint. You pay the provider directly; the app shows the cost of every reply when the provider reports it.
- **Stories are encrypted.** Each story has its own password and is encrypted in the browser before it is saved.
- **Scenes with art.** One background and one character sprite per scene, picked automatically by an optional, cheap second model.
- **Everything is editable.** Narrator prompts, reminders, cast, lore (codex), character sheets and dice. **Inspect request** shows exactly what is sent.
- **Shareable story packages.** Import and export `.zip` stories with their images.
- **Use it from your phone** (optional), through Tailscale or your home network.

The interface is in English.

## Quick start (Windows)

1. Download the latest **SillyNexus ZIP** from the [Releases page](https://github.com/abisswrath/SillyNexus/releases) and unzip it into a folder of your own, such as `Documents\SillyNexus`.
2. Double-click **`Start SillyNexus.bat`**.
   - The first run installs Node.js (if missing) and the app's components. It takes a few minutes.
   - It asks for your NanoGPT API key. Paste it, or press Enter to skip it and add one later in **Settings**.
   - It creates a **SillyNexus** shortcut on your desktop and opens the app in your browser.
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
- API keys typed in **Settings** stay in memory. A key saved with **Save key on server** goes to the `.env.local` file on your PC and is never sent to the browser.
- The **Test lab** is the exception: lab stories have no password and are stored readable on your PC, with full logs. Use it only for content you don't mind being readable.

## For developers

Requires Node.js 24 or newer.

```
npm install
npm run dev           # development server at http://127.0.0.1:5173
npm run serve         # build + production server
npm run check         # typecheck + unit tests + build
npm run test:browser  # build + desktop/mobile browser tests (uses Microsoft Edge)
```

`PORT` changes the port. By default the server listens on `127.0.0.1` only. Configuration goes in `.env.local`; see `.env.example`. Never commit `.env.local`.

The browser tests use synthetic content and a local mock provider. They never read `.env.local` or contact paid APIs.

## Limitations

- Not a full RPG engine: sheets and dice are optional helpers for the narrator.
- Only OpenAI-compatible chat APIs. Native Anthropic and Gemini APIs are not supported (use them through NanoGPT or OpenRouter).
- Costs and token counts are shown only when the provider reports them; the app never estimates a bill. A stopped request may still be billed.
- Encryption protects stories at rest. It does not protect an unlocked story on a compromised device.
