import { existsSync } from 'node:fs';
import pg from 'pg';
import { expect, test } from '@playwright/test';

if (existsSync('.env')) process.loadEnvFile('.env');
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

let pair: { o: string; d: string; date: string };
test.beforeAll(async () => {
  const r = await db.query(`SELECT o.iata AS o, d.iata AS d, to_char(f.depart_at AT TIME ZONE o.tz, 'YYYY-MM-DD') AS date
    FROM flights f JOIN airports o ON o.id = f.origin_id JOIN airports d ON d.id = f.destination_id
    WHERE f.cabin = 'economy' AND f.depart_at > now() + interval '5 days' ORDER BY f.depart_at LIMIT 1`);
  pair = r.rows[0];
});
test.afterAll(async () => {
  await db.query('TRUNCATE booking_status_history, audit_logs, payments, passengers, booking_segments, bookings');
  await db.query('UPDATE flights SET seats_left = seats_total WHERE seats_left <> seats_total');
  await db.end();
});

test('cari, pilih itinerary, isi penumpang, pilih metode, bayar', async ({ page }) => {
  await page.goto('/flights');
  await expect(page.getByTestId('sandbox-banner')).toBeVisible();
  await page.getByTestId('search-from').fill(pair.o);
  await page.getByTestId('search-to').fill(pair.d);
  await page.getByTestId('search-date').fill(pair.date);
  await page.getByTestId('search-submit').click();

  await expect(page).toHaveURL(new RegExp(`from=${pair.o}&to=${pair.d}`)); // FR-S11
  await expect(page.getByTestId('itinerary-0')).toBeVisible();
  await expect(page.getByTestId('itinerary-0-price-from')).toBeVisible();
  await expect(page.getByTestId('segment-0-0')).toContainText(pair.o);

  await page.getByTestId('sort-select').selectOption('fastest');
  await expect(page).toHaveURL(/sort=fastest/);
  await page.getByTestId('itinerary-0-select').click();
  await expect(page.getByTestId('quote-summary')).toBeVisible();
  await page.getByTestId('quote-continue').click();

  await expect(page).toHaveURL(/\/booking\/[0-9a-f-]{36}/);
  await expect(page.getByTestId('booking-status')).toHaveText('PENDING');
  await expect(page.getByTestId('hold-countdown')).toBeVisible();
  await expect(page.getByTestId('pay-button')).toBeDisabled(); // data belum lengkap (FR-P2)

  await page.getByTestId('contact-email').fill('tester@example.com');
  await page.getByTestId('contact-phone').fill('+628123456789');
  await page.getByTestId('passenger-0-first-name').fill('Budi');
  await page.getByTestId('passenger-0-last-name').fill('Santoso');
  await page.getByTestId('passenger-0-dob').fill('1990-05-12');
  await page.getByTestId('passenger-0-nationality').fill('ID');
  if (await page.getByTestId('passenger-0-passport-number').isVisible()) {
    await page.getByTestId('passenger-0-passport-number').fill('X1234567');
    await page.getByTestId('passenger-0-passport-expires').fill('2045-01-01');
    await page.getByTestId('passenger-0-passport-country').fill('ID');
  }
  await page.getByTestId('passengers-save').click();
  await expect(page.getByTestId('passengers-saved')).toBeVisible();

  const total = await page.getByTestId('price-total').textContent();
  await expect(page.getByTestId('price-total-to-pay')).toHaveText(total!); // saldo platform tanpa biaya
  await page.getByTestId('method-card-radio').check();
  await expect(page.getByTestId('price-total-to-pay')).not.toHaveText(total!); // biaya metode tanpa muat ulang (FR-U8)
  await expect(page.getByTestId('pay-button')).toBeEnabled();

  await page.getByTestId('pay-button').click();
  await expect(page.getByTestId('booking-status')).toHaveText('TICKETED');
  await expect(page.getByTestId('ticket-number-1')).toContainText('999');
  await expect(page.getByTestId('pay-button')).toHaveCount(0);
});

test('tanggal di luar jendela: pesan jadwal tersedia; asal = tujuan: error', async ({ page }) => {
  const far = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  await page.goto(`/flights?from=${pair.o}&to=${pair.d}&date=${far}&adult=1&child=0&infant=0&cabin=economy`);
  await expect(page.getByTestId('schedule-window-message')).toContainText('Jadwal tersedia dari'); // FR-S10
  await page.goto(`/flights?from=${pair.o}&to=${pair.o}&date=${pair.date}&adult=1&child=0&infant=0&cabin=economy`);
  await expect(page.getByTestId('error-message')).toBeVisible();
});
