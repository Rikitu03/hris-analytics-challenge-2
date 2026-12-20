import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AppLayout from '../app/(app)/layout';
import PayrollPage from '../app/(app)/payroll/page';
import { PayrollTable } from '../app/(app)/payroll/payroll-table';
import { PayslipDialog } from '../app/(app)/payroll/payslip';
import { exportPayroll } from '../app/(app)/payroll/export';
import { payrollTotals, payrollView, pesos, type PayrollFilters } from '../lib/payroll';
import { payrollCsv } from '../lib/payroll-export';
import { loadPayroll, type ApiPayRow } from '../lib/payroll-data';
import { periods, periodRows } from './fixtures/payroll';

vi.mock('../lib/session', () => ({ getToken: async () => 'demo-session', clearSession: async () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/payroll',
  redirect: (path: string) => { throw new Error('Redirect ' + path); },
}));

function mockApi(role: string, overrides: Record<string, () => Response> = {}) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    expect(init).toMatchObject({ cache: 'no-store', headers: { Authorization: 'Bearer demo-session' } });
    if (pathname === '/auth/me') {
      return Response.json({ role, employee: { firstName: 'Test', lastName: 'User', employeeNo: 'TEST-1' } });
    }
    if (role !== 'hr' && role !== 'admin') return new Response(null, { status: 403 });
    if (overrides[pathname]) return overrides[pathname]();
    if (pathname === '/payroll/periods') {
      const data = periods.map(({ id, start, end, payday, status }) => ({ id, startDate: start, endDate: end, payDate: payday, status }));
      return Response.json({ data });
    }
    if (pathname === '/payroll/summary') {
      const period = periods.find(({ id }) => String(id) === searchParams.get('periodId'));
      return period ? Response.json({ rows: periodRows(period).map(apiPayRow) }) : new Response(null, { status: 404 });
    }
    if (pathname === '/employees/export') {
      return Response.json({ data: rows.map(({ employeeNo, team, position }) => ({
        employeeNo, team: { name: team }, position: { title: position }, workEmail: 'private@example.test',
      })) });
    }
    throw new Error('Unexpected API route ' + pathname);
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function apiPayRow(row: (typeof rows)[number]): ApiPayRow {
  const { employeeNo, firstName, lastName, workedMinutes } = row;
  return {
    ...row, employee: { employeeNo, firstName, lastName }, hoursWorked: Number((workedMinutes / 60).toFixed(2)),
    basicPay: row.basicPay / 100, overtimePay: row.overtimePay / 100, nightPremium: row.nightPremium / 100,
    holidayPay: row.holidayPay / 100, lateUndertimeDeduction: row.lateUndertimeDeduction / 100,
    absenceDeduction: row.absenceDeduction / 100, grossPay: row.grossPay / 100, sss: row.sss / 100,
    philhealth: row.philhealth / 100, pagibig: row.pagibig / 100, withholdingTax: row.withholdingTax / 100,
    netPay: row.netPay / 100,
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

const june = periods[11];
const rows = periodRows(june);
const defaults: PayrollFilters = { search: '', team: '', position: '', review: false, page: 1, pageSize: 10 };
const page = (period?: string | string[]) => PayrollPage({ searchParams: Promise.resolve({ period }) });

describe('payroll access', () => {
  it.each(['hr', 'admin'])('shows sidebar-only navigation, latest period and full export for %s', async (role) => {
    mockApi(role);
    const layout = renderToStaticMarkup(await AppLayout({ children: null }));
    expect(layout).not.toMatch(/<header[^>]*>.*href="\/payroll".*<\/header>/);
    expect(layout).toMatch(/<aside[^>]*id="sidebar"[^>]*>.*href="\/payroll".*<\/aside>/);
    expect(layout).toMatch(/<dialog[^>]*id="mobile-sidebar"[^>]*>.*href="\/payroll".*<\/dialog>/);
    const html = renderToStaticMarkup(await page());
    expect(html).toContain('November 16–30, 2026');
    expect(html).not.toMatch(/sample data|preview only|prototype|mock[ -]?up|demo-/i);
    expect(html).toContain('Period total');
    const file = await exportPayroll(1);
    expect(file.filename).toBe('payroll_2026-06-01_to_2026-06-15.csv');
    expect(file.csv?.trimEnd().split('\r\n')).toHaveLength(101);
  });

  it.each(['employee', 'team_lead', 'unknown'])('denies %s navigation, direct visits and export', async (role) => {
    mockApi(role);
    expect(renderToStaticMarkup(await AppLayout({ children: null }))).not.toContain('href="/payroll"');
    await expect(page('1')).rejects.toThrow('Redirect /employees');
    expect(await exportPayroll(1)).toEqual({ error: 'Only HR and admins can export payroll.' });
  });

  it('fails closed during outages and sends expired sessions to sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    expect(renderToStaticMarkup(await page())).toContain('Retry');
    expect((await exportPayroll(1)).csv).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));
    await expect(page()).rejects.toThrow('Redirect /login?expired=1');
    await expect(exportPayroll(1)).rejects.toThrow('Redirect /login?expired=1');
  });

  it('rejects repeated, invalid or unknown periods without silently exporting another period', async () => {
    mockApi('hr');
    for (const id of [['1', '2'], '1.5', '0', '13']) {
      expect(renderToStaticMarkup(await page(id))).toContain('Pay period unavailable');
    }
    expect(await exportPayroll(13)).toEqual({ error: 'Select a valid pay period.' });
  });
});


