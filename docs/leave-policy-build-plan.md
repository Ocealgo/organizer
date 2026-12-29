# Leave policy: build plan

Policy: "Ocealgo Leave Policy", effective 1 January 2027. Plan written 30 December 2026 against `develop` (ef4e553). Phases 1, 2 and 2b are built on `feat/leave-balance`; not merged.

## What the app has today

| Policy needs | Today |
|---|---|
| Leave type (EL / SL) | Only a reason: Sick, Personal, Family, Other |
| Balance, monthly credit, carry forward | Nothing |
| Several days in one request | One date per request |
| Half day, morning or afternoon | Half day only, always treated as the morning |
| Manager approves or rejects, admin can always decide | Works. Rejecting does not ask for a reason |
| Unapproved absence | Works: the attendance sweep marks a half day, then a full day, and it can be appealed |
| Loss of Pay (LOP) | Nothing |
| Holidays | Works: Attendance → Holidays, one date at a time |
| Special leave, medical certificate, overlap warning, planned-task warning | Nothing |

Two problems found while reading the code:

- **Withdraw looks broken for staff.** The button deletes the request, but the database rules let only admins delete leave. Found by reading, not yet reproduced. Fixed in phase 1.
- **The request rule is too loose.** An employee's own request is checked only for owner and status, so other fields, such as a past date, are not checked. Tightened in phase 1.

## How it will work

**The balance is calculated, not stored.** Credits follow from the policy start month, the person's joining month and today's date, and usage comes from the leave records. There is no monthly job that can fail or credit twice, and correcting an old record corrects the balance.

**One record per day stays.** A 5-day leave is 5 records sharing a request id, applied for and decided together. The register, monitor, planner and expenses already read one record per day, so they keep working.

**Paid or LOP is fixed at approval.** Each approved day stores how much of it is LOP (0, ½ or 1), so a later request cannot turn an already approved paid day into LOP.

**New fields**

- Leave record: `category` (EL, SL or a special type), `requestId`, `lopDays`, `rejectReason`, and later the certificate
- User: `joinedOn`, set by an admin

**One shared calculation file** (`src/attendance/leaveBalance.ts`) with unit tests, used by the employee, manager and payroll screens.

## Phases

Each phase is its own branch from `develop`.

### Phase 1: Types, balance and requests (`feat/leave-balance`)

- Request form: EL or SL, from and to dates, full day or half day (morning / afternoon), optional note. Sick leave on any day later than tomorrow needs a written reason.
- The form shows the balance and what the request will use: "3 days: 2 paid, 1 Loss of Pay".
- Checks: 7 days ahead for 3+ EL days; same-day requests only before the morning cutoff; Sundays and holidays skipped, not counted.
- Employee's Attendance screen shows EL and SL: credited, used, booked, left.
- Manager sees the whole request as one item, with balance and LOP. Rejecting needs a reason.
- Over 4 days in a month, or over 6 EL days in one block: only an admin can approve.
- Employee can cancel approved leave before it starts; the days return and the manager is told.
- Withdraw fixed, request rules tightened, `joinedOn` added to User Management.

**Done when:** a request of several days can be sent, approved, rejected and cancelled, and the balance is right after each step.

### Phase 2: LOP and payroll (built on `feat/leave-balance`)

- LOP per person per month: leave beyond the balance + automatic absences.
- LOP and EL/SL columns in the leave report, register and PDF, plus an Excel download for payroll.
- Manager can change an automatic absence to EL or SL, for someone who was genuinely ill and could not apply.
- A rejected or unanswered request, where the person did not work, counts as an unapproved absence. Today it can leave the day without one.
- Balances list for admin: everyone's EL and SL on one screen.
- A working day with nothing recorded is listed to be checked. It is not deducted, because the app does not know what happened.
- Someone the attendance sweep does not cover has no missing days, and a request turned down is only listed to be checked: without punch-ins the app cannot tell whether they worked.

**Done when:** the January LOP list matches a hand-worked example for every case above.

### Phase 2b: Salary deduction (built on `feat/leave-balance`)

Do not pay from it until one month's list has matched a manual count.

