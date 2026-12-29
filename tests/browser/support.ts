import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import type { RemoteMeta } from '../../src/api.ts';
import type { ChatBody, Story } from '../../src/core/types.ts';
import { DEFAULT_SETTINGS } from '../../src/core/defaults.ts';
import { changeConnection } from '../../src/core/modelChoice.ts';
import { saveSettings, SETTINGS_KEY } from '../../src/core/storage.ts';
import { mine } from './ports.ts';

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** Tiny synthetic 2x2 PNG; the colour (and optional text chunk) makes each file's bytes distinct. */
export function png(seed: number, text?: string): Buffer {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.from([0, seed, 80, 160, seed, 80, 160]);
  const raw = Buffer.concat([row, row]);
  const extra = text ? [chunk('tEXt', Buffer.from(`Comment\0${text}`, 'latin1'))] : [];
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...extra, chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Synthetic portrait RGBA PNG (default 800x1000, 4:5). Backgrounds are opaque colour fields with a
 * horizon; foregrounds (`cutout`) are a figure on a fully transparent field, so compositing is visible.
 */
export function portraitPng(seed: number, opts: { width?: number; height?: number; cutout?: boolean } = {}): Buffer {
  const w = opts.width ?? 800;
  const h = opts.height ?? 1000;
  const hue = (seed * 47) % 360;
  const rgb = (hh: number, s: number, l: number): [number, number, number] => {
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => { const k = (n + hh / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    return [f(0), f(8), f(4)];
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  const body = rgb(hue, 0.7, 0.55);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1);
    const sky = rgb(hue, 0.55, 0.25 + 0.4 * (y / h));
    const ground = rgb((hue + 40) % 360, 0.4, 0.2);
    for (let x = 0; x < w; x++) {
      const o = row + 1 + x * 4;
      let px: [number, number, number, number];
      if (opts.cutout) {
        const dx = (x - w / 2) / (w * 0.28);
        const head = ((x - w / 2) ** 2 + (y - h * 0.3) ** 2) < (w * 0.12) ** 2;
        const torso = y > h * 0.4 && y < h * 0.97 && Math.abs(dx) < 1 - ((y - h * 0.4) / (h * 0.57)) * 0.35;
        px = head || torso ? [...body, 255] : [0, 0, 0, 0];
      } else {
        const c = y > h * 0.7 ? ground : sky;
        px = [...c, 255];
      }
      raw[o] = px[0]; raw[o + 1] = px[1]; raw[o + 2] = px[2]; raw[o + 3] = px[3];
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Asks the app to sync now, as it does when the tab becomes visible again. */
export const syncNow = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

export async function openGallery(page: Page) {
  await page.getByRole('button', { name: 'Quick commands', exact: true }).click();
  await page.getByRole('button', { name: 'Gallery', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Backgrounds', exact: true })).toBeVisible();
}

/** Number of gallery images in `scope` that actually decoded. */
export const decodedImages = (scope: Locator) =>
  scope.locator('img').evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0).length);

/** Synthetic story password used by every browser scenario. Never a real credential. */
export const PASSWORD = 'synthetic vault password 2026';
export const NEW_PASSWORD = 'another synthetic password 2026';
export const PREMISE = 'You arrive at an observatory with star charts. Rowan is waiting for you. This is a synthetic browser test story.';
export const APP = `http://127.0.0.1:${mine.SN_TEST_PORT}`;
export const PROVIDER = `http://127.0.0.1:${mine.SN_TEST_PROVIDER_PORT}`;

/** The server's own listing, as the app sees it (titles are clear metadata by design; story text never is). */
export async function library(page: Page, title: string) {
  const res = await page.request.get('/api/library', { headers: { origin: APP } });
  expect(res.ok()).toBe(true);
  const body = await res.json() as { stories: RemoteMeta[]; conflicts: string[] };
  const story = body.stories.find((s) => s.title === title);
  return { story, copies: story ? body.conflicts.filter((n) => n.startsWith(`${story.id}.conflict-`)) : [] };
}

export async function expectStoryUploaded(page: Page, title: string) {
  // Poll the index, not scanServer: scanning every blob blocks the fixture's pending uploads.
  await expect.poll(async () => {
    await syncNow(page);
    return (await library(page, title)).story?.encrypted;
  }, { timeout: 30_000, message: `Waiting for the protected server copy of “${title}”` }).toBe(true);
}

export const uniqueMarker = (tag: string) => `SNMARK${tag}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.toUpperCase();

/** Opens the app signed in. The form itself is used in credential-confusion.pw.ts and vault-sync.pw.ts. */
export async function signIn(page: Page) {
  expect((await page.request.post(`${APP}/api/login`, { headers: { origin: APP }, data: { passphrase: 'synthetic-browser-passphrase' } })).ok()).toBe(true);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Settings', exact: true }).first()).toBeVisible();
}

/** Opens the app signed in and connected to the synthetic provider, as `connect` leaves it but without the key, which that provider does not need. */
export async function start(page: Page) {
  let settings = '';
  saveSettings({ getItem: () => null, setItem: (_key, value) => { settings = value; }, removeItem: () => {} }, changeConnection(DEFAULT_SETTINGS, 'custom', `${PROVIDER}/v1`));
  await page.addInitScript(([key, value]) => {
    // Once per tab: what a test changes or clears afterwards stays that way.
    if (sessionStorage.getItem('synthetic-start')) return;
    sessionStorage.setItem('synthetic-start', '1');
    localStorage.setItem('sillynexus.setup.v1', 'pending');
    localStorage.setItem(key!, value!);
  }, [SETTINGS_KEY, settings]);
  await signIn(page);
}

/** Connects by hand, with a key. */
export async function connect(page: Page, endpoint = `${PROVIDER}/v1`) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  // Wait for either the Home Settings page or the in-story Settings drawer tab.
  await expect(page.getByRole('tab', { name: 'Connection', exact: true }).or(page.getByLabel(/^Endpoint URL/)).first()).toBeVisible();
  if (await page.getByRole('tab', { name: 'Connection', exact: true }).count()) {
    await page.getByRole('tab', { name: 'Connection', exact: true }).click();
  }
  await page.getByLabel(/^Endpoint URL/).fill(endpoint);
  await page.getByLabel(/^API key/).fill('synthetic-browser-key');
  const closeStory = page.getByRole('button', { name: /^Close (Connection|Story settings)$/ });
  if (await closeStory.count()) await closeStory.click();
  else await page.getByRole('button', { name: '‹ Back to Library', exact: true }).click();
}

/** The reader returns to the full library. An unlocked story has a Return action on its card. */
export async function openLibrary(page: Page) {
  if (await page.locator('.reader').count()) await page.getByRole('button', { name: 'Back to Library', exact: true }).click();
  await expect(page.getByTestId('story-list')).toBeAttached();
}

export interface NewStory { title: string; premise?: string; opening?: string; recovery?: boolean; password?: string }

/** Shows the New story form (open by default only on a first run) and returns it. */
export async function openNewStory(page: Page): Promise<Locator> {
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create story', exact: true }) });
  const toggle = page.getByRole('button', { name: 'New story', exact: true });
  await expect(form.or(toggle).first()).toBeVisible();
  if (!(await form.isVisible())) await toggle.click();
  await expect(form).toBeVisible();
  return form;
}

/** Creates a protected story through the form; returns the recovery key when one was requested. */
export async function createStory(page: Page, s: NewStory): Promise<string | null> {
  const form = await openNewStory(page);
  await form.getByLabel('Title', { exact: true }).fill(s.title);
  await form.getByLabel(/^Premise/).fill(s.premise ?? PREMISE);
  if (s.opening) await form.getByLabel(/^Opening text/).fill(s.opening);
  const storyPwRadio = form.getByLabel('Story password', { exact: true });
  if (await storyPwRadio.count()) await storyPwRadio.check();
  await form.getByLabel('Password', { exact: true }).fill(s.password ?? PASSWORD);
  await form.getByLabel('Confirm password', { exact: true }).fill(s.password ?? PASSWORD);
  if (s.recovery) await form.getByLabel('Also create a recovery key').check();
  await form.getByRole('button', { name: 'Create story', exact: true }).click();
  let key: string | null = null;
  if (s.recovery) key = await acceptRecoveryKey(page);
  // Creating derives the story key (CPU-bound); allow for concurrent suites on the same machine.
  await expect(page.locator('.reader-title')).toHaveText(s.title, { timeout: 20_000 });
  return key;
}

/** Creates a story without a password, as a new player does. The result opens it again from the Library. */
export async function createPlainStory(page: Page, title: string, opening?: string) {
  const form = await openNewStory(page);
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByLabel(/^Premise/).fill(PREMISE);
  if (opening) await form.getByLabel(/^Opening text/).fill(opening);
  await form.getByRole('button', { name: 'Create story', exact: true }).click();
  await expect(page.locator('.reader-title')).toHaveText(title, { timeout: 20_000 });
  return async () => {
    await storyCard(page, title).getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('.reader-title')).toHaveText(title);
  };
}

/** Creates a lab story, which the server can always read. The result returns it as it was last saved. */
export async function createLabStory(page: Page, title: string, opening: string) {
  await page.getByTestId('lab-title').fill(title);
  await page.getByTestId('lab-premise').fill(PREMISE);
  await page.getByTestId('lab-opening').fill(opening);
  await page.getByTestId('lab-create').click();
  await expect(page.locator('.reader-title')).toHaveText(title, { timeout: 20_000 });
  const { stories } = await (await page.request.get('/api/lab')).json() as { stories: { title: string; id: string }[] };
  const url = `/api/lab/${stories.find((s) => s.title === title)!.id}`;
  return async (): Promise<Story> => {
    await expectSaved(page);
    return (await (await page.request.get(url)).json() as { story: Story }).story;
  };
}

export async function acceptRecoveryKey(page: Page): Promise<string> {
  const dialog = page.getByRole('dialog', { name: 'Save your recovery key', exact: true });
  const key = (await dialog.getByTestId('recovery-key').textContent())!.trim();
  expect(key.length).toBeGreaterThan(16);
  await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toBeDisabled();
  await dialog.getByLabel('I saved it').check();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  return key;
}

/** `withKey` types a key by hand, for tests that check where it does not end up. */
export async function setup(page: Page, name: string, { withKey, ...opts }: Omit<NewStory, 'title'> & { withKey?: boolean } = {}) {
  if (withKey) { await signIn(page); await connect(page); } else await start(page);
  const title = `Rain at the observatory ${name}`;
  const recoveryKey = await createStory(page, { title, ...opts });
  if (!opts.opening) await expect(page.getByRole('button', { name: 'Begin the story', exact: true })).toBeVisible();
  return { title, recoveryKey };
}

export const storyCard = (page: Page, title: string): Locator =>
  page.getByTestId('story-list').locator('li').filter({ has: page.getByText(title, { exact: true }) });

export async function storyAction(card: Locator, name: string) {
  const more = card.locator('details.library-more');
  if (await more.getAttribute('open') === null) await more.locator('summary').click();
  return more.getByRole('button', { name, exact: true });
}

/** A change is saved by itself a moment later. Leaving the page saves it at once, so nobody has to wait for that. */
export async function expectSaved(page: Page) {
  await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
  await expect(page.locator('.save-indicator')).toHaveClass(/\bsaved\b/, { timeout: 20_000 });
}

export async function lockStory(page: Page, title: string) {
  await expectSaved(page);
  await page.getByRole('button', { name: 'Lock story', exact: true }).click();
  await expect(page.locator('.reader')).toHaveCount(0);
  await expect(storyCard(page, title).getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
}

/** Unlocks from the library. Returns the dialog so callers can assert a rejected secret. */
export async function unlockStory(page: Page, title: string, secret = PASSWORD, kind: 'password' | 'recovery' = 'password', expectOpen = true) {
  // Stories with the same title are listed latest first, and only protected ones have an Unlock button.
  await storyCard(page, title).getByRole('button', { name: 'Unlock', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: `Unlock “${title}”`, exact: true });
  if (kind === 'recovery') await dialog.getByRole('button', { name: 'Use a recovery key instead', exact: true }).click();
  const input = dialog.getByLabel(kind === 'recovery' ? 'Recovery key' : 'Password', { exact: true });
  await expect(input).toHaveAttribute('autocomplete', kind === 'recovery' ? 'off' : 'current-password');
  await input.fill(secret);
  await dialog.getByRole('button', { name: 'Unlock', exact: true }).click();
  if (expectOpen) {
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.reader-title')).toHaveText(title);
  }
  return dialog;
}

/** Reloads the page: every key is forgotten, so the story must be unlocked again. */
export async function reloadAndUnlock(page: Page, title: string, secret = PASSWORD, kind: 'password' | 'recovery' = 'password') {
  await expectSaved(page);
  await page.reload();
  await expect(storyCard(page, title).getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
  await unlockStory(page, title, secret, kind);
}

export async function openSettings(page: Page, section?: 'Writing' | 'Systems') {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Story settings', exact: true })).toBeVisible();
  if (section) await page.getByRole('tab', { name: section, exact: true }).click();
}
export async function closeSettings(page: Page) {
  await page.getByRole('button', { name: 'Close Story settings', exact: true }).click();
}
export async function selectModel(page: Page, id: string, route: RegExp = /^Auto · [^·]+ chooses/) {
  const use = page.locator(`[data-model-id=${JSON.stringify(id)}]`).getByRole('button', { name: /^Use / });
  const routes = (await use.getAttribute('aria-label'))?.endsWith('compare providers');
  await use.click();
  if (routes) await page.getByRole('region', { name: 'Model provider selection' }).getByRole('button', { name: route }).click();
}
export async function finishReveal(page: Page) {
  await expect(page.getByRole('button', { name: 'Show full reply', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show full reply', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Show full reply', exact: true })).toHaveCount(0);
}
/** Waits for the whole reply and shows all of it. It runs inside the page because the tests do this hundreds of times. */
export async function finishReply(page: Page, timeout = 30_000) {
  await page.waitForFunction(() => {
    if (document.querySelector('button[aria-label="Stop request"]')) return false;
    const skip = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Show full reply');
    skip?.click();
    return !skip;
  }, undefined, { timeout });
}
/** Plays many turns from inside the page, for tests that need a long story. The app does all it does for a turn; only the typing is skipped. */
export async function playTurns(page: Page, inputs: string[]) {
  await page.evaluate(async (texts) => {
    const until = async (ready: () => unknown, what: string) => {
      for (const end = Date.now() + 30_000; !ready();) {
        if (Date.now() > end) throw new Error(`Waited 30 s to ${what}`);
        await new Promise((resolve) => { setTimeout(resolve, 4); });
      }
    };
    const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    const skip = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Show full reply');
    const type = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    for (const text of texts) {
      const draft = document.querySelector<HTMLTextAreaElement>('#draft')!;
      type.call(draft, text);
      draft.dispatchEvent(new Event('input', { bubbles: true }));
      await until(() => button('Send message')?.disabled === false, `send "${text}"`);
      button('Send message')!.click();
      await until(() => !button('Stop request') && !document.querySelector('.pending-turn') && [...document.querySelectorAll('.turn')].at(-1)?.textContent?.includes(text), `get the reply to "${text}"`);
      skip()?.click();
      await until(() => !skip(), 'show the whole reply');
    }
  }, inputs);
}
export async function requests(page: Page): Promise<ChatBody[]> {
  return await (await page.request.get(`${PROVIDER}/__test/requests`)).json() as ChatBody[];
}

/** Narration texts of the committed turns, in order. */
export const turnTexts = (page: Page) => page.locator('.turn:not(.pending-turn) .prose').allTextContents();

export async function openMechanicalOutcomes(turn: Locator) {
  const panel = turn.getByLabel('Mechanical outcomes', { exact: true });
  await expect(panel).toBeVisible();
  if (await panel.getAttribute('open') === null) await panel.locator(':scope > summary').click();
  await expect(panel).toHaveJSProperty('open', true);
  return panel;
}

/**
 * Collects request bodies sent to the SillyNexus server, except the model request itself
 * (`/api/generate`), which necessarily carries the story to the provider.
 */
export function captureAppBodies(page: Page): { url: string; body: Buffer }[] {
  const bodies: { url: string; body: Buffer }[] = [];
  page.on('request', (r) => {
    const body = r.postDataBuffer();
    if (body && r.url().startsWith(APP) && !new URL(r.url()).pathname.startsWith('/api/generate')) bodies.push({ url: r.url(), body });
  });
  return bodies;
}

export function bodyHits(bodies: { url: string; body: Buffer }[], needles: string[], bytes: Buffer[] = []): string[] {
  const hits: string[] = [];
  for (const { url, body } of bodies) {
    const decoded = [...body.toString('latin1').matchAll(/[A-Za-z0-9+/]{24,}={0,2}/g)].map((m) => Buffer.from(m[0], 'base64'));
    needles.forEach((n, i) => { const b = Buffer.from(n); if (body.includes(b) || decoded.some((d) => d.includes(b))) hits.push(`${url}: needle${i}`); });
    bytes.forEach((b, i) => { if (body.includes(b) || decoded.some((d) => d.includes(b))) hits.push(`${url}: bytes${i}`); });
  }
  return hits;
}

/** Server library files containing each needle (`needle0`, `bytes0`, ...). */
export async function scanServer(page: Page, needles: string[], bytes: Buffer[] = []): Promise<{ files: string[]; found: Record<string, string[]> }> {
  const res = await page.request.post(`${PROVIDER}/__test/scan`, { data: { needles, bytes: bytes.map((b) => b.toString('base64')) } });
  return await res.json() as { files: string[]; found: Record<string, string[]> };
}

/**
 * Reads every localStorage value and every record of every IndexedDB database of this origin
 * (strings, blobs and binary values, including base64 inside strings) and reports where a needle occurs.
 */
export async function scanBrowser(page: Page, needles: string[], bytes: Buffer[] = []): Promise<{ records: Record<string, number>; hits: string[] }> {
  return page.evaluate(async ({ needles, bytes }) => {
    const enc = new TextEncoder();
    const raw = bytes.map((b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
    const needleBytes = needles.map((n) => enc.encode(n));
    const contains = (hay: Uint8Array, n: Uint8Array) => {
      outer: for (let i = 0; i + n.length <= hay.length; i++) {
        for (let j = 0; j < n.length; j++) if (hay[i + j] !== n[j]) continue outer;
        return true;
      }
      return false;
    };
    const hits: string[] = [];
    const records: Record<string, number> = {};
    const checkBytes = (where: string, b: Uint8Array) => {
      needleBytes.forEach((n, i) => { if (contains(b, n)) hits.push(`${where}: needle${i}`); });
      raw.forEach((n, i) => { if (contains(b, n)) hits.push(`${where}: bytes${i}`); });
    };
    const checkString = (where: string, s: string) => {
      needles.forEach((n, i) => { if (s.includes(n)) hits.push(`${where}: needle${i}`); });
      for (const m of s.matchAll(/[A-Za-z0-9+/]{24,}={0,2}/g)) {
        try { checkBytes(`${where} (base64)`, Uint8Array.from(atob(m[0].slice(0, m[0].length - (m[0].length % 4))), (c) => c.charCodeAt(0))); } catch { /* not base64 */ }
      }
    };
    const walk = async (where: string, v: unknown, depth = 0): Promise<void> => {
      if (depth > 40 || v === null || v === undefined) return;
      if (typeof v === 'string') return checkString(where, v);
      if (v instanceof Blob) return checkBytes(where, new Uint8Array(await v.arrayBuffer()));
      if (v instanceof ArrayBuffer) return checkBytes(where, new Uint8Array(v));
      if (ArrayBuffer.isView(v)) return checkBytes(where, new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
      if (Array.isArray(v)) { for (const x of v) await walk(where, x, depth + 1); return; }
      if (typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) { checkString(where, k); await walk(where, x, depth + 1); }
    };
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      records[`localStorage:${k}`] = 1;
      checkString(`localStorage:${k}`, k);
      checkString(`localStorage:${k}`, localStorage.getItem(k) ?? '');
    }
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(info.name!);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      for (const store of Array.from(db.objectStoreNames)) {
        const [keys, values] = await new Promise<[IDBValidKey[], unknown[]]>((resolve, reject) => {
          const tx = db.transaction(store, 'readonly');
          const k = tx.objectStore(store).getAllKeys();
          const v = tx.objectStore(store).getAll();
          tx.oncomplete = () => resolve([k.result, v.result]);
          tx.onerror = () => reject(tx.error);
        });
        records[`idb:${info.name}/${store}`] = values.length;
        for (let i = 0; i < values.length; i++) {
          await walk(`idb:${info.name}/${store}`, keys[i]);
          await walk(`idb:${info.name}/${store}`, values[i]);
        }
      }
      db.close();
    }
    return { records, hits: [...new Set(hits)] };
  }, { needles, bytes: bytes.map((b) => b.toString('base64')) });
}
