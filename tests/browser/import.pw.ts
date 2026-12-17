import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PASSWORD, captureAppBodies, bodyHits, lockStory, openLibrary, scanBrowser, setup, storyAction, storyCard, unlockStory, APP } from './support.ts';

const example = readFileSync(join('public', 'story-authoring', 'example.story.json'));
const PRIVATE_TEXT = 'Fog swallows the quay';
const kitFiles = [
  ['Authoring guide', 'SKILL.md', 'text/markdown'],
  ['JSON schema', 'story.schema.json', 'application/json'],
  ['Example story', 'example.story.json', 'application/json'],
  ['Example package', 'example-package.zip', 'application/octet-stream'],
] as const;

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`${name}: AI-authored import with a password, authoring kit and encrypted export round trip`, async ({ browser }, info) => {
    test.setTimeout(120_000);
    const IMPORTED = `The Lantern Keeper of Marrow Quay (${name})`;
    const authored = JSON.parse(example.toString('utf8')) as { story: { title: string } };
    authored.story.title = IMPORTED;
    // A text-only story needs no package: strip every image reference from the example.
    const s = authored.story as Record<string, any>;
    delete s.cover; delete s.coverPrompt; delete s.backgrounds; delete s.foregrounds;
    if (s.scene) { delete s.scene.background; delete s.scene.foreground; }
    s.cast = (s.cast ?? []).filter((c: { isPlayer?: boolean }) => c.isPlayer);
    for (const c of s.cast) { delete c.cover; delete c.coverPrompt; }
    const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', baseURL: APP, acceptDownloads: true });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const bodies = captureAppBodies(page);
    try {
      await setup(page, `import ${name}`);
      await openLibrary(page);

      const kit = page.locator('details.authoring-kit');
      await kit.locator('summary').click();
      for (const [label, file, type] of kitFiles) {
        const link = kit.getByRole('link', { name: label, exact: true });
        await expect(link).toHaveAttribute('download', file);
        const res = await page.request.get((await link.getAttribute('href'))!);
        expect(res.status(), file).toBe(200);
        expect(res.headers()['content-type'], file).toContain(type);
        expect((await res.body()).equals(readFileSync(join('public', 'story-authoring', file))), `${file} matches the source kit`).toBe(true);
      }

      const input = page.locator('[data-testid="import-drop"] input[type="file"][accept*=".zip"]');
      const report = page.locator('.import-report');
      const invalid = { format: 'sillynexus.story', version: 1, story: { title: 'Broken', premise: 'Synthetic.', mystery: true } };
      await input.setInputFiles({ name: 'broken.story.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(invalid)) });
      await expect(report).toContainText('unsupported field "mystery"');
      await expect(page.getByRole('dialog', { name: 'Import stories', exact: true })).toHaveCount(0);

      // Readable JSON: count and warnings first, then a password step; nothing is stored before it.
      await input.setInputFiles({ name: 'example.story.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(authored)) });
      const dialog = page.getByRole('dialog', { name: 'Import stories', exact: true });
      await expect(dialog.getByTestId('package-summary')).toContainText('The Lantern Keeper of Marrow Quay');
      await dialog.getByLabel('Story password', { exact: true }).check();
      await expect(dialog.getByRole('button', { name: 'Import and protect', exact: true })).toBeDisabled();
      await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await dialog.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
      await dialog.getByRole('button', { name: 'Import and protect', exact: true }).click();
      await expect(dialog.getByTestId('import-done')).toBeVisible({ timeout: 60_000 });
      for (const step of ['encrypt', 'save-images', 'verify', 'save-story', 'upload', 'confirm']) {
        await expect(dialog.getByTestId(`step-${step}`), step).toHaveAttribute('data-status', 'done');
      }
      await expect(dialog.getByTestId('step-open')).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`json-import-done-${name}.png`) });
      await dialog.getByTestId('import-done').click();
      await expect(dialog).toHaveCount(0);
      await expect(report).toContainText('Imported and verified (no images)');
      const card = storyCard(page, IMPORTED);
      await expect(card).toHaveCount(1);
      await expect(card).not.toContainText(PRIVATE_TEXT);
      await unlockStory(page, IMPORTED);
      await expect(page.getByText(PRIVATE_TEXT, { exact: false }).first()).toBeVisible();

      // Encrypted export: an envelope with only public metadata in clear text.
      await openLibrary(page);
      const download = page.waitForEvent('download');
      await (await storyAction(storyCard(page, IMPORTED), 'Export')).click();
      const file = await (await download).path();
      const exported = readFileSync(file, 'utf8');
      expect(exported).toContain('sillynexus.vault');
      expect(exported).toContain(IMPORTED);
      expect(exported).not.toContain(PRIVATE_TEXT);
      await expect(report).toContainText('encrypted file');

      // Delete the closed story, then restore it from the envelope without a password prompt.
      await card.getByRole('button', { name: `Return to “${IMPORTED}”`, exact: true }).click();
      await lockStory(page, IMPORTED);
      await (await storyAction(storyCard(page, IMPORTED), 'Delete…')).click();
      const confirm = page.getByRole('dialog', { name: `Delete “${IMPORTED}”?`, exact: true });
      await confirm.getByRole('button', { name: 'Delete story', exact: true }).click();
      await expect(confirm).toHaveCount(0);
      await expect(storyCard(page, IMPORTED)).toHaveCount(0);
      await page.locator('[data-testid="import-drop"] input[type="file"][accept*=".zip"]').setInputFiles({ name: 'lantern.sillynexus.json', mimeType: 'application/json', buffer: Buffer.from(exported) });
      await expect(page.getByRole('dialog', { name: 'Import stories', exact: true })).toHaveCount(0);
      await expect(page.locator('.import-report')).toContainText(`Imported “${IMPORTED}”`);
      await unlockStory(page, IMPORTED);
      await expect(page.getByText(PRIVATE_TEXT, { exact: false }).first()).toBeVisible();

      const stored = await scanBrowser(page, [PRIVATE_TEXT]);
      expect(stored.hits).toEqual([]);
      expect(bodyHits(bodies, [PRIVATE_TEXT])).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
