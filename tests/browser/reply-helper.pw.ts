import { errors, expect, test } from '@playwright/test';
import { finishReply } from './support.ts';

test('finishReply shows the whole reply, and fails when it cannot', async ({ page }) => {
  await page.setContent('<button onclick="this.remove()">Show full reply</button>');
  await finishReply(page);
  await expect(page.getByRole('button')).toHaveCount(0);
  await finishReply(page);
  await page.setContent('<button disabled>Show full reply</button>');
  await expect(finishReply(page, 500)).rejects.toBeInstanceOf(errors.TimeoutError);
});
