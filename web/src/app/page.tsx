import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';

export default async function Home() {
  const session = await getSession();
  if (!session) redirect('/login');
  if (session.user.mustChangePassword) redirect('/change-password');
  if (session.tenantId) redirect('/dashboard');
  redirect(session.user.isPlatformAdmin ? '/platform' : '/select-tenant');
}
