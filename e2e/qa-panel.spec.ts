import { expect, test } from '@playwright/test';

test('panel QA: 404 untuk non-admin; admin melihat jumlah bug dan bisa majukan jam', async ({ page, request }) => {
  expect((await page.goto('/admin/qa'))?.status()).toBe(404);

  await page.goto('/login');
  await page.getByTestId('auth-email').fill('admin@test.local');
  await page.getByTestId('auth-password').fill('Test1234!');
  await page.getByTestId('auth-submit').click();
  await expect(page).toHaveURL(/\/account\/bookings/);

  await page.goto('/admin/qa');
  await expect(page.getByTestId('qa-bug-count')).toContainText(/\d+/);
  await expect(page.getByTestId('qa-bug-count')).not.toContainText('_'); // tidak ada nama bug
  await page.getByTestId('qa-minutes').fill('5');
  await page.getByTestId('qa-advance').click();
  await expect(page.getByTestId('qa-message')).toBeVisible();

  const bugs = await page.request.get('/api/v1/qa/bugs');
  expect(Object.keys(await bugs.json())).toEqual(['active_count']);
  expect((await request.get('/api/v1/qa/bugs')).status()).toBe(401); // tanpa sesi
  await page.request.post('/api/v1/qa/reset'); // pulihkan jam
});
