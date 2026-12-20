import { useEffect, useRef } from 'react';
import Image from 'next/image';
import { Banknote, ChevronLeft, ChevronRight, ClockAlert, Printer, ReceiptText, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fullName, initials } from '@/lib/format';
import { deductions, formatPayday, pesos, reviewDates, reviewReason, type PayPeriod, type Payslip } from '@/lib/payroll';
import { cn } from '@/lib/utils';
import styles from './payroll.module.css';

export function AdditionalPay({ amount }: { amount: number }) {
  return amount > 0 ? <span className="text-[#15803d]">+{pesos(amount)}</span> : pesos(amount);
}

type PayLine = [name: string, amount: number, kind?: 'extra'];

function PayLines({ lines, subtract = false }: { lines: PayLine[]; subtract?: boolean }) {
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2">
      {lines.map(([name, amount, kind]) => (
        <div key={name} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className={cn('text-right font-medium', subtract && amount > 0 && 'text-destructive')}>
            {kind === 'extra' ? <AdditionalPay amount={amount} /> : pesos(subtract && amount ? -amount : amount)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ReviewNotice({ row, period }: { row: Payslip; period: PayPeriod }) {
  if (!row.reviewDays) return null;
  const dates = reviewDates(row, period);
  return (
    <section aria-labelledby="review-heading" className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-950 sm:px-4 print:text-foreground">
      <ClockAlert aria-hidden="true" className="size-5 shrink-0 text-amber-800" />
      <div>
        <h3 id="review-heading" className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
          HR review needed
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-950 print:border">{reviewReason(row.reviewDays)}</span>
        </h3>
        {dates.length > 0 && (
          <ul aria-label="Affected shifts" className="mt-1 flex flex-wrap gap-1.5">
            {dates.map(({ date, label }) => (
              <li key={date} className="rounded border border-amber-200 bg-white px-2 py-0.5 text-xs font-medium">
                <time dateTime={date}>{label}</time>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1 text-[13px] leading-5 sm:text-sm">
          Check the attendance logs and leave records. A day is flagged for a missing clock-out, more than one log, or a log on
          approved leave. For a missing clock-out, payroll counts time up to the scheduled shift end.
        </p>
      </div>
    </section>
  );
}

function Attendance({ row }: { row: Payslip }) {
  const items = [
    ['Hours worked', Math.floor(row.workedMinutes / 60) + 'h ' + row.workedMinutes % 60 + 'm'],
    ['Late', row.lateMinutes + ' min'], ['Undertime', row.undertimeMinutes + ' min'],
    ['Absent days', row.absentDays], ['Paid overtime', row.overtimeMinutes + ' min'],
    ['Night work', row.nightMinutes + ' min'], ['Holiday work', row.holidayMinutes + ' min'],
  ];

  return (
    <section aria-label="Attendance" className="rounded-xl bg-muted px-4 py-3">
      <h3 className="mb-3 hidden font-semibold text-brand-deep print:block">Attendance</h3>
      <dl className="grid grid-cols-2 gap-y-2.5 min-[380px]:grid-cols-3 md:grid-cols-7 md:divide-x md:divide-brand-teal/15 md:text-center print:grid-cols-3 print:divide-x-0 print:text-left">
        {items.map(([label, value], index) => (
          <div key={label} className={index === 0 ? styles.hoursWorked : undefined}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 font-semibold text-brand-deep">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

interface PayslipDialogProps {
  rows: Payslip[];
  index: number;
  period: PayPeriod;
  onSelect: (index: number) => void;
  onClose: () => void;
}

export function PayslipDialog({ rows, index, period, onSelect, onClose }: PayslipDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const row = rows[index];
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const heading = 'mb-3 flex items-center gap-2 font-semibold text-brand-deep';
  const subtotal = 'mt-4 flex justify-between gap-2 border-t pt-3 font-semibold text-brand-deep';

  return (
    <dialog
      id="payslip" ref={dialog} aria-labelledby="payslip-heading" aria-describedby={row.reviewDays ? 'payslip-person review-heading' : 'payslip-person'}
      closedby="any" onClose={onClose}
      className={cn(styles.payslip, 'fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-[52rem] overflow-hidden rounded-2xl bg-card text-sm text-foreground tabular-nums shadow-2xl backdrop:bg-brand-deep/45 backdrop:backdrop-blur-[2px] open:flex open:flex-col')}
    >
      <header className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5 sm:px-6 sm:py-3 print:hidden">
        <div className="mr-auto sm:flex sm:items-center">
          <h2 id="payslip-heading" className="text-lg font-semibold tracking-tight text-brand-deep">Payslip details</h2>
          <p className="text-xs text-muted-foreground sm:ml-4 sm:border-l sm:pl-4 sm:text-sm">{period.label}</p>
        </div>
        <Button type="button" variant="outline" aria-label="Print payslip" title="Print payslip"
          className="h-10 cursor-pointer rounded-lg border-brand-teal/25 bg-card text-brand-teal max-sm:w-10 max-sm:px-0"
          onClick={() => window.print()}>
          <Printer aria-hidden="true" /><span className="hidden sm:inline">Print payslip</span>
        </Button>
        <Button variant="ghost" size="icon" aria-label="Close payslip" onClick={() => dialog.current?.close()}
          className="size-10 cursor-pointer rounded-full text-brand-deep">
          <X className="size-5" />
        </Button>
      </header>

      <header className="hidden items-center justify-between gap-4 border-b-2 border-brand-teal pb-5 print:flex">
        <div className="flex items-center gap-3">
          <Image src="/icon.svg" width={42} height={42} unoptimized loading="eager" alt="" />
          <div>
            <p className="font-semibold text-brand-deep">Kalinaw Support Services, Inc.</p>
            <p className="text-xl font-semibold">Employee payslip</p>
          </div>
        </div>
        <div className="text-right">
          <p className="font-semibold">{period.label}</p>
          <p className="mt-1 text-sm capitalize">{period.status} · Payday {formatPayday(period)}</p>
        </div>
      </header>

      <div key={row.employeeNo} className="min-h-0 overflow-y-auto overscroll-contain print:overflow-visible">
        <div className="flex flex-wrap items-center justify-between gap-4 bg-linear-to-r from-brand-teal to-brand-deep px-4 py-4 text-white sm:px-6 sm:py-5 print:bg-none print:px-0 print:text-brand-deep">
          <div className="flex items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-brand-mint font-semibold text-brand-ink sm:size-12 print:hidden" aria-hidden="true">
              {initials(row)}
            </span>
            <div id="payslip-person" className="wrap-anywhere">
              <div className="flex flex-wrap items-center gap-x-3">
                <h3 className="text-lg font-semibold tracking-tight sm:text-xl">{fullName(row)}</h3>
                <span className="text-xs text-brand-foreground print:text-muted-foreground">{row.employeeNo}</span>
              </div>
              <p className="text-xs text-brand-foreground sm:text-sm print:text-muted-foreground">{row.position} · {row.team}</p>
            </div>
          </div>
          <div className="flex w-full items-center justify-between border-t border-white/20 pt-2 sm:block sm:w-auto sm:border-0 sm:pt-0 sm:text-right">
            <p className="text-sm font-medium text-brand-foreground print:text-brand-deep">Net pay</p>
            <p className="text-2xl font-semibold tracking-tight text-brand-mint sm:text-3xl print:text-brand-teal">{pesos(row.netPay)}</p>
          </div>
        </div>

        <div className="space-y-4 p-3 sm:space-y-5 sm:p-6 print:space-y-5 print:p-0">
          <ReviewNotice row={row} period={period} />
          <Attendance row={row} />
          <div className="grid gap-5 md:grid-cols-2 md:gap-0 md:divide-x print:grid-cols-2 print:gap-0 print:divide-x">
            <section className="md:pr-6 print:pr-5">
              <h3 className={heading}><Banknote aria-hidden="true" className="size-5 text-brand-teal" />Earnings</h3>
              <PayLines lines={[
                ['Basic pay', row.basicPay], ['Overtime pay', row.overtimePay, 'extra'],
                ['Night premium', row.nightPremium, 'extra'], ['Holiday pay', row.holidayPay, 'extra'],
              ]} />
              <h4 className="mt-4 mb-2 font-semibold text-brand-deep">Attendance deductions</h4>
              <PayLines subtract lines={[
                ['Late and undertime', row.lateUndertimeDeduction], ['Absence', row.absenceDeduction],
              ]} />
              {row.deductibleMinutes !== row.lateMinutes + row.undertimeMinutes && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Deducted for {row.deductibleMinutes} min of scheduled paid time missed. Late and undertime above compare clock times
                  with the shift, so they can differ.
                </p>
              )}
              <p className={subtotal}>Gross pay <span>{pesos(row.grossPay)}</span></p>
            </section>
            <section className="md:pl-6 print:pl-5">
              <h3 className={heading}><ReceiptText aria-hidden="true" className="size-5 text-brand-teal" />Contributions and tax</h3>
              <PayLines subtract lines={[
                ['SSS', row.sss], ['PhilHealth', row.philhealth], ['Pag-IBIG', row.pagibig], ['Withholding tax', row.withholdingTax],
              ]} />
              <h4 className="mt-4 mb-2 font-semibold text-brand-deep">Pay summary</h4>
              <PayLines lines={[['Gross pay', row.grossPay], ['Deductions from gross', -deductions(row) || 0]]} />
              <p className={cn(subtotal, 'text-brand-teal')}>Net pay <span>{pesos(row.netPay)}</span></p>
            </section>
          </div>
        </div>
      </div>

      {rows.length > 1 && (
        <footer className="flex shrink-0 items-center justify-between gap-2 border-t bg-background px-3 py-2 sm:px-6 sm:py-3 print:hidden">
          <Button variant="outline" size="sm" className="h-10 min-w-10 cursor-pointer bg-card" disabled={index === 0}
            aria-label="Previous payslip" onClick={() => onSelect(index - 1)}>
            <ChevronLeft /><span className="hidden sm:inline">Previous</span>
          </Button>
          <p aria-live="polite" aria-atomic="true" className="text-xs font-medium text-muted-foreground sm:text-sm">
            <span className="sr-only">{fullName(row)}, </span>Payslip {index + 1} of {rows.length}
          </p>
          <Button variant="outline" size="sm" className="h-10 min-w-10 cursor-pointer bg-card" disabled={index === rows.length - 1}
            aria-label="Next payslip" onClick={() => onSelect(index + 1)}>
            <span className="hidden sm:inline">Next</span><ChevronRight />
          </Button>
        </footer>
      )}
    </dialog>
  );
}
