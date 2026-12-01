import { requireAdminPage } from '@/lib/admin-guard';
import { AdminList } from './admin-list';

export const dynamic = 'force-dynamic';

export default async function Page() {
  await requireAdminPage();
  return <AdminList />;
}
