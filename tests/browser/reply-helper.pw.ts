import { errors, expect, test } from '@playwright/test';
import { finishReply } from './support.ts';

test('finishReply skips an available reveal and accepts an already finished one', async ({ page }) => {
  await page.setContent('<button onclick="this.remove()">Show full reply</button>');
  await finishReply(page);
  await expect(page.getByRole('button')).toHaveCount(0);
  await finishReply(page);
});

test('finishReply accepts natural completion between count and click', async ({ page }) => {
  await page.setContent('<button>Show full reply</button>');
  const getByRole = page.getByRole.bind(page);
  page.getByRole = (role, options) => {
    const locator = getByRole(role, options);
    if (options?.name === 'Show full reply') {
      const count = locator.count.bind(locator);
      locator.count = async () => {
        const found = await count();
        if (found) await locator.evaluate((button) => button.remove());
        return found;
      };
    }
    return locator;
  };
  await finishReply(page);
  await expect(page.getByRole('button')).toHaveCount(0);
});

test('finishReply does not swallow a click failure while the button remains', async ({ page }) => {
  await page.setContent('<button disabled>Show full reply</button>');
  await expect(finishReply(page)).rejects.toBeInstanceOf(errors.TimeoutError);
  await expect(page.getByRole('button')).toHaveCount(1);
});
