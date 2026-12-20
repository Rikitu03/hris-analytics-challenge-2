import { prisma } from '../db.js';
import { dayKey } from '../lib/dates.js';

export interface PayPeriodListItem {
  id: number;
  startDate: string;
  endDate: string;
  payDate: string;
  status: string;
}

/** Every pay period, newest start date first (id breaks ties), in one query. */
export async function listPayPeriods(): Promise<PayPeriodListItem[]> {
  const rows = await prisma.payPeriod.findMany({
    select: { id: true, startDate: true, endDate: true, payDate: true, status: true },
    orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
  });
  return rows.map((r) => ({
    id: r.id,
    startDate: dayKey(r.startDate),
    endDate: dayKey(r.endDate),
    payDate: dayKey(r.payDate),
    status: r.status,
  }));
}
