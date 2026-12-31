import { test, expect } from './fixtures/app'
import { testDate } from './fixtures/clock'
import {
  approvedLeave, autoMarkedLeave, leaveBook, makeSuperAdmin, noLeaveRecorded, noOneOnDuty,
} from './fixtures/seed'
import { localDateStr } from '../../src/utils/date'

/**
 * Automatic absence, and arguing with it.
 *
 * The sweep marks a day nobody started. That is a decision about a person made
 * while they were not there, so the whole feature rests on them being able to
 * say it was wrong — and these cover the two ways that stopped working.
 */

/** So many working days ago. Never a Sunday: the app ignores an automatic mark on one. */
const dayBefore = (days: number) => {
  const d = testDate()
  for (let left = days; left > 0;) {
    d.setDate(d.getDate() - 1)
    if (d.getDay() !== 0) left--
  }
  return localDateStr(d)
}

const lastSunday = () => {
  const d = testDate()
  d.setDate(d.getDate() - d.getDay())
  return localDateStr(d)
}

/** Open one of the tabs of "Leave & attendance", on the month the seeded record is in. */
async function openLeave(page: any, date: string, tab = 'Attendance') {
  await page.getByRole('button', { name: /^Leave & attendance/ }).click()
  await expect(page.getByRole('heading', { name: 'Leave & attendance' })).toBeVisible()
  await page.getByRole('button', { name: tab, exact: true }).click()
  if (date.slice(0, 7) !== localDateStr().slice(0, 7)) {
    await page.getByRole('button', { name: 'Previous month' }).click()
  }
}

