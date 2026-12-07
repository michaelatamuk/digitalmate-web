import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.sessionStorage.getItem('dm-e2e-initialized')) {
      window.localStorage.clear();
      window.localStorage.setItem('digitalmate.web.v2.welcomeSeen.v1', 'true');
      window.sessionStorage.setItem('dm-e2e-initialized', '1');
    }
  });
  await page.goto('/');
});

const openSpace = async (page: Page) => {
  await page.getByRole('button', { name: 'Space', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your space' })).toBeVisible();
};

test('space tab creates an item, adds an entry and persists it', async ({ page }) => {
  await openSpace(page);
  await expect(page.getByText('Nothing here yet')).toBeVisible();

  await page.locator('#space-create-input').fill('Track my weekly swimming');
  await page.getByRole('button', { name: /^Create$/ }).click();

  const card = page.locator('.space-card').filter({ hasText: 'Track my weekly swimming' });
  await expect(card).toBeVisible();
  await expect(page.getByText('1 item')).toBeVisible();

  await card.click();
  const dialog = page.getByRole('dialog', { name: 'Track my weekly swimming' });
  await expect(dialog).toBeVisible();

  await page.locator('#space-entry-input').fill('1,200 m');
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(dialog.getByText('1,200 m')).toBeVisible();
  await expect(page.frameLocator('.space-page iframe').getByText('1,200 m')).toBeVisible();

  await page.getByRole('button', { name: 'Back to Space' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card).toContainText('1 entry');

  await page.reload();
  await openSpace(page);
  await expect(page.locator('.space-card').filter({ hasText: 'Track my weekly swimming' })).toContainText(
    '1 entry'
  );
});

test('space items can be archived and restored', async ({ page }) => {
  await openSpace(page);
  await page.locator('#space-create-input').fill('Weekly reading notes');
  await page.getByRole('button', { name: /^Create$/ }).click();

  const card = page.locator('.space-card').filter({ hasText: 'Weekly reading notes' });
  await expect(card).toContainText('In progress');

  await card.click();
  await page.getByRole('button', { name: 'Archive item' }).click();
  await page.getByRole('button', { name: 'Back to Space' }).click();
  await expect(card).toContainText('Archived');

  await card.click();
  await page.getByRole('button', { name: 'Archive item' }).click();
  await page.getByRole('button', { name: 'Back to Space' }).click();
  await expect(card).toContainText('In progress');
});

test('space tab keeps the chat composer out of view and returns to chat', async ({ page }) => {
  await openSpace(page);
  await expect(page.locator('.composer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(page.locator('.composer textarea')).toBeVisible();
});

