# Kalinaw HRIS

An HR system for Kalinaw Support Services, Inc., a made-up customer support company with 100 employees.
It covers people, attendance, leave, overtime, payroll, team chat, computer activity and goals.
The database holds about 2 million rows, from 1 June to 30 November 2026.

All people, companies and numbers in this project are made up.

## What is in this repo

| Folder | What it is |
|---|---|
| `api/` | Backend API. Node 22, TypeScript, Express and Prisma. Runs in Docker. |
| `web/` | Frontend. Next.js, TypeScript and Tailwind. Runs on your machine. |
| `db/` | Data files, the loader and the data check. |
| `docs/` | Data dictionary, payroll rules, metric definitions and architecture. |
| `docker-compose.yml` | Starts the database and the API. |

Read [ASSIGNMENT.md](ASSIGNMENT.md) for the task. To work on it, fork this repo and open pull requests into its `dev` branch, as [CONTRIBUTING.md](CONTRIBUTING.md) explains.

## What you need

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine with Compose v2). Start it before you begin.
- [Node.js 22](https://nodejs.org/) or newer. It comes with npm.
- Git.
- A terminal. On Windows, use PowerShell or Git Bash.

These ports must be free: `5433` (database), `4000` (API) and `3000` (web).

## Set up

Clone your fork first. Run every command from the repo's root folder unless a step says otherwise.

1. Create the API settings file:

   ```sh
   cp api/.env.example api/.env
   ```

2. Start the database and the API. The first run downloads and builds images, so it takes a few minutes.

   ```sh
   docker compose up -d --build
   ```

3. Check that the API is up. Open <http://localhost:4000/health> in a browser, or run:

   ```sh
   curl http://localhost:4000/health
   ```

   You should see `{"status":"ok","database":"ok"}`.

4. Load the data. This takes less than a minute.

   ```sh
   npm run db:load
   ```

5. Check the data. Every line should say `PASS`.

   ```sh
   npm run db:check
   ```

6. Start the web app:

   ```sh
   cd web
   cp .env.example .env.local
   npm install
   npm run dev
   ```

7. Open <http://localhost:3000> and sign in with a test account below.

## Test accounts

Every employee can sign in with their work email. All accounts use the same password: `Kalinaw2026!`

| Role | Email | What the role is for |
|---|---|---|
| Admin | `joanna.espiritu@kalinaw.test` | Runs the system |
| HR | `ferdinand.lim@kalinaw.test` | Sees everyone's records and pay |
| Team lead | `juan.flores@kalinaw.test` | Leads a team |
| Employee | `lea.bautista@kalinaw.test` | A customer care agent |

Accounts of people who have left the company cannot sign in.

## Web UI

Sign in with your work email and password. Use the eye button to show or hide your password. If sign-in fails, the form keeps your email and clears the password.

Use the menu button beside the Kalinaw logo to collapse or expand the sidebar. On small screens it opens a drawer. Choose **Dashboard** or **Employees** to switch pages, or **Sign out** at the bottom to end the session. The profile shows your role and employee ID. The bell opens an empty notification panel until a feed is available.

On **Employees**, search by name, employee ID, or work email. Results update as you type. Press Enter to search immediately. Search ignores case and accents, and you can combine terms. Open **All teams** or **All positions** and type to narrow the choices. Use the arrow keys and Enter to select, or Escape to dismiss the list.

The directory shows ten placeholder rows while it first loads. During searches and filter changes, a small spinner appears in the search box and the current rows stay visible. When you change pages or the row limit, placeholders appear only if the update takes longer than 300 ms.

If the directory cannot load, choose **Retry** to keep your search, filters, sort order and page. A temporary service outage leaves your session intact. If your session expires, sign in again when prompted.

The **All employees**, **Active**, and **Resigned** counts reflect the search, team, and position across all pages. Choosing a status shows just those employees. Clearing the search keeps the filters. If nothing matches, **Show all employees** resets the search and filters.

HR and Admin users can choose **Export** beside the status tabs to download `employees.csv`. The file includes all matching employees across pages in the current sort order. It contains employee ID, name, team, position, work email and status. The button is disabled when no employees match.

Select **Employee**, **Team**, or **Position** to sort alphabetically. Select it again to reverse the order. On narrow screens, use **Sort by**. The directory starts in employee ID order and shows 10 rows by default. Choose 10, 25, or 50 in the footer. When rows exceed the available space, scroll within the table to keep filters and pagination in view. Very short windows use normal page scrolling. The URL keeps the search, filters, sort, page, and row limit. Each row's three-dot menu opens a work profile or an email draft in your mail app.

The shadcn/ui components live in `web/components/ui`. The theme lives in `web/app/globals.css`, and the registry configuration is in `web/components.json`. [shadcn/ui documentation](https://ui.shadcn.com/docs/components)

### Payroll

Sign in as HR or Admin and open **Payroll** in the sidebar. The [payroll page](http://localhost:3000/payroll) uses **synthetic fixtures** for all 12 periods while [issue #1](https://github.com/DevJom/hris-analytics-challenge-2/issues/1) is pending. The numbers are for UI testing only. Do not use these exports for payments.

Choose a **Pay period** to see its **Status** and **Payday**. Payday falls five calendar days after the period ends. Hover over or select the information icon beside Payday for an explanation.

Search by name or employee ID, or filter by team and position. Use the page numbers to jump between pages or the arrows on smaller screens. Choose 10, 25 or 50 employees per page.

**Needs review** counts employees with missing clock-outs in the current results. Select the tab, then open a flagged payslip to see how many shifts need checking and how payroll treats those days. The current data provides counts only. On small screens, open a payslip for the full pay breakdown.

Select an employee to open their payslip. **Previous** and **Next** follow the filtered and sorted list across pages. Choose **Print payslip** (the printer icon on phones) to print the current employee's payslip or select **Save as PDF** in your browser. Turn off browser headers and footers if you want to omit the URL and print date. Press Escape or use the close button to return to the table.

The cards, period total and **Export CSV** always cover the whole selected period, including employees outside the current results. A green plus sign marks overtime pay in the table and extra earnings on the payslip, including night premiums and holiday pay. Zero amounts stay neutral.

The table shows contributions and withholding tax as a red, negative amount in **Deductions**. The summary card and CSV show the positive amount deducted. The payslip shows attendance deductions separately because they already reduce gross pay.

[Desktop screenshot](docs/screenshots/payroll.png) · [Mobile screenshot](docs/screenshots/payroll-mobile.png) · [Payslip screenshot](docs/screenshots/payroll-payslip.png) · [Mobile payslip](docs/screenshots/payroll-payslip-mobile.png) · [Print layout](docs/screenshots/payroll-print.png)

## API

The API runs at <http://localhost:4000>. Send the token from `/auth/login` in an `Authorization: Bearer <token>` header.

| Method and path | What it does |
|---|---|
| `GET /health` | Shows whether the API and the database are up |
| `POST /auth/login` | Signs in. Body: `{ "email": "...", "password": "..." }`. Returns a token |
| `GET /auth/me` | The signed-in user |
| `GET /employees?search=` | Lists employees. `search` matches name, employee number or email |
| `GET /employees/export` | Returns the work directory fields for CSV export to active HR and Admin accounts |
| `GET /employees/:id` | One employee |
| `GET /employees/:id/activity?from=YYYY-MM-DD&to=YYYY-MM-DD` | Messages sent and idle minutes per day |
| `GET /payroll/preview?employeeId=&periodId=` | Pay for one employee and one pay period |
| `GET /payroll/periods` | All pay periods, newest first, as `{ data: [{ id, startDate, endDate, payDate, status }] }`. Active HR and Admin only |
| `GET /payroll/summary?periodId=` | Pay for every employee in one pay period. Active HR and Admin only |

### Pay summary

`GET /payroll/summary?periodId=<id>` returns one row for each employee who was employed on at least one day of the period. Rows are ordered by employee number. The response also has the period and the totals of all rows.

Only active HR and admin users can call it. The role is checked in the database on every call, not only in the token.

Provide a private, deployment-specific `JWT_SECRET` through runtime configuration before making the API accessible to other users. Use the starter's default key only for local development with synthetic data.

Amounts are pesos, written as JSON numbers rounded to two decimals. Each pay line is worked out in whole centavos and rounded once, half up, to the nearest centavo. Gross, taxable and net pay are sums of those rounded lines. Minutes and days are whole numbers.

| Field | Unit | Meaning |
|---|---|---|
| `employee` | | `id`, `employeeNo`, `firstName` and `lastName` |
| `hoursWorked` | hours, two decimals | Paid time inside the shift, break excluded. Overtime is not included |
| `lateMinutes` | minutes | Time in after the scheduled start. This is the raw punch gap and can include the unpaid break |
| `undertimeMinutes` | minutes | Time out before the scheduled end. This is the raw punch gap and can include the unpaid break |
| `deductibleMinutes` | minutes | Scheduled paid minutes that no log covers, gaps between logs included. The unpaid break is never counted. A day has at most 480. This can be more than `lateMinutes` + `undertimeMinutes` on a day with split logs |
| `absentDays` | days | Scheduled workdays that are not holidays, with no attendance log and no paid leave, plus workdays on approved unpaid leave |
| `overtimeMinutes` | minutes | Approved overtime that overlaps the time clocked in |
| `overtimePay` | pesos | Overtime pay |
| `nightMinutes` | minutes | Paid minutes between 22:00 and 06:00 |
| `nightPremium` | pesos | Night premium |
| `holidayMinutes` | minutes | Minutes worked on a holiday |
| `holidayPay` | pesos | Holiday pay |
| `basicPay` | pesos | Basic pay for the period |
| `lateUndertimeDeduction` | pesos | `deductibleMinutes` × the per-minute rate, rounded once to the centavo |
| `absenceDeduction` | pesos | Deduction for absent days |
| `grossPay` | pesos | Gross pay |
| `sss`, `philhealth`, `pagibig` | pesos | Employee contributions |
| `taxablePay` | pesos | Gross pay less contributions |
| `withholdingTax` | pesos | Withholding tax |
| `netPay` | pesos | Net pay |
| `reviewDays` | days | Days HR should check: a log with no time out, more than one log on the same shift date, or a log on a day of approved leave, paid or unpaid. Each day counts once |

Status codes:

- `400`: `periodId` is missing, or is not a positive whole number.
- `401`: no token, or the token has expired.
- `403`: the user is not an active HR or admin user, or the account has been deactivated since the token was issued.
- `404`: no pay period has this id.
- `409`: an employee has a day in the period, while employed, that no shift assignment covers, so pay can't be worked out. The response lists their employee numbers in `employeesWithoutShift` and the dates in `uncoveredDates`.

Responses are not stored by browsers or shared caches. Every response from `/payroll/summary` and `/payroll/preview`, including errors, has `Cache-Control: private, no-store`.

`GET /payroll/preview` keeps its path and response fields. Employees can see their own pay. Seeing anyone else's needs an active HR or admin user. On every call the account is read from the database: a deactivated account gets `403`, even for its own pay, and "own pay" means the employee linked to the account now, not the one in the token.

How some cases are handled:

- **Several logs on one shift date:** worked minutes, overtime and premiums use the clocked intervals. Basic pay follows the scheduled-workday proration formula. A complete log can earn overtime when another log is missing its clock-out. Scheduled paid minutes that no log covers are deducted, including the gap between logs. Time outside the shift never offsets them. The day is flagged in `reviewDays`.
- **Approved paid leave:** on a scheduled non-holiday workday it takes precedence over attendance deductions. With a log, there is no late, undertime or absence deduction (`deductibleMinutes` is 0). The punches are still reported in `lateMinutes`, `undertimeMinutes` and `hoursWorked`. Payroll never cancels the leave or restores leave credits. Overtime and premiums follow their usual rules.
- **Approved unpaid leave:** on a scheduled non-holiday workday it is an absence, even if the employee clocked in. On a scheduled holiday, work and eligible overtime follow the holiday rules. On a rest day, only eligible overtime is paid. Any day with approved leave and a log is flagged in `reviewDays`.
- **Late and undertime:** `lateMinutes` and `undertimeMinutes` compare the first time in and the last time out with the scheduled start and end. They are raw punch gaps and can include the unpaid break. The deduction uses `deductibleMinutes`, the scheduled paid minutes no log covers. The break is never charged, and one day never costs more than the shift's 480 paid minutes.

#### Change from the original payroll rules

**This is an intentional deviation from the original specification. A maintainer should review it.**

- **Original rules:** the deduction is (late minutes + undertime minutes) × the per-minute rate. They don't say what happens to the unpaid break, to a gap between split logs, or to a day of paid leave with a log.
- **Problem:** the break sits inside the shift. A punch that starts after the break begins, or ends before it ends, counts the break as late or undertime. Partial attendance can then cost more than an absence.
- **Behavior now:**
  - The deduction is `deductibleMinutes` × the per-minute rate. `deductibleMinutes` is the scheduled paid minutes that no log covers. The break is excluded, including a partial overlap. Overlapping logs are merged, gaps between logs are deducted, and time outside the shift never offsets missed shift time. A day has at most 480.
  - `lateMinutes` and `undertimeMinutes` stay raw, as the `payslips` table stores them. On a split day, `deductibleMinutes` can be more than their sum.
  - On a workday of approved paid leave, a log causes no late, undertime or absence deduction. Attendance is still reported, and the day is flagged in `reviewDays`.
  - Missing time outs, overnight shifts, holidays, rest days, unpaid leave and rounding follow the existing rules.
- **Why:** an employee should lose pay only for paid time not worked. Attending should never cost more than an absence or than staying on leave, and every scheduled paid minute worked should be paid.

At ₱24,000 a month with a 09:00 to 18:00 shift and the break at 13:00 to 14:00, the rate is 24,000 × 12 ÷ 261 ÷ 480 = ₱2.29885… a minute. An absence costs 480 minutes, ₱1,103.45.

| Case | Original deduction | Now |
|---|---|---|
| In 09:10, out 18:00 | 10 min, ₱22.99 | 10 min, ₱22.99 |
| In 09:00, out 12:00 | 360 min, ₱827.59 | 300 min, ₱689.66 |
| In 12:00, out 12:30 | 510 min, ₱1,172.41 | 450 min, ₱1,034.48 |
| Logs 06:00 to 08:00 and 14:00 to 18:00 | 0 min, ₱0.00 | 240 min, ₱551.72 |
| Approved paid leave, in 12:00, out 12:30 | 510 min, ₱1,172.41 | 0 min, ₱0.00 |

The third row shows the problem: working 30 minutes cost more than an absence. In the fourth row, the original rules deduct nothing because the first in and the last out are on time.

The 775 closed payslips match under every version. No seeded workday log reaches into a break, there are no split logs and there are no approved-leave days with a log. The payslips therefore can't show which rule is right.

Example call. On Windows, use `curl.exe`. On macOS or Linux, use `curl`. Replace `<token>` with the token from `/auth/login`:

```sh
curl.exe -H "Authorization: Bearer <token>" "http://localhost:4000/payroll/summary?periodId=1"
```

The example below is trimmed. It shows one row, using the worked example in [docs/payroll-rules.md](docs/payroll-rules.md). The employee is synthetic. The real `totals` object has a value for every amount field. `hoursWorked` is 79.83 because the 10 late minutes on 2 June are not paid in-shift time: 10 workdays of 8 hours, less 10 minutes.

```json
{
  "period": { "id": 1, "startDate": "2026-06-01", "endDate": "2026-06-15", "payDate": "2026-06-20", "status": "closed" },
  "totals": { "employees": 1, "grossPay": 12149.42, "netPay": 11039.56 },
  "rows": [
    {
      "employee": { "id": 1, "employeeNo": "DEMO-001", "firstName": "Demo", "lastName": "Employee" },
      "hoursWorked": 79.83,
      "lateMinutes": 10,
      "undertimeMinutes": 0,
      "deductibleMinutes": 10,
      "absentDays": 1,
      "overtimeMinutes": 60,
      "overtimePay": 172.41,
      "nightMinutes": 0,
      "nightPremium": 0,
      "holidayMinutes": 480,
      "holidayPay": 1103.45,
      "basicPay": 12000,
      "lateUndertimeDeduction": 22.99,
      "absenceDeduction": 1103.45,
      "grossPay": 12149.42,
      "sss": 600,
      "philhealth": 300,
      "pagibig": 100,
      "taxablePay": 11149.42,
      "withholdingTax": 109.86,
      "netPay": 11039.56,
      "reviewDays": 0
    }
  ]
}
```

### Checking the numbers

Two commands compare the pay summary with the stored payslips. Both compare every amount and count column in each closed period (June to September 2026). A match means the same value in every column, to the centavo. Each employee and period must appear once on each side. A missing, extra or duplicate row is a failure.

Offline, with no database and no Docker:

```sh
npm --prefix api run payroll:reconcile-offline
```

This rebuilds every employee's pay inputs from the seed files in `db/data/`. It runs them through the same code the API uses, then compares the result with the `payslips` data. The stored payslips are used only for the comparison.

Live, against the loaded database. Run `npm run db:load` first. From your machine, point `DATABASE_URL` at `localhost:5433`, as in [Run the API outside Docker](#run-the-api-outside-docker):

```sh
DATABASE_URL=postgresql://<user>:<password>@localhost:5433/hris npm --prefix api run payroll:check
```

This starts the API in memory and calls `/payroll/summary` for every pay period using an active HR account. Closed periods are compared with the `payslips` table. Open periods must return the eligible employees and have no payslips. Each period is called four times. The checker times each call and compares its period ID, status and dates with the expected calendar. A call that takes 2 seconds or more fails the check.

Both commands also fail if anything is missing. They need all 8 closed periods, all 775 payslips and all 4 open periods. The pay periods must match the 12 periods in the payroll rules, with the right dates, pay days and statuses. Each period's employees must match a separate check of who was employed in it.

Both commands print IDs, employee numbers, field names, amounts and timings. They do not print personal details. Both exit with code 1 on any mismatch.

Results on the seed data (December 2026):

- Both commands match all 775 closed payslips in every amount and count column, with no missing, extra or duplicate rows.
- The four open periods (October and November) each return 97 or 98 rows.
- On a Windows 11 laptop with the database in Docker Desktop, a full period takes about 0.1–0.2 seconds once the API is warm. The first call after the API starts takes about 0.6 seconds.
- Right after `npm run db:load`, PostgreSQL cleans up the large new tables for a minute or two (autovacuum). Two calls in that window took 2.5 and 2.9 seconds. Wait for it to finish before you time anything.
- About a minute after the API container started, a few calls took 1.3 to 1.9 seconds. The next run's slowest call was 0.17 seconds. No call took 2 seconds or more.

## Everyday commands

| Command | Where | What it does |
|---|---|---|
| `docker compose up -d` | root | Starts the database and the API |
| `docker compose down` | root | Stops them. Your data stays |
| `docker compose logs api` | root | Shows the API's log |
| `npm run db:load` | root | Loads all data again. It empties the tables first |
| `npm run db:check` | root | Checks the data |
| `npm install`, then `npm test` | `api/` or `web/` | Runs the tests |
| `npm run lint` and `npm run typecheck` | `api/` or `web/` | Runs the same checks as CI |

### Run the API outside Docker

You may want to run the API on your machine while you work on it.

1. Stop the API container: `docker compose stop api`
2. In `api/.env`, change `@db:5432` to `@localhost:5433`.
3. In `api/`, run `npm install`, then `npm run dev`.

### Connect to the database

Use any PostgreSQL client with host `localhost`, port `5433`, database `hris`, user `hris`, password `hris_password`.
Or run `docker compose exec db psql -U hris -d hris`.

## Documentation

- [Data dictionary](docs/data-dictionary.md): every table and column.
- [Payroll rules](docs/payroll-rules.md): how pay is calculated.
- [Metrics](docs/metrics.md): how each goal metric is measured.
- [Architecture](docs/architecture.md): how the parts fit together.
- [Contributing](CONTRIBUTING.md): branches, commits and pull requests.

## Time zone

The company is in the Philippines. Business dates use Philippine time (Asia/Manila, UTC+08:00).
The database stores timestamps with their time zone.
