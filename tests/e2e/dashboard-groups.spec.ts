import { test, expect } from './fixtures/app'
import { reportsTo, task, dayFromToday } from './fixtures/seed'

/**
 * The Overview's module rows, in four sections: who does the work (field,
 * office), what the business owns, and the team as a whole.
 *
 * Sales, products, stock and credit sit under Business once, whatever the
 * channel — online sales will be a filter inside them, never a second copy
 * under a section of its own.
 */

const rowsIn = (page: any, group: string) =>
  page.getByTestId(`modules-${group}`).locator('button.oc-row')

test('an admin sees monitor, field work, office work, business and team, each with its own rows', async ({ page, loginAs }) => {
  await loginAs('admin')
  await expect(page.getByTestId('admin-greeting')).toContainText('Hi ')
  await expect(page.getByTestId('modules-monitor')).toContainText('Monitor')
  await expect(rowsIn(page, 'monitor')).toContainText(['Monitor field reps', 'Monitor office staff', 'Monitor managers'])
  await expect(page.getByTestId('modules-field')).toContainText('Field work')
  await expect(rowsIn(page, 'field')).toContainText(['Worth going back to', 'Beats', 'The week'])
  await expect(rowsIn(page, 'office')).toContainText(
    ['Team plans', 'Tasks', 'To close', 'Office work report'])
  await expect(rowsIn(page, 'business')).toContainText(
    ['Stock', 'Distributors & retailers', 'Allocations', 'Products', 'Credit book', 'Reports'])
  await expect(rowsIn(page, 'team')).toContainText(['Expenses', 'Attendance', 'People', 'Job titles'])
  // A figure that says something, or none at all — never a bare dash.
  for (const g of ['monitor', 'field', 'office', 'business', 'team'])
    await expect(page.getByTestId(`modules-${g}`)).not.toContainText('—')
  await expect(rowsIn(page, 'office').filter({ hasText: 'To close' })).toContainText('Nothing waiting')
})

test('a report opened from the Overview goes back to the Overview, and from Reports back to Reports', async ({ page, loginAs }) => {
  await reportsTo('staff', 'manager')
  await loginAs('manager')
  await rowsIn(page, 'monitor').filter({ hasText: 'Monitor field reps' }).click()
  await expect(page.getByRole('heading', { name: 'Monitor field reps' })).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByTestId('modules-monitor')).toBeVisible()

  await rowsIn(page, 'office').filter({ hasText: 'Office work report' }).click()
  await expect(page.getByTestId('office-report')).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByTestId('modules-office')).toBeVisible()

  await page.getByRole('button', { name: /^Reports/ }).first().click()
  await page.getByRole('button', { name: /^Sales report/ }).click()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Sales report/ })).toBeVisible()
  await expect(page.getByTestId('modules-field')).toHaveCount(0)
})

test('a manager with nobody in the office under them keeps Tasks for their own work, and nothing else in Office work', async ({ page, loginAs }) => {
  await task('managerPlus', 'managerPlus', dayFromToday(-2), 'Meena late report')
  await loginAs('managerPlus')
  await expect(page.getByTestId('modules-field')).toBeVisible()
  const office = page.getByTestId('modules-office')
  await expect(office).toBeVisible()
  await expect(office.getByRole('button', { name: /^Tasks/ })).toContainText('Your own work')
  await expect(office.getByRole('button', { name: /^Tasks/ })).toContainText('1 overdue')
  for (const name of ['To close', 'Monitor office staff', 'Office work report', 'Team plans']) {
    await expect(office.getByRole('button', { name: new RegExp(`^${name}`) })).toHaveCount(0)
  }
})

test('the Overview has no Visits today list any more', async ({ page, loginAs }) => {
  await loginAs('admin')
  await expect(page.getByTestId('modules-field')).toBeVisible()
  await expect(page.getByText('Visits today', { exact: true })).toHaveCount(0)
})

test('a sales manager has no Monitor managers row', async ({ page, loginAs }) => {
  await loginAs('manager')
  await expect(page.getByTestId('modules-monitor')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Monitor managers/ })).toHaveCount(0)
})

test('Sales is one screen, with Field and Online as its channels', async ({ page, loginAs }) => {
  await loginAs('admin')
  // Sales is a section of its own: a link in the sidebar on a computer, a
  // button on the bottom bar on a phone.
  await page.getByRole('link', { name: 'Sales', exact: true })
    .or(page.getByRole('button', { name: 'Sales', exact: true })).first().click()
  await expect(page.getByRole('button', { name: 'Field', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Online', exact: true }).click()
  await expect(page.getByText(/same products and targets/)).toBeVisible()
})