test.describe('an automatic absence the officer disputes', () => {
  test.beforeEach(async () => {
    // The sweep only marks somebody who did not punch in, so the record only
    // makes sense in a world where they did not. And the book has to be empty
    // before one is written into it: these specs assert on what a single leave
    // record says, and the previous spec's appeal arriving late reads as this
    // one's.
    await noOneOnDuty()
    await noLeaveRecorded()
  })

  /**
   * The appeal used to close at midnight.
   *
   * The button was drawn only for a leave dated today or later, and the sweep
   * writes against the day it happened. The reasons it exists for — a flat
   * battery, no signal in a godown — are the same reasons the officer does not
   * see the notification until the next morning, so the only people who could
   * appeal were the ones it was right about.
   */
  test('a leave marked yesterday can still be appealed today', async ({ page, loginAs }) => {
    const yesterday = dayBefore(1)
    await autoMarkedLeave('rep', yesterday, 'half_day')

    await loginAs('rep')
    await openLeave(page, yesterday)

    await expect(page.getByText(/Marked automatically/)).toBeVisible()
    const appeal = page.getByRole('button', { name: 'This is wrong' })
    await expect(appeal).toBeVisible()

    await appeal.click()
    // The morning was marked, so which part is not asked: only the hours.
    await expect(page.getByText('What did you work?')).toHaveCount(0)
    await page.getByLabel('Started at').fill('09:00')
    await page.getByLabel('Finished at').fill('12:30')
    await page.getByPlaceholder(/Phone battery died/).fill('Phone battery died on the bus.')
    await page.getByRole('button', { name: 'Send to my manager' }).click()

    await expect(page.getByText('Cancellation requested')).toBeVisible()
    await expect(page.getByText('You said: Phone battery died on the bus.')).toBeVisible()
  })

  test('the notice on Leave goes to the appeal, where the notification sends people', async ({ page, loginAs }) => {
    const id = await autoMarkedLeave('rep', dayBefore(1), 'half_day')
    await loginAs('rep')
    await page.getByRole('button', { name: /^Leave & attendance/ }).click()
    await page.getByTestId('absence-notice').getByRole('button', { name: 'This is wrong' }).click()
    await expect(page.locator(`#leave-${id}`).getByTestId('appeal-form')).toBeInViewport()
  })

  /** An explanation is the point of the appeal, so it is not optional. */
  test('an automatic leave cannot be appealed without saying what happened', async ({
    page, loginAs,
  }) => {
    const yesterday = dayBefore(1)
    await autoMarkedLeave('rep', yesterday, 'half_day')

    await loginAs('rep')
    await openLeave(page, yesterday)

    await page.getByRole('button', { name: 'This is wrong' }).click()
    await page.getByRole('button', { name: 'Send to my manager' }).click()

    await expect(page.getByText('Say what happened — your manager decides on this.')).toBeVisible()
    await expect(page.getByText('Cancellation requested')).toHaveCount(0)
  })

  /**
   * Half a day is half a day, on the screen as well as in the record.
   *
   * Worth asserting rather than assuming: every screen formats this from
   * `leaveType`, and one of them reading "Full day" over a half-day record is
   * the difference between a morning and a day of somebody's pay.
   */
  test('a half day reads as a half day, not a full one', async ({ page, loginAs }) => {
    const twoDaysAgo = dayBefore(2)
    const id = await autoMarkedLeave('rep', twoDaysAgo, 'half_day')

    await loginAs('rep')
    await openLeave(page, twoDaysAgo)

    // The record itself: the calendar's key says "half day" whatever is below it.
    await expect(page.locator(`#leave-${id}`).getByText('Half day', { exact: true })).toBeVisible()
    // The request form, which has a "Full day" of its own, is on another tab.
    await expect(page.getByText('Full day', { exact: true })).toHaveCount(0)
    // The app marked it. Nobody approved anything.
    await expect(page.getByText('Automatic', { exact: true })).toBeVisible()
  })

  /** Nobody is absent on a Sunday, whichever home screen they came from. */
  for (const who of ['rep', 'staff'] as const) {
    test(`a mark left on a Sunday is not shown to ${who}`, async ({ page, loginAs }) => {
      await autoMarkedLeave(who, lastSunday(), 'full_day')
      // One that does count, so an empty screen is not read as a pass.
      await autoMarkedLeave(who, dayBefore(1), 'full_day')
      await loginAs(who)
      await page.getByRole('button', { name: /^Leave & attendance/ }).click()
      await expect(page.getByTestId('absence-notice')).toHaveCount(1)
    })
  }

  /**
   * A leave the officer asked for themselves stays a past-is-past affair.
   *
   * The fix widens the appeal to automatic records only. One a manager
   * approved on a day that has gone is not arguable — there is nothing left to
   * cancel — and the button should still be absent.
   */
  test('an ordinary leave in the past offers nothing to cancel', async ({ page, loginAs }) => {
    const yesterday = dayBefore(1)
    await approvedLeave('rep2', yesterday, 'full_day')

    await loginAs('rep2')
    await openLeave(page, yesterday, 'Leave')

    await expect(page.getByText('Approved')).toBeVisible()
    await expect(page.getByText(/Marked automatically/)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'This is wrong' })).toHaveCount(0)
  })
})

/**
 * A sales officer asking for time off.
 *
 * Separate from the appeal tests on purpose: "a rep cannot request leave" and
 * "a rep cannot argue with leave the app marked" are two different claims, and
 * only the second one was true. This holds the first one down so it stays that
 * way — the rules let a rep create their own record only at
 * `pending_approval`, and a tightening that forgot the officer's own case
 * would land here.
 */