describe('live payroll data', () => {
  it('uses the API payday and joins payroll to the directory without exposing work email', async () => {
    const fetch = mockApi('hr', {
      '/payroll/periods': () => Response.json({ data: [{
        id: 1, startDate: '2026-06-01', endDate: '2026-06-15', payDate: '2026-06-23', status: 'closed',
      }] }),
    });
    const result = await loadPayroll();
    if (result.status !== 'ready') throw new Error('Expected payroll data');
    expect(result.period.payday).toBe('2026-06-23');
    expect(result.rows[0]).toMatchObject({
      employeeNo: 'EMP-001', team: 'Customer Care', position: 'Care Agent',
      workedMinutes: 4790, overtimeMinutes: 60, netPay: 1103956, deductibleMinutes: 10,
    });
    expect(JSON.stringify(result)).not.toContain('private@example.test');
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/payroll/summary?periodId=1'), expect.anything());
    const file = await exportPayroll(1);
    expect(file.csv).toContain('"2026-06-23","closed","EMP-001"');
    expect(file.csv).toContain(',4790,10,0,1,60,');
  });

  it('keeps the picker available and blocks CSV when shift assignments are missing', async () => {
    mockApi('hr', {
      '/payroll/summary': () => Response.json({
        employeesWithoutShift: ['EMP-001'], uncoveredDates: { 'EMP-001': ['2026-06-01'] },
      }, { status: 409 }),
    });
    const html = renderToStaticMarkup(await page('1'));
    expect(html).toContain('Payroll needs attention');
    expect(html).toContain('EMP-001 (Jun 1, 2026)');
    expect(html).toContain('Pay period, June 1–15, 2026');
    expect(html).not.toContain('Full period totals');
    expect(await exportPayroll(1)).toEqual({ error: expect.stringContaining('EMP-001') });
  });

  it('blocks the entire CSV when a payroll row has no directory match', async () => {
    mockApi('hr', { '/employees/export': () => Response.json({ data: [] }) });
    expect(await loadPayroll('1')).toMatchObject({ status: 'incomplete' });
    expect(await exportPayroll(1)).toEqual({ error: expect.stringContaining('no team and position') });
  });

  it('honors an API denial even when the viewer still appears to be HR', async () => {
    mockApi('hr', { '/payroll/summary': () => new Response(null, { status: 403 }) });
    await expect(page('1')).rejects.toThrow('Redirect /employees');
    expect(await exportPayroll(1)).toEqual({ error: 'Only HR and admins can export payroll.' });
  });

  it('handles a removed period and an empty period list', async () => {
    mockApi('hr', { '/payroll/summary': () => new Response(null, { status: 404 }) });
    expect(renderToStaticMarkup(await page('1'))).toContain('Pay period unavailable');
    mockApi('hr', { '/payroll/periods': () => Response.json({ data: [] }) });
    expect(renderToStaticMarkup(await page())).toContain('No pay periods yet');
  });
});

