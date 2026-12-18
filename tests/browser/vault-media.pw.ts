import { test, expect } from '@playwright/test';
import type { Page, Request } from '@playwright/test';
import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createVaultV1 } from '../../src/core/vaultCrypto.ts';
import { serializeEnvelope } from '../../src/core/vaultEnvelope.ts';
import {
  PASSWORD, closeSettings, decodedImages, expectSaved, finishReply, lockStory, openGallery, openLibrary, openSettings, png, scanBrowser, scanServer,
  setup, signIn, storyAction, storyCard, syncNow, uniqueMarker, unlockStory, APP } from './support.ts';

const COUNT = 40;
const IMAGE_BYTES = 1_500_000;

/** A valid PNG followed by deterministic incompressible padding: browsers decode it and the app sniffs only the header. */
function bigPng(seed: number): Buffer {
  const pad = Buffer.alloc(IMAGE_BYTES - 120);
  let x = (seed * 2654435761) >>> 0;
  for (let i = 0; i < pad.length; i++) { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; pad[i] = x >>> 24; }
  return Buffer.concat([png(seed), pad]);
}

interface Call { method: string; url: string; bytes: number; request: Request }
function captureLibrary(page: Page): Call[] {
  const calls: Call[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/library') || r.method() === 'GET') return;
    const body = r.postDataBuffer();
    calls.push({ method: r.method(), url: u.pathname, bytes: body ? body.length : Number(r.headers()['content-length'] ?? 0), request: r });
  });
  return calls;
}
const isMediaPut = (c: Call) => c.method === 'PUT' && /\/media\/[0-9a-f]+$/.test(c.url);
const isStoryPut = (c: Call) => c.method === 'PUT' && /^\/api\/library\/[^/]+$/.test(c.url);

