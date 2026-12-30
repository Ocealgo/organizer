import { test, expect } from './fixtures/app'
import type { Page } from '@playwright/test'
import { todayLocal, dayFromToday, loggedCall, reportsTo, storedField, callTarget, openDay } from './fixtures/seed'

/**
 * The Calls report: the funnel from calls made to orders, per person, against
 * call targets. A manager sets their own reps' targets, an admin sets
 * managers'; nobody sets their own. Nothing of it shows on a rep's home.
 */

const month = () => todayLocal().slice(0, 7)

async function openCallsReport(page: Page) {
  await page.getByRole('button', { name: /^Reports/ }).first().click()
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible()
  await page.getByRole('button', { name: /^Calls/ }).click()
  await expect(page.getByRole('heading', { name: 'Calls' })).toBeVisible()
}

test('the funnel counts every call, answered or not, and the call-backs still owed', async ({ page, loginAs }) => {
  await reportsTo('rep', 'manager')
  await loggedCall('rep', { result: 'no_answer', leadId: '9123456780', partyId: undefined, partyName: 'Lakshmi Medicals' })
  await loggedCall('rep', { result: 'interested', followUpDate: dayFromToday(-1), leadId: '9123456781', partyId: undefined, partyName: 'Joseph Agencies' })
  await loggedCall('rep', { result: 'ordered', outcomeCategory: 'order_booked' })
  await loggedCall('rep', { result: 'not_interested', outcomeCategory: 'no_order_competitor', outcomeReason: 'Stocked with an alternative brand' })

  await loginAs('manager')
  await openCallsReport(page)

  const row = page.getByTestId('calls-row-e2e_rep')
  const figures = row.getByTestId('calls-figures')
  await expect(figures).toContainText('Calls 4')
  await expect(figures).toContainText('reached 3')
  await expect(figures).toContainText('interested 1')
  await expect(figures).toContainText('call-backs 1 (1 overdue)')
  await expect(figures).toContainText('ordered 1')
  await expect(figures).toContainText('25% hit rate')

  // Leads only: the two calls to new numbers.
  await page.getByRole('button', { name: 'Leads', exact: true }).click()
  await expect(figures).toContainText('Calls 2')
  await expect(figures).toContainText('ordered 0')
})

async function openPlannerTargets(page: Page) {
  await page.getByRole('button', { name: /^The week/ }).first().click()
  await expect(page.getByRole('heading', { name: 'The week' })).toBeVisible()
  await page.getByRole('button', { name: 'Targets', exact: true }).click()
}

test('a manager sets a daily call target for their own rep on Planner → Targets, and the report reads it', async ({ page, loginAs }) => {
  await reportsTo('rep', 'manager')
  await loggedCall('rep', { result: 'ordered', outcomeCategory: 'order_booked' })
  await loggedCall('rep', { result: 'no_answer' })

  await loginAs('manager')
  await openPlannerTargets(page)

  const box = page.getByTestId('call-target-e2e_rep')
  await expect(box.getByTestId('call-target-status')).toHaveText('No call target')
  await box.getByRole('button', { name: 'Daily', exact: true }).click()
  await expect(box.getByText('Give a number of calls, orders, or both.')).toBeVisible()
  await box.getByLabel('Calls a day').fill('10')
  await box.getByLabel('Orders a day').fill('1')
  await box.getByRole('button', { name: 'Save calls' }).click()

  const id = `call_targets/e2e_rep_${month()}`
  await expect.poll(() => storedField(id, 'period')).toBe('day')
  expect(await storedField(id, 'calls')).toBe(10)
  expect(await storedField(id, 'orders')).toBe(1)
  expect(await storedField(id, 'setByUid')).toBe('e2e_manager')
  await expect(box.getByTestId('call-target-status')).toContainText('10 calls and 1 order a day · today 2 / 10 calls · 1 / 1 orders')

  // The report reads it, and offers nothing to change.
  // A fresh load lands a manager on Your day; the report is on Your team.
  await page.goto('/')
  await page.getByRole('button', { name: 'Your team', exact: true }).click()
  await openCallsReport(page)
  const row = page.getByTestId('calls-row-e2e_rep')
  await expect(row.getByTestId('calls-target')).toContainText('Target 10 calls and 1 order a day · today 2 / 10 calls · 1 / 1 orders')
  await expect(page.getByLabel('Calls to make')).toHaveCount(0)
  await expect(page.getByText('Call targets are set in Planner → Targets.')).toBeVisible()
})

