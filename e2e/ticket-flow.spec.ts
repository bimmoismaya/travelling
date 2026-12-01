import { existsSync } from 'node:fs';
import pg from 'pg';
import { expect, test } from '@playwright/test';

if (existsSync('.env')) process.loadEnvFile('.env');
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const EMAIL = 'tester@example.com';

let chain: string[];
test.beforeAll(async () => {
  const r = await db.query(
    `SELECT f1.id AS a, f2.id AS b FROM flights f1
     JOIN airports h ON h.id = f1.destination_id AND h.is_hub
     JOIN flights f2 ON f2.origin_id = f1.destination_id AND f2.cabin = f1.cabin
       AND f2.depart_at BETWEEN f1.arrive_at + interval '60 min' AND f1.arrive_at + interval '480 min'
       AND f2.destination_id <> f1.origin_id
     WHERE f1.cabin = 'economy' AND f1.depart_at > now() + interval '5 days' ORDER BY f1.depart_at, f1.id LIMIT 1`,
  );
  chain = [r.rows[0].a, r.rows[0].b];
});
test.afterAll(async () => {
  await db.query('TRUNCATE booking_status_history, audit_logs, payments, passengers, booking_segments, bookings');
  await db.query('UPDATE flights SET seats_left = seats_total WHERE seats_left <> seats_total');
  await db.end();
});

test('transit, metode card, e-ticket, refund, lalu akses guest lewat /manage (AC-5, AC-13, AC-19)', async ({ page, browser }) => {
  // Pesanan dibuat lewat API supaya tes ini fokus pada halaman pesanan, tiket, dan refund.
  const body = { itineraries: [{ trip: 'outbound', flight_ids: chain }], passengers: { adult: 1, child: 0, infant: 0 }, currency: 'USD' };
  const q = await (await page.request.post('/api/v1/flights/quote', { data: body })).json();
  const created = await page.request.post('/api/v1/bookings', { data: { ...body, quoted_total: q.total } });
  expect(created.status()).toBe(201);
  const { id, pnr } = await created.json();

  await page.goto(`/booking/${id}`);
  await expect(page.getByTestId('layover-2')).toBeVisible(); // lama transit tampil (FR-B7)
  await page.getByTestId('contact-email').fill(EMAIL);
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
  await page.getByTestId('method-card-radio').check();
  await page.getByTestId('pay-button').click();
  await expect(page.getByTestId('booking-status')).toHaveText('TICKETED');

  await page.getByTestId('view-ticket').click();
  await expect(page.getByTestId('ticket-watermark')).toHaveText('TEST ONLY');
  await expect(page.getByTestId('ticket-pnr')).toHaveText(pnr);
  await expect(page.getByTestId('ticket-segment-1')).toBeVisible();
  await expect(page.getByTestId('ticket-segment-2')).toBeVisible();
  await expect(page.getByTestId('ticket-layover-2')).toBeVisible();
  await expect(page.getByTestId('ticket-method')).toHaveText('card');
  await expect(page.getByTestId('ticket-surcharge')).not.toHaveText(/^\D*0[.,]00$/); // biaya kartu > 0
  await expect(page.getByTestId('ticket-number-0')).toContainText('999');
  await expect(page.getByTestId('ticket-passport-0')).toHaveText('****4567');
  await expect(page.getByTestId('ticket-departed')).toHaveCount(0);

  await page.goto(`/booking/${id}`);
  await page.getByTestId('refund-reason').fill('Perjalanan dibatalkan');
  await page.getByTestId('refund-submit').click();
  await expect(page.getByTestId('booking-status')).toHaveText('REFUND_REQUESTED');
  await expect(page.getByTestId('refund-info')).toContainText('100%');

  // Akses guest di browser lain: PNR + email benar membuka pesanan, salah menampilkan pesan generik.
  const ctx = await browser.newContext();
  const other = await ctx.newPage();
  await other.goto(`/booking/${id}`);
  await expect(other.getByText('404')).toBeVisible();
  await other.goto('/manage');
  await other.getByTestId('manage-pnr').fill(pnr);
  await other.getByTestId('manage-email').fill('salah@example.com');
  await other.getByTestId('manage-submit').click();
  await expect(other.getByTestId('manage-error')).toBeVisible();
  await other.getByTestId('manage-email').fill(EMAIL.toUpperCase());
  await other.getByTestId('manage-submit').click();
  await expect(other).toHaveURL(new RegExp(`/booking/${id}`));
  await expect(other.getByTestId('booking-pnr')).toHaveText(pnr);
  await ctx.close();
});
