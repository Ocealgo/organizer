import { test, expect, clickStable } from './fixtures/app'
import {
  noWeeksFiled, noLeaveRecorded, claimedExpense, todayLocal, pendingLeave, reportsTo, designation,
  alertAbout, storedField } from './fixtures/seed'

/**
 * Reporting lines. Every other spec runs on a world with no managers set,
 * which is what proves unassigned people keep the old behaviour; these are
 * the cases where a line exists.
 */

/** Open People, from the Team section of the Overview. */
async function openTeam(page: any, _isMobile: boolean) {
  await page.getByTestId('modules-team').getByRole('button', { name: /^People/ }).click()
  await page.getByRole('button', { name: /^Active/ }).click()
}

async function openAdminExpenses(page: any) {
  await page.getByRole('button', { name: /^Expenses/ }).first().click()
  await expect(page.getByRole('heading', { name: 'Expenses' })).toBeVisible()
}

test.describe('setting the line', () => {
  test('an admin sets who a rep reports to and their job title, from Team', async ({ page, loginAs, isMobile }) => {
    await designation('des_dme', 'Digital Marketing Executive')
    await loginAs('admin')
    await openTeam(page, isMobile)

    const card = page.getByTestId('user-e2e_staff')
    await expect(card).toContainText('No manager yet')

    await card.getByTestId('reports-to').getByText('No manager yet').click()
    await card.getByTestId('reports-to').getByText('Manoj Manager', { exact: true }).click()
    await expect(card).toContainText('Reports to Manoj Manager')

    await card.getByTestId('job-title').getByText('None', { exact: true }).click()
    await card.getByTestId('job-title').getByText('Digital Marketing Executive', { exact: true }).click()
    await expect(card).toContainText('Digital Marketing Executive · Reports to Manoj Manager')

    // The day they joined, which is where their leave is credited from.
    await card.getByLabel('Joined on').fill('2027-02-15')
    await expect.poll(() => storedField('users/e2e_staff', 'joinedOn')).toBe('2027-02-15')

    // The manager's own card says somebody reports to them, and that they
    // report to the admins: fixed, with no picker to choose from.
    const mgrCard = page.getByTestId('user-e2e_manager')
    await expect(mgrCard).toContainText('1 reports to them')
    await expect(mgrCard).toContainText('Reports to admins')
    await expect(mgrCard.getByTestId('reports-to')).toContainText('Admins')
    await expect(mgrCard.getByTestId('reports-to').getByText('No manager yet')).toHaveCount(0)
  })

  test('the "No manager" filter lists only people without one', async ({ page, loginAs, isMobile }) => {
    await reportsTo('rep', 'manager')
    await loginAs('admin')
    await openTeam(page, isMobile)
    await page.getByRole('button', { name: /^No manager \(/ }).click()
    await expect(page.getByTestId('user-e2e_rep2')).toBeVisible()
    await expect(page.getByTestId('user-e2e_rep')).toHaveCount(0)
    // Admins report to nobody, so they are never "missing" a manager.
    await expect(page.getByTestId('user-e2e_admin')).toHaveCount(0)
  })
})

test.describe('seeing the line', () => {
  test('a manager sees their own reportees under My team, and nobody else\'s', async ({ page, loginAs }) => {
    await reportsTo('rep', 'manager')
    await reportsTo('staff', 'manager')
    await pendingLeave('rep', todayLocal())
    await loginAs('manager')
    const box = page.getByTestId('my-team')
    await expect(box).toContainText('My team · 2')
    await expect(box.getByTestId('my-team-e2e_rep')).toContainText('1 leave to decide')
    await expect(box.getByTestId('my-team-e2e_staff')).toContainText('Sana Staff')
    await expect(box.getByTestId('my-team-e2e_rep2')).toHaveCount(0)
  })

  test('a manager with no reportees sees no My team section', async ({ page, loginAs }) => {
    await loginAs('managerPlus')
    await expect(page.getByText('Needs you today', { exact: true })).toBeVisible()
    await expect(page.getByTestId('my-team')).toHaveCount(0)
  })

  test('a rep sees who they report to on their account', async ({ page, loginAs, isMobile }) => {
    await reportsTo('rep', 'manager')
    await loginAs('rep')
    await page.locator('header').getByRole('button', { name: 'Account' }).click()
    await expect(page.getByTestId('account-reports-to')).toHaveValue('Manoj Manager')
  })

  test('a sales manager\'s account says they report to the admins', async ({ page, loginAs, isMobile }) => {
    await loginAs('manager')
    await page.locator('header').getByRole('button', { name: 'Account' }).click()
    await expect(page.getByTestId('account-reports-to')).toHaveValue('Admins')
  })
})

test.describe('sign-offs follow the line', () => {
  test.beforeEach(async () => { await noWeeksFiled() })

  test('another manager\'s reportee never reaches a manager to verify', async ({ page, loginAs, asAlso }) => {
    await reportsTo('rep', 'manager')
    await claimedExpense('rep', todayLocal(), { allowance: 300 })
    await loginAs('rep')
    await page.getByRole('button', { name: /Expense reports/ }).click()
    await clickStable(page.getByRole('button', { name: 'Submit this week for review' }))
    await page.getByRole('button', { name: 'Submit', exact: true }).click()

    // Meena holds clear_expenses, but Ravi reports to Manoj: his week is not
    // hers to see, let alone verify.
    const mgr = await asAlso('managerPlus')
    await openAdminExpenses(mgr)
    await mgr.getByTestId('expenses-box').getByRole('button', { name: 'All weeks', exact: true }).click()
    await expect(mgr.getByText('Ravi Rep')).toHaveCount(0)
    await expect(mgr.getByRole('button', { name: /^Verify ₹/ })).toHaveCount(0)

    // His own manager does see it.
    const own = await asAlso('manager')
    await openAdminExpenses(own)
    await own.getByTestId('expenses-box').getByRole('button', { name: 'All weeks', exact: true }).click()
    await expect(own.getByRole('button', { name: /Ravi Rep/ }).first()).toBeVisible()
  })

  test('a rep with no manager can still be verified by any manager with the permission', async ({ page, loginAs, asAlso }) => {
    await claimedExpense('rep2', todayLocal(), { allowance: 300 })
    await loginAs('rep2')
    await page.getByRole('button', { name: /Expense reports/ }).click()
    await clickStable(page.getByRole('button', { name: 'Submit this week for review' }))
    await page.getByRole('button', { name: 'Submit', exact: true }).click()

    const mgr = await asAlso('managerPlus')
    await openAdminExpenses(mgr)
    await mgr.getByTestId('expenses-box').getByRole('button', { name: 'All weeks', exact: true }).click()
    await clickStable(mgr.getByRole('button', { name: /Priya Rep/ }))
    await expect(mgr.getByRole('button', { name: 'Verify ₹300 and send' })).toBeVisible()
  })
})

test.describe('in-house staff', () => {
  test.beforeEach(async () => { await noLeaveRecorded() })

  test('a staff member lands on their own work screen', async ({ page, loginAs }) => {
    await designation('des_acc', 'Accountant')
    await reportsTo('staff', 'managerPlus')
    await loginAs('staff')
    await expect(page.getByText('Hello, Sana')).toBeVisible()
    await expect(page.getByText(/Reports to Meena Manager/)).toBeVisible()
    await expect(page.getByRole('button', { name: /^Leave/ })).toBeVisible()
  })

  test('a staff member\'s leave goes to their own manager, not to every manager', async ({ page, loginAs, asAlso }) => {
    await reportsTo('staff', 'managerPlus')
    await pendingLeave('staff', todayLocal())

    await loginAs('managerPlus')
    await page.getByRole('button', { name: /^Attendance/ }).first().click()
    await page.getByRole('button', { name: 'Leave', exact: true }).click()
    await page.getByTestId('leave-box').getByRole('button', { name: 'A day', exact: true }).click()
    await expect(page.getByTestId('day-pending')).toContainText('Sana')

    const other = await asAlso('manager')
    await other.getByRole('button', { name: /^Attendance/ }).first().click()
    await other.getByRole('button', { name: 'Leave', exact: true }).click()
    await other.getByTestId('leave-box').getByRole('button', { name: 'A day', exact: true }).click()
    await expect(other.getByText('Sana Staff')).toHaveCount(0)
  })
})

test.describe('a manager sees only their own team', () => {
  test.beforeEach(async () => {
    await noWeeksFiled()
    // Ravi reports to Manoj, Priya to Meena; Sana has no manager yet.
    await reportsTo('rep', 'manager')
    await reportsTo('rep2', 'managerPlus')
  })

  test('Team lists their reportees and unassigned staff, not another manager or their people', async ({ page, loginAs, isMobile }) => {
    await loginAs('manager')
    await openTeam(page, isMobile)
    await expect(page.getByTestId('user-e2e_rep')).toBeVisible()
    await expect(page.getByTestId('user-e2e_staff')).toBeVisible()
    await expect(page.getByTestId('user-e2e_rep2')).toHaveCount(0)
    await expect(page.getByTestId('user-e2e_manager2')).toHaveCount(0)
    await expect(page.getByTestId('user-e2e_admin')).toHaveCount(0)
  })

  test('an admin still sees everyone', async ({ page, loginAs, isMobile }) => {
    await loginAs('admin')
    await openTeam(page, isMobile)
    for (const uid of ['e2e_rep', 'e2e_rep2', 'e2e_manager', 'e2e_manager2', 'e2e_staff']) {
      await expect(page.getByTestId(`user-${uid}`)).toBeVisible()
    }
  })

  test('Expenses show their own team\'s weeks only', async ({ page, loginAs }) => {
    await claimedExpense('rep', todayLocal(), { allowance: 300 })
    await claimedExpense('rep2', todayLocal(), { allowance: 200 })
    await loginAs('manager')
    await openAdminExpenses(page)
    const box = page.getByTestId('expenses-box')
    await box.getByRole('button', { name: 'All weeks', exact: true }).click()
    await box.getByRole('button', { name: 'All', exact: true }).click()
    await expect(page.getByRole('button', { name: /Ravi Rep/ }).first()).toBeVisible()
    await expect(page.getByText('Priya Rep')).toHaveCount(0)
  })

  test('the bell tells a manager about their own team, not another manager\'s', async ({ page, loginAs }) => {
    await alertAbout('rep', 'Ravi collected ₹500 from Anand Stores')
    await alertAbout('rep2', 'Priya collected ₹700 from Anand Stores')
    await loginAs('manager')
    await page.getByRole('button', { name: /^Notifications/ }).click()
    await expect(page.getByText('Ravi collected ₹500 from Anand Stores')).toBeVisible()
    await expect(page.getByText('Priya collected ₹700 from Anand Stores')).toHaveCount(0)
  })
})
