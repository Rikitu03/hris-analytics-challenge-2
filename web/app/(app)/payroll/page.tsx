import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getViewer } from '@/lib/page-data';
import { canViewPayroll } from '@/lib/payroll';
import { loadPayroll } from '@/lib/payroll-data';
import { LoadFailure } from '../load-failure';
import { Payroll } from './payroll';

type Params = { period?: string | string[] };

export default async function PayrollPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { period: id } = await searchParams;
  const [viewer, payroll] = await Promise.all([getViewer(), loadPayroll(id)]);
  if (payroll.status === 'expired') redirect('/login?expired=1');
  if (payroll.status === 'forbidden' || (viewer && !canViewPayroll(viewer.role))) redirect('/employees');
  if (!viewer?.employee || payroll.status === 'unavailable') return <LoadFailure />;

  if (payroll.status === 'no-periods' || payroll.status === 'unknown-period') {
    const empty = payroll.status === 'no-periods';
    return (
      <div className="rounded-xl border bg-card p-8 text-center">
        <h1 className="mb-3 font-semibold">{empty ? 'No pay periods yet' : 'Pay period unavailable'}</h1>
        {empty
          ? <p className="text-sm text-muted-foreground">Payroll appears here once a pay period is added.</p>
          : <Link href="/payroll" className="text-primary underline">View latest period</Link>}
      </div>
    );
  }
  const { periods, period } = payroll;
  return payroll.status === 'incomplete'
    ? <Payroll key={period.id} periods={periods} period={period} rows={[]} problem={payroll.message} />
    : <Payroll key={period.id} periods={periods} period={period} rows={payroll.rows} />;
}
