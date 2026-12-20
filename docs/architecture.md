# Architecture

```
 Browser ──► web (Next.js, port 3000) ──► api (Express, port 4000) ──► db (PostgreSQL 17, port 5433)
             runs on your machine          runs in Docker                runs in Docker
```

## Parts

### Database (`db` service)

- PostgreSQL 17 in Docker. Inside Docker it is `db:5432`. From your machine it is `localhost:5433`.
- Data is kept in the Docker volume `pgdata`, so it survives `docker compose down`.
- The tables are made by Prisma migrations in `api/prisma/migrations`. The API applies them when it starts.
- `db/data/` holds the data as gzipped CSV files, one per table. `db/load.sh` loads them with PostgreSQL's `COPY`. `db/check.sql` checks the loaded data.

### API (`api` service)

- Node.js 22, TypeScript, Express 5 and Prisma 7.
- `src/server.ts` starts the server. `src/app.ts` sets up the routes.
- `src/routes/` has one file per group of endpoints.
- `src/lib/auth.ts` signs and checks sign-in tokens (JSON Web Tokens). `requireAuth` protects a route and puts the user in `res.locals.user`.
- `GET /employees/export` checks the account's current role and active status before querying employees. Only HR and Admin users can request the export data. Prisma selects the employee number, name, team name, position title, work email and status.
- `src/lib/dates.ts` has date helpers.
- `src/payroll/` holds the pay code:
  - `types.ts`: the shared contracts.
  - `money.ts`: exact centavo math, rounded half up.
  - `calculator.ts`: the pure pay rules. It makes no database calls.
  - `days.ts`: the shift-date schedule for each employee.
  - `settings.ts`: reads `payroll_settings` and fails closed on bad values.
  - `summary.ts`: loads one period for every eligible employee in a fixed number of queries.
  - `preview.ts`: pay for one employee, using the same loader.
  - `reconcile.ts`: compares calculated pay with stored payslips. The scripts in `api/scripts/` use it.
- `prisma/schema.prisma` describes every table. `npm install` runs `prisma generate`, which writes the typed client to `src/generated/` (not committed).
- Tests are in `test/` and use Vitest.

### Web app (`web/`)

- Next.js 16 (App Router), React 19, TypeScript and Tailwind CSS 4.
- The browser never talks to the API directly. Next.js server code calls the API with `API_URL` from `.env.local`.
- `app/login/` uses the same logo, colors and form controls as Employees. The form keeps the email in local state and resets the password on a failed attempt. The sign-in action calls `POST /auth/login` and stores the token in an httpOnly cookie named `hris_session`. Network and server failures show a retry message without exposing the API address.
- `proxy.ts` sends visitors without the cookie to `/login`. On a sign-in page request with a cookie, the proxy verifies it with `/auth/me` before redirecting a signed-in visitor. It removes the cookie only when the API returns 401. Temporary failures leave the sign-in form available.
- `app/(app)/layout.tsx` loads the signed-in user on the server and renders the profile and notification controls. The bell has no backing feed yet.
- `app/(app)/app-nav.tsx` shares the navigation links and sign-out action between the desktop sidebar and mobile dialog. The shared layout keeps the desktop collapse state when switching between Employees and Dashboard.
- `lib/api.ts` sends the session token and limits requests to ten seconds by default. `lib/page-data.ts` shares the viewer lookup within one render. A 401 on a protected read or directory export sends the visitor to sign in again.
- If the directory or viewer lookup fails, **Retry** refreshes the current URL. Search, filters, ordering and pagination stay in the URL. The layout withholds protected content when the viewer cannot be loaded.
- The Employees page fetches the authenticated directory on the server. `lib/employee-directory.ts` derives team and position choices from that list, applies exact filters and case- and accent-insensitive search, and sorts before pagination. Name sorting uses first name followed by last name. Ties use name and employee number. Without a sort, the API's employee number order is preserved.
- The directory toolbar waits 250 ms after typing in the employee search or submits immediately on Enter and filter changes. The team and position comboboxes use Base UI to search their choices locally. Only a selection changes the directory filter. The toolbar updates the URL without adding a history entry for every keystroke.
- The directory fits below the app bar. Its table scrolls independently with sticky column headers, and changing the results resets the table to the first row. Short windows with too little room for the controls use normal page scrolling.
- The Employees route uses `loading.tsx` for its initial ten skeleton rows. `EmployeeNavigation` tracks the latest action. Page and row limit changes show skeletons after 300 ms. A search or filter change cancels the timer and keeps the existing table visible. Skeletons respect reduced motion.
- The Employees server action requests export data only on demand. It uses the directory's search, filters and sort before pagination. The CSV writer quotes cells, escapes embedded quotes and prefixes formula-like text with an apostrophe. The browser downloads the result as UTF-8 with a byte order mark.
- The server counts matching employees by status before applying the optional `status=active` or `status=resigned` filter and pagination. The profile dialog reuses the displayed work fields. The raw API records stay on the server.
- The Payroll page and CSV server action each check the viewer's current role through `/auth/me`. HR and Admin can open the page. Other roles return to Employees and cannot export. The single-employee preview API keeps its existing permissions.
- Employees and Payroll share the numbered page controls in `components/ui/pagination.tsx`. Directory links retain their URLs. Payroll changes pages locally within the selected period.
- The open payslip dialog renders directly under the document body. Print styles isolate the selected payslip, hide interactive controls and add the company logo, period and payday. The browser handles printing and PDF output locally.
- The review tab counts employees with positive `reviewDays` after search and filters. The payslip shows the employee's count and the [missing clock-out rule](payroll-rules.md#missing-time-out). If available, supply `reviewDates` as Manila shift dates in YYYY-MM-DD format. The UI shows dates only when all are valid, fall within the period and the distinct count matches `reviewDays`. The fixtures contain counts only.
- Payroll uses `lib/payroll-fixtures.ts` on the server for both reads. The optional `period` query parameter selects a period by ID and defaults to the latest one. Only the selected period's rows go to the browser. The payslip dialog follows the filtered order across pages. Filtering changes the table, while the summary and export cover the entire period. The display uses integer centavos and whole minutes. The CSV stores money in numeric pesos. Its filename and rows do not identify the source, so keep these files out of payment workflows.
- For [issue #1](https://github.com/DevJom/hris-analytics-challenge-2/issues/1) integration, replace the fixture source for both reads with authenticated requests through `lib/api.ts`. Confirm amount and attendance units, enforce active HR/Admin access in Express and verify closed periods against payslips before using exports for payments. An API failure must never substitute fixture records.
- Tests are in `test/` and use Vitest.

## Roles

| Role | Who |
|---|---|
| `admin` | Runs the system |
| `hr` | Human resources and finance staff |
| `team_lead` | Leads a team |
| `employee` | Everyone else |

## Sign-in flow

1. The user sends email and password from the sign-in page.
2. The web app calls `POST /auth/login`. The API checks the bcrypt hash and returns a token that lasts 8 hours.
3. The web app stores the token in the `hris_session` cookie.
4. Each page sends the token to the API in the `Authorization: Bearer` header.

## CI

`.github/workflows/ci.yml` runs on every push and pull request. For `api` and for `web` it runs `npm ci`, `npm run lint`, `npm run typecheck` and `npm test`.
