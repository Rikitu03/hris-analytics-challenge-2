# Payroll rules

These rules are **simplified for this exercise**. They are based on Philippine practice but are **not legal or tax advice**. Do not use them to pay real people.

Closed payslips in the `payslips` table (June to September 2026) follow these rules exactly. You can use them to check your work.

## Pay periods

- There are two pay periods each month: the 1st to the 15th, and the 16th to the last day.
- Pay day is 5 days after the period ends.
- Periods from June to September are `closed`. They have payslips. Periods from October to November are `open`. They have no payslips yet.

## Rates

Every employee has a monthly salary. All rates come from it.

| Rate | Formula |
|---|---|
| Basic pay per period | monthly salary ÷ 2 |
| Daily rate | monthly salary × 12 ÷ 261 |
| Hourly rate | daily rate ÷ 8 |
| Per-minute rate | hourly rate ÷ 60 |

261 is the number of workdays in a year. Every employee works 8 paid hours a day.

## Shifts and schedules

| Shift | Start | End | Unpaid break |
|---|---|---|---|
| Day | 09:00 | 18:00 | 13:00 to 14:00 |
| Mid | 13:00 | 22:00 | 17:00 to 18:00 |
| Night | 22:00 | 07:00 the next day | 02:00 to 03:00 the next day |

- Each shift is 9 hours with a 1-hour unpaid break, so 8 paid hours.
- An employee's shift and rest days come from `shift_assignments`. Look up the assignment that covers the date.
- A **shift date** is the date the shift starts. A night shift that starts on 3 June at 22:00 and ends on 4 June at 07:00 has shift date 3 June.
- A **scheduled workday** is a day that is not one of the employee's rest days.
- All times are Philippine time (UTC+08:00). Count time in whole minutes.

## Late and undertime

