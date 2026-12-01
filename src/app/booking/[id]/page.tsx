import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { ctxOf } from '@/lib/access';
import { now } from '@/lib/clock';
import { getBooking } from '@/lib/domain/bookings';
import { BookingClient } from './booking-client';

export const dynamic = 'force-dynamic';

export default async function BookingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const cookie = (await headers()).get('cookie') ?? '';
  const { ctx } = await ctxOf(new Request('http://local', { headers: { cookie } }));
  const booking = await getBooking(id, ctx).catch(() => null);
  if (!booking) notFound();
  return <BookingClient initial={booking} serverNow={(await now()).toISOString()} />;
}
