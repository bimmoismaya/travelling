import { requireAdminPage } from '@/lib/admin-guard';
import { AdminDetail } from './admin-detail';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  return <AdminDetail id={(await params).id} />;
}
