import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/lib/db';
import { pay, requestRefund, ticketView } from '../src/lib/domain/bookings';
import { book, chains, clean, contact, ensureSeed, fillPassengers, guest, setOffset, withAccess } from './helpers';

beforeAll(ensureSeed);
beforeEach(clean);
afterAll(clean);

describe('e-ticket (FR-T)', () => {
  it('PENDING: INVALID_STATE; TICKETED: semua segmen + transit + harga + metode; paspor dimasking', async () => {
    const [chain] = await chains(1);
    const g = guest();
    const bk = await book(chain, g);
    const c = withAccess(g, bk.id);
    await expect(ticketView(bk.id, c)).rejects.toMatchObject({ code: 'INVALID_STATE' });

    await fillPassengers(bk.id, c);
    await pay(bk.id, 'card', c);
    const t = await ticketView(bk.id, c);
    expect(t.watermark).toBe('TEST ONLY');
    expect(t.segments).toHaveLength(2);
    expect(t.segments[1].layover_min).toBeGreaterThanOrEqual(60);
    expect(t.payment_method).toBe('card');
    expect(t.surcharge_amount.amount).toBeGreaterThan(0);
    expect(t.total_paid.amount).toBe(t.price.total.amount + t.surcharge_amount.amount);
    expect(t.passengers[0].ticket_number).toMatch(/^999\d{10}$/);
    expect(t.passengers[0].passport_masked).toMatch(/^\*{4}\d{4}$/);
    expect(JSON.stringify(t)).not.toContain('X123450');
    expect(contact.email).toBeTruthy();
  });

  it('REFUND_REQUESTED tetap tampil; pesanan orang lain 404; has_departed dari jam + jadwal, bukan status', async () => {
    const [chain] = await chains(1);
    const g = guest();
    const bk = await book(chain, g);
    const c = withAccess(g, bk.id);
    await fillPassengers(bk.id, c);
    await pay(bk.id, 'platform_balance', c);
    expect((await ticketView(bk.id, c)).has_departed).toBe(false);
    await requestRefund(bk.id, 'x', c);
    expect((await ticketView(bk.id, c)).status).toBe('REFUND_REQUESTED');
    await expect(ticketView(bk.id, guest())).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const dep = Date.parse((await pool().query('SELECT flight_snapshot FROM booking_segments WHERE booking_id = $1 AND position = 1', [bk.id])).rows[0].flight_snapshot.depart_at);
    await setOffset(Math.ceil((dep - Date.now()) / 60000) + 5);
    expect((await ticketView(bk.id, c)).has_departed).toBe(true);
  });
});
