'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Popover } from '@base-ui/react/popover';
import {
  Banknote, CalendarDays, ChevronDown, ClockAlert, Download, Info, LoaderCircle, ReceiptText, Search, UsersRound, Wallet,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Pagination } from '@/components/ui/pagination';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { EMPLOYEE_PAGE_SIZES, resolveEmployeePageSize } from '@/lib/employee-directory';
import {
  formatPayday, payrollTotals, payrollView, pesos, type PayPeriod, type PayrollFilters, type Payslip,
} from '@/lib/payroll';
import { cn } from '@/lib/utils';
import { LoadFailure } from '../load-failure';
import { exportPayroll } from './export';
import { PayrollTable } from './payroll-table';
import styles from './payroll.module.css';

const initial: PayrollFilters = { search: '', team: '', position: '', review: false, page: 1, pageSize: 10 };

function Summary({ rows }: { rows: Payslip[] }) {
  const totals = payrollTotals(rows);
  const cards = [
    { label: 'Employees', value: rows.length, icon: UsersRound },
    { label: 'Gross pay', value: pesos(totals.grossPay), icon: Banknote },
    { label: 'Deductions', value: pesos(totals.deductions), icon: ReceiptText },
    { label: 'Net pay', value: pesos(totals.netPay), icon: Wallet },
  ];
  return (
    <dl className="grid shrink-0 grid-cols-2 gap-2 @2xl:grid-cols-4 @4xl:gap-4" aria-label="Full period totals">
      {cards.map(({ label, value, icon: Icon }) => (
        <div key={label} className="rounded-xl border border-brand-teal bg-linear-to-r from-brand-teal to-brand-deep px-3 py-2 text-white shadow-sm @lg:py-3 @4xl:px-5 @4xl:py-4">
          <dt className="flex items-center gap-2 text-xs font-medium @lg:text-sm">
            <Icon aria-hidden="true" className="size-4 text-brand-mint" />
            {label}
          </dt>
          <dd className="mt-1 text-sm font-semibold tracking-tight tabular-nums @xs:text-base @lg:text-lg @4xl:text-2xl">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ExportButton({ period, disabled }: { period: PayPeriod; disabled: boolean }) {
  const [exporting, startExport] = useTransition();
  const [error, setError] = useState('');
  function download() {
    setError('');
    startExport(async () => {
      try {
        const result = await exportPayroll(period.id);
        if (result.csv === undefined) return setError(result.error);
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([result.csv], { type: 'text/csv;charset=utf-8' }));
        link.download = result.filename;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      } catch {
        setError('Export failed. Please try again.');
      }
    });
  }
  return (
    <div className="text-right @min-[45rem]:pt-5">
      <Button onClick={download} disabled={disabled || exporting} aria-busy={exporting} size="lg"
        title="Download all employees for this period" className="cursor-pointer rounded-lg bg-brand-teal font-semibold text-white hover:bg-brand-deep @min-[45rem]:h-11">
        {exporting ? <LoaderCircle className="motion-safe:animate-spin" /> : <Download />}
        Export CSV
      </Button>
      {error && <p role="alert" className="mt-1 max-w-52 text-xs text-destructive">{error}</p>}
    </div>
  );
}

function PeriodDetails({ period }: { period: PayPeriod }) {
  const open = period.status === 'open';

  return (
    <dl className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 @3xl:gap-x-6">
      <div>
        <dt className="text-xs font-semibold text-muted-foreground @max-lg:sr-only">Status</dt>
        <dd className="flex h-8 items-center @lg:mt-1 @lg:h-11">
          <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold',
            open ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-brand-mint bg-brand-mint/25 text-brand-teal')}>
            <span className="size-1.5 rounded-full bg-current" />{open ? 'Open' : 'Closed'}
          </span>
        </dd>
      </div>
      <div className="flex items-center gap-1 @lg:block">
        <dt className="flex items-center text-xs font-semibold text-muted-foreground">
          Payday
          <Popover.Root>
            <Popover.Trigger openOnHover aria-label="How is payday determined?"
              className="-my-1 grid size-6 cursor-help place-items-center rounded-full text-brand-teal hover:bg-accent focus-visible:outline-ring">
              <Info aria-hidden="true" className="size-3.5" />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner side="top" sideOffset={6} className="z-30">
                <Popover.Popup aria-label="Payday schedule"
                  className="w-56 max-w-[var(--available-width)] rounded-lg bg-brand-deep px-3 py-2 text-sm text-white shadow-lg">
                  Payday is 5 calendar days after the pay period ends.
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        </dt>
        <dd className="flex h-8 items-center gap-2 text-sm font-semibold whitespace-nowrap text-brand-deep @lg:mt-1 @lg:h-11">
          <CalendarDays aria-hidden="true" className="hidden size-4 text-brand-teal @lg:block" />
          <time dateTime={period.payday}>{formatPayday(period)}</time>
        </dd>
      </div>
    </dl>
  );
}

interface PayrollProps {
  periods: PayPeriod[];
  period: PayPeriod;
  rows: Payslip[];
  problem?: string; // Why this period has no pay to show. Other periods stay selectable.
}

export function Payroll({ periods, period, rows, problem }: PayrollProps) {
  const router = useRouter();
  const [pending, startChange] = useTransition();
  const [filters, setFilters] = useState(initial);
  const results = useRef<HTMLDivElement>(null);
  const view = payrollView(rows, filters);
  const noReviews = filters.review && view.all > 0 && !view.flagged;

  function update(changes: Partial<PayrollFilters>) {
    setFilters({ ...filters, page: 1, ...changes });
    results.current?.querySelector('[data-slot="table-container"]')?.scrollTo(0, 0);
    if (changes.page || changes.pageSize) results.current?.scrollIntoView({ block: 'start' });
  }

  return (
    <section aria-label="Payroll" aria-busy={pending} className={cn(styles.payroll, '@container flex max-h-full flex-col gap-(--gap)')}>
      <header className="grid shrink-0 grid-cols-[1fr_auto] items-center gap-3 @min-[45rem]:grid-cols-[1fr_auto_auto] @4xl:gap-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight [@media(min-height:54rem)]:text-3xl">Payroll</h1>
          <p className="mt-1 hidden text-sm text-muted-foreground @5xl:block">Review payslips and export period totals.</p>
        </div>
        <div className="col-span-full row-start-2 grid gap-x-4 gap-y-1.5 @lg:grid-cols-[minmax(0,1fr)_auto] @min-[45rem]:col-span-1 @min-[45rem]:row-auto @3xl:gap-x-6">
          <div className="min-w-0 @min-[45rem]:w-60">
            <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-muted-foreground">
              Pay period
              {pending && <LoaderCircle className="size-4 motion-safe:animate-spin" aria-label="Loading period" />}
            </div>
            <SearchableSelect label="Pay period" name="period" searchLabel="Search pay periods"
              choices={periods.map((item) => item.label)} value={period.label}
              onChange={(label) => {
                const next = periods.find((item) => item.label === label);
                if (next && next.id !== period.id) startChange(() => router.push('/payroll?period=' + next.id, { scroll: false }));
              }} />
          </div>
          <PeriodDetails period={period} />
        </div>
        <ExportButton period={period} disabled={!rows.length || pending} />
      </header>
      {problem ? <LoadFailure title="Payroll needs attention" message={problem} /> : <>
      <Summary rows={rows} />
      <div ref={results} className="flex min-h-0 scroll-mt-[calc(var(--bar-height)+0.5rem)] flex-col gap-(--gap) rounded-xl border bg-card px-3 pt-1.5 pb-3 shadow-sm @lg:pt-3 @5xl:px-5">
        <fieldset className="flex shrink-0 gap-3 border-b @xs:gap-5">
          <legend className="sr-only">Payroll review</legend>
          {[false, true].map((review) => (
            <label key={String(review)} className="group flex min-h-11 cursor-pointer items-center gap-1 border-b-2 border-transparent text-xs font-medium text-muted-foreground hover:text-primary has-checked:border-primary has-checked:font-semibold has-checked:text-primary has-focus-visible:outline-2 has-focus-visible:outline-ring @xs:gap-1.5 @xs:text-sm @lg:gap-2 @lg:px-2">
              <input type="radio" className="sr-only" name="review" checked={filters.review === review} onChange={() => update({ review })} />
              {review && view.flagged > 0 && <ClockAlert aria-hidden="true" className="size-4 text-amber-800" />}
              {review ? 'Needs review' : <span>All<span className="@max-xs:sr-only"> employees</span></span>}
              <span className={cn('min-w-5 rounded-full px-1.5 py-0.5 text-center text-xs font-semibold tabular-nums',
                review && view.flagged > 0 ? 'bg-amber-100 text-amber-950' : 'bg-muted group-has-checked:bg-brand-mint/35 group-has-checked:text-brand-ink')}>
                {review ? view.flagged : view.all}
              </span>
            </label>
          ))}
        </fieldset>
        <div role="search" className="grid shrink-0 grid-cols-2 gap-2 @2xl:grid-cols-[2fr_1fr_1.1fr] @2xl:gap-3">
          <div className="relative col-span-2 @2xl:col-span-1">
            <Search aria-hidden="true" className="absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-brand-teal" />
            <Input type="search" aria-label="Search employees" placeholder="Search by name or ID" value={filters.search}
              onChange={(event) => update({ search: event.target.value })} className="h-11 rounded-lg pl-10" />
          </div>
          {(['team', 'position'] as const).map((field) => (
            <SearchableSelect key={field} name={field} label={'Filter by ' + field} allLabel={'All ' + field + 's'}
              searchLabel={'Search ' + field + 's'} choices={[...new Set(rows.map((row) => row[field]))].sort()}
              value={filters[field]} onChange={(value) => update({ [field]: value })} />
          ))}
        </div>
        {view.total ? (
          <>
            <PayrollTable view={view} filters={filters} period={period} totals={payrollTotals(rows)}
              onSort={(sort) => update({ sort, descending: sort === filters.sort && !filters.descending })} />
            <footer className="flex shrink-0 flex-wrap items-center gap-1 border-t pt-2 text-xs text-brand-deep @xs:gap-2 @lg:gap-4 @lg:text-sm">
              <p role="status">{view.first}–{view.last} of {view.total}<span className="hidden @lg:inline"> employees</span></p>
              <div className="relative shrink-0">
                <select aria-label="Employees per page"
                  className="h-11 cursor-pointer appearance-none rounded-md border border-input bg-card pl-1.5 pr-6 font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring forced-colors:appearance-auto @lg:pl-3 @lg:pr-8"
                  value={view.pageSize} onChange={(event) => update({ pageSize: resolveEmployeePageSize(event.target.value) })}>
                  {EMPLOYEE_PAGE_SIZES.map((size) => <option key={size} value={size}>{size} per page</option>)}
                </select>
                <ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-1.5 size-4 -translate-y-1/2 forced-colors:hidden @lg:right-2.5" />
              </div>
              <Pagination label="Payroll pages" page={view.page} pageCount={view.pageCount} onPageChange={(page) => update({ page })} />
            </footer>
          </>
        ) : (
          <div role="status" className="py-8 text-center">
            <h2 className="font-semibold">
              {noReviews ? 'No days to review in these results' : rows.length ? 'No matching employees' : 'No payroll records for this period'}
            </h2>
            {!!rows.length && <Button className="mt-4 cursor-pointer" variant="outline" onClick={() => update(noReviews ? { review: false } : initial)}>
              {noReviews ? 'View matching employees' : 'Show all employees'}
            </Button>}
          </div>
        )}
      </div>
      </>}
    </section>
  );
}
