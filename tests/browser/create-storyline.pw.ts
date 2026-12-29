import { expect, test } from '@playwright/test';
import { createStory, openLibrary, png, start } from './support.ts';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('Create Storyline keeps its text when a story opens and after a reload, and asks before replacing it', async ({ page }) => {
  await start(page);
  const go = (name: string) => page.getByRole('navigation', { name: 'Mobile workspace navigation' }).getByRole('button', { name, exact: true }).click();
  const answer = (accept: boolean) => page.once('dialog', (d) => void (accept ? d.accept() : d.dismiss()));
  const creator = page.getByTestId('storyline-creator');
  const title = creator.getByLabel('Storyline Title *');
  const keywords = creator.getByLabel(/^Trigger keywords/);
  const back = creator.getByText(/^Your unsaved storyline is back/);

  await go('Create Storyline');
  await title.fill('Quay of lanterns');
  await creator.getByRole('tab', { name: /^Media/ }).click();
  await creator.locator('input[type="file"][multiple]').first().setInputFiles({ name: 'Pier.png', mimeType: 'image/png', buffer: png(1) });
  await expect(creator.locator('input[value="Pier"]')).toBeVisible();
  await creator.getByRole('tab', { name: 'Advanced', exact: true }).click();
  await creator.getByRole('button', { name: /Add lorebook entry/ }).click();
  // Key by key: the comma and the space used to disappear.
  await keywords.pressSequentially('academy, red coat');
  await expect(keywords).toHaveValue('academy, red coat');

  await go('Library');
  await createStory(page, { title: 'Another story' });
  await openLibrary(page);
  await go('Create Storyline');
  await expect(title).toHaveValue('Quay of lanterns');
  await expect(back).toContainText('add your image again');
  await creator.getByRole('tab', { name: 'Advanced', exact: true }).click();
  await expect(keywords).toHaveValue('academy, red coat');

  await page.reload();
  await go('Create Storyline');
  await expect(title).toHaveValue('Quay of lanterns');
  answer(false);
  await creator.getByRole('button', { name: 'Templates / 1-Shot', exact: true }).click();
  await creator.getByRole('button', { name: /Chronicles of the Rift/ }).click();
  await expect(title).toHaveValue('Quay of lanterns');
  answer(true);
  await creator.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect(title).toHaveValue('');
  await page.reload();
  await go('Create Storyline');
  await expect(title).toHaveValue('');
  await expect(back).toHaveCount(0);
});
