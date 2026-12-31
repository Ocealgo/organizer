import { readFileSync } from 'node:fs'
import { test, expect } from './fixtures/app'
import {
  closedDay, approvedLeave, noOneOnDuty, noLeaveRecorded, todayLocal, registerSwitch, storedField,
} from './fixtures/seed'

/**
 * The accountant: an office Staff account with the attendance register
 * switched on in Users. They read everybody's month for the salaries, and
 * decide nothing.
 */
test.beforeEach(async () => {
  await noOneOnDuty()
  await noLeaveRecorded()
})

test('office staff without the switch have no register row', async ({ page, loginAs }) => {
  await loginAs('staff')
  await expect(page.getByText('Hello, Sana')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Leave/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Attendance register/ })).toHaveCount(0)
})

test('with the switch on they open the register, see everyone, and download it', async ({ page, loginAs }) => {
  await closedDay('rep', todayLocal(), { km: 47 })
  await approvedLeave('rep2', todayLocal(), 'full_day')
  await registerSwitch('staff', true)

  await loginAs('staff')
  await page.getByRole('button', { name: /Attendance register/ }).click()
  await expect(page.getByRole('heading', { name: 'Attendance register' })).toBeVisible()

  const ravi = page.getByTestId('register-row-e2e_rep')
  await expect(ravi.locator('td[data-mark="present"]')).toHaveCount(1)
  await expect(page.getByTestId('register-row-e2e_rep2').locator('td[data-mark="leave"]')).toHaveCount(1)
  // Everyone, as an admin sees it: the manager and the office staff too.
  await expect(page.getByTestId('register-row-e2e_manager')).toBeVisible()
  await expect(page.getByTestId('register-row-e2e_staff')).toBeVisible()

  // Nothing to decide with: no approvals, no holidays to declare.
  await expect(page.getByRole('button', { name: /Approve|Reject|Add holiday|Holidays/ })).toHaveCount(0)

  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download PDF' }).click(),
  ])
  expect(file.suggestedFilename()).toBe(`ocealgo-attendance_${todayLocal().slice(0, 7)}.pdf`)
  expect(readFileSync(await file.path()).toString('latin1')).toContain('(Ravi Rep')

  // One person's own calendar, read-only.
  await ravi.getByRole('button', { name: 'Ravi Rep' }).click()
  await expect(page.getByText('the same calendar they see')).toBeVisible()
  await expect(page.getByRole('gridcell', { name: `${todayLocal()}: Present` })).toBeVisible()
})

test('an admin switches the register on for office staff in Users', async ({ page, loginAs, asAlso }) => {
  await loginAs('admin')
  await page.getByTestId('modules-team').getByRole('button', { name: /^People/ }).click()
  await page.getByRole('button', { name: /^Active/ }).click()

  // Offered on office staff only: not a rep, not a manager.
  await expect(page.getByTestId('user-e2e_rep').getByTestId('register-switch')).toHaveCount(0)
  const sw = page.getByTestId('user-e2e_staff').getByTestId('register-switch')
  await expect(sw).toHaveAttribute('aria-pressed', 'false')
  await sw.click()
  await expect(sw).toHaveAttribute('aria-pressed', 'true')
  // The switch flips on screen before the write is acknowledged, so wait for the stored value.
  await expect.poll(() => storedField('users/e2e_staff', 'permissions')).toEqual({ view_leave: true })

  const sana = await asAlso('staff')
  await expect(sana.getByRole('button', { name: /Attendance register/ })).toBeVisible()
})
