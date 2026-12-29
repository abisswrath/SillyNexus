# Setup guide

This guide takes you from download to your first reply. It takes about ten minutes, most of it waiting for installs.

## What you need

- A Windows, macOS or Linux computer. Windows has a one-click launcher; Linux and servers can pull the pre-built Docker image (recommended) or run with Node.js directly.
- [Docker](https://docs.docker.com/get-docker/) (for the Docker setup), or [Node.js](https://nodejs.org) 24 or newer (the Windows launcher installs it for you).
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

### Docker (recommended for Linux & servers)

Pre-built images (`linux/amd64` and `linux/arm64`) are published to GitHub Container Registry (`ghcr.io/abisswrath/sillynexus`) for every release, so you do not need to clone the repository or install Node.js.

1. Create a folder for your deployment and download [`docker-compose.yml`](../docker-compose.yml) into it.
2. Create a `.env` file next to `docker-compose.yml` with a passphrase of at least 12 characters:

   ```
   SILLYNEXUS_PASSPHRASE=replace-with-a-long-passphrase
   ```

3. Start the container:

   ```
   docker compose up -d
   ```

4. Open `http://127.0.0.1:5173` and sign in with your passphrase. API keys saved from **Settings** and all stories/characters are persisted inside the `/data` volume (`/data/.env.local` and `/data/`).

**Customizing your Docker setup:**

- **Updating:** pull the new release and recreate the container (your `/data` volume is kept intact):

  ```
  docker compose pull && docker compose up -d
  ```

- **Pinning a specific version:** change `ghcr.io/abisswrath/sillynexus:latest` to a release tag such as `ghcr.io/abisswrath/sillynexus:0.10.1` (note that rolling back an image does not automatically downgrade data formats changed by a newer release, so back up `/data` before major upgrades).
- **Other devices, reverse proxies or a custom host port:** `docker-compose.yml` publishes `127.0.0.1:5173:5173` by default. If you map another port (e.g. `127.0.0.1:8080:5173`), expose on your LAN (`5173:5173`), or put SillyNexus behind Nginx/Caddy/Traefik/Tailscale, add the browser hostname(s) to `SILLYNEXUS_ALLOWED_HOSTS` (comma-separated, no wildcards — for example `localhost:8080,127.0.0.1:8080` or `sillynexus.example.com`).
- **Passwordless local-only alternative:** if you do not want a login screen on a trusted local/private network, replace `SILLYNEXUS_PASSPHRASE` with `SILLYNEXUS_NO_AUTH=on` and pass any provider API keys as environment variables (`NANOGPT_API_KEY`, `OPENROUTER_API_KEY`, etc.) in `docker-compose.yml` (saving keys from the Settings UI requires either a passphrase or a direct host loopback connection).
- **Local bind mount & backups:** the default `sillynexus-data:/data` named volume handles permissions automatically (`node`, UID `1000`). If you bind-mount a host directory (`./data:/data`), make sure UID `1000` can write to it (`chown -R 1000:1000 ./data`). Back up `/data` to preserve all stories, media, and `/data/.env.local`.
- **Container boundaries:** inside Docker, `localhost` refers to the container itself, not the host machine. To reach a local model server (such as Ollama) on a Linux host via `http://127.0.0.1:...`, run the container with `network_mode: host` (or expose the model server over HTTPS). Host Tailscale CLI integration and host-side local `stdio` MCP commands are not inherited inside the container.

### macOS and Linux (without Docker)

Install Node.js 24 or newer, unzip the release (or `git clone` the repository), then in a terminal inside the folder:

```
npm install
npm run serve
```

Open `http://127.0.0.1:5173`. Next time, `npm start` is enough unless you updated the app (then use `npm run serve` again, which rebuilds it).

To save an API key permanently, copy `.env.example` to `.env.local` and fill in `NANOGPT_API_KEY=`, `OPENROUTER_API_KEY=`, `OPENCODE_API_KEY=`, or `CUSTOM_BASE_URL=` with `CUSTOM_API_KEY=`. You can also do it from the app (next step).

## 3. Connect the app to your AI

The first time you open the app, the library shows **Connect your AI**. If this device already has stories, expand that section to see the providers:

1. Pick **NanoGPT**, **OpenRouter**, **OpenCode**, **A model on this PC** or **Another service**. For OpenCode, choose **Go or Go Plus** or **Pay as you go**. For the last two, buttons fill in the usual address (Ollama, LM Studio, KoboldCpp, llama.cpp, text-generation-webui; OpenAI, DeepSeek, Mistral, Groq, Together, xAI), or type your own.
2. Paste your API key, if the provider needs one. With OpenCode, you can [sign in with your account](#opencode) instead. Leave **Remember the key on this computer** on to save it in `.env.local` on your PC (the browser never receives it back), or turn it off to keep it only in this tab until you reload.
3. Click **Test connection & list models**, then choose a model from the list (start typing to filter it) or type any model ID.
4. Click **Use this connection**.

**Set up later** hides the card. You can change everything at any time in **Settings → Connection**. Find Settings in the left navigation on desktop or the bottom bar on mobile:

1. **Provider:** **NanoGPT**, **OpenRouter**, **OpenCode Go or Go Plus**, **OpenCode (pay as you go)** or **Custom OpenAI-compatible** (any other endpoint, including a local model server). The endpoint URL is filled in for all but the last.
2. **API key:** typed here, the key lives only in this tab. **Save key on server (permanent)** stores it in `.env.local` for the provider or endpoint shown. A key saved for a custom endpoint is sent only to that exact address.
3. **Model ID:** type an ID or use **Browse models**. Where the service offers a choice of provider, select a text model first and then **Auto** or a specific provider; nothing changes until you choose the route. Prices are USD per million tokens. A general chat model that also accepts images or supports batch remains available; dedicated vision, batch and non-chat variants are hidden.
4. **NanoGPT balance** / **OpenRouter account balance** shows your remaining credit once a key is set. **OpenCode Go** or **Go Plus** shows how much of the subscription's limits you have used.

### OpenCode

[OpenCode](https://opencode.ai) sells the same kind of API in two ways:

- **OpenCode Go** and **Go Plus** are monthly subscriptions with limits per 5 hours, week and month. Their replies cost $0. Each model uses up the limits at its own speed: the model list shows its prices and how much use a month your plan covers.
- **OpenCode (pay as you go)** charges each reply to the credit you added.

**Before using Go, read [its rules](https://opencode.ai/docs/console/go/#where-can-i-use-it).** It was designed for coding agents, and OpenCode expects its clients to send that kind of traffic. SillyNexus is not a coding agent and always identifies itself by its own name, so OpenCode may limit or end your Go access. The pay-as-you-go documentation does not ask for this.

#### Sign in with your account

1. Choose OpenCode in **Connect your AI** or in **Settings → Connection**, and press **Sign in with OpenCode**.
2. Press **Open OpenCode**, sign in there and check that it shows the same code as SillyNexus.
3. If it asks for a team, choose the workspace that has your subscription. Then approve. OpenCode calls SillyNexus an *unknown app*, because it only knows its own programs by name.

It stays connected until you press **Disconnect** or OpenCode ends the sign-in. Without a passphrase, only the computer that runs SillyNexus can connect or disconnect an account; the other devices just use it.

A sign-in can do everything you can do in that workspace, which is more than an API key needs. SillyNexus only uses it to list models, read your limits and make what you ask for. It is saved in `.env.opencode.json`, next to `.env.local`, is only sent to OpenCode and never reaches the browser.

#### Or use an API key

Create one in the [OpenCode Console](https://opencode.ai/console) under **API keys** and save it in **Settings → Connection**. The same key works for both plans. While an account is connected, a saved key waits.

#### Limits, models and prices

- The limit closest to running out is at the top of the screen. Each reply shows how much of the 5-hour limit it used. If you turned on **Use balance** in OpenCode, SillyNexus tells you when OpenCode starts to charge your balance.
- Some models only appear once an owner or admin of the workspace allows them in the Console, under **Settings › Privacy**. DeepSeek V4 Pro, LongCat and others that run outside Europe and the United States, for example in China, need **Global** under **Regions**. The model list names the ones you are missing.
- DeepSeek costs twice as much at certain hours. The model list shows them in your own time.

OpenCode names models without the vendor: `deepseek-v4-pro`, not `deepseek/deepseek-v4-pro`. You do not have to change your stories. While OpenCode is connected, a model, provider or reasoning choice made on another service steps aside and your default model is used. It counts again when you switch back, and the same happens the other way round. NanoGPT, OpenRouter and both OpenCode plans also remember their own default model, so when a Go limit is reached you can change **Provider** and go on playing.

Every story can override the narrator model in **Story settings → Overview**. Choose a separate model for scene art selection in **Visuals**, or for sheet updates in **Systems → Character sheets**.

## 4. Play

Go back to the library and click **New story**, or import a story package. The [user guide](USER_GUIDE.md) explains everything from here.

## Where your data lives

| What | Where |
| --- | --- |
| Passwordless stories, characters & images (default) | Stored in your browser and synced automatically to `data/plain/` and `data/plain-characters/` inside the app folder. |
| Encrypted stories & Master Vault (optional) | Encrypted with Argon2id + AES-256-GCM in your browser and synced as ciphertext in the `data/` folder. |
| API keys and server options | `.env.local` in the app folder. An OpenCode sign-in is beside it, in `.env.opencode.json`. |
| Reading preferences (font size, speed, motion) | Your browser. |
| Test lab stories | Readable files in `data/lab/` inside the app folder. |

The browser and the `data` folder sync automatically. If you clear your browser's site data, the stories come back (still locked) from the `data` folder on the next sync. If you delete the `data` folder, the browser's copies are still there. To be safe, also export important stories (**More → Export** on the story's cover).

Always open the app at the same address. `http://127.0.0.1:5173` and `http://localhost:5173` count as two different sites to the browser, each with its own copies.

## Updating

SillyNexus checks this project's GitHub releases and shows **SillyNexus x.y.z is available** in the library when there is a new version. **Settings → Updates & Privacy** shows your version and has **Check now**.

**From the app (Windows launcher):** click **Install x.y.z and restart**. The app downloads the release from GitHub, replaces its own files (your `data` folder, `.env.local` and stories are kept), and restarts: the black window installs components and rebuilds, which can take a few minutes, then the page reloads by itself. If a file cannot be replaced, for example because another program is using it, all files are put back and nothing changes. If the page does not come back, look at the black window for an error. Installing from another device needs a passphrase (see [remote access](REMOTE_ACCESS.md)).

**From Docker:** pull the latest image and recreate the container (in-app source installation is disabled inside Docker; your `/data` volume, stories, and `/data/.env.local` are kept):

```
docker compose pull && docker compose up -d
```

**By hand** (macOS, Linux without Docker, or if the app cannot install it):

1. Close the SillyNexus window.
2. Download the new release ZIP and unzip it **over your existing folder**, replacing files. Do not delete `data`, `.env.local` or `.env.opencode.json`.
3. Start the app again: the Windows launcher notices the new version and rebuilds the app; elsewhere run `npm install` and `npm run serve`.

If you cloned the repository: `git pull`, then `npm install`, then start as usual. The app tells you about new releases but never overwrites a Git checkout.

To stop the app from contacting GitHub at all, add `SILLYNEXUS_UPDATES=off` to `.env.local`. To keep checking but hide the library notice, turn off **Check automatically** in **Settings → Updates & Privacy**.

## Uninstalling

1. In the app: **Settings → Clear this browser…** removes the browser's copies (export anything you want to keep first).
2. Close the app and delete its folder, which removes `data` and `.env.local`.
3. Delete the **SillyNexus** desktop shortcut.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| *Node.js 24 or newer is required* | Install the current LTS from [nodejs.org](https://nodejs.org), then run the launcher again. |
| *The components could not be installed* or *The app could not be prepared* | Check your internet connection and run the launcher again. If it keeps failing, delete the `node_modules` folder and retry. |
| The browser says the page cannot be reached | The black window must stay open. Check it for an error message. |
| Port 5173 is already in use | Add `PORT=5180` (or another free port) to `.env.local`, then open that port instead. |
| *401* / *invalid API key* | Check the key in **Settings**, or save it again. Keys typed in Settings are cleared on reload. |
| *Model not found* or an empty reply | The model ID may be wrong or retired. Pick a model from the **Models** browser. |
| A model on this PC does not answer | Start Ollama, LM Studio or your model server first, check the address and port in **Settings**, and load a model in it. From another device, use it once on the PC first (see [remote access](REMOTE_ACCESS.md)). |
| An update does not install | Nothing was changed, and the message says why. You can always update by hand (see **Updating**). |
| *The disk … is full* or *SillyNexus could not use its folder* | What you play stays on this device until the PC can save it. Free some space, or check that the app folder is not read-only and that no antivirus or cloud-sync program is blocking it. |
| A reply is very slow | Some models "reason" before writing. Turn reasoning off or lower its effort in **Settings → Narration defaults** or in the story's connection settings. |
| I forgot a story password | It cannot be recovered. Only a recovery key created with the story can open it. |

To use SillyNexus from your phone or another computer, see [remote access](REMOTE_ACCESS.md).
