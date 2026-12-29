# Using SillyNexus from other devices

By default only the computer that runs SillyNexus can open it, and there is no login. To play from your phone, a tablet or another computer, turn on one or both of these ways in **Settings → Play on your phone or other devices**:

| | At home, on the same Wi‑Fi | Anywhere, with Tailscale |
| --- | --- | --- |
| Works | Only inside your home network | At home and away, on mobile data too |
| Needs | Nothing extra | The free Tailscale app on the computer and on each device |
| First visit | The phone warns once about the certificate (expected) | No warning |
| Router changes | None | None |

Whichever you choose:

- **Login passphrase is optional.** In **Settings → Sync & Devices → Play on your phone or other devices** (or during first start), choose either **No password (instant open)** for private networks you control (such as your personal Tailscale tailnet or trusted home Wi‑Fi, written as `SILLYNEXUS_NO_AUTH=on`) or **Require access passphrase** (12+ characters). When running without a passphrase, host-level admin actions (`/api/remote`, `/api/server-key`, `/api/update`) and local `stdio` MCP servers, which run programs on that computer, remain locked to direct `localhost` on the host computer.
- **Stories stay on the computer that runs SillyNexus.** Passwordless stories and characters sync automatically across all your devices; encrypted stories sync strictly as ciphertext and still require their password (or Master Vault) on each device.
- **API keys stay on that computer.** Save your key on the server (**Settings → Connection → Save key on server**) so that every device can play without typing it.
- **A model on that computer works from every device.** Use it once on the computer itself (test the connection or play a turn). After that, your other devices can use it at the same address, for example `http://localhost:11434/v1`. They cannot reach anything else on that computer or its network.
- **A lost connection does not lose the reply.** If the phone sleeps or changes networks while a reply is being written, SillyNexus goes on receiving it for up to five minutes, and the page gets the rest when it is back. **Stop**, or closing the page, ends it at once.

## At home (same Wi‑Fi)

1. On the computer that runs SillyNexus, open **Settings → Play on your phone or other devices**.
2. Turn on **Allow devices on my home network**, choose an access passphrase and press **Save and restart**. (Started without the Windows launcher, press **Save** and start SillyNexus again.)
3. Sign in again on the computer with the new passphrase and open the same card. It shows the address (for example `https://192.168.1.20:5443`) and a QR code.
4. On the phone, connected to the same Wi‑Fi, scan the QR code with the camera or type the address.
5. The phone warns that the connection is not private. That is expected: SillyNexus made its own certificate on your computer, and no public authority signed it. Tap **Advanced → Proceed** (Chrome, Edge, Samsung Internet) or **Show Details → visit this website** (Safari). Browsers remember the choice for that address.
6. Sign in with the access passphrase. Open your stories with their passwords as usual.

The connection is encrypted (HTTPS), which browsers require before they let SillyNexus encrypt and open protected stories.

If the phone cannot reach the address:

- Both devices must be on the same network, not a guest Wi‑Fi.
- When Windows asks whether Node.js may use the network, choose **Allow**. Your Wi‑Fi must be a **Private** network in Windows (**Settings → Network & internet → Wi‑Fi → your network → Network profile type**).
- If it is still blocked, run this once in PowerShell **as administrator** on the computer:

  ```
  New-NetFirewallRule -DisplayName SillyNexus -Direction Inbound -Protocol TCP -LocalPort 5443 -Action Allow -Profile Private
  ```

- Routers usually give the computer the same address, but it can change. If the card says the address changed, restart SillyNexus and scan the new code.

## Anywhere, with Tailscale (recommended away from home)