describe('payslip dialog', () => {
  function render(index: number, reviewDates?: string[]) {
    return renderToStaticMarkup(createElement(PayslipDialog, {
      rows: [rows[0], { ...rows[1], reviewDays: 2, reviewDates }], index, period: june,
      onClose: vi.fn(), onSelect: vi.fn(),
    }));
  }

  it('shows the employee, date, attendance, gross and take-home pay without placeholder wording', () => {
    const html = render(0);
    for (const text of ['Maya Rivera', 'EMP-001', 'June 1–15, 2026', '79h 50m', 'Attendance deductions',
      'Contributions and tax', '₱12,149.42', '-₱1,109.86', '₱11,039.56']) expect(html).toContain(text);
    expect(html).not.toMatch(/sample|preview|prototype|demo-|mock[ -]?up|missing clock-out/i);
  });

  it('offers printing with the selected employee, company, period and payday only', () => {
    const html = render(1);
    expect(html).toContain('aria-label="Print payslip"');
    expect(html).toContain('Kalinaw Support Services, Inc.');
    expect(html).toContain('June 1–15, 2026');
    expect(html).toContain('Jun 20, 2026');
    expect(html).toContain('EMP-002');
    expect(html).not.toContain('EMP-001');
    expect(html).not.toContain('Maya Rivera');
  });

  it('marks extra earnings with a plus while leaving basic pay and zero premiums neutral', () => {
    const html = render(0);
    expect(html).toContain('+₱172.41');
    expect(html).toContain('+₱1,103.45');
    expect(html).not.toContain('+₱12,000.00');
    expect(html).not.toContain('+₱0.00');
    expect(render(1)).toContain('+₱217.24');
  });

  it('limits navigation to available payslips and counts days to review', () => {
    expect(render(0)).toMatch(/<button(?=[^>]*disabled)(?=[^>]*aria-label="Previous payslip")/);
    const last = render(1);
    expect(last).toMatch(/<button(?=[^>]*disabled)(?=[^>]*aria-label="Next payslip")/);
    expect(last).toContain('2 days to check');
    expect(last).toContain('Payslip 2 of 2');
  });

  it('explains the scheduled-end rule only on flagged payslips without guessing dates', () => {
    expect(render(0)).not.toContain('HR review needed');
    const html = render(1);
    expect(html).toContain('aria-describedby="payslip-person review-heading"');
    expect(html).toContain('HR review needed');
    expect(html).toContain('scheduled shift end');
    expect(html).toContain('more than one log');
    expect(html).toContain('approved leave');
    expect(html).not.toContain('Affected shifts');
  });

  it('shows supplied shift dates once in chronological order including both period boundaries', () => {
    const html = render(1, ['2026-06-15', '2026-06-01', '2026-06-01']);
    expect(html.match(/<time[^>]*>.*?<\/time>/g)).toEqual([
      '<time dateTime="2026-06-01">Jun 1, 2026</time>',
      '<time dateTime="2026-06-15">Jun 15, 2026</time>',
    ]);
  });

  it('keeps the count alone for incomplete, malformed or out-of-period shift dates', () => {
    for (const dates of [['2026-06-01'], ['bad', '2026-06-02'], ['2026-06-02', '2026-06-16']]) {
      const html = render(1, dates);
      expect(html).toContain('2 days to check');
      expect(html).not.toContain('Affected shifts');
    }
  });

  it('keeps the filtered sort order across page boundaries', () => {
    const data = rows.slice(0, 13).map((row, index) => ({ ...row, reviewDays: index === 1 ? 0 : 1, netPay: index }));
    const view = payrollView(data, { ...defaults, sort: 'netPay', descending: true, review: true, page: 2 });
    expect(view.ordered.map((row) => row.netPay)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 0]);
    expect(view.ordered[view.first - 1]).toBe(view.data[0]);
  });
});

