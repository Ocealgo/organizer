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

test('a manager sets a call target for their own rep, and not for themselves', async ({ page, loginAs }) => {
  await reportsTo('rep', 'manager')
  await loggedCall('rep', { result: 'ordered', outcomeCategory: 'order_booked' })

  await loginAs('manager')
  await openCallsReport(page)

  const row = page.getByTestId('calls-row-e2e_rep')
  await row.getByRole('button', { name: /calls and target/i }).click()
  await row.getByLabel('Calls to make').fill('300')
  await row.getByLabel('Orders from calls').fill('20')
  await row.getByRole('button', { name: 'Set target' }).click()

  const id = `call_targets/e2e_rep_${month()}`
  await expect.poll(() => storedField(id, 'calls')).toBe(300)
  expect(await storedField(id, 'orders')).toBe(20)
  expect(await storedField(id, 'setByUid')).toBe('e2e_manager')
  await expect(row.getByTestId('calls-figures')).toContainText('Calls 1 / 300')
  await expect(row.getByTestId('calls-figures')).toContainText('ordered 1 / 20')
  await expect(row).toContainText('Target set by Manoj Manager')

  // Their own row is in the My team view only through Mine; it offers no target.
  await page.getByTestId('scope').getByRole('button', { name: 'Mine' }).click()
  const own = page.getByTestId('calls-row-e2e_manager')
  await own.getByRole('button', { name: /calls/i }).click()
  await expect(own.getByTestId('call-target-form')).toHaveCount(0)
})

test('an admin sets a manager’s call target', async ({ page, loginAs }) => {
  await loginAs('admin')
  await openCallsReport(page)

  const row = page.getByTestId('calls-row-e2e_manager')
  await row.getByRole('button', { name: /calls and target/i }).click()
  await row.getByLabel('Calls to make').fill('150')
  await row.getByRole('button', { name: 'Set target' }).click()
  await expect.poll(() => storedField(`call_targets/e2e_manager_${month()}`, 'calls')).toBe(150)
  await expect(row.getByTestId('calls-figures')).toContainText('Calls 0 / 150')
})

test('Monitor managers shows a manager’s call target on their card, and nothing for one without', async ({ page, loginAs }) => {
  await openDay('manager', todayLocal())
  await openDay('managerPlus', todayLocal())
  await callTarget('manager', 160, 15)
  await loggedCall('manager', { result: 'ordered', outcomeCategory: 'order_booked' })
  await loggedCall('manager', { result: 'no_answer' })

  await loginAs('admin')
  await page.getByRole('button', { name: /^Reports/ }).first().click()
  await page.getByRole('button', { name: /^Monitor managers/ }).click()

  const manoj = page.getByTestId('manager-day').filter({ hasText: 'Manoj Manager' }).first()
  await expect(manoj.getByTestId('manager-day-calls')).toContainText('2 / 160 calls · 1 / 15 orders')
  await expect(manoj.getByTestId('manager-day-calls')).toContainText('2 calls on the day')
  const meena = page.getByTestId('manager-day').filter({ hasText: 'Meena Manager' }).first()
  await expect(meena).toBeVisible()
  await expect(meena.getByTestId('manager-day-calls')).toHaveCount(0)
})