[Tailscale](https://tailscale.com) links your own devices in a private network (a "tailnet"), with trusted HTTPS certificates and no open ports on your router. It is free for personal use.

1. Install Tailscale on the computer that runs SillyNexus ([tailscale.com/download](https://tailscale.com/download)) and sign in.
2. Install the Tailscale app on your phone and sign in with the same account.
3. In the [Tailscale admin console → DNS](https://login.tailscale.com/admin/dns), turn on **HTTPS Certificates** (once per tailnet).
4. In SillyNexus, open **Settings → Play on your phone or other devices**, press **Check again**, turn on **Publish SillyNexus on my tailnet**, choose an access passphrase if you have none yet, and save.
   - If Tailscale asks you to allow **Serve** for your tailnet, the card shows a link: open it, allow it, and save again.
5. The card shows the address (for example `https://my-pc.your-tailnet.ts.net`) and a QR code. On the phone, with the Tailscale app connected, scan it and sign in.

SillyNexus publishes itself with `tailscale serve` on the first free HTTPS port of 443, 8443 and 10000, and never replaces something else you published. Turning it off removes only its own entry. It never uses `tailscale funnel`, which would expose the app to the public internet.

## Setting it up by hand

The card stores its choices in `.env.local`. You can also set them yourself and restart:

| Setting | Meaning |
| --- | --- |
| `SILLYNEXUS_PASSPHRASE` | Optional access passphrase (12+ characters). Use a long, unique phrase when enabling login protection. |
| `SILLYNEXUS_NO_AUTH` | `on` allows passwordless remote access on trusted private networks (e.g. Tailscale tailnet or home Wi‑Fi). Admin routes and local `stdio` MCP servers still require direct `localhost`. |
| `SILLYNEXUS_LOCAL_MODELS` | Addresses of model servers on this computer or its network that other devices may use, separated by spaces. SillyNexus adds the ones you use on this computer. |
| `SILLYNEXUS_ALLOW_REMOTE_MCP` | `on` lets other devices start and use local `stdio` MCP servers without a passphrase and, with a passphrase, add them. |
| `SILLYNEXUS_LAN` | `on` adds the home-network HTTPS address with a self-signed certificate (kept in the `.tls` folder). |
| `SILLYNEXUS_LAN_PORT` | Port for that address. Default `5443`. |
| `SILLYNEXUS_TAILSCALE_HOST` | The Tailscale name SillyNexus is published at, with `:port` unless it is 443. |
| `SILLYNEXUS_ALLOWED_HOSTS` | Other host names (optionally `host:port`) that browsers use to reach the server, comma-separated. No wildcards. |
| `SILLYNEXUS_HOST` | Interface for the main (HTTP) port. Keep `127.0.0.1`: the home-network address and Tailscale do not need anything else. |
| `SILLYNEXUS_DATA_DIR` | Folder for the synced library. Default `data` (`/data` in Docker). |
| `SILLYNEXUS_ENV_FILE` | Path to the local settings/keys file. Default `.env.local` (`/data/.env.local` in Docker). |
| `SILLYNEXUS_TLS_DIR` | Folder for the self-signed LAN HTTPS certificate. Default `.tls` (`/data/.tls` in Docker). |
| `PORT` | Main port. Default `5173`. |

The server refuses to start with remote access and neither `SILLYNEXUS_PASSPHRASE` nor `SILLYNEXUS_NO_AUTH=on`. A passphrase alone (no other changes) adds a login on the same computer.

To publish on Tailscale by hand: `tailscale serve --bg --https=443 http://127.0.0.1:5173` (or `--https=8443`), then set `SILLYNEXUS_TAILSCALE_HOST=my-pc.your-tailnet.ts.net` (or `…ts.net:8443`).

## Cloudflare Tunnel + Access

Use this to reach the app from devices that cannot run Tailscale.

1. Create a tunnel with `cloudflared` that forwards `https://sillynexus.example.com` to `http://127.0.0.1:5173`.
2. In Cloudflare Zero Trust, add an **Access application** for that host name, with a policy that allows only your e-mail. This is a second lock in front of the passphrase. Do not skip it.
3. In `.env.local`:

   ```
   SILLYNEXUS_PASSPHRASE=a long phrase only you know
   SILLYNEXUS_ALLOWED_HOSTS=sillynexus.example.com
   ```

4. Start SillyNexus and `cloudflared tunnel run <name>`, then open the host name.

Cloudflare terminates TLS and can see traffic, including story text.

## Plain HTTP on the local network (not recommended)

The older setup without HTTPS still works, but browsers do not allow protected stories on it, and anyone on the network can read the traffic. Use **At home (same Wi‑Fi)** above instead.

```
SILLYNEXUS_HOST=0.0.0.0
SILLYNEXUS_ALLOWED_HOSTS=192.168.1.20
SILLYNEXUS_PASSPHRASE=a long phrase only you know
```

## Security notes

- Each story and its original images are encrypted with the story password (Argon2id, AES-256-GCM) before storage, sync or export. Story passwords and keys stay in memory, so reloading or signing out locks the story. Titles, dates and whether a story has used playthroughs are public metadata. A cover thumbnail can be displayed on the browser that imported or unlocked the story, independently of its password; this device-local cache has its own encryption key and never syncs. On another browser, unlock the story once to make its preview there. To sort your library, the browser also remembers when each protected story opened there was last played, its turns, its size and the tokens it used. That never syncs either. A forgotten story password cannot be reset; an optional recovery key is the only other way to open the story.
- While a story is open its text is decrypted in that tab and sent to your AI provider for each reply. Encryption does not protect against a compromised device, a malicious browser extension or a malicious app update while a story is unlocked.
- Keys saved on the server stay there. They are stripped from synced files, and a save containing one is rejected.
- Sessions use an `HttpOnly`, `SameSite=Strict` cookie that lasts 30 days. The cookie is marked `Secure` behind HTTPS, and signing out ends the session.
- Devices stay signed in when the server restarts. For that, `data/.sessions.json` holds a hash of each session, which is no use for signing in. Changing the passphrase signs every device out at the next start.
- Requests with a Host or Origin header that is not listed are refused. That blocks DNS rebinding and cross-site requests.
- After 5 wrong passphrases from one address, login is blocked for a minute. Behind a local proxy every visitor shares one address, so the lockout applies to everyone.
- The server is unauthenticated for anyone who can run code on the server computer itself. Protect that machine and its `data/` folder. On Linux and macOS, what SillyNexus creates there can be read only by the user who runs it; folders that existed before keep their permissions.

## How sync behaves

- Each browser keeps encrypted copies and syncs them:
  - on load;
  - a few seconds after each saved change (one upload for a burst of saves);
  - when you leave the tab, if a change is still waiting;
  - when the tab regains focus;
  - when the connection returns;
  - on **Sync now**.

  A failed sync is retried by the next of these triggers. Sync never needs a password; it moves encrypted copies only. Each upload sends the whole encrypted story file, which grows with every turn, plus any image not yet on the server.
- Each address you open SillyNexus at (this computer, the home-network address, the Tailscale name) keeps its own copies, like a separate device.
- If two devices edit the same **protected** story from the same synced version, the newest edit wins. The other version is kept on the server as an encrypted `<id>.conflict-<time>.json`.
  - The Stories panel lets you review it, keep it as a separate story or delete it.
  - A copy whose story was deleted shows as **Copy of a deleted story**. It can only be deleted, which also frees its images.
  - An open story is never replaced silently: a newer version from another device shows a reload notice. Reload before you continue, or your next change becomes a conflict copy.
- In a story **without a password**, the first device to save wins and the other shows a notice. **Reload** there opens the saved version and adds the turns played only on that device as another [playthrough](USER_GUIDE.md#playthroughs). Tabs of the same browser follow each other, and do the same when both play at once. As a safety net, the server also keeps the last few refused versions as `plain/<id>.conflict-<time>.json`. Deleting the story deletes them.
- Deleting a protected story deletes it everywhere, together with its conflict copies, unless another device changed it after you last synced.
- Deleting a story without a password also deletes it everywhere. If the device has no connection at that moment, the deletion waits for it. A story that another device played after that stays, and comes back on the device that deleted it.
- **Clear all data** only clears this browser (its encrypted copies and any old readable copies). Synced copies come back on the next sync; delete stories individually to remove them from the server.
- Images travel inside each story's encrypted copy. They are never sent to the visual-selection model; it receives labels only.
- Stories saved before encryption appear as **Unprotected stories**. Protect them from the Stories panel: each one is encrypted, reopened and compared before it counts as verified, and only then can you delete the readable copies. Copies outside the app (old exports, cloud-drive versions) are not affected.
- Story-specific models, prompts, function choices and visual selections sync with the story. Reading speed, font size and other UI preferences stay on the device.
