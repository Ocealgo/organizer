import { test, expect } from './fixtures/app'
import { setRole, designation, giveTitle } from './fixtures/seed'

/**
 * Four roles on screen (Super admin, Admin, Manager, Staff), and two staff
 * dashboards (Field, Office). The stored values underneath are unchanged:
 * Field is offline_sales, Office is staff, Manager is sales_manager.
 */

async function openTeam(page: any, isMobile: boolean, tab: 'Active' | 'Pending' = 'Active') {
  if (isMobile) await page.getByRole('button', { name: 'Menu' }).click()
  await page.locator('header').getByRole('button', { name: 'Team' }).click()
  await page.getByRole('button', { name: new RegExp(`^${tab}`) }).click()
}

test('the Team screen offers Admin, Manager and Staff, and a dashboard for Staff', async ({ page, loginAs, isMobile }) => {
  await loginAs('admin')
  await openTeam(page, isMobile)
  const picker = page.getByTestId('user-e2e_rep').getByTestId('role-picker')
  for (const name of ['Admin', 'Manager', 'Staff']) {
    await expect(picker.getByRole('button', { name, exact: true })).toBeVisible()
  }
  await expect(picker.getByRole('button', { name: 'Offline sales' })).toHaveCount(0)
  const dash = picker.getByTestId('dashboard-picker')
  await expect(dash.getByRole('button', { name: 'Field', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(dash.getByRole('button', { name: 'Office', exact: true })).toBeVisible()
})

test('moving a staff member between dashboards changes their home screen', async ({ page, loginAs, asAlso, isMobile }) => {
  await loginAs('admin')
  await openTeam(page, isMobile)
  const card = page.getByTestId('user-e2e_staff')
  await card.getByTestId('dashboard-picker').getByRole('button', { name: 'Field', exact: true }).click()
  await expect(page.getByText('Move Sana Staff to the Field dashboard?')).toBeVisible()
  await page.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(card).toContainText('Staff · Field')

  const sana = await asAlso('staff')
  await expect(sana.getByTestId('field-greeting')).toContainText('Sana Staff')
  await expect(sana.getByText('Hello, Sana')).toHaveCount(0)

  await card.getByTestId('dashboard-picker').getByRole('button', { name: 'Office', exact: true }).click()
  await page.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(card).toContainText('Staff · Office')
  const again = await asAlso('staff')
  await expect(again.getByText('Hello, Sana')).toBeVisible()
})

test('someone on a retired role lands on the work screen and can be moved to Office', async ({ page, loginAs, asAlso, isMobile }) => {
  await setRole('staff', 'online_marketing')
  const sana = await asAlso('staff')
  await expect(sana.getByText('Hello, Sana')).toBeVisible()

  await loginAs('admin')
  await openTeam(page, isMobile)
  const banner = page.getByTestId('old-roles')
  await expect(banner).toContainText('1 person is on an old role')
  await expect(banner).toContainText('Sana Staff')
  await banner.getByRole('button', { name: 'Move them to Office' }).click()
  await page.getByRole('button', { name: 'Move them', exact: true }).click()
  await expect(banner).toHaveCount(0)
  await expect(page.getByTestId('user-e2e_staff')).toContainText('Staff · Office')
})

test('a manager approves a signup as Office staff', async ({ page, loginAs, isMobile }) => {
  await loginAs('manager')
  await openTeam(page, isMobile, 'Pending')
  const card = page.getByTestId('pending-e2e_pending')
  const picker = card.getByTestId('role-picker')
  // A manager may only make staff: no Admin or Manager level on offer.
  await expect(picker.getByRole('button', { name: 'Admin', exact: true })).toHaveCount(0)
  await expect(picker.getByRole('button', { name: 'Manager', exact: true })).toHaveCount(0)
  await picker.getByTestId('dashboard-picker').getByRole('button', { name: 'Office', exact: true }).click()
  await card.getByRole('button', { name: 'Approve' }).click()
  await page.getByRole('button', { name: /^Active/ }).click()
  await expect(page.getByTestId('user-e2e_pending')).toContainText('Staff · Office')
  await expect(page.getByTestId('user-e2e_pending')).toContainText('Reports to Manoj Manager')
})

test('your own tag shows your job title; only admins see a role', async ({ page, loginAs, asAlso, isMobile }) => {
  await designation('des_field', 'Field Sales Officer')
  await giveTitle('rep', 'des_field', 'Field Sales Officer')
  await loginAs('rep')
  await expect(page.getByTestId('field-greeting')).toContainText('Ravi Rep · Field Sales Officer')
  await expect(page.getByText('Staff · Field')).toHaveCount(0)
  if (isMobile) await page.getByRole('button', { name: 'Menu' }).click()
  await page.locator('header').getByRole('button', { name: 'Account' }).click()
  await expect(page.getByTestId('account-job-title')).toHaveValue('Field Sales Officer')
  await expect(page.getByTestId('account-role')).toHaveCount(0)

  // No job title yet: no tag at all, not a role.
  const priya = await asAlso('rep2')
  await expect(priya.getByTestId('field-greeting')).toHaveText('Priya Rep')

  const admin = await asAlso('admin')
  if (isMobile) await admin.getByRole('button', { name: 'Menu' }).click()
  await admin.locator('header').getByRole('button', { name: 'Account' }).click()
  await expect(admin.getByTestId('account-role')).toHaveValue('Admin')
})
