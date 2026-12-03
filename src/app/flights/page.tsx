import { cookies } from 'next/headers';
import { FlightsClient } from './flights-client';

export default async function FlightsPage() {
  const currency = (await cookies()).get('currency')?.value ?? 'IDR';
  return <FlightsClient currency={currency} />;
}