describe('payroll register', () => {
  it('counts employees once and announces the number of days to review on each flagged row', () => {
    const data = rows.slice(0, 3).map((row, reviewDays) => ({ ...row, reviewDays }));
    const view = payrollView(data, defaults);
    expect(view).toMatchObject({ all: 3, flagged: 2 });
    const html = renderToStaticMarkup(createElement(PayrollTable, {
      view, period: june, totals: payrollTotals(data), filters: defaults, onSort: vi.fn(),
    }));
    expect(html).toContain('aria-label="View payslip for Maya Rivera"');
    expect(html).toContain('aria-label="View payslip for Luis Vega, needs review, 1 day to check"');
    expect(html).toContain('aria-label="View payslip for Aurélie Santos, needs review, 2 days to check"');
    expect(payrollView(data, { ...defaults, review: true, search: 'EMP-001' })).toMatchObject({ all: 1, flagged: 0, total: 0 });
  });

  it.each([
    ['12', 'November 16–30, 2026', 'Open', '2026-12-05', 'Dec 5, 2026'],
    ['1', 'June 1–15, 2026', 'Closed', '2026-06-20', 'Jun 20, 2026'],
  ])('shows the period, status and scheduled payday for period %s', async (id, label, status, date, display) => {
    mockApi('hr');
    const html = renderToStaticMarkup(await page(id));
    expect(html).toContain('Pay period, ' + label);
    expect(html).toContain('>Status</dt>');
    expect(html).toContain(status + '</span>');
    expect(html).toContain('aria-label="How is payday determined?"');
    expect(html).toContain('dateTime="' + date + '">' + display + '</time>');
  });

  it('adds a plus sign only to positive overtime in employee rows and the period total', () => {
    const data = rows.slice(0, 2);
    const html = renderToStaticMarkup(createElement(PayrollTable, {
      view: payrollView(data, defaults), period: june, totals: payrollTotals(data), filters: defaults, onSort: vi.fn(),
    }));
    expect(html.match(/\+₱[\d,.]+/g)).toEqual(['+₱172.41', '+₱172.41']);
    expect(html).toContain('>₱0.00</td>');
  });

  it('shows deductions in red with a minus sign on rows and totals while keeping zero neutral', () => {
    const data = [rows[0], { ...rows[1], sss: 0, philhealth: 0, pagibig: 0, withholdingTax: 0 }];
    const html = renderToStaticMarkup(createElement(PayrollTable, {
      view: payrollView(data, defaults), period: june, totals: payrollTotals(data), filters: defaults, onSort: vi.fn(),
    }));
    expect(html.match(/<td[^>]*text-destructive[^>]*>-₱1,109\.86<\/td>/g)).toHaveLength(2);
    expect(html).not.toContain('-₱0.00');
    expect(html).not.toMatch(/<td[^>]*text-destructive[^>]*>₱0\.00/);
    expect(html).toContain('>₱11,039.56</td>');
  });

  it('has eight closed and four open periods with correct month boundaries and paydays', () => {
    expect(periods.filter((period) => period.status === 'closed')).toHaveLength(8);
    expect(periods.filter((period) => period.status === 'open')).toHaveLength(4);
    expect(june).toMatchObject({ start: '2026-06-01', end: '2026-06-15', payday: '2026-06-20' });
    expect(periods[8]).toMatchObject({ end: '2026-07-31', payday: '2026-08-05' });
    expect(periods[0]).toMatchObject({ end: '2026-11-30', payday: '2026-12-05' });
  });

  it('uses only contributions and tax after gross, including in the worked example', () => {
    expect(payrollTotals([rows[0]])).toEqual({
      basicPay: 1200000, overtimePay: 17241, grossPay: 1214942, deductions: 110986, netPay: 1103956,
    });
    expect(pesos(1103956)).toBe('₱11,039.56');
    expect(pesos(1)).toBe('₱0.01');
    expect(payrollTotals([]).netPay).toBe(0);
  });

  it('combines name, ID, team and position before counting review flags', () => {
    const view = payrollView([{ ...rows[2], reviewDays: 1 }, rows[3]], {
      ...defaults, search: 'aurelie 003', team: 'Operations', position: 'Team Lead', review: true,
    });
    expect(view).toMatchObject({ total: 1, all: 1, flagged: 1 });
    expect(view.data[0].employeeNo).toBe('EMP-003');
    expect(payrollView(rows, { ...defaults, search: 'unmatched' }).total).toBe(0);
  });

  it('sorts before slicing, keeps the full totals and leaves original rows untouched', () => {
    const data = rows.slice(0, 12).map((row, i) => ({ ...row, netPay: i + 1 }));
    const view = payrollView(data, { ...defaults, sort: 'netPay', descending: true, page: 2 });
    expect(view.data.map((row) => row.netPay)).toEqual([2, 1]);
    expect(payrollTotals(data).netPay).toBe(78);
    expect(data[0].netPay).toBe(1);
  });

  it('writes spreadsheet amounts and escaped text without placeholder labels', () => {
    const csv = payrollCsv(june, [{ ...rows[0], team: 'Support, "East"', position: '=1+1' }]);
    expect(csv).toMatch(/^\uFEFFPeriod start,Period end/);
    expect(csv).not.toMatch(/demo-|sample|prototype|preview|mock[ -]?up/i);
    expect(csv).toContain('"2026-06-01","2026-06-15"');
    expect(csv).toContain('"Support, ""East""","\'=1+1"');
    expect(csv).toContain(',12000.00,172.41,0.00,1103.45,22.99,1103.45,12149.42,600.00,300.00,100.00,109.86,1109.86,11039.56\r\n');
  });
});
