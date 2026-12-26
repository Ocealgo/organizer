# Notifications for office staff

Every notification an office worker receives or causes: what it says, who
gets it, when, and where tapping it lands.

This covers the **office side** only. The rules for the whole app are in
[NOTIFICATIONS.md](../NOTIFICATIONS.md). If the two disagree, the code wins.
Fix whichever document is wrong.

> **Who counts as office staff:** an account with role `staff` ("Staff ·
> Office"). These people work from the Work screen
> ([WorkView.tsx](../src/pages/staff/WorkView.tsx)), not the field duty screen.
> The retired office roles (`online_sales`, `offline_marketing`,
> `online_marketing`) also land on the Work screen, but the attendance sweep
> never checks them. Move them to `staff`.

---

## 1. The one pipeline

Nothing in the app sends a notification directly. Each one is a document in the
**`alerts`** collection. Two readers pick it up: the bell inside the app, and
a Cloud Function that sends a push to the phone. The only exception is the
18:00 reminder (see §4).

```mermaid
flowchart TB
    subgraph Sources["Something happens"]
        A1["Office worker<br/>(Work screen)"]
        A2["Manager / admin<br/>(Dashboard)"]
        A3["Server schedule<br/>(functions/attendance.js,<br/>functions/push.js)"]
    end

    A1 -->|writes| Q[("alerts<br/>collection")]
    A2 -->|writes| Q
    A3 -->|writes| Q

    Q --> B["🔔 NotificationBell<br/>live listener, newest 20<br/>only while app is open"]
    Q -->|onDocumentCreated| P["pushOnAlert<br/>functions/push.js"]

    P --> R["Resolve audience<br/>toUid / toRole / aboutUid"]
    R --> T[("push_tokens<br/>one per device")]
    T --> F["FCM web push<br/>data-only, high priority"]
    F --> SW["Service worker sw.ts<br/>shows notification"]
    SW -->|tap| L["Open /?go=… deep link"]

    S18["endOfDayReminder<br/>18:00 IST"] -.->|push only,<br/>no alerts doc| F
```

Both the bell and the push use the **same addressing rules**, so an alert
cannot reach different people in the app and on the phone. If you change one,
change the other:

| Rule | Bell (client) | Push (server) |
|---|---|---|
| Who is "management" | `isManagement()` in [permissions.ts](../src/auth/permissions.ts) | `MANAGEMENT_ROLES` in [push.js](../functions/push.js) |
| Who is "admins" | `isAdminRole()` | `ADMIN_ROLES` |
| Manager only hears about own team | `useCanSee()` in [team.ts](../src/data/team.ts) | `managerSees()` in `recipientsFor` |

---

## 2. How an alert finds its reader

Office alerts use three address shapes:

```mermaid
flowchart TD
    E["Alert written"] --> Q1{"toUid set?"}
    Q1 -->|yes| ONE["That one person only<br/>(their bell + their devices)"]
    Q1 -->|no| Q2{"toRole?"}
    Q2 -->|admins| ADM["admin + super_admin"]
    Q2 -->|everyone| ALL["every approved account<br/>(never written today)"]
    Q2 -->|admin_group<br/>or missing| MG["admin + super_admin<br/>+ sales managers"]
    MG --> Q3{"aboutUid set?"}
    Q3 -->|no| MGALL["all sales managers"]
    Q3 -->|yes| MGF["only sales managers who<br/>can see that person:<br/>their own manager, or any<br/>manager if they have none"]
```

### The sign-off rule (requests that need approval)

When an office worker asks for something to be approved (a monthly plan, a
finished month, leave, a password reset), the alert goes to **their reporting
manager plus the admins**. The helper is `signOffAudience` /
`addSignOffAlert` in [team.ts](../src/data/team.ts). For password resets the
same rule is repeated in [passwordRequests.js](../functions/passwordRequests.js).

```mermaid
flowchart LR
    W["Office worker files<br/>a request"] --> Q{"Has a<br/>Reports to?"}
    Q -->|yes| M["Alert 1: toUid = manager"]
    Q -->|yes| AD["Alert 2: toRole = admins<br/>exceptUid = manager"]
    Q -->|no| G["One alert: toRole = admin_group<br/>(admins + every sales manager)"]
```

The admins' copy carries `exceptUid: <manager>`, and both the bell and the push
skip that person. So a manager who is also an admin gets one copy, not two.

So in practice an office worker hears only about **their own** record, and
their manager hears only about **their own** reports.

---

## 3. Everything an office worker receives

All of these are addressed `toUid: <the worker>`. **Title** is the heading the
phone shows, from `titleFor()` in [push.js](../functions/push.js).

### Tasks: [src/data/tasks.ts](../src/data/tasks.ts)

| Type | Title on phone | Example message | When | Tap opens |
|---|---|---|---|---|
| `task_assigned` | New task | *Manoj gave you a task for 2026-12-05: Design the Diwali poster* | someone else creates or reassigns a task to you (not when you set your own) | that task |
| `task_closed` | Task approved | *Manoj approved "Diwali poster"* | your manager or an admin moves it Done → Closed, one at a time or with *Close all shown* | that task |
| `task_reopened` | Task sent back | *Manoj reopened "Diwali poster": the gold is too dark* | Done or Closed work is sent back to In progress, with a note | that task |
| `task_comment` | New comment | *Manoj on "Diwali poster": use the gold palette* | someone else comments or adds a link on a task you are assigned to or set | that task |
| `task_mention` | You were mentioned | *Manoj mentioned you on "Diwali poster": @Sana Staff the gold is off* | someone names you with @ in a comment on a task. If you were not on it, the mention adds you (*Manoj added you to "Diwali poster": …*) and it shows under Shared with you | that task |
| `task_deleted` | Task deleted | *Manoj Manager deleted the task "Diwali poster"* | whoever set a task of yours deleted it | your tasks |
| `task_due` | Due tomorrow | *"Diwali poster" is due tomorrow* | 09:00, an unfinished task of yours has its target date tomorrow | that task |

### Monthly plan: [src/data/plans.ts](../src/data/plans.ts)

| Type | Title on phone | Example message | When | Tap opens |
|---|---|---|---|---|
| `plan_returned` | Plan sent back | *Manoj sent back your December 2026 plan: add the brochure* | reviewer returns a submitted plan, **or** a submitted month (the message says "month") | My plan |
| `plan_approved` | Plan approved | *Manoj approved your December 2026 plan · 46 tasks are on your days* | approval, which also creates every task on its date | My plan |
| `month_closed` | Month closed | *Manoj closed your December 2026: 40 of 46 tasks done* | reviewer closes the month and the counts are frozen | My plan |

> Approving a plan creates up to hundreds of tasks, but they do **not** send
> one `task_assigned` each. You get the single `plan_approved` alert instead.

### Attendance: [functions/attendance.js](../functions/attendance.js)

| Type | Title on phone | Example message | When | Tap opens |
|---|---|---|---|---|
| `duty_not_started` (warning) | Start your day | *Start your day by 10:00 or today is recorded as a half day off. Open the app and tap Start day, it takes a moment.* | 10 min before each cutoff, only if you have not started and are not on leave | Work screen (Start day is at the top) |
| `duty_not_started` (marked) | Start your day | *Day not started by 10:00, so a half day of leave was recorded automatically. You can still start from 13:00; not started by 14:00 and it becomes a full day. If that is wrong, open Leave, tap "This is wrong" and give the hours you worked. Your manager decides.* | at the cutoff, when leave is written or a half day is upgraded to a full one. The afternoon sentence appears only on a half day | Leave |
| `duty_not_started` (half-day warning) | Start your day | *Your morning is recorded as a half day. Start your day by 14:00 (you can from 13:00) or the whole day is recorded as leave. Open the app and tap Start day.* | 10 min before the full-day cutoff, to anyone whose **automatic** half day still stands. Not sent for leave they asked for, or one under appeal | Work screen |
| `duty_auto_closed` | A day was left open | *You did not end your day, so it was closed automatically at 23:59.* | 23:59 sweep finds your day still open | Work screen |

### Leave: [LeaveTracker.tsx](../src/pages/sales/LeaveTracker.tsx)

| Type | Title on phone | Example message | When | Tap opens |
|---|---|---|---|---|
| `leave_approved` | Your leave | *Your full day leave on 12 Sep was approved.* | manager or admin approves leave you asked for | Leave |

---

## 4. A working day, minute by minute

These are the default times. A super admin can change them in **Settings →
Attendance** (`config/settings.attendance`). The sweep runs every 5 minutes and
reads the settings each time, so a change takes effect the same day. It does
nothing on Sundays, on holidays, when attendance is switched off, or for anyone
listed in `exemptUids`.

```mermaid
flowchart TD
    START(["Working day begins"]) --> S0{"Started day<br/>before 09:50?"}
    S0 -->|yes| WORK
    S0 -->|no| W1["09:50 · ALERT to worker<br/>'Start your day by 10:00…'"]
    W1 --> S1{"Started by 10:00?"}
    S1 -->|yes| WORK
    S1 -->|no| H["10:00 · half-day leave written<br/>(autoMarked)<br/>ALERT to worker: 'half day recorded…'"]
    H --> HOLD["Start day is locked<br/>until 13:00 (halfDayResumeAt)"]
    HOLD --> W2["13:50 · ALERT to worker<br/>'Start by 14:00 or the whole<br/>day is recorded as leave'"]
    W2 --> S2{"Started by 14:00?"}
    S2 -->|yes| WORK
    S2 -->|no| FULL["14:00 · upgraded to full day<br/>ALERT to worker: 'full day recorded…'"]

    WORK["Working<br/>(duty_sessions, kind: office)"] --> END{"Ends day with note?"}
    END -->|"blocker written"| BLK["ALERT day_blocked<br/>to manager, or admin_group"]
    END -->|"no blocker"| DONE(["Day closed"])
    BLK --> DONE
    END -->|"still open at 18:00"| R18["18:00 · PUSH only, not in the bell<br/>'You are still clocked in…'"]
    R18 --> END2{"Ends day<br/>before 23:59?"}
    END2 -->|yes| DONE
    END2 -->|no| AC["23:59 · day auto-closed<br/>ALERT to worker<br/>ALERT to admin_group (aboutUid)"]

    H -.->|"worker appeals in Leave,<br/>manager removes it"| CLR["Cleared: the 14:00 stage<br/>skips them for the rest of the day"]
```

Points worth knowing:

- **Warnings go only to people who need them.** If you have already started,
  or have leave for the day, you are not warned. The one exception is an
  automatic half day that is still standing. It is about to become a full
  day, so its owner gets the 13:50 warning.
- **Each stage fires once per day per configured time.** This is recorded in
  `attendance_runs/<date>`, keyed like `warnHalf@09:50`. If an admin moves a
  cutoff after it has fired, the new time fires again.
- **A missed tick catches up.** The sweep always runs the latest stage that
  is due, so a cold start at 10:07 still marks the half day.
- **An appeal holds.** If a manager removes an automatic half day, the 14:00
  stage leaves that person alone for the rest of the day.
- **The 18:00 reminder is not an `alerts` document.** It goes straight to
  push and never appears in the bell. Office staff get their own wording and
  the link `/?go=today`. Field reps get the meter-reading wording.

---

## 5. Task board flow

Which moves on the task board send a notification, and to whom. "Setter" is
the task's `reporterUid` (whoever set it). "Assignee" is the person doing it.

```mermaid
stateDiagram-v2
    [*] --> todo: created by manager<br/>🔔 task_assigned → assignee
    [*] --> todo: created by self / from plan<br/>(no alert)
    todo --> in_progress: (no alert)
    in_progress --> in_review: 🔔 task_status → setter
    in_progress --> blocked: 🔔 task_status → setter
    blocked --> in_progress
    in_review --> done: (no alert, shows in To close)
    in_progress --> done: (no alert, shows in To close)
    done --> closed: manager/admin closes<br/>🔔 task_closed → assignee
    done --> in_progress: reopened with note<br/>🔔 task_reopened → assignee
    closed --> in_progress: reopened with note<br/>🔔 task_reopened → assignee
    closed --> [*]

    note right of in_review
        Any comment or link, any state:
        🔔 task_comment → assignee + setter,
        never the writer
    end note
```

- **No alert is sent when you notify yourself.** If you set your own task and
  move it to In review, nobody is told.
- **Done is quiet on purpose.** Managers see finished work in the **To close**
  count on the dashboard, so they are not pinged once per task.
- **Reassigning** sends `task_assigned` to the new assignee. The old assignee
  is not told.
- Every task alert links to `/?go=tasks&task=<id>`. The worker's Work screen
  and the manager's dashboard both open that task directly.

---

## 6. Monthly plan flow

```mermaid
stateDiagram-v2
    [*] --> draft: worker builds plan
    draft --> submitted: worker sends<br/>🔔 plan_submitted → manager + admins
    submitted --> returned: reviewer sends back<br/>🔔 plan_returned → worker<br/>(resending alerts manager again)
    returned --> submitted
    submitted --> submitted: reviewer trims rows<br/>(no alert)
    submitted --> approved: reviewer approves, tasks created<br/>🔔 plan_approved → worker
    approved --> month_submitted: worker submits month<br/>🔔 month_submitted → manager + admins
    month_submitted --> approved: reviewer sends month back<br/>🔔 plan_returned ("month") → worker
    month_submitted --> closed: reviewer closes, counts frozen<br/>🔔 month_closed → worker
    closed --> [*]
```

Links: the worker's alerts open `/?go=plan` (My plan). The manager's alerts
open `/?go=plans&plan=<id>` (Team plans, with that plan open).

---

## 7. What an office worker's actions send to others

| Worker does | Type | Title on phone | Goes to | Tap opens |
|---|---|---|---|---|
| Moves a task someone else set to In review or Blocked | `task_status` | Task updated | the setter | that task |
| Comments or adds a link on a task | `task_comment` | New comment | assignee + setter, not the writer | that task |
| Sends a monthly plan | `plan_submitted` | Plan to approve | manager + admins (sign-off rule) | Team plans → that plan |
| Submits the month | `month_submitted` | Month to close | manager + admins | Team plans → that plan |
| Writes a **blocker** when ending the day, or adds a new one to that day's note | `day_blocked` | Someone is blocked | manager only, or `admin_group` if no manager | Monitor office staff |
| Asks for leave, or to cancel leave | `leave_requested` | Leave to approve | manager + admins | (no link) |
| "Ask for a reset" on the sign-in screen | `password_reset_requested` | Ocealgo | manager + admins | (no link) |
| Forgets to end the day (23:59) | `duty_auto_closed` | A day was left open | `admin_group`, filtered by `aboutUid` | (no link) |

About `day_blocked`, from `saveNote` in [OfficeDay.tsx](../src/pages/staff/OfficeDay.tsx):

- An alert is sent **only when the blocker text changes** to something new and
  not empty. Saving the same blocker again sends nothing. Clearing it sends
  nothing.
- Only the first 200 characters go into the message. The whole text (up to
  1,000) is saved on the day.
- Unlike the sign-off requests, admins do **not** get their own copy when the
  worker has a manager.

---

## 8. Where it arrives, by device

Push has to be switched on **per device**, under **Account → Notifications**
([PushSetting.tsx](../src/components/PushSetting.tsx)). It has to start from a
tap because iOS refuses a permission prompt that does not come from a tap.

| Office worker uses… | Bell | Push alerts | 18:00 reminder |
|---|---|---|---|
| Installed web app, Android (Chrome) | ✅ | ✅ once switched on | ✅ push |
| Installed web app, iPhone (iOS 16.4+) | ✅ | ✅ once switched on | ✅ push |
| Desktop browser | ✅ | ✅ once switched on | ✅ push |
| Safari **tab** on iPhone (not added to home screen) | ✅ | ❌ never | ❌ |
| Private / incognito window | ✅ | ❌ | ❌ |

Everyone uses the **web app**, installed from the browser. The repo also holds
an Android app build (Capacitor), but nobody uses it. It gets no pushes, and
its local 18:00 reminder is set only by the field punch-in.

**If an office worker gets nothing on their phone,** check these in order:
push switched on under Account → Notifications on *that* device; on iPhone,
the app opened from the home-screen icon rather than a Safari tab; iOS 16.4 or
later.

Tokens are stored in `push_tokens`, one per device. The client cannot read
them. The server deletes a token when a send to it fails permanently.

---

## 9. Not notified, on purpose

- **Starting the day, finishing a task (Done), logging work, or saving a note
  without a blocker.** These are ordinary work. Managers read them in
  *Monitor office staff* and the *Office work report*.
- **Each task created by an approved plan.** One `plan_approved` covers them.
- **One office worker about another.** A worker's bell shows only their own
  record.
- **The admins' copy of a blocker** when the worker has a manager (see §7).

---

## 10. Gaps, and what was done about them

Four gaps came from reading the code while writing this document. Three are
fixed. The second applied only to the Android app, which nobody uses.

| # | Gap | Now |
|---|---|---|
| 1 | Tapping a push while the app was already open left an office worker on whatever screen was up. The field screen followed the link and the Work screen did not. | **Fixed.** [WorkView.tsx](../src/pages/staff/WorkView.tsx) listens for the service worker's `NAVIGATE` message, as [SalesView.tsx](../src/pages/sales/SalesView.tsx) does. A second tapped task opens even when the board is already open. |
| 2 | Office staff on the Android app got no pushes and no 18:00 reminder. | **Not needed.** Everyone uses the installed web app, where the 18:00 reminder already arrives as a push from `endOfDayReminder`. Revisit this only if the Android app is ever rolled out. |
| 3 | No warning before an automatic half day became a full day. The 13:50 warning skipped anyone with leave, including the half day the sweep had written itself. | **Fixed** for office staff and field reps alike ([attendance.js](../functions/attendance.js)). The 10:00 message names the afternoon window, and the 13:50 warning now goes to anyone whose automatic half day is untouched. Leave somebody asked for, or one under appeal, is still not warned. No warning is sent if Settings put the afternoon start at or after the full-day cutoff, because the sweep will not upgrade the half day then either. |
| 4 | A manager who is also an admin got two copies of every sign-off request. | **Fixed.** The admins' copy carries `exceptUid`, which the bell and `recipientsFor` in push.js both skip ([team.ts](../src/data/team.ts), [passwordRequests.js](../functions/passwordRequests.js)). |

---

## 11. Adding an office notification

1. Write an `alerts` document: `type`, `message`, `relatedId`, `read: false`,
   `createdAt`, and **one** address. For anything that needs approval, use
   `addSignOffAlert(worker, …)` rather than writing your own addressing.
2. Give it a `url` beginning with `/` (for example `/?go=tasks&task=<id>`), and
   make sure **WorkView** (worker side) or **AdminDashboard** (manager side)
   handles that `go` value.
3. Add the type to the `Alert` union in [types.ts](../src/types.ts).
4. Add a title in `titleFor()` in [push.js](../functions/push.js). Without
   one, the phone shows the heading "Ocealgo".
5. Add a row here and in [NOTIFICATIONS.md](../NOTIFICATIONS.md).
