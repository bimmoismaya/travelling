import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import pg from 'pg';
import { expect, test, type Page } from '@playwright/test';

if (existsSync('.env')) process.loadEnvFile('.env');
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
test.afterAll(async () => {
  await db.query('TRUNCATE booking_status_history, audit_logs, payments, passengers, booking_segments, bookings');
  await db.query('UPDATE flights SET seats_left = seats_total WHERE seats_left <> seats_total');
  await db.end();
});

// Aksesibilitas dasar: axe (WCAG 2.0/2.1 A dan AA) dan tanpa scroll horizontal di lebar 360 px.
const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
test.use({ viewport: { width: 360, height: 740 } });

// Watermark "TEST ONLY" sengaja pudar dan dekoratif (aria-hidden): dikecualikan dari cek kontras.
async function audit(page: Page, label: string) {
  await page.addScriptTag({ path: axePath });
  const res = await page.evaluate(async () => {
    // @ts-expect-error axe disuntikkan lewat addScriptTag
    const r = await axe.run({ exclude: [['[data-testid="ticket-watermark"]']] }, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
    return r.violations.map((v: { id: string; nodes: { target: string[] }[] }) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  });
  expect(res, `${label}: pelanggaran axe`).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${label}: scroll horizontal`).toBeLessThanOrEqual(0);
}

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('auth-email').fill(email);
  await page.getByTestId('auth-password').fill('Test1234!');
  await page.getByTestId('auth-submit').click();
  await expect(page).toHaveURL(/\/account\/bookings/);
}

test('halaman publik', async ({ page }) => {
  for (const path of ['/flights', '/login', '/register', '/manage', '/help', '/halaman-tidak-ada']) {
    await page.goto(path);
    await audit(page, path);
  }
});

test('hasil pencarian transit, pesanan, e-ticket, akun, dan halaman admin', async ({ page }) => {
  const r = await db.query(
    `SELECT f1.id AS a, f2.id AS b, o.iata AS o, d.iata AS d, to_char(f1.depart_at, 'YYYY-MM-DD') AS day
     FROM flights f1
     JOIN airports h ON h.id = f1.destination_id AND h.is_hub
     JOIN flights f2 ON f2.origin_id = f1.destination_id AND f2.cabin = f1.cabin
       AND f2.depart_at BETWEEN f1.arrive_at + interval '60 min' AND f1.arrive_at + interval '480 min'
       AND f2.destination_id <> f1.origin_id
     JOIN airports o ON o.id = f1.origin_id JOIN airports d ON d.id = f2.destination_id
     WHERE f1.cabin = 'economy' AND f1.depart_at > now() + interval '5 days' ORDER BY f1.depart_at, f1.id LIMIT 1`,
  );
  const c = r.rows[0];
  await page.goto(`/flights?from=${c.o}&to=${c.d}&date=${c.day}&adult=1&child=0&infant=0&cabin=economy`);
  await expect(page.getByTestId('results-count')).toBeVisible();
  await audit(page, 'hasil pencarian');

  const body = { itineraries: [{ trip: 'outbound', flight_ids: [c.a, c.b] }], passengers: { adult: 1, child: 0, infant: 0 }, currency: 'USD' };
  const q = await (await page.request.post('/api/v1/flights/quote', { data: body })).json();
  const { id } = await (await page.request.post('/api/v1/bookings', { data: { ...body, quoted_total: q.total } })).json();
  await page.goto(`/booking/${id}`);
  await expect(page.getByTestId('booking-status')).toBeVisible();
  await audit(page, 'pesanan PENDING');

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
  await page.getByTestId('pay-button').click();
  await expect(page.getByTestId('booking-status')).toHaveText('TICKETED');
  await audit(page, 'pesanan TICKETED');
  await page.goto(`/booking/${id}/ticket`);
  await expect(page.getByTestId('ticket-watermark')).toBeVisible();
  await audit(page, 'e-ticket');

  // Satu login admin saja: pembatas laju login 5/menit per IP berlaku di semua spec.
  await login(page, 'admin@test.local');
  await audit(page, '/account/bookings');
  for (const path of ['/admin/bookings', '/admin/qa', `/admin/bookings/${id}`]) {
    await page.goto(path);
    await audit(page, path);
  }
});

test('keyboard: login hanya dengan Tab dan Enter, fokus terlihat', async ({ page }) => {
  await page.goto('/login');
  await page.getByTestId('auth-email').focus();
  await page.keyboard.type('user@test.local');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Test1234!');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
  expect(outline).not.toBe('none'); // fokus tidak dihilangkan
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/account\/bookings/);
});