test('desktop to mobile: a 60 MB gallery syncs once, a later turn uploads only the small story file', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const a = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP, acceptDownloads: true });
  const b = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: APP });
  const pa = await a.newPage();
  const pb = await b.newPage();
  const errors: string[] = [];
  for (const p of [pa, pb]) p.on('pageerror', (e) => errors.push(e.message));
  const calls = captureLibrary(pa);
  const marker = uniqueMarker('MEDIA');
  const probe = bigPng(1);
  try {
    const { title } = await setup(pa, 'big gallery', { premise: `Synthetic gallery story ${marker}.` });
    // Keep the synthetic images full size: the upload optimiser would re-encode them to a few kilobytes.
    await openSettings(pa);
    await pa.getByRole('tab', { name: 'UI / UX', exact: true }).click();
    await pa.getByRole('switch', { name: 'Optimise uploaded images', exact: true }).uncheck();
    await closeSettings(pa);
    await openGallery(pa);
    const tiles = pa.locator('section[aria-labelledby="g-bg"] .bg-tile');
    const files = Array.from({ length: COUNT }, (_, i) => ({ name: `Scene_${String(i + 1).padStart(2, '0')}.png`, mimeType: 'image/png', buffer: bigPng(i + 1) }));
    const t0 = Date.now();
    const input = pa.locator('section[aria-labelledby="g-bg"] input[type="file"][multiple]');
    for (let i = 0; i < files.length; i += 10) {
      await input.setInputFiles(files.slice(i, i + 10));
      await expect(tiles).toHaveCount(Math.min(i + 10, COUNT), { timeout: 120_000 });
    }
    const addMs = Date.now() - t0;
    await expect.poll(() => decodedImages(tiles), { timeout: 120_000 }).toBe(COUNT);
    await pa.getByRole('button', { name: /^Close/ }).first().click();
    await expectSaved(pa);
    const saveMs = Date.now() - t0;

    // First sync uploads every blob and then the envelope.
    await expect.poll(async () => { await syncNow(pa); return calls.filter(isMediaPut).length; }, { timeout: 240_000 }).toBe(COUNT);
    // A request event means the upload started, not that the server has stored the blob.
    const uploads = await Promise.all(calls.filter(isMediaPut).map((c) => c.request.response()));
    expect(uploads.filter((res) => res?.ok())).toHaveLength(COUNT);
    await expect.poll(async () => { await syncNow(pa); return calls.filter(isStoryPut).length; }, { timeout: 60_000 }).toBeGreaterThan(0);
    const firstUpload = calls.reduce((n, c) => n + c.bytes, 0);
    expect(firstUpload).toBeGreaterThan(COUNT * IMAGE_BYTES);
    const media = await scanServer(pa, [marker, title], [probe]);
    // The fixture server is shared by the whole suite, so count only this story's blobs.
    const storyId = calls.find(isMediaPut)!.url.split('/')[3]!;
    expect(media.files.filter((f) => f.startsWith(`${storyId}.media`) && f.endsWith('.bin')).length).toBe(COUNT);
    expect(media.found).toEqual({ needle1: expect.any(Array) });
    expect(media.found.needle1?.every((f) => !f.endsWith('.bin'))).toBe(true);
    // Title is in the clear envelope metadata by design; story text and image bytes never are.
    expect(media.found.needle0).toBeUndefined();
    expect(media.found.bytes0).toBeUndefined();

    // One more turn: no image is uploaded again.
    const before = calls.length;
    await pa.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await finishReply(pa);
    await expectSaved(pa);
    await expect.poll(async () => { await syncNow(pa); return calls.slice(before).filter(isStoryPut).length; }, { timeout: 60_000 }).toBeGreaterThan(0);
    await pa.waitForTimeout(1500);
    const turn = calls.slice(before);
    expect(turn.filter(isMediaPut)).toEqual([]);
    const turnBytes = turn.reduce((n, c) => n + c.bytes, 0);
    expect(turnBytes).toBeLessThan(250_000);

    // Second device downloads the envelope, then the blobs, and every image decodes.
    await signIn(pb);
    await expect.poll(async () => { await syncNow(pb); return storyCard(pb, title).count(); }, { timeout: 60_000 }).toBe(1);
    const t1 = Date.now();
    await unlockStory(pb, title);
    await expect(pb.locator('.turn')).toHaveCount(1);
    const openMs = Date.now() - t1;
    await openGallery(pb);
    const tilesB = pb.locator('section[aria-labelledby="g-bg"] .bg-tile');
    await expect(tilesB).toHaveCount(COUNT);
    await expect.poll(() => decodedImages(tilesB), { timeout: 120_000 }).toBe(COUNT);

    const local = await scanBrowser(pb, [marker], [probe]);
    expect(local.hits).toEqual([]);

    // Its protected export exceeds the 64 MB readable-file limit and still imports through the stories panel.
    await openLibrary(pa);
    const download = pa.waitForEvent('download');
    await (await storyAction(storyCard(pa, title), 'Export')).click();
    const bundle = await (await download).path();
    expect(statSync(bundle).size).toBeGreaterThan(64 * 1024 * 1024);
    await storyCard(pa, title).getByRole('button', { name: `Return to “${title}”`, exact: true }).click();
    await lockStory(pa, title);
    await (await storyAction(storyCard(pa, title), 'Delete…')).click();
    const confirm = pa.getByRole('dialog', { name: `Delete “${title}”?`, exact: true });
    await confirm.getByRole('button', { name: 'Delete story', exact: true }).click();
    await expect(confirm).toHaveCount(0, { timeout: 60_000 });
    await expect(storyCard(pa, title)).toHaveCount(0);
    await pa.locator('[data-testid="import-drop"] input[type="file"][accept*=".json"]').setInputFiles(bundle);
    await expect(pa.locator('.import-report')).toContainText(`Imported “${title}”`, { timeout: 120_000 });
    await unlockStory(pa, title);
    await openGallery(pa);
    const tilesA = pa.locator('section[aria-labelledby="g-bg"] .bg-tile');
    await expect(tilesA).toHaveCount(COUNT);
    await expect.poll(() => decodedImages(tilesA), { timeout: 120_000 }).toBe(COUNT);
    testInfo.annotations.push({ type: 'measured', description: JSON.stringify({ imagesMB: (COUNT * IMAGE_BYTES) / 1e6, addMs, saveMs, firstUploadBytes: firstUpload, nextTurnUploadBytes: turnBytes, secondDeviceOpenMs: openMs }) });
    console.log('SN015-MEASURED', JSON.stringify({ imagesMB: (COUNT * IMAGE_BYTES) / 1e6, addMs, saveMs, firstUploadBytes: firstUpload, nextTurnUploadBytes: turnBytes, secondDeviceOpenMs: openMs }));
    expect(errors).toEqual([]);
  } finally {
    await a.close();
    await b.close();
  }
});

