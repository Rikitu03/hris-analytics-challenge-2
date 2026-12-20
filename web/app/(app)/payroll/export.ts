'use server';

import { redirect } from 'next/navigation';
import { loadPayroll } from '@/lib/payroll-data';
import { payrollCsv } from '@/lib/payroll-export';
import { clearSession } from '@/lib/session';

/** The API checks the caller's current role on every request, so a role change applies here too. */
export async function exportPayroll(periodId: number) {
  if (!Number.isSafeInteger(periodId) || periodId < 1) return { error: 'Select a valid pay period.' };
  const payroll = await loadPayroll(String(periodId));
  switch (payroll.status) {
    case 'expired':
      // Server action redirects can render sign-in without a separate browser GET.
      await clearSession();
      return redirect('/login?expired=1');
    case 'forbidden':
      return { error: 'Only HR and admins can export payroll.' };
    case 'no-periods':
    case 'unknown-period':
      return { error: 'Select a valid pay period.' };
    case 'incomplete':
      return { error: payroll.message };
    case 'unavailable':
      return { error: 'Could not export payroll. Please try again.' };
  }
  const { period, rows } = payroll;
  if (!rows.length) return { error: 'No payroll records for this period.' };
  return {
    filename: 'payroll_' + period.start + '_to_' + period.end + '.csv',
    csv: payrollCsv(period, rows),
  };
}
