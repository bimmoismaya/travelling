import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getSession } from './auth';

/** Halaman admin: bukan admin dialihkan ke beranda (FR-AD3). */
export async function requireAdminPage(): Promise<void> {
  const cookie = (await headers()).get('cookie') ?? '';
  const { session } = await getSession(new Request('http://local', { headers: { cookie } }));
  if (session?.role !== 'admin') redirect('/');
}
