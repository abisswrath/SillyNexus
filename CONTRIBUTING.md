# Contributing to SillyNexus

Thanks for stopping by! 🎭 SillyNexus is a local-first story theatre: you direct, an AI narrates, and your stories stay on your own machine. Whether you found a bug, wrote a great story package or want to hack on the narrator, you're welcome here.

**Quick links:** [README](README.md) · [User guide](docs/USER_GUIDE.md) · [Setup](docs/SETUP.md) · [Remote access](docs/REMOTE_ACCESS.md) · [Changelog](CHANGELOG.md) · [Story authoring kit](public/story-authoring/SKILL.md)

---

## 🧭 What we care about

These principles decide most reviews, so it helps to know them up front:

- **Your stories are yours.** Stories are encrypted at rest. Nothing leaves your computer except the requests you send to the AI provider you chose. No analytics, no phoning home; update checks only ask GitHub for the latest release.
- **Your fiction, your rules.** SillyNexus does not filter, moderate or soften story content. Changes that add content filters, refusal lines or moderation won't be merged.
- **The narrator should be good.** Pacing, consistency and not putting words in the protagonist's mouth matter as much as features. Prompt changes are real changes: they need a reason and, ideally, a before/after example.
- **Phones are first-class.** Every screen has to work at 360 px wide and with touch.
- **Small and dependency-light.** The server is plain Node, with no framework. Please open an issue before adding a runtime dependency.

## 💡 Ways to help

| You have… | Do this |
|---|---|
| A bug | [Open an issue](https://github.com/abisswrath/SillyNexus/issues/new) with the steps to reproduce it (see [Reporting bugs](#-reporting-bugs)) |
| An idea | Open an issue first, so we can agree on the shape before you spend time on code |
| A story or character package | Share it! Packages follow the [authoring kit](public/story-authoring/SKILL.md) and import with one click |
| Docs, typos or clearer wording | Send a PR directly; small fixes need no issue |
| Code | Pick an issue, say you're on it, and open a PR when it's ready |

## 🛠️ Getting set up

You need **Node.js 24 or newer** and Git.

```bash
git clone https://github.com/abisswrath/SillyNexus.git
cd SillyNexus
npm ci
npm run dev        # http://127.0.0.1:5173
```

Local configuration (API keys, passphrase, port) goes in `.env.local`; copy `.env.example` to start. **Never commit `.env.local`.** It is git-ignored for a reason.

The repo's `.npmrc` pins the public npm registry. Keep it that way: lockfile entries must point to `registry.npmjs.org`, never to a private or corporate mirror.

### Where things live

```
src/core/          Pure logic: prompts, storage, vault crypto, sync, sheets. Most unit tests target this.
src/components/    React UI.
server/            Node HTTP server: auth, library, vault, MCP, web browser, updater.
tests/             Vitest unit and server tests.
tests/browser/     Playwright end-to-end tests (desktop and phone).
public/story-authoring/  Authoring kit: guide, JSON schema and example package.
scripts/           Build helpers.
docs/research/v0.12.1/  Historical product, cost and interface studies, not current setup instructions.
```

The [v0.12.1 product audit](docs/research/v0.12.1/product-audit.md) links to the original measurements, comparison and source inventory. For the current behavior, use the [user guide](docs/USER_GUIDE.md).

## ✅ Before you open a PR

```bash
npm run check                    # typecheck + unit tests + build
npm run test:browser             # build + full browser suite
npm run test:browser -- sheets   # only the files whose name contains "sheets"
```

The browser suite runs one test per processor thread, each against its own server. `SN_BROWSER_WORKERS` changes how many. It uses Microsoft Edge, or Chrome with `SN_BROWSER_CHANNEL=chrome`. Run `npx playwright install --only-shell chromium` once and it uses that browser without a window instead, which takes about a fifth less. `npx playwright install webkit` adds Safari's engine, which one test uses. To look into a failure: `npx playwright test --last-failed --trace on`.

**Keep them fast.** Start with `setup()` or `start()`, which open the app signed in and connected, and build long stories with `playTurns()`. Wait for what should happen, not for a fixed time. The browser tests use synthetic stories and a local mock provider. They never read `.env.local` and never call paid APIs, and new tests must keep it that way.

**Every fix comes with a test** that fails without it. UI changes should be checked on a phone-sized viewport as well as on desktop.

## ✍️ Code guidelines

- **TypeScript, strict.** No `any` escapes without a comment explaining why.
- **Keep logic in `src/core`** and keep it pure where you can. It is easier to test there than in components.
- **Changing a shipped default prompt?** Keep the old text as a legacy constant and add it to `upgradeLegacy` in `src/core/storage.ts`. Stories that still use the untouched old default then upgrade automatically, and prompts a user edited are left alone.
- **Don't hand-edit generated files.** `src/core/authorizedPrompts.ts` comes from `scripts/build-authorized-prompts.mjs`, and the story validator comes from `scripts/build-story-validator.mjs`.
- **Security-sensitive areas need extra care:** `server/auth.ts`, the vault (`src/core/vault*`), `server/mcp.ts`, `server/webBrowser.ts` and `server/update.ts`. One example: requests forwarded by `tailscale serve` arrive from `127.0.0.1`, so use `isDirectLocal()` instead of checking only for a loopback address.
- **Write for humans.** UI text should be short, plain and friendly. Error messages should say what to do next.
- **Keep the interface and documentation in English.** Preserve the player's chosen story language, multilingual input support and the test cases that cover them.

## 📬 Commits and pull requests

- Keep each PR to one topic. Small PRs get reviewed quickly; giant ones wait.
- Write the commit subject in the imperative: "Keep the reading position after scene mode", not "fixed stuff".
- Check the author and any `Co-authored-by` lines in the final commit message before merging. GitHub uses these credits in the repository's contributor list.
- In the PR description, say **what** changed, **why**, and **how you tested it**. For UI changes, add a screenshot.
- If the change affects users, add a line to `CHANGELOG.md` under `## Unreleased` at the top. The maintainer fills in the in-app changelog when releasing.

## 🐛 Reporting bugs

Please include:

- your SillyNexus version (**Settings → Updates & Privacy**),
- your OS and browser, and whether you were on a phone,
- your provider and model,
- the steps to reproduce it, what you expected, and what happened instead.

**Don't paste API keys, passphrases, recovery keys, or story text you don't want public.** If a request looks wrong, the Inspector shows exactly what was sent; remove anything private before you share it.

## 🔒 Security issues

Please **don't open a public issue** for a vulnerability. Report it privately through GitHub (**Security → Report a vulnerability**) and give us a chance to fix it before details go public.

## 📜 License

SillyNexus is licensed under the [Apache License 2.0](LICENSE). By submitting a contribution, you agree that it is licensed under the same terms (Apache 2.0, section 5), and you confirm that you have the right to submit it.

AI-assisted contributions are fine, as long as you have reviewed and tested them and can stand behind them. Please don't include prompts, art or code from elsewhere unless their license allows it. The bundled model brand marks keep their own terms; [NOTICE](NOTICE) has the details.

---

Thanks for helping make SillyNexus better. Have fun, and happy storytelling! ✨
