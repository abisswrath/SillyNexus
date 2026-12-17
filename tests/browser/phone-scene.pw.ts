import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';
import { APP, PROVIDER, closeSettings, decodedImages, finishReply, openGallery, openSettings, portraitPng, setup } from './support.ts';

const SHOTS = resolve('test-results', 'sn020-screens');
const OPENING = Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1}: the lamp turns slowly over the harbour while the rain keeps falling on the synthetic observatory roof.`).join('\n\n');

async function stage(page: Page, name: string) {
  await setup(page, name, { opening: OPENING });
  await openGallery(page);
  const bg = page.locator('section[aria-labelledby="g-bg"]');
  const fg = page.locator('section[aria-labelledby="g-fg"]');
  await bg.locator('input[type="file"][multiple]').setInputFiles([{ name: 'Harbor Lights.png', mimeType: 'image/png', buffer: portraitPng(3, { width: 667 }) }]);
  await fg.locator('input[type="file"][multiple]').setInputFiles([{ name: 'Lantern Keeper.png', mimeType: 'image/png', buffer: portraitPng(9, { cutout: true, width: 1000 }) }]);
  await bg.getByRole('button', { name: 'Show now', exact: true }).click();
  await fg.getByRole('button', { name: 'Show now', exact: true }).click();
  await page.getByRole('button', { name: /^Close/ }).first().click();
  await expect.poll(() => decodedImages(page.locator('figure.standin.on'))).toBe(1);
}

const lum = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: number[], b: number[]) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05); };
const rgba = (s: string) => (s.match(/[\d.]+/g) ?? []).map((value, index) =>
  Number(value) * (s.startsWith('color(srgb ') && index < 3 ? 255 : 1));

for (const [name, viewport] of [
  ['portrait', { width: 390, height: 844 }],
  ['landscape', { width: 844, height: 390 }],
] as const) {
  test(`phone ${name}: scene sits behind the text and the button only hides the text`, async ({ browser }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, baseURL: APP });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await stage(page, `sn020 ${name}`);
      const narrative = page.locator('.narrative');
      const column = page.locator('.reading-column');
      const button = page.locator('.scene-open');

      // The scene image and the foreground sit behind the narration, always.
      const n = (await narrative.boundingBox())!;
      const peek = (await page.getByRole('button', { name: 'Hold to view scene' }).boundingBox())!;
      const send = (await page.getByRole('button', { name: 'Send message', exact: true }).boundingBox())!;
      expect(peek.y).toBeGreaterThanOrEqual(n.y + n.height);
      expect(peek.x + peek.width).toBeLessThanOrEqual(send.x);
      expect(Math.min(peek.width, peek.height)).toBeGreaterThanOrEqual(44);
      for (const sel of ['.scene-window .bg-layer.on', '.scene-window figure.standin.on']) {
        const b = (await page.locator(sel).first().boundingBox())!;
        const overlap = Math.min(b.x + b.width, n.x + n.width) > Math.max(b.x, n.x) && Math.min(b.y + b.height, n.y + n.height) > Math.max(b.y, n.y);
        expect(overlap, sel).toBe(true);
      }
      await expect(narrative).toBeVisible();

      // Reading surface: translucent at the default, with measured worst-case contrast.
      const bgColour = await column.evaluate((el) => getComputedStyle(el).backgroundColor);
      const textColour = await page.locator('.narrative p').first().evaluate((el) => getComputedStyle(el).color);
      const [r, g, b, a = 1] = rgba(bgColour);
      expect(a).toBeLessThanOrEqual(0.8);
      expect(a).toBeGreaterThan(0);
      const worst = [r, g, b].map((v, i) => Math.round(v! * a + 255 * (1 - a)) + 0 * i);
      const contrast = ratio(rgba(textColour).slice(0, 3), worst);
      console.log(`SN020 ${name}: surface=${bgColour} text=${textColour} worst-case contrast=${contrast.toFixed(2)}`);
      expect(contrast).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: `${SHOTS}/${name}-reading.png`, animations: 'disabled' });

      // Scene mode: text and composer are hidden and inert, scroll is preserved.
      await expect.poll(async () => { const a = await narrative.evaluate((el) => el.scrollHeight); await page.waitForTimeout(400); return a === await narrative.evaluate((el) => el.scrollHeight); }).toBe(true);
      await narrative.evaluate((el) => { el.scrollTop = 120; });
      await page.waitForTimeout(300);
      const top = await narrative.evaluate((el) => el.scrollTop);
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(button).toHaveText('Show story');
      await expect(narrative).toBeHidden();
      await expect(narrative).toHaveJSProperty('inert', true);
      await expect(page.locator('.director')).toHaveJSProperty('inert', true);
      await expect(page.getByRole('textbox')).toHaveCount(0);
      await page.screenshot({ path: `${SHOTS}/${name}-scene.png`, animations: 'disabled' });
      const sceneRatio = await page.evaluate(() => { const [a, b] = getComputedStyle(document.documentElement).getPropertyValue('--art-scene-ratio').trim().split('/').map(Number); return b ? a! / b : a!; });
      const win = (await page.getByTestId('scene-window').boundingBox())!;
      expect(win.width / win.height).toBeCloseTo(sceneRatio, 2);
      expect(win.x).toBeGreaterThanOrEqual(-0.5);
      expect(win.x + win.width).toBeLessThanOrEqual(viewport.width + 0.5);
      expect(win.y).toBeGreaterThanOrEqual(-0.5);
      expect(win.y + win.height).toBeLessThanOrEqual(viewport.height + 0.5);
      expect(await page.locator('figure.standin.on img').evaluate((i) => getComputedStyle(i).objectFit)).toBe('contain');

      // Tap on the scene exits.
      await page.mouse.click(viewport.width / 2, viewport.height / 2);
      await expect(button).toHaveAttribute('aria-pressed', 'false');
      await expect(narrative).toBeVisible();
      await expectScrollKept(narrative, top);

      // Escape exits.
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await expect(button).toHaveAttribute('aria-pressed', 'false');
      await expect(page.locator('.director')).toHaveJSProperty('inert', false);
      await expectScrollKept(narrative, top);

      // The slider governs the scrim; at 0 the surface is clear.
      await openSettings(page);
      await page.getByRole('tab', { name: 'UI / UX' }).click();
      const slider = page.getByLabel(/^Text backdrop on phones/);
      await slider.fill('0');
      await closeSettings(page);
      await expect.poll(async () => rgba(await column.evaluate((el) => getComputedStyle(el).backgroundColor))[3] ?? 1).toBe(0);

      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

async function expectScrollKept(n: import('@playwright/test').Locator, top: number) {
  // Preserved, or still pinned to the tail when the reader was following.
  await expect.poll(async () => {
    const [t, max] = await n.evaluate((el) => [el.scrollTop, el.scrollHeight - el.clientHeight]);
    return Math.abs(t! - top) <= 2 || max! - t! <= 6;
  }, { timeout: 3000 }).toBe(true);
}

async function pillContrast(button: import('@playwright/test').Locator) {
  const [fg, bg] = await button.evaluate((el) => { const s = getComputedStyle(el); return [s.color, s.backgroundColor]; });
  const [r, g, b, a = 1] = rgba(bg);
  const worst = [r, g, b].map((v) => v! * a + 255 * (1 - a));
  return ratio(rgba(fg).slice(0, 3), worst);
}

test('phone: the scene button keeps contrast after a tap (sticky :hover) in both modes', async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: APP });
  const page = await context.newPage();
  try {
    await stage(page, 'sn020 pill');
    const button = page.locator('.scene-open');
    expect(await pillContrast(button)).toBeGreaterThanOrEqual(4.5);
    await button.tap();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.hover();
    expect(await pillContrast(button)).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: `${SHOTS}/portrait-scene-after-tap.png`, animations: 'disabled' });
    await button.tap();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await button.hover();
    expect(await pillContrast(button)).toBeGreaterThanOrEqual(4.5);
  } finally {
    await context.close();
  }
});

test('phone: Back exits scene mode and other exits leave no stale history entry', async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: APP });
  const page = await context.newPage();
  try {
    await stage(page, 'sn020 back');
    const button = page.locator('.scene-open');
    const url = page.url();
    const flag = () => page.evaluate(() => (history.state as { sceneView?: boolean } | null)?.sceneView ?? false);

    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(await flag()).toBe(true);
    await page.goBack();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.narrative')).toBeVisible();
    expect(page.url()).toBe(url);

    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(flag).toBe(false);

    // Tap and Escape exits also drop the entry.
    await button.click();
    await page.keyboard.press('Escape');
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(flag).toBe(false);
    expect(page.url()).toBe(url);
    await expect(page.locator('.narrative')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('phone: a reply streaming while in scene mode is committed in full', async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: APP });
  const page = await context.newPage();
  const fixture = (action: string) => page.request.post(`${PROVIDER}/__test/${action}`);
  try {
    await fixture('reset');
    await setup(page, 'sn020 stream');
    await fixture('gate');
    await page.getByRole('button', { name: 'Begin the story', exact: true }).click();
    await expect(page.locator('.pending-turn .prose')).toContainText('You push');
    const button = page.locator('.scene-open');
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.narrative')).toBeHidden();
    await fixture('release');
    await page.waitForTimeout(1500);
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await finishReply(page);
    await expect(page.locator('.pending-turn')).toHaveCount(0);
    await expect(page.locator('.turn:not(.pending-turn)')).toHaveCount(1);
    await expect(page.locator('.turn .prose').first()).toContainText('You push');
    const text = (await page.locator('.turn .prose').first().innerText()).trim();
    expect(text.length).toBeGreaterThan(60);
  } finally {
    await fixture('release');
    await context.close();
  }
});

test('phone: reduced motion removes the fade and reflow follows the last line unless scrolled back', async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: APP, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await stage(page, 'sn020 reduced');
    const reader = page.locator('.narrative');
    const d = await reader.evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(d.split(',').every((v) => parseFloat(v) === 0)).toBe(true);
    const gap = () => reader.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    await expect.poll(gap).toBeLessThanOrEqual(1);
    await openSettings(page);
    await page.getByRole('tab', { name: 'UI / UX' }).click();
    await page.getByLabel(/^Narration font size/).fill('28');
    await closeSettings(page);
    await expect.poll(gap).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 320, height: 520 });
    await expect.poll(gap).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(gap).toBeLessThanOrEqual(1);
    await reader.press('Home');
    await expect.poll(gap).toBeGreaterThan(500);
    await page.setViewportSize({ width: 390, height: 640 });
    await expect(page.locator('.reader')).toHaveCSS('height', '640px');
    await expect(reader).toHaveJSProperty('scrollTop', 0);
  } finally {
    await context.close();
  }
});

test('desktop: narration tint is independent of the phone backdrop', async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const page = await context.newPage();
  try {
    await stage(page, 'sn020 desktop');
    await expect(page.locator('.scene-open')).toBeHidden();
    const alpha = async () => rgba(await page.locator('.reading-column').evaluate((el) => getComputedStyle(el).backgroundColor))[3] ?? 1;
    await expect.poll(alpha).toBeCloseTo(.52, 2);
    await openSettings(page);
    await page.getByRole('tab', { name: 'UI / UX' }).click();
    await page.getByLabel(/^Text backdrop on phones/).fill('0');
    expect(await alpha()).toBeCloseTo(.52, 2);
    await page.getByLabel(/^Narration backdrop tint/).fill('20');
    await closeSettings(page);
    await expect.poll(alpha).toBeCloseTo(.2, 2);
  } finally {
    await context.close();
  }
});