- Monthly salary per person, with the date it applies from. A raise never changes an earlier month.
- **One day's pay = monthly salary ÷ actual days in that month** (decided 30 December 2026). ₹26,000 is ₹838.71 a day in a 31-day month and ₹928.57 in a 28-day February.
- Deduction = one day's pay × LOP days, rounded to the rupee once, at the end.
- Month-end list: salary, LOP days, deduction, amount after deduction. An admin checks and locks the month, then downloads it in Excel. Anyone with a request or an appeal waiting, or no salary set, is left out of the lock and named. A locked month is never edited: it is unlocked and locked again.
- Salaries are stored apart from the user profile, which every approved user can read. The database rules enforce who sees them:
  - Admins and super admins: see and edit staff and managers' salaries, check and lock the month, download it.
  - An admin's own salary: seen by them, edited only by a super admin. Other admins do not see it.
  - Managers: their team's LOP days, no salaries.
  - Everyone else: their own only.
- Everyone's own screen is "Leave & attendance", with three tabs: Leave (opens first), Attendance and Salary. Salary shows a person their own month: salary, LOP dates, deduction, "After Loss of Pay". A card, "My salary for January", says how many days are Loss of Pay; the amounts are hidden until it is tapped. "Estimate" until the month is locked, then "Final". Each LOP date opens that day, where an automatic absence can be appealed.
- Someone who joined part-way through a month is paid for the days from their joining date, if an admin has entered it.
- Someone whose account is deactivated leaves the list. Lock their last month before deactivating them.
- Not included: PF, ESI, professional tax, TDS, payslips.

Built with the default, to confirm with the accountant: Sundays and holidays are never LOP, but no work and no paid leave in the whole month means no salary for it.

### Phase 3: Help for the manager (`feat/leave-checks`)

- Warning when someone else in the team is away on the same dates.
- Office staff: the open tasks on those dates, with links to move or reassign them. Field staff: the planned beats.
- Medical certificate: photo or PDF from the 3rd sick day in a row, "Certificate missing" until added. Visible only to the employee, their manager and admins.
- Company cancels approved leave: reason required, days return, notice waived for the new dates.
- Team leave calendar.

### Phase 4: Special leave (`feat/special-leave`)

- Maternity, paternity, bereavement, marriage and sterilisation leave, each with its own limit, outside the balance and the monthly limit.
- Working on a Sunday or holiday: comp-off due, or double wages + 1 day off, shown to the manager and in the payroll list.

### Phase 5: Year end (needed before 31 December 2027)

- The calculation carries up to 12 EL forward from phase 1, so nothing has to run on the night.
- December reminder to anyone about to lose EL or SL.

## From 1 January until phase 1 is live

Staff keep using the current request form, so nothing has to be written on paper. When phase 1 goes live, requests dated from 1 January are read as **Sick → SL, everything else → EL**. An admin can change any of them.

Before 1 January: add the 2027 holidays in Attendance → Holidays. A holiday that is not entered is treated as a working day, and people will be marked absent.

## Defaults I'll use (say if you want otherwise)

1. **First credit:** everyone gets 1 EL + 1 SL on 1 January 2027 itself.
2. **Joining month:** taken from the date the account was made, until an admin enters the real date. Only matters for people joining after 1 January.
3. **Future leave** is checked against the balance on the leave date, not today. In January you can book 3 EL for March.
4. **A request partly beyond the balance** is allowed: paid first, the rest LOP, shown before sending.
5. **EL and SL do not mix.** SL running out does not use EL; the person can apply for EL instead.
6. **Sundays and holidays inside a leave** are not counted, and do not break "3 sick days in a row".
7. **"Before the usual start time"** means the morning cutoff in Settings (10:00 unless changed). After it, the automatic half day applies.
8. **Automatic absence is always LOP**, even with balance left, unless a manager changes it.
9. **Missing certificate** is only flagged; it does not become LOP by itself.
10. **Admins and super admins** are left out of balances at first. Managers are included, and an admin decides theirs.
11. **Short permission** (1–2 hours) stays a call or message, not in the app.

## Main risks

- **Limits are checked on screen, not by the database.** Rules cannot add up a person's leave. They will stop employees approving their own leave or setting their own LOP, but a manager's balance check is done by the app.
- **Afternoon half days touch the start-day screens.** Today "afternoon is leave" only occurs after an appeal, so the field and office home screens and the appeal rules need changing with it.
- **LOP affects salary.** Compare the first month's list with a manual count before payroll uses it.

## Testing and release

- Unit tests for the calculation: joining mid-year, half days, carry forward, partial LOP, cancelling.
- Rules tests for who can create, cancel, approve and set LOP.
- One leave e2e spec per phase while building; full regression after merging to `develop`.
- Each phase with rule changes needs the rules deployed along with the app: ocealgo-team first, production only when you say so.
