# Payroll page review

Refs #2 · Branch `feat/payroll-page`

**Navigation decision for the issue owner.** [Issue #2](https://github.com/DevJom/hris-analytics-challenge-2/issues/2) specifies a header link. At the contributor’s request, HR and Admin now access Payroll through the desktop or mobile sidebar only to avoid a duplicate link.

The page and CSV use live API responses. Follow the README to load the synthetic database and use the [payroll checks](../README.md#checking-the-numbers) to reconcile closed periods.

## Reproduce the checks

1. Follow the [README setup](../README.md#set-up). Sign in with the Admin or HR test account. Payroll opens on November 16–30, 2026 with status **Open** and payday **Dec 5, 2026**. Use the information icon to check the five-day rule. Select June 1–15, 2026 and verify **Closed** and **Jun 20, 2026**.
2. Open a payslip and compare its earnings, deductions and net pay with the selected period’s API summary. Verify pesos show two decimal places and close the payslip with Escape.
3. Select **Needs review** and open a flagged payslip. Verify that the notice explains missing clock-outs, split attendance and attendance on approved leave. Search for an employee and verify the empty state when there are no matching flagged employees.
4. Filter to one employee and export. Confirm the CSV still has every employee returned by the summary for the selected period and that the net pay column sums to the period total.
5. As Employee or Team lead, verify the Payroll link is absent and opening `/payroll` returns to Employees.
6. As HR or Admin, clear the filters, jump to page 4 and then the last page. Verify the current page highlight and disabled Next button. On a narrow screen use the arrows.
7. Open an employee, select **Next**, then **Print payslip**. Confirm the selected employee ID, pay period and totals. Check that the company logo appears and no other employee, navigation or controls appear in the printout.

## Evidence from the fixture-based interface

These screenshots and browser results predate the live API integration.

- [Desktop](screenshots/payroll.png) · [Mobile](screenshots/payroll-mobile.png) · [Payslip dialog](screenshots/payroll-payslip.png) · [Mobile payslip](screenshots/payroll-payslip-mobile.png). Screenshots hide the signed-in profile.
- Chrome checks covered widths of 320, 360, 390, 600, 768, 844, 1024, 1280 and 1440 pixels, period changes, search, filters, sorting, paging, the centered dialog and cross-page navigation, CSV download and all four roles. The touch check opened a flagged payslip, moved to the next employee and verified that leaving an empty review list preserved the search. Excel opened the download read-only with 29 columns and 100 numeric net amounts.
- [Print layout](screenshots/payroll-print.png). Chrome generated one-page PDFs on A4, Letter and Legal paper. The automated check intercepted the print request and exercised the print stylesheet separately. No physical printer was used.
- Node 22 commands from the repository root

```sh
npm --prefix web test -- test/payroll.test.ts test/pagination.test.ts test/employee-directory.test.ts test/employee-recovery.test.ts
npm --prefix api run lint
npm --prefix api run typecheck
npm --prefix api test
npm --prefix web run lint
npm --prefix web run typecheck
npm --prefix web test
```

## AI assistance

The contributor requested clearer HR review warnings and responsive layouts. Codex added amber indicators, a payslip explanation, compact phone controls and tests for employee counts and optional shift dates. The first print preview left two attendance values on a partial row. Codex moved hours worked above a three-column print grid and checked the rendered output again.

The contributor requested pagination matching the directory and a printable payslip. Codex shared the page controls, implemented the print styles and checked employee isolation with Chrome, pypdf and Poppler. An initial 320-pixel layout wrapped the arrows to a second row. Codex reduced the spacing on narrow screens.

Codex used the repository docs and upstream issues to plan the Payroll page. The follow-up requested a new feature branch and the existing bluish teal theme. A second request replaced the right-side drawer with a centered payslip and removed placeholder wording. Codex implemented the page, wrote Vitest cases and ran Chrome and Excel checks. The first browser check looked for a button where the period picker uses a combobox. The corrected check uses its accessible label. The screenshot tool also changed input caret styles during hydration. Waiting for the page to settle and preserving caret styles resolved that warning. No manual contributor edits were reported.
