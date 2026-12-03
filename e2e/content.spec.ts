import { expect, test } from '@playwright/test';

test('bantuan, 404, dan ganti bahasa lewat cookie', async ({ page }) => {
  await page.goto('/help');
  await expect(page.getByTestId('help-methods')).toContainText('2,9%');
  await page.getByTestId('locale-select').selectOption('en');
  await page.getByTestId('prefs-save').click();
  await expect(page.getByTestId('help-methods')).toContainText('2.9%');

  const r = await page.goto('/halaman-tidak-ada');
  expect(r?.status()).toBe(404);
  await expect(page.getByTestId('not-found')).toBeVisible();
  await page.getByTestId('go-home').click();
  await expect(page).toHaveURL(/\/flights/);
});

test('sesi habis: halaman akun mengarah ke login dengan banner, lalu kembali ke halaman semula', async ({ page }) => {
  await page.goto('/account/bookings');
  await expect(page).toHaveURL(/\/login\?expired=1&next=%2Faccount%2Fbookings|\/login\?expired=1&next=\/account\/bookings/);
  await expect(page.getByTestId('session-expired')).toBeVisible();
  await page.getByTestId('auth-email').fill('user@test.local');
  await page.getByTestId('auth-password').fill('Test1234!');
  await page.getByTestId('auth-submit').click();
  await expect(page).toHaveURL(/\/account\/bookings$/);
  await expect(page.getByTestId('account-bookings')).toBeVisible();
});
