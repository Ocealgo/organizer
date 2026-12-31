import { readFileSync } from 'node:fs'
import { test, expect } from './fixtures/app'
import { testDate } from './fixtures/clock'
import { localDateStr } from '../../src/utils/date'
import {
  closedDay, approvedLeave, noOneOnDuty, noLeaveRecorded, todayLocal, registerSwitch, storedField,
  salaryOf, autoMarkedLeave, setAccount,
} from './fixtures/seed'

/**
 * The accountant: an office Staff account with "View attendance and salaries"
 * switched on in Users. Their home gains a Staff salaries card, which opens one
 * page with two tabs, Attendance and Salaries; they read everybody's month and
 * what it comes to, and decide nothing.
 */
test.beforeEach(async () => {
  await noOneOnDuty()
  await noLeaveRecorded()
})

const lastMonth = (() => { const d = testDate(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d })()
/** The first Monday of last month. */
const aMonday = (() => {
  const d = new Date(lastMonth)
  while (d.getDay() !== 1) d.setDate(d.getDate() + 1)
  return localDateStr(d)
})()

test('office staff without the switch have no Staff salaries card', async ({ page, loginAs }) => {
  await loginAs('staff')
  await expect(page.getByText('Hello, Sana')).toBeVisible()
  await expect(page.getByTestId('staff-salaries')).toHaveCount(0)
  // Their own leave row keeps its name: there is nothing to tell it apart from.
  await expect(page.getByRole('button', { name: /^Leave & attendance/ })).toBeVisible()
})

test('with the switch on they open the register, see everyone, and download it', async ({ page, loginAs }) => {
  await closedDay('rep', todayLocal(), { km: 47 })
  await approvedLeave('rep2', todayLocal(), 'full_day')
  await registerSwitch('staff', true)

  await loginAs('staff')
  await page.getByTestId('staff-salaries').click()
  await expect(page.getByRole('heading', { name: 'Attendance and salaries' })).toBeVisible()
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()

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

test('the Attendance tab shows each person\'s salary, what is deducted, and paid and unpaid leave', async ({ page, loginAs }) => {
  await setAccount('rep', { joinedOn: '2024-04-01' })
  await salaryOf('rep', 31000, aMonday.slice(0, 7))
  await salaryOf('rep2', 22000, aMonday.slice(0, 7))
  await autoMarkedLeave('rep', aMonday, 'full_day')
  await registerSwitch('staff', true)

  await loginAs('staff')
  await page.getByTestId('staff-salaries').click()
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await page.getByRole('button', { name: 'Previous month' }).click()

  // A day with no punch-in: unpaid, and a day's pay comes off.
  await expect(page.getByTestId('register-salary-e2e_rep')).toHaveText('₹31,000')
  await expect(page.getByTestId('register-deducted-e2e_rep')).toHaveText(`₹${Math.round(31000 / 30).toLocaleString('en-IN')}`)
  await expect(page.getByTestId('register-unpaid-leave-e2e_rep')).toHaveText('1')
  await expect(page.getByTestId('register-paid-leave-e2e_rep')).toHaveText('0')
  // Nothing off: Nil, not a blank.
  await expect(page.getByTestId('register-salary-e2e_rep2')).toHaveText('₹22,000')
  await expect(page.getByTestId('register-deducted-e2e_rep2')).toHaveText('Nil')
  // Nobody has set one for the manager.
  await expect(page.getByTestId('register-salary-e2e_manager')).toHaveText('Not set')
})

test('the home card counts the month, and their own leave row says it is theirs', async ({ page, loginAs }) => {
  await registerSwitch('staff', true)
  await loginAs('staff')
  const card = page.getByTestId('staff-salaries')
  await expect(card).toContainText('Staff salaries')
  // Everyone on the register: two reps, two managers and Sana herself.
  await expect(card.getByTestId('staff-salaries-people')).toHaveText('5')
  await expect(card.getByTestId('staff-salaries-deduction')).toHaveText('0')
  await expect(page.getByRole('button', { name: /^My leave and salary/ })).toBeVisible()
})

test('the Salaries tab sums the month, opens a person, and changes nothing', async ({ page, loginAs }) => {
  await setAccount('rep', { joinedOn: '2024-04-01' })
  await salaryOf('rep', 31000, aMonday.slice(0, 7))
  await salaryOf('rep2', 22000, aMonday.slice(0, 7))
  await salaryOf('admin', 90000, aMonday.slice(0, 7))
  await autoMarkedLeave('rep', aMonday, 'full_day')
  await registerSwitch('staff', true)

  await loginAs('staff')
  // The card opens on Salaries.
  await page.getByTestId('staff-salaries').click()
  await page.getByRole('button', { name: 'Previous month' }).click()

  const day = Math.round(31000 / 30)
  const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`
  const total = page.getByTestId('pay-total')
  await expect(total).toContainText(inr(53000))
  await expect(total).toContainText(inr(day))
  await expect(total).toContainText(inr(53000 - day))
  await expect(total).toContainText('1 day, 1 person')
  await expect(total).toContainText('Estimate, until an admin locks')

  await expect(page.getByTestId('pay-unpaid-e2e_rep')).toHaveText('1')
  await expect(page.getByTestId('pay-deduction-e2e_rep')).toHaveText(`−${inr(day)}`)
  await expect(page.getByTestId('pay-net-e2e_rep')).toHaveText(inr(31000 - day))
  await expect(page.getByTestId('pay-deduction-e2e_rep2')).toHaveText('Nil')
  await expect(page.getByTestId('pay-total-row')).toContainText(inr(53000 - day))

  // Only the people with a deduction.
  await page.getByRole('button', { name: 'With a deduction 1' }).click()
  await expect(page.getByTestId('pay-row-e2e_rep')).toBeVisible()
  await expect(page.getByTestId('pay-row-e2e_rep2')).toHaveCount(0)
  await page.getByRole('button', { name: /^Everyone/ }).click()

  // A person, opened: the sum and the day behind it.
  await page.getByTestId('pay-row-e2e_rep').click()
  const detail = page.getByTestId('pay-detail')
  await expect(detail).toContainText('Ravi Rep')
  await expect(detail).toContainText(inr(31000 - day))
  await expect(detail).toContainText(`One day is ${inr(day)}`)
  await expect(detail).toContainText('No punch-in')
  await expect(detail).toContainText('1 unpaid')

  // To read: no setting a salary, no locking, and no admin on the list.
  await expect(page.getByRole('button', { name: /Set salary|Change salary|Lock the month|Unlock/ })).toHaveCount(0)
  await expect(page.getByTestId('pay-row-e2e_admin')).toHaveCount(0)
  await expect(page.getByText('90,000')).toHaveCount(0)

  const [file] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click(),
  ])
  expect(file.suggestedFilename()).toMatch(/^ocealgo-pay-.*\.xlsx$/)

  // From the person to their month, day by day, on the Attendance tab.
  await detail.getByRole('button', { name: /day by day/ }).click()
  await expect(page.getByText('the same calendar they see')).toBeVisible()
  await expect(page.getByRole('gridcell', { name: `${aMonday}: Absent` })).toBeVisible()
})

test('an admin switches it on for office staff in Users', async ({ page, loginAs, asAlso }) => {
  await loginAs('admin')
  await page.getByTestId('modules-team').getByRole('button', { name: /^People/ }).click()
  await page.getByRole('button', { name: /^Active/ }).click()

  // Offered on office staff only: not a rep, not a manager.
  await expect(page.getByTestId('user-e2e_rep').getByTestId('register-switch')).toHaveCount(0)
  await expect(page.getByTestId('user-e2e_manager').getByTestId('register-switch')).toHaveCount(0)
  const sw = page.getByTestId('user-e2e_staff').getByTestId('register-switch')
  await expect(sw).toHaveAttribute('aria-pressed', 'false')
  await sw.click()
  await expect(sw).toHaveAttribute('aria-pressed', 'true')
  // The switch flips on screen before the write is acknowledged, so wait for the stored value.
  await expect.poll(() => storedField('users/e2e_staff', 'permissions')).toEqual({ view_leave: true })

  const sana = await asAlso('staff')
  await expect(sana.getByTestId('staff-salaries')).toBeVisible()
})