test('No target takes a call target away', async ({ page, loginAs }) => {
  await reportsTo('rep', 'manager')
  await callTarget('rep', 50, 5, 'manager', 'week')

  await loginAs('manager')
  await openPlannerTargets(page)
  const box = page.getByTestId('call-target-e2e_rep')
  await expect(box.getByTestId('call-target-status')).toContainText('50 calls and 5 orders a week')
  await box.getByRole('button', { name: 'No target' }).click()
  await box.getByRole('button', { name: 'Save calls' }).click()
  await expect.poll(() => storedField(`call_targets/e2e_rep_${month()}`, 'calls')).toBeUndefined()
  await expect(box.getByTestId('call-target-status')).toHaveText('No call target')
})

test('a manager cannot set the call target of a rep who does not report to them, nor any manager’s', async ({ page, loginAs }) => {
  await loginAs('manager')
  await openPlannerTargets(page)
  // Priya has no manager: her packet target is the manager's to set, her call target is not.
  const priya = page.getByTestId('call-target-e2e_rep2')
  await expect(priya).toContainText('Only an admin sets this: Priya does not report to you.')
  await expect(priya.getByRole('button', { name: 'Save calls' })).toHaveCount(0)
  // Managers are listed for an admin only.
  await expect(page.getByTestId('target-card-e2e_manager2')).toHaveCount(0)
})

test('an admin sets a manager’s call target on Planner → Targets', async ({ page, loginAs }) => {
  await loginAs('admin')
  await openPlannerTargets(page)
  const manoj = page.getByTestId('call-target-e2e_manager')
  await manoj.getByRole('button', { name: 'Monthly', exact: true }).click()
  await manoj.getByLabel('Calls a month').fill('150')
  await manoj.getByRole('button', { name: 'Save calls' }).click()
  await expect.poll(() => storedField(`call_targets/e2e_manager_${month()}`, 'calls')).toBe(150)
  expect(await storedField(`call_targets/e2e_manager_${month()}`, 'period')).toBe('month')
})

test('an admin finds a manager in the Everybody list; their packet target is off until switched on', async ({ page, loginAs }) => {
  await loginAs('admin')
  await openPlannerTargets(page)

  await page.getByRole('button', { name: 'Next month' }).locator('xpath=..')
    .getByText('Everybody', { exact: true }).click()
  await page.getByText('Manoj Manager · manager', { exact: true }).click()
  const card = page.getByTestId('target-card-e2e_manager')
  await expect(card).toBeVisible()
  await expect(page.getByTestId('target-card-e2e_rep')).toHaveCount(0)

  // Off: no packet boxes, the call target still there.
  await expect(card.getByLabel('Baby Wet Wipes 72s packets for Manoj Manager')).toHaveCount(0)
  await expect(card.getByTestId('call-target-e2e_manager')).toBeVisible()

  await card.getByRole('button', { name: 'On', exact: true }).click()
  await card.getByLabel('Baby Wet Wipes 72s packets for Manoj Manager').fill('500')
  await card.getByRole('button', { name: 'Set target for Manoj Manager' }).click()
  await expect.poll(() => storedField(`sales_targets/e2e_manager_${month()}`, 'units')).toBe(500)

  // Off again takes it away, once confirmed.
  await card.getByRole('button', { name: 'Off', exact: true }).click()
  await page.getByRole('button', { name: 'Turn off', exact: true }).click()
  await expect.poll(() => storedField(`sales_targets/e2e_manager_${month()}`, 'units')).toBeUndefined()
  await expect(card.getByLabel('Baby Wet Wipes 72s packets for Manoj Manager')).toHaveCount(0)
})

test('Monitor managers shows a manager’s call target on their card, and nothing for one without', async ({ page, loginAs }) => {
  await openDay('manager', todayLocal())
  await openDay('managerPlus', todayLocal())
  await callTarget('manager', 160, 15)
  await loggedCall('manager', { result: 'ordered', outcomeCategory: 'order_booked' })
  await loggedCall('manager', { result: 'no_answer' })

  await loginAs('admin')
  await page.getByRole('button', { name: /^Monitor managers/ }).click()

  const manoj = page.getByTestId('manager-day').filter({ hasText: 'Manoj Manager' }).first()
  await expect(manoj.getByTestId('manager-day-calls')).toContainText('2 / 160 calls · 1 / 15 orders')
  await expect(manoj.getByTestId('manager-day-calls')).toContainText('2 calls on the day')
  const meena = page.getByTestId('manager-day').filter({ hasText: 'Meena Manager' }).first()
  await expect(meena).toBeVisible()
  await expect(meena.getByTestId('manager-day-calls')).toHaveCount(0)
})
