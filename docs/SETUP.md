# Setup guide

This guide takes you from download to your first reply. It takes about ten minutes, most of it waiting for installs.

## What you need

- A Windows, macOS or Linux computer. The one-click launcher is for Windows; the other systems use two terminal commands.
- [Node.js](https://nodejs.org) 24 or newer. The Windows launcher installs it for you.
- An account and API key with an AI provider. SillyNexus does not include or resell any model.
- A modern browser: Edge, Chrome, Firefox or Safari.

## 1. Get an API key

You pay the provider for what you use. Pick one:

| Provider | Why | Where to get a key |
| --- | --- | --- |
| **NanoGPT** (default) | Many models, including uncensored roleplay models, with optional subscription and pay-as-you-go pricing. | Create an account at [nano-gpt.com](https://nano-gpt.com), add credit or a subscription, then create an API key in your account settings. |
| **OpenRouter** | Large catalogue, prices in USD. | Create an account at [openrouter.ai](https://openrouter.ai), add credit, then create a key at [openrouter.ai/keys](https://openrouter.ai/keys). |
| **Custom** | Any OpenAI-compatible endpoint, including a local model server. | Whatever your server uses. Remote endpoints must use HTTPS; `http://` works only for `localhost`. |

Treat the key like a password. Anyone with it can spend your credit.

## 2. Install and start

### Windows (recommended)

1. Download the latest **SillyNexus ZIP** from the [Releases page](https://github.com/abisswrath/SillyNexus/releases).
2. Unzip it into a folder you will keep, such as `Documents\SillyNexus`. Avoid running it from inside the ZIP or from the Downloads preview.
3. Double-click **`Start SillyNexus.bat`**.
   - If Windows shows **"Windows protected your PC"**, click **More info → Run anyway**. Windows shows that for every downloaded script.
   - If Node.js is missing, it is installed with `winget`. Accept the prompt if Windows asks.
   - The first run downloads the app's components (`npm install`). This takes one to three minutes.
   - It asks: *Paste your NanoGPT API key and press Enter*. Paste the key (right-click pastes in that window) or press Enter to skip. The key is saved in `.env.local` in the app folder, on this PC only.
   - It creates a **SillyNexus** shortcut on the desktop.
4. Your browser opens at `http://127.0.0.1:5173`.

From now on, start the app with the desktop shortcut. **Keep the black window open while you play**; closing it stops the app.

### macOS and Linux

Install Node.js 24 or newer, unzip the release (or `git clone` the repository), then in a terminal inside the folder:

```
npm install
npm run serve
```

Open `http://127.0.0.1:5173`. Next time, `npm start` is enough unless you updated the app (then use `npm run serve` again, which rebuilds it).

To save an API key permanently, copy `.env.example` to `.env.local` and fill in `NANOGPT_API_KEY=` or `OPENROUTER_API_KEY=`. You can also do it from the app (next step).

## 3. Connect the app to your provider

Open **Settings** (top right of the library).

1. **Provider:** choose **NanoGPT**, **OpenRouter** or **Custom OpenAI-compatible**. The endpoint URL is filled in for you.
2. **API key:** paste your key.
   - Typed here, the key lives only in this tab and is gone when you reload.
   - Click **Save NanoGPT key on server (permanent)** (or the OpenRouter equivalent) to store it in `.env.local` on your PC. The browser never receives it back.
3. **Model ID:** the default narrator is a NanoGPT model. You can type any model ID here, but it is easier to browse: open a story and use **Models** in the header. The model browser shows prices, context size and capabilities, with filters.
4. **NanoGPT balance** / **OpenRouter account balance** shows your remaining credit once a key is set.

Every story can override the model in **Story settings → Overview → Connection**. The **AI media picker** (which chooses scene art) has its own, usually cheaper, model in **Story settings → Visuals**.

## 4. Play

Go back to the library and click **New story**, or import a story package. The [user guide](USER_GUIDE.md) explains everything from here.

## Where your data lives

| What | Where |
| --- | --- |
| Stories and their images | Encrypted, in your browser's storage for `http://127.0.0.1:5173`, plus encrypted copies in the `data` folder inside the app folder. |
| API keys and server options | `.env.local` in the app folder. |
| Reading preferences (font size, speed, motion) | Your browser. |
| Test lab stories | Readable files in `data/lab/` inside the app folder. |

The browser and the `data` folder sync automatically. If you clear your browser's site data, the stories come back (still locked) from the `data` folder on the next sync. If you delete the `data` folder, the browser's copies are still there. To be safe, also export important stories (**More → Export** on the story's cover).

Always open the app at the same address. `http://127.0.0.1:5173` and `http://localhost:5173` count as two different sites to the browser, each with its own copies.

## Updating

1. Close the SillyNexus window.
2. Download the new release ZIP and unzip it **over your existing folder**, replacing files. Do not delete `data` or `.env.local`.
3. Start the app again. The launcher rebuilds it automatically.

If you cloned the repository instead: `git pull`, then `npm install`, then start as usual.

## Uninstalling

1. In the app: **Settings → Clear this browser…** removes the browser's copies (export anything you want to keep first).
2. Close the app and delete its folder, which removes `data` and `.env.local`.
3. Delete the **SillyNexus** desktop shortcut.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| *Node.js 24 or newer is required* | Install the current LTS from [nodejs.org](https://nodejs.org), then run the launcher again. |
| *Install failed* or *Build failed* | Check your internet connection and run the launcher again. If it keeps failing, delete the `node_modules` folder and retry. |
| The browser says the page cannot be reached | The black window must stay open. Check it for an error message. |
| Port 5173 is already in use | Add `PORT=5180` (or another free port) to `.env.local`, then open that port instead. |
| *401* / *invalid API key* | Check the key in **Settings**, or save it again. Keys typed in Settings are cleared on reload. |
| *Model not found* or an empty reply | The model ID may be wrong or retired. Pick a model from the **Models** browser. |
| A reply is very slow | Some models "reason" before writing. Turn reasoning off or lower its effort in **Settings → Narration defaults** or in the story's connection settings. |
| I forgot a story password | It cannot be recovered. Only a recovery key created with the story can open it. |

To use SillyNexus from your phone or another computer, see [remote access](REMOTE_ACCESS.md).