test.describe('a rep requesting leave', () => {
  test('an offline sales officer can file a request and withdraw it', async ({
    page, loginAs,
  }) => {
    await noLeaveRecorded()
    await loginAs('rep')
    await page.getByRole('button', { name: /^Leave & attendance/ }).click()
    await expect(page.getByRole('heading', { name: 'Attendance' })).toBeVisible()

    // Nothing can be sent until the type is picked.
    await expect(page.getByRole('button', { name: 'Send request' })).toBeDisabled()
    await page.getByRole('button', { name: 'Sick leave', exact: true }).click()
    await page.getByRole('button', { name: 'Half day', exact: true }).click()
    await page.getByRole('button', { name: 'Afternoon', exact: true }).click()
    await page.getByRole('button', { name: /Send request/ }).click()
    // The confirm dialog, then the record.
    await page.getByRole('button', { name: 'Send request' }).last().click()

    // Exact: the page subtitle also counts them — "1 request awaiting approval".
    await expect(page.locator('[id^="leave-"]').getByText('Awaiting approval')).toBeVisible()
    // The screen shows it before the server has it.
    await expect.poll(async () => (await leaveBook('rep')).length).toBe(1)
    const [asked] = await leaveBook('rep')
    expect(asked).toMatchObject({ category: 'SL', leaveType: 'half_day', leaveHalf: 'afternoon', status: 'pending_approval' })
    expect(asked.lopDays).toBeUndefined()

    // And taken back, for real: the button used to be refused by the rules.
    await page.getByRole('button', { name: 'Withdraw' }).click()
    await page.getByRole('button', { name: 'Withdraw' }).last().click()
    await expect(page.locator('[id^="leave-"]').getByText('Awaiting approval')).toHaveCount(0)
    await expect.poll(async () => (await leaveBook('rep')).length).toBe(0)
  })

  test('sick leave later than tomorrow cannot be sent without a reason', async ({ page, loginAs }) => {
    await noLeaveRecorded()
    await loginAs('rep')
    await page.getByRole('button', { name: /^Leave & attendance/ }).click()
    // Two to four days ahead, whichever is not a Sunday.
    const d = testDate()
    d.setDate(d.getDate() + 3)
    if (d.getDay() === 0) d.setDate(d.getDate() + 1)
    await page.getByRole('button', { name: 'Sick leave', exact: true }).click()
    await page.getByLabel('First day').fill(localDateStr(d))
    await expect(page.getByTestId('leave-cost')).toBeVisible()
    await expect(page.getByText('Sick leave later than tomorrow needs a reason')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send request' })).toBeDisabled()

    await page.getByLabel('Reason').fill('Eye operation')
    await page.getByRole('button', { name: 'Send request' }).click()
    await page.getByRole('button', { name: 'Send request' }).last().click()
    await expect.poll(async () => (await leaveBook('rep')).map(l => l.note)).toEqual(['Eye operation'])
  })

  test('today is closed once the morning cutoff has passed', async ({ page, loginAs }) => {
    await noLeaveRecorded()
    await loginAs('rep')
    await page.getByRole('button', { name: /^Leave & attendance/ }).click()
    await page.getByRole('button', { name: 'Sick leave', exact: true }).click()
    await page.getByLabel('First day').fill(localDateStr(testDate()))
    await expect(page.getByTestId('leave-problem')).toContainText('has to be sent before 10:00')
    await expect(page.getByRole('button', { name: 'Send request' })).toBeDisabled()
  })
})

/** Several days are one request: sent, answered and taken back whole. */
test.describe('leave of several days', () => {
  /** A Monday at least eight days ahead, clear of the seven days of notice. */
  const monday = (() => {
    const d = testDate()
    d.setDate(d.getDate() + 8)
    while (d.getDay() !== 1) d.setDate(d.getDate() + 1)
    return d
  })()
  const day = (n: number) => { const d = new Date(monday); d.setDate(d.getDate() + n); return localDateStr(d) }

  async function ask(page: any, last: string) {
    await page.getByRole('button', { name: /^Leave & attendance/ }).click()
    await expect(page.getByTestId('leave-balances')).toBeVisible()
    await page.getByRole('button', { name: 'Earned leave', exact: true }).click()
    await page.getByLabel('First day').fill(day(0))
    await page.getByLabel('Last day').fill(last)
    await page.getByLabel('Note').fill('Family wedding')
    await expect(page.getByTestId('leave-cost')).toBeVisible()
    await page.getByRole('button', { name: 'Send request' }).click()
    await page.getByRole('button', { name: 'Send request' }).last().click()
    await expect(page.getByText('1 request awaiting approval')).toBeVisible()
  }
  const statuses = async () => (await leaveBook('rep')).map(l => l.status)

  test.beforeEach(async () => { await noOneOnDuty(); await noLeaveRecorded() })

  test('approved in one go with its cost fixed, then cancelled before it starts', async ({ page, loginAs, asAlso }) => {
    await loginAs('rep')
    await ask(page, day(2))
    await expect.poll(statuses).toEqual(['pending_approval', 'pending_approval', 'pending_approval'])

    const admin = await asAlso('admin')
    await expect(admin.getByRole('button', { name: /^Attendance/ }).first()).toContainText('1 to approve')
    await admin.getByRole('button', { name: /^Attendance/ }).first().click()
    await expect(admin.getByText(/^Leave requests · 1/)).toBeVisible()
    const row = admin.getByTestId(/^leave-request-/)
    await expect(row).toContainText('3 days · Earned leave')
    await expect(row).toContainText('Family wedding')
    await row.getByRole('button', { name: 'Approve', exact: true }).click()
    await admin.getByRole('button', { name: 'Approve', exact: true }).last().click()
    await expect(row).toHaveCount(0)

    await expect.poll(statuses).toEqual(['active', 'active', 'active'])
    for (const l of await leaveBook('rep')) expect([0, 0.5, 1]).toContain(l.lopDays)

    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Cancel leave', exact: true }).click()
    await expect.poll(statuses).toEqual(['removed', 'removed', 'removed'])
  })

  test('turned down with a reason, which the rep can read', async ({ page, loginAs, asAlso }) => {
    await loginAs('rep')
    await ask(page, day(1))

    const admin = await asAlso('admin')
    await admin.getByRole('button', { name: /^Attendance/ }).first().click()
    const row = admin.getByTestId(/^leave-request-/)
    await row.getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(row.getByRole('button', { name: 'Reject leave' })).toBeDisabled()
    await row.getByLabel('Why not').fill('Stock count that week')
    await row.getByRole('button', { name: 'Reject leave' }).click()
    await expect(row).toHaveCount(0)

    await expect.poll(statuses).toEqual(['rejected', 'rejected'])
    await expect(page.getByText(/Not approved: .*Stock count that week/)).toBeVisible()
  })

  test('more than six days together is not a manager\'s to approve', async ({ page, loginAs, asAlso }) => {
    await loginAs('rep')
    await ask(page, day(7))
    const manager = await asAlso('managerPlus')
    await manager.getByRole('button', { name: /^Attendance/ }).first().click()
    const row = manager.getByTestId(/^leave-request-/)
    await expect(row).toContainText('needs an admin')
    await expect(row.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
    await expect(row.getByRole('button', { name: 'Reject', exact: true })).toBeVisible()
  })
})

/**
 * The times that decide it.
 *
 * A rep on half a day cannot punch in before the resume time, and the full-day
 * cutoff marks anybody who has not punched in. Set the resume at or after that
 * cutoff and the app forbids them from starting, then records a full day
 * because they did not — a half day silently becomes a whole one and the only
 * thing the rep did wrong was obey the screen.
 */
test.describe('the missed punch-in settings', () => {
  test('a half day cannot be made to end after the full-day cutoff', async ({
    page, loginAs,
  }) => {
    await makeSuperAdmin('admin')
    await loginAs('admin')

    await page.getByRole('button', { name: /^Settings/ }).first().click()
    await expect(page.getByText('Missed punch-in')).toBeVisible()

    // Settings has two Saves — the mapper link's and this block's. Anchored
    // below the roles field, which only the attendance block has, so it stays
    // the right button if the page grows another one.
    const save = page
      .locator('button:below(:text("Roles this applies to"))')
      .filter({ hasText: /^Save/ })
      .first()

    // Full day at 14:00 by default; a half day that ends at 15:00 is the trap.
    await page.getByLabel('Half day ends at').fill('15:00')

    await expect(page.getByText(/A half day has to end before the full-day cutoff/)).toBeVisible()
    await expect(save).toBeDisabled()

    // Back inside the window and the save is live again.
    await page.getByLabel('Half day ends at').fill('13:00')
    await expect(page.getByText(/A half day has to end before the full-day cutoff/)).toHaveCount(0)
    await expect(save).toBeEnabled()
  })
})