test('a story stored by the previous release (v1) migrates on unlock and stays openable after reload', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const marker = uniqueMarker('V1STORY');
  const imageMarker = uniqueMarker('V1IMAGE');
  const image = png(77, imageMarker);
  const imageId = createHash('sha256').update(image).digest('hex');
  const now = Date.now();
  const id = `s-v1-${now.toString(36)}`;
  const title = `Previous release ${now.toString(36)}`;
  const story = {
    id, title, engine: 'api', premise: `Synthetic premise ${marker}.`, createdAt: now - 5000, updatedAt: now - 1000,
    turns: [{ kind: 'opening', narration: `The lamp turns slowly. ${marker}`, source: 'author', createdAt: now - 2000 }],
    backgrounds: [{ label: 'old lamp', media: imageId }],
  };
  try {
    await signIn(page);
    const v1 = await createVaultV1({ id, title, createdAt: now - 5000, updatedAt: now - 1000 }, JSON.stringify(story), [{ id: imageId, type: 'image/png', bytes: new Uint8Array(image) }], PASSWORD);
    const put = await page.request.put(`${APP}/api/library/${id}`, { headers: { 'content-type': 'application/json', origin: APP }, data: serializeEnvelope(v1.envelope) });
    expect(put.status()).toBe(200);
    expect(JSON.parse((await (await page.request.get(`${APP}/api/library/${id}`)).text())).version).toBe(1);

    await expect.poll(async () => { await syncNow(page); return storyCard(page, title).count(); }, { timeout: 60_000 }).toBe(1);
    await unlockStory(page, title);
    await expect(page.locator('.turn .prose').first()).toContainText(marker);
    await openGallery(page);
    const tiles = page.locator('section[aria-labelledby="g-bg"] .bg-tile');
    await expect.poll(() => decodedImages(tiles)).toBe(1);
    await page.getByRole('button', { name: /^Close/ }).first().click();

    // The server copy becomes v2 and the readable v1 file is kept as a backup, not lost.
    await expect.poll(async () => {
      await syncNow(page);
      const r = await page.request.get(`${APP}/api/library/${id}`);
      return r.ok() ? (JSON.parse(await r.text()) as { version: number }).version : 0;
    }, { timeout: 60_000 }).toBe(2);
    const server = await scanServer(page, [marker, imageId], [image]);
    expect(server.found).toEqual({});
    expect(server.files.some((f) => f === `${id}.v1-backup.json`)).toBe(true);
    expect(server.files.some((f) => f.startsWith(`${id}.media`) && f.endsWith('.bin'))).toBe(true);
    // the legacy id is the SHA-256 of the image: it must not reach the server as a file name or in any file
    expect(server.files.filter((f) => f.includes(imageId))).toEqual([]);
    expect(server.files.filter((f) => f.startsWith(`${id}.media`) && f.endsWith('.bin')).every((f) => /[\\/][0-9a-f]{32}\.bin$/.test(f))).toBe(true);
    expect((await scanBrowser(page, [marker], [image])).hits).toEqual([]);

    await lockStory(page, title);
    await page.reload();
    await unlockStory(page, title);
    await expect(page.locator('.turn .prose').first()).toContainText(marker);
    await openGallery(page);
    await expect.poll(() => decodedImages(page.locator('section[aria-labelledby="g-bg"] .bg-tile'))).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
