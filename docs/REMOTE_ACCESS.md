# Using SillyNexus from other devices

By default SillyNexus listens only on `127.0.0.1` and has no login. Nothing below is active until you set it.

Remote use always means three things:

1. One computer runs the server (`npm run build`, then `npm start`) and keeps the NanoGPT key in `.env.local`. Browsers never receive the key.
2. A passphrase protects every `/api/*` route. The server refuses to start in remote mode without a passphrase of at least 12 characters.
3. Stories sync through the server's `data/` folder (git-ignored), so any signed-in device sees the same library. Only password-protected (encrypted) stories are stored: the server cannot read them and refuses unencrypted saves.

Protected stories need a secure page: browsers only allow the encryption they use on HTTPS or on `localhost`. Over plain HTTP you can sign in, but you cannot create or open protected stories.

Put the settings in `.env.local` (or the environment) and restart the server:

| Setting | Meaning |
| --- | --- |
| `SILLYNEXUS_PASSPHRASE` | Shared passphrase (12+ characters). Use a long, unique phrase. |
| `SILLYNEXUS_ALLOWED_HOSTS` | Comma-separated host names (optionally `host:port`) that browsers use to reach the server. No wildcards. |
| `SILLYNEXUS_HOST` | Interface to listen on. Keep `127.0.0.1` when a local proxy (Tailscale Serve, cloudflared) forwards traffic. |
| `SILLYNEXUS_DATA_DIR` | Folder for the synced library. Default `data`. |
| `PORT` | Listening port. Default `5173`. |

Setting a passphrase alone (no other changes) adds a login and sync on the same computer.

## Tailscale (recommended)

Private to your own devices, with HTTPS, and no open ports on your router.

1. Install Tailscale on the server computer and on each phone/laptop, signed in to the same tailnet. Enable MagicDNS and HTTPS certificates in the admin console.
2. In `.env.local`:

   ```
   SILLYNEXUS_PASSPHRASE=a long phrase only you know
   SILLYNEXUS_ALLOWED_HOSTS=my-pc.your-tailnet.ts.net
   ```

3. Start SillyNexus, then publish it on the tailnet only: `tailscale serve --bg 5173`.
4. Open `https://my-pc.your-tailnet.ts.net` on any of your devices and sign in.

If that address already serves something else, publish SillyNexus on another HTTPS port instead (Tailscale Serve offers 443, 8443 and 10000): `tailscale serve --bg --https=8443 5173`, list `my-pc.your-tailnet.ts.net:8443` in `SILLYNEXUS_ALLOWED_HOSTS`, and open `https://my-pc.your-tailnet.ts.net:8443`.

Do not use `tailscale funnel`; it exposes the app to the public internet.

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

## Local network (LAN)

Only for a trusted home network. The traffic is plain HTTP, so anyone on the network can read it, and browsers do not allow protected stories on it. Prefer Tailscale.

```
SILLYNEXUS_HOST=0.0.0.0
SILLYNEXUS_ALLOWED_HOSTS=192.168.1.20
SILLYNEXUS_PASSPHRASE=a long phrase only you know
```

Use the computer's LAN address, and allow the port in the firewall (private networks only when Windows marks the home network as Private; if it marks it Public, either switch it to Private or allow the rule on that profile). Then open `http://192.168.1.20:5173`. You must list every address or name you type in the browser.

## Security notes

- Each story and its original images are encrypted with the story password (Argon2id, AES-256-GCM) before storage, sync or export. Story passwords and keys stay in memory, so reloading or signing out locks the story. Titles and dates are public metadata. A cover thumbnail can be displayed on the browser that imported or unlocked the story, independently of its password; this device-local cache has its own encryption key and never syncs. On another browser, unlock the story once to make its preview there. A forgotten story password cannot be reset; an optional recovery key is the only other way to open the story.
- While a story is open its text is decrypted in that tab and sent to NanoGPT for each reply, exactly as before. Encryption does not protect against a compromised device, a malicious browser extension or a malicious app update while a story is unlocked.
- The NanoGPT key stays on the server. It is stripped from synced files, and a save containing it is rejected.
- Sessions use an `HttpOnly`, `SameSite=Strict` cookie that lasts 30 days. The cookie is marked `Secure` behind HTTPS, and signing out ends the session.
- Requests with a Host or Origin header that is not listed are refused. That blocks DNS rebinding and cross-site requests.
- After 5 wrong passphrases from one address, login is blocked for a minute. Behind a local proxy every visitor shares one address, so the lockout applies to everyone.
- The server is unauthenticated for anyone who can run code on the server computer itself. Protect that machine and its `data/` folder.
- Restarting the server signs every device out.

## How sync behaves

- Each browser keeps encrypted copies and syncs them:
  - on load;
  - a few seconds after each saved change (one upload for a burst of saves);
  - when you leave the tab, if a change is still waiting;
  - when the tab regains focus;
  - when the connection returns;
  - on **Sync now**.

  A failed sync is retried by the next of these triggers. Sync never needs a password; it moves encrypted copies only. Each upload sends the whole encrypted story file, which grows with every turn, plus any image not yet on the server.
- Each address you open SillyNexus at (localhost, the LAN address, the Tailscale name) keeps its own copies, like a separate device.
- If two devices edit the same story from the same synced version, the newest edit wins. The other version is kept on the server as an encrypted `<id>.conflict-<time>.json`.
  - The Stories panel lets you review it, keep it as a separate story or delete it.
  - A copy whose story was deleted shows as **Copy of a deleted story**. It can only be deleted, which also frees its images.
  - An open story is never replaced silently: a newer version from another device shows a reload notice. Reload before you continue, or your next change becomes a conflict copy.
- Deleting a protected story deletes it everywhere, together with its conflict copies, unless another device changed it after you last synced.
- **Clear all data** only clears this browser (its encrypted copies and any old readable copies). Synced copies come back on the next sync; delete stories individually to remove them from the server.
- Images travel inside each story's encrypted copy. They are never sent to the visual-selection model; it receives labels only.
- Stories saved before encryption appear as **Unprotected stories**. Protect them from the Stories panel: each one is encrypted, reopened and compared before it counts as verified, and only then can you delete the readable copies. Copies outside the app (old exports, cloud-drive versions) are not affected.
- Story-specific models, prompts, function choices and visual selections sync with the story. Reading speed, font size and other UI preferences stay on the device.
