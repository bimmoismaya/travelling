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
  await db.end();
});

test('error quote tidak menempel setelah query pencarian berubah', async ({ page }) => {
  // Respons error ditiru di jaringan; tidak ada pesanan atau kursi yang berubah.
  await page.route('**/api/v1/flights/quote', (route) =>
    route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SOLD_OUT', message: 'habis', details: {}, request_id: 'e2e' }) }),
  );
  await page.goto(`/flights?from=${pair.o}&to=${pair.d}&date=${pair.date}&adult=1&child=0&infant=0&cabin=economy`);
  await expect(page.getByTestId('itinerary-0')).toBeVisible();

  await page.getByTestId('itinerary-0-select').click();
  await expect(page.getByTestId('error-message')).toBeVisible();

  await page.getByTestId('sort-select').selectOption('fastest');
  await expect(page).toHaveURL(/sort=fastest/);
  await expect(page.getByTestId('itinerary-0')).toBeVisible();
  await expect(page.getByTestId('error-message')).toHaveCount(0);
});