- **Late** minutes = time in − scheduled shift start, if time in is after the start. There is no grace period.
- **Undertime** minutes = scheduled shift end − time out, if time out is before the end.
- Late and undertime minutes are reported as they are, break included. They are the `late_minutes` and `undertime_minutes` columns in `payslips`. They do not set the deduction.
- **Deductible** minutes = scheduled paid minutes not covered by the day's attendance logs.
- The unpaid break is never deductible. If time in or time out falls inside the break, only the paid minutes outside the break count.
- If a day has more than one log, late uses the first time in and undertime uses the last time out. Merge logs that overlap. A gap between logs is deductible, except for the break.
- Time outside the shift never makes up for missed shift time.
- Each missed minute counts once. A day has at most 480 deductible minutes, because a shift has 480 paid minutes.
- Nothing is deductible on a day of approved **paid** leave. See [Absences](#absences).
- Deduction = deductible minutes in the period × per-minute rate.

Examples for the day shift (09:00 to 18:00, break 13:00 to 14:00) at ₱24,000 a month:

| Time in | Time out | Late | Undertime | Deductible | Deduction |
|---|---|---|---|---|---|
| 09:00 | 18:00 | 0 | 0 | 0 | ₱0.00 |
| 09:00 | 12:00 | 0 | 360 | 300 | ₱689.66 |
| 14:00 | 18:00 | 300 | 0 | 240 | ₱551.72 |
| 13:30 | 18:00 | 270 | 0 | 240 | ₱551.72 |
| 12:00 | 12:30 | 180 | 330 | 450 | ₱1,034.48 |
| 09:00, 15:00 | 12:00, 18:00 | 0 | 0 | 120 | ₱275.86 |
| 06:00, 14:00 | 08:00, 18:00 | 0 | 0 | 240 | ₱551.72 |
| No log | No log | 0 | 0 | 0 | ₱0.00 here. The absence deduction is ₱1,103.45 (480 minutes) |

> **Changed rules, for maintainer review.** The deduction, including its split-day rule, is an intentional deviation from the original rule. The paid-leave rule is a clarification, because the original rules did not cover that case.
>
> - **Original formula:** deduction = (late minutes + undertime minutes) × per-minute rate.
> - **Problem:** it also charged for the unpaid break, so a day partly worked could cost more than an absence. Working 12:00 to 12:30 cost 510 minutes (₱1,172.41). An absence costs 480 minutes (₱1,103.45).
> - **Revised rule:** deduct only the scheduled paid minutes missed. The same day now costs 450 minutes (₱1,034.48), so the 30 minutes worked are paid.
> - **Split days:** late and undertime only look at the first time in and the last time out. They miss a gap between logs, and a log outside the shift can hide missed time. The revised rule deducts both. Deductible minutes can therefore be more than late + undertime.
> - **Paid leave:** an employee who comes in on approved paid leave must not lose more than one who stays on leave. So nothing is deducted.
> - **Closed payslips:** they match both versions. No workday log in the data reaches into a break. No day has more than one log, and no day of approved leave has a log. So the payslips cannot show which version is right.

## Absences

- A scheduled workday with no attendance log is an **absence**, unless the employee has approved **paid** leave that day.
- Approved **unpaid** leave (`UL`) is an absence.
- If an employee clocks in on a scheduled workday with approved **paid** leave, there is no late, undertime or absence deduction. Late, undertime and worked minutes are still reported. Approved overtime and premiums follow their usual rules. The leave is not cancelled, and there is no extra pay for coming in.
- Mark any day with approved leave and an attendance log as needing HR review (`review_days`).
- Deduction = absent days × daily rate.
- A holiday is never an absence.

## Missing time out

Sometimes an attendance log has no time out.

- Count the day up to the shift's scheduled end. Undertime for that day is 0.
- Mark the day as needing HR review (`review_days` on the payslip).

## Overtime

- Only **approved** overtime requests are paid. Pending, rejected and cancelled requests are not paid.
- Pay only the part of the request that overlaps the time the employee was actually clocked in, from time in to time out.
- On a workday, time inside the scheduled shift is not overtime. Only time outside the shift counts.
- On a rest day, all of the overlapping time counts as overtime.
- Overtime pay = overtime minutes × per-minute rate × multiplier.

| Day | Multiplier |
|---|---|
| Regular day | 125% |
| Rest day or special day | 169% (130% × 130%) |
| Regular holiday | 260% (200% × 130%) |

If more than one row applies, use the highest.

## Work on a rest day

Time worked on a rest day is paid only through approved overtime. There is no other pay for it.

## Night premium

- Add 10% of the per-minute rate for each paid minute worked between 22:00 and 06:00.
- Paid minutes are minutes inside the shift (minus the break) plus paid overtime minutes.

## Holidays

| Holiday type | If not worked | If worked |
|---|---|---|
| Regular holiday | No change to pay | +100% of the per-minute rate for each minute worked |
| Special day | No change to pay | +30% of the per-minute rate for each minute worked |

- Employees are paid monthly, so a holiday off costs nothing.
- A day is a holiday if the **shift date** is a holiday.
- Minutes worked are minutes inside the shift, minus the break.
- On a holiday there are no late, undertime or absence deductions.
- If a holiday falls on a rest day, the holiday premium does not apply. Time worked that day is paid only through approved overtime, using the highest multiplier that applies.
- The `holidays` table lists the holidays in the data window.

## Joining or leaving mid-period

If an employee joins or leaves during a period:

basic pay = (monthly salary ÷ 2) × scheduled workdays while employed ÷ scheduled workdays in the period

- Holidays count as scheduled workdays.
- Use the employee's rest days. For days before they joined or after they left, use their nearest shift assignment.
- SSS, PhilHealth and Pag-IBIG are deducted in full for any period with at least one employed day.

## Gross pay

gross pay = basic pay + overtime pay + night premium + holiday pay − late and undertime deduction − absence deduction

## Contributions

| Contribution | Employee share each period |
|---|---|
| SSS | 5% of monthly salary ÷ 2. Count salary up to ₱35,000 only. |
| PhilHealth | 2.5% of monthly salary ÷ 2. Count salary between ₱10,000 and ₱100,000. |
| Pag-IBIG | ₱100 |

"Count salary between ₱10,000 and ₱100,000" means: use ₱10,000 if the salary is lower, and ₱100,000 if it is higher.

## Withholding tax

taxable pay = gross pay − SSS − PhilHealth − Pag-IBIG

Find the row for the taxable pay:

| Taxable pay | Tax |
|---|---|
| Less than ₱10,417 | 0 |
| ₱10,417 to less than ₱16,667 | 15% of the amount over ₱10,417 |
| ₱16,667 to less than ₱33,333 | ₱937.50 + 20% of the amount over ₱16,667 |
| ₱33,333 to less than ₱83,333 | ₱4,270.70 + 25% of the amount over ₱33,333 |
| ₱83,333 to less than ₱333,333 | ₱16,770.70 + 30% of the amount over ₱83,333 |
| ₱333,333 or more | ₱91,770.70 + 35% of the amount over ₱333,333 |

If taxable pay is below zero, tax is 0.

## Net pay

net pay = gross pay − SSS − PhilHealth − Pag-IBIG − withholding tax

## Rounding

- Work in centavos (1 peso = 100 centavos).
- Work out each payslip line exactly, then round it **once** to the nearest centavo. Round halves up.
- Do not round rates or single days first. For example, 10 late minutes cost 10 × 24,000 × 12 ÷ 261 ÷ 480 = 22.988…, which rounds to ₱22.99.
- Gross pay, net pay and taxable pay are sums of rounded lines. Tax is rounded once.

## Worked example

An employee earns ₱24,000 a month. They work the day shift with Saturday and Sunday off. Period: 1 to 15 June 2026. 12 June is a regular holiday (Independence Day).

What happened:

- 2 June: time in 09:10.
- 3 June: overtime request 18:00 to 19:30, approved. Time out 19:00.
- 4 June: no attendance, no leave.
- 12 June: worked the full shift on the holiday.
- Every other workday: on time, 09:00 to 18:00.

Rates:

- Daily rate = 24,000 × 12 ÷ 261 = 1,103.448…
- Per-minute rate = 1,103.448… ÷ 480 = 2.29885…

| Line | Working | Amount |
|---|---|---|
| Basic pay | 24,000 ÷ 2 | ₱12,000.00 |
| Overtime pay | 60 minutes (18:00 to 19:00) × 2.29885… × 125% | ₱172.41 |
| Night premium | no minutes between 22:00 and 06:00 | ₱0.00 |
| Holiday pay | 480 minutes × 2.29885… × 100% | ₱1,103.45 |
| Late and undertime | 10 minutes × 2.29885… | −₱22.99 |
| Absence | 1 day × 1,103.448… | −₱1,103.45 |
| **Gross pay** | | **₱12,149.42** |
| SSS | 24,000 × 5% ÷ 2 | ₱600.00 |
| PhilHealth | 24,000 × 2.5% ÷ 2 | ₱300.00 |
| Pag-IBIG | | ₱100.00 |
| Taxable pay | 12,149.42 − 600 − 300 − 100 | ₱11,149.42 |
| Withholding tax | 15% × (11,149.42 − 10,417) | ₱109.86 |
| **Net pay** | 12,149.42 − 600 − 300 − 100 − 109.86 | **₱11,039.56** |

## Where the settings live

The `payroll_settings` table holds these numbers as JSON: workdays per year, contribution rates, the tax table, overtime multipliers, the night premium and holiday premiums.
