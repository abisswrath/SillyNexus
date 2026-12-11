# Setup guide

This guide takes you from download to your first reply. It takes about ten minutes, most of it waiting for installs.

## What you need

- A Windows, macOS or Linux computer. The one-click launcher is for Windows; the other systems use two terminal commands.
- [Node.js](https://nodejs.org) 24 or newer. The Windows launcher installs it for you.
- An AI model to talk to: an account with an AI provider, or a model running on your own PC. SillyNexus does not include or resell any model.
- A modern browser: Edge, Chrome, Firefox or Safari.

## 1. Choose where your AI runs

SillyNexus works with any OpenAI-compatible chat API. Pick one:

| Provider | Why | Where to get a key |
| --- | --- | --- |
| **NanoGPT** (default) | Many models, including uncensored roleplay models, with optional subscription and pay-as-you-go pricing. | Create an account at [nano-gpt.com](https://nano-gpt.com), add credit or a subscription, then create an API key in your account settings. |
| **OpenRouter** | Large catalogue, prices in USD. | Create an account at [openrouter.ai](https://openrouter.ai), add credit, then create a key at [openrouter.ai/keys](https://openrouter.ai/keys). |
| **A model on your PC** | Free and private, if your computer can run the model. | No key needed. Install [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai), KoboldCpp, llama.cpp or text-generation-webui, download a model and start its server. |
| **Another service** | OpenAI, DeepSeek, Mistral, Groq, Together, xAI or any other OpenAI-compatible API. | Create a key in your account on that service. Remote endpoints must use HTTPS; `http://` works only on this PC. |

Treat a key like a password. Anyone with it can spend your credit.

## 2. Install and start

### Windows (recommended)

1. Download the latest **SillyNexus ZIP** from the [Releases page](https://github.com/abisswrath/SillyNexus/releases).
2. Unzip it into a folder you will keep, such as `Documents\SillyNexus`. Avoid running it from inside the ZIP or from the Downloads preview.
3. Double-click **`Start SillyNexus.bat`**.
   - If Windows shows **"Windows protected your PC"**, click **More info → Run anyway**. Windows shows that for every downloaded script.
   - If Node.js is missing, it is installed with `winget`. Accept the prompt if Windows asks.
   - The first run downloads the app's components (`npm install`). This takes one to three minutes.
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

To save an API key permanently, copy `.env.example` to `.env.local` and fill in `NANOGPT_API_KEY=`, `OPENROUTER_API_KEY=`, or `CUSTOM_BASE_URL=` with `CUSTOM_API_KEY=`. You can also do it from the app (next step).

## 3. Connect the app to your AI

The first time you open the app, the library shows **Connect your AI**:

1. Pick **NanoGPT**, **OpenRouter**, **A model on this PC** or **Another service**. For the last two, buttons fill in the usual address (Ollama, LM Studio, KoboldCpp, llama.cpp, text-generation-webui; OpenAI, DeepSeek, Mistral, Groq, Together, xAI), or type your own.
2. Paste your API key, if the provider needs one. Leave **Remember the key on this computer** on to save it in `.env.local` on your PC (the browser never receives it back), or turn it off to keep it only in this tab until you reload.
3. Click **Test connection & list models**, then choose a model from the list (start typing to filter it) or type any model ID.
4. Click **Use this connection**.

**Set up later** hides the card. You can change everything at any time in **Settings** (top right of the library):

1. **Provider:** **NanoGPT**, **OpenRouter** or **Custom OpenAI-compatible** (any other endpoint, including a local model server). The endpoint URL is filled in for the first two.
2. **API key:** typed here, the key lives only in this tab. **Save key on server (permanent)** stores it in `.env.local` for the provider or endpoint shown. A key saved for a custom endpoint is sent only to that exact address.
3. **Model ID:** type an ID or use **Browse models and providers**. Select a text model first; then select **Auto** or a specific provider. Nothing changes until you choose the route. Prices are USD per million tokens. A general chat model that also accepts images or supports batch remains available; dedicated vision, batch and non-chat variants are hidden.
4. **NanoGPT balance** / **OpenRouter account balance** shows your remaining credit once a key is set.

Every story can override the model in **Story settings → Overview → Connection**. The **AI media picker** (which chooses scene art) has its own, usually cheaper, model in **Story settings → Visuals**.

## 4. Play

Go back to the library and click **New story**, or import a story package. The [user guide](USER_GUIDE.md) explains everything from here.

## Where your data lives

| What | Where |
| --- | --- |
| Passwordless stories, characters & images (default) | Stored in your browser and synced automatically to `data/plain/` and `data/plain-characters/` inside the app folder. |
| Encrypted stories & Master Vault (optional) | Encrypted with Argon2id + AES-256-GCM in your browser and synced as ciphertext in the `data/` folder. |
| API keys and server options | `.env.local` in the app folder. |
| Reading preferences (font size, speed, motion) | Your browser. |
| Test lab stories | Readable files in `data/lab/` inside the app folder. |

The browser and the `data` folder sync automatically. If you clear your browser's site data, the stories come back (still locked) from the `data` folder on the next sync. If you delete the `data` folder, the browser's copies are still there. To be safe, also export important stories (**More → Export** on the story's cover).

Always open the app at the same address. `http://127.0.0.1:5173` and `http://localhost:5173` count as two different sites to the browser, each with its own copies.

## Updating

SillyNexus checks this project's GitHub releases and shows **SillyNexus x.y.z is available** in the library when there is a new version. **Settings → Updates** shows your version and has **Check now**.

**From the app (Windows launcher):** click **Install x.y.z and restart**. The app downloads the release from GitHub, replaces its own files (your `data` folder, `.env.local` and stories are kept), and restarts: the black window installs components and rebuilds, which can take a few minutes, then the page reloads by itself. If it does not come back, look at the black window for an error. Installing from another device needs a passphrase (see [remote access](REMOTE_ACCESS.md)).

**By hand** (macOS, Linux, or if the app cannot install it):

1. Close the SillyNexus window.
2. Download the new release ZIP and unzip it **over your existing folder**, replacing files. Do not delete `data` or `.env.local`.
3. Start the app again: the Windows launcher rebuilds it automatically; elsewhere run `npm install` and `npm run serve`.

If you cloned the repository: `git pull`, then `npm install`, then start as usual. The app tells you about new releases but never overwrites a Git checkout.

To stop the app from contacting GitHub at all, add `SILLYNEXUS_UPDATES=off` to `.env.local`. To keep checking but hide the library notice, turn off **Check automatically** in **Settings → Updates**.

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
| A model on this PC does not answer | Start Ollama, LM Studio or your model server first, check the address and port in **Settings**, and load a model in it. |
| An update does not install | The black window shows what failed. You can always update by hand (see **Updating**). |
| A reply is very slow | Some models "reason" before writing. Turn reasoning off or lower its effort in **Settings → Narration defaults** or in the story's connection settings. |
| I forgot a story password | It cannot be recovered. Only a recovery key created with the story can open it. |

To use SillyNexus from your phone or another computer, see [remote access](REMOTE_ACCESS.md).
