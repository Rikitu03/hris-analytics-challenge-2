import { Router, type NextFunction, type Request, type Response } from 'express';
import { prisma } from '../db.js';
import { currentUser, requireAuth } from '../lib/auth.js';
import { listPayPeriods } from '../payroll/periods.js';
import { payPreview } from '../payroll/preview.js';
import { MissingShiftAssignmentError, payPeriodSummary } from '../payroll/summary.js';

export const payrollRouter = Router();

/** Pay data must not be stored by browsers or shared caches, including error responses. */
function noStore(_req: Request, res: Response, next: NextFunction) {
  res.set('Cache-Control', 'private, no-store');
  next();
}

/**
 * The signed-in user as stored now, or `null` if the user is missing or
 * deactivated. The token's role and employee may be stale, so both are re-read.
 */
async function activeUser(res: Response): Promise<{ role: string; employeeId: number } | null> {
  const user = await prisma.user.findUnique({
    where: { id: currentUser(res).userId },
    select: { role: true, isActive: true, employeeId: true },
  });
  return user?.isActive ? { role: user.role, employeeId: user.employeeId } : null;
}

const canSeeAllPay = (role: string) => role === 'hr' || role === 'admin';

/** Sends 409 for missing shift assignments and returns true; otherwise returns false. */
function sentMissingShift(res: Response, error: unknown): boolean {
  if (!(error instanceof MissingShiftAssignmentError)) return false;
  res.status(409).json({ error: error.message, employeesWithoutShift: error.employeeNos, uncoveredDates: error.uncoveredDates });
  return true;
}

/** A positive whole number written in plain digits, e.g. `9`. Anything else is `null`. */
function positiveId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

payrollRouter.get('/payroll/preview', noStore, requireAuth, async (req, res) => {
  const employeeId = Number(req.query.employeeId);
  const periodId = Number(req.query.periodId);
  if (!Number.isInteger(employeeId) || !Number.isInteger(periodId)) {
    res.status(400).json({ error: 'Use /payroll/preview?employeeId=<id>&periodId=<id>' });
    return;
  }
  // An active user may see their own pay (by the stored employee, not the token's).
  // Anyone else's needs an active HR or admin user.
  const user = await activeUser(res);
  if (!user || (user.employeeId !== employeeId && !canSeeAllPay(user.role))) {
    res.status(403).json({ error: 'You can only see your own pay.' });
    return;
  }
  let preview;
  try {
    preview = await payPreview(employeeId, periodId);
  } catch (error) {
    if (sentMissingShift(res, error)) return;
    throw error;
  }
  if (!preview) {
    res.status(404).json({ error: 'Employee or pay period not found.' });
    return;
  }
  res.json(preview);
});

/** Every eligible employee's pay for one period. Active HR and admin users only. */
payrollRouter.get('/payroll/summary', noStore, requireAuth, async (req, res) => {
  const periodId = positiveId(req.query.periodId);
  if (periodId === null) {
    res.status(400).json({ error: 'Use /payroll/summary?periodId=<id> with a positive whole number.' });
    return;
  }
  const user = await activeUser(res);
  if (!user || !canSeeAllPay(user.role)) {
    res.status(403).json({ error: 'Only HR and admins can see the pay summary.' });
    return;
  }
  let summary;
  try {
    summary = await payPeriodSummary(periodId);
  } catch (error) {
    if (sentMissingShift(res, error)) return;
    throw error;
  }
  if (!summary) {
    res.status(404).json({ error: 'Pay period not found.' });
    return;
  }
  res.json(summary);
});

/** The pay periods, newest first, for the period picker. Active HR and admin users only. */
payrollRouter.get('/payroll/periods', noStore, requireAuth, async (_req, res) => {
  const user = await activeUser(res);
  if (!user || !canSeeAllPay(user.role)) {
    res.status(403).json({ error: 'Only HR and admins can see the pay periods.' });
    return;
  }
  res.json({ data: await listPayPeriods() });
});
