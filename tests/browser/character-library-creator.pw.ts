import { test, expect } from '@playwright/test';
import { createSampleStory } from '../fixtures.ts';
import { APP, openSettings, signIn, storyCard, uniqueMarker } from './support.ts';

const SHOTS = 'test-results/rework-check';

// Valid minimal 1x1 PNG buffer for sprite upload verification
const SPRITE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
  0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
  0x0d, 0x0a, 0x2d, 0xb4,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]);

test('desktop & mobile: Characters Library + 5-tab Create Storyline linking + Models tab', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: APP });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await signIn(page);

    // 1. Setup Master Vault
    await page.getByRole('button', { name: 'Set up Master Vault…' }).click();
    const setupDlg = page.getByRole('dialog', { name: 'Set up Master Vault' });
    await setupDlg.getByLabel('Password', { exact: true }).fill('bruma-cobre-lince-vapor');
    await setupDlg.getByLabel('Confirm password', { exact: true }).fill('bruma-cobre-lince-vapor');
    await setupDlg.getByRole('button', { name: 'Create & unlock Master Vault' }).click();
    await expect(page.getByText('Master Vault unlocked')).toBeVisible({ timeout: 25_000 });
    await page.screenshot({ path: `${SHOTS}/01-home-desktop.png`, animations: 'disabled' });

    // 2. Navigate to Characters tab, create a Character with a named sprite
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Characters' }).click();
    await expect(page.getByRole('heading', { name: 'Characters', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /Create Character/ }).first().click();
    await page.getByLabel('Name *').fill('Lyra Vance');
    await page.getByLabel('Role / Archetype').fill('Guild Arcanist');
    await page.getByLabel('Description Summary').fill('Sharp-tongued arcanist of Astral Harbor.');
    await page.getByRole('tab', { name: /^Media/ }).click();
    await page.locator('input[type="file"][multiple]').first().setInputFiles({
      name: 'Lyra_smile.png',
      mimeType: 'image/png',
      buffer: SPRITE_PNG,
    });
    await expect(page.getByLabel(/Label for Lyra smile/i)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/02-character-media-editor.png`, animations: 'disabled' });
    await page.getByRole('button', { name: 'Save Character' }).click();
    await expect(page.getByTestId('character-library-grid')).toContainText('Lyra Vance');
    await expect(page.getByTestId('character-library-grid')).toContainText('1 sprite');
    await page.screenshot({ path: `${SHOTS}/03-characters-grid.png`, animations: 'disabled' });

    // 3. Navigate to full-page 5-tab Create Storyline, fill Story, link Lyra in Casts, verify Media sprite attached, Save & Play
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Create Storyline' }).click();
    await expect(page.getByTestId('storyline-creator')).toBeVisible();
    await page.getByLabel('Storyline Title *').fill('Astral Lanterns');
    await page.getByPlaceholder(/Describe where \{\{user\}\} begins/).fill('You arrive at Astral Harbor as the midnight fog settles.');
    await page.getByPlaceholder(/Write the opening scene/).fill('Lanterns flicker over wet basalt docks as Lyra steps out from the arch.');
    await page.screenshot({ path: `${SHOTS}/04-create-storyline-story.png`, animations: 'disabled' });

    await page.getByRole('tab', { name: /^Casts/ }).click();
    await page.getByRole('button', { name: /Lyra Vance/ }).click();
    await expect(page.getByRole('button', { name: /Lyra Vance/ })).toContainText('Linked ✓');
    await page.screenshot({ path: `${SHOTS}/05-create-storyline-casts.png`, animations: 'disabled' });

    await page.getByRole('tab', { name: /^Media/ }).click();
    await expect(page.getByText('Foregrounds (Character Sprites)')).toBeVisible();
    await expect(page.locator('input[value="Lyra smile"]')).toBeVisible();

    // Verify the integrated AI Story Architect workspace (Live Draft + Internal Browser + MCP Hub + Local MCP Builder)
    await page.getByRole('tab', { name: 'AI Architect' }).click();
    await expect(page.getByRole('heading', { name: 'Story Architect Agent' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Architect workspace panel' })).toContainText('Astral Lanterns');
    await expect(page.getByRole('region', { name: 'Architect workspace panel' })).toContainText('Lyra Vance');
    await page.getByRole('tab', { name: /^Browser/ }).click();
    await expect(page.getByLabel('Internal browser URL or search')).toBeVisible();
    await page.getByRole('tab', { name: /^MCP Hub/ }).click();
    await page.getByRole('button', { name: '+ Build Local MCP' }).click();
    await expect(page.getByText('Local MCP Server Builder')).toBeVisible();

    await page.getByRole('tab', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Token Summary')).toBeVisible();
    await expect(page.getByText('Visual Novel Readiness')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/06-create-storyline-save.png`, animations: 'disabled' });

    await page.getByRole('button', { name: /Save & Play Storyline/ }).first().click();
    await expect(page.getByRole('heading', { name: 'Astral Lanterns' }).first()).toBeVisible({ timeout: 25_000 });
    await page.getByRole('button', { name: /Opening 1/ }).click();
    await expect(page.locator('.turn .prose').first()).toContainText('Lanterns flicker');

    // 4. Verify mobile bottom nav at 390x844 and clean up Master Vault so subsequent tests start fresh
    await page.getByRole('button', { name: 'Lock story' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('navigation', { name: 'Mobile workspace navigation' })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/07-home-mobile.png`, animations: 'disabled' });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Disable…' }).click();
    const disableDlg = page.getByRole('dialog', { name: 'Disable Master Vault?' });
    await disableDlg.getByRole('button', { name: 'Disable Master Vault' }).click();
    await expect(page.getByRole('button', { name: 'Set up Master Vault…' })).toBeVisible();

    // The characters outlive the vault that held their key, here and after a reload.
    for (const again of [false, true]) {
      if (again) await page.reload();
      await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Characters' }).click();
      await expect(page.getByTestId('character-library-grid')).toContainText('Lyra Vance');
      await expect(page.getByTestId('character-library-grid')).toContainText('1 sprite');
      await expect(page.getByTestId('character-library-grid').getByRole('img', { name: 'Lyra Vance' })).toBeVisible();
    }

    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('phone: a story offers the characters that only the server has so far, and a new one joins them', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, baseURL: APP });
  const page = await context.newPage();
  const headers = { origin: APP };
  const onServer = async () => (await (await page.request.get(`${APP}/api/plain-characters`, { headers })).json() as
    { data: { characters: { name: string }[]; mediaIndex: unknown[]; updatedAt: number } | null }).data;
  try {
    await signIn(page);
    const tag = uniqueMarker('CAST'), kira = `Kira${tag}OfTheNorthernObservatory`;
    // Another test may change the library at the same time.
    await expect.poll(async () => {
      const before = await onServer(), updatedAt = Math.max(Date.now(), (before?.updatedAt ?? 0) + 1);
      return (await page.request.put(`${APP}/api/plain-characters`, { headers, data: {
        characters: [...before?.characters ?? [], { id: `ch_${tag}`, name: kira, createdAt: updatedAt, updatedAt }],
        mediaIndex: before?.mediaIndex ?? [], updatedAt, base: before?.updatedAt ?? null,
      } })).ok();
    }).toBe(true);
    const base = createSampleStory(true), title = `Harbour ${tag}`, [hero] = base.cast;
    const story = { ...base, title, cast: [{ ...hero!, name: `Oren ${tag}`, isPlayer: false }], updatedAt: Date.now() };
    expect((await page.request.put(`${APP}/api/plain-stories/${story.id}`, { headers, data: { story } })).ok()).toBe(true);
    await page.reload();
    await storyCard(page, title).getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('.reader-title')).toHaveText(title);
    await openSettings(page);
    await page.locator('summary').filter({ hasText: 'Protagonist & cast' }).click();
    const cast = page.getByRole('complementary', { name: 'Cast' });
    await cast.locator('summary').filter({ hasText: 'Link from Character Library' }).click();
    await expect(cast.getByText(kira, { exact: true })).toBeVisible();
    // A long name without spaces leaves room for what follows it.
    const sprites = (await cast.locator('.row').filter({ hasText: kira }).getByText('(0 sprites)').boundingBox())!;
    expect(sprites.x + sprites.width).toBeLessThanOrEqual(360);

    await cast.locator('summary').filter({ hasText: `Oren ${tag}` }).click();
    await cast.getByRole('button', { name: 'Save to Character Library', exact: true }).click();
    await expect.poll(async () => (await onServer())?.characters.map((c) => c.name).filter((n) => n.includes(tag)).sort()).toEqual([kira, `Oren ${tag}`]);
  } finally {
    await context.close();
  }
});
