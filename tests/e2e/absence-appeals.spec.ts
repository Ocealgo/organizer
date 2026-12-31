import { test, expect } from './fixtures/app'
import { testDate } from './fixtures/clock'
import {
  autoMarkedLeave, claimedAppeal, dutyDays, leaveStatus, noLeaveRecorded, noOneOnDuty, storedField, todayLocal,
} from './fixtures/seed'

/**
 * Appealing an automatic absence with the hours worked, and answering it.
 *
 * What each decision makes of a day is unit tested (tests/unit/appeals.test.mjs);
 * these follow it through the screens and the rules. The suite runs at 11am,
 * after the half-day cutoff.
 */
test.beforeEach(async () => {
  await noOneOnDuty()
  await noLeaveRecorded()
})

const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00`).getTime()

/** The working day before today. */
function lastWorkday(): string {
  const d = testDate()
  do d.setDate(d.getDate() - 1); while (d.getDay() === 0)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function openAttendance(page: any) {
  await page.getByRole('button', { name: /^Attendance/ }).first().click()
  await expect(page.getByRole('heading', { name: 'Attendance' })).toBeVisible()
}
/** The dialog's button is the last of that name: the row behind it has one too. */
const confirm = (page: any, name: string) => page.getByRole('button', { name, exact: true }).last().click()

test('office staff still working: appealed, approved, and their day is running from the claimed start', async ({ page, loginAs, asAlso }) => {
  const id = await autoMarkedLeave('staff', todayLocal(), 'half_day')
  await loginAs('staff')
  await page.getByRole('button', { name: /^Leave/ }).first().click()
  await page.getByRole('button', { name: 'This is wrong', exact: true }).click()
  const form = page.getByTestId('appeal-form')
  await form.getByLabel('Started at').fill('09:00')
  await form.getByLabel("I'm still working today").check()
  await form.getByLabel('What happened').fill('Phone was charging')
  await form.getByRole('button', { name: 'Send to my manager' }).click()
  await expect(page.getByText('Cancellation requested')).toBeVisible()

  const admin = await asAlso('admin')
  await expect(admin.getByRole('button', { name: /^Attendance/ }).first()).toContainText('1 to approve')
  await openAttendance(admin)
  const row = admin.getByTestId(`appeal-${id}`)
  await expect(row).toContainText('Whole day · claimed from')
  await expect(row).toContainText('Phone was charging')
  await row.getByRole('button', { name: 'Approve', exact: true }).click()
  await confirm(admin, 'Approve')
  await expect(row).toHaveCount(0)

  await expect.poll(() => leaveStatus(id)).toBe('removed')
  const [day, ...more] = await dutyDays('staff', todayLocal())
  expect(more).toHaveLength(0)
  expect(day).toMatchObject({ status: 'active', startAt: at(todayLocal(), '09:00'), odometerStatus: 'no_vehicle', fromAppeal: id, kind: 'office' })

  // Still there to see: the register has them present, Decided says why.
  await expect(admin.getByTestId('register-row-e2e_staff').locator('td[data-mark="present"]')).toHaveAttribute('title', /claimed from .*approved by Asha Admin/)
  await admin.getByRole('button', { name: 'Decided', exact: true }).click()
  const decided = admin.getByTestId(`decided-${id}`)
  await expect(decided).toContainText('Approved — present for the day')
  await expect(decided).toContainText('Phone was charging')
  await expect(decided).toContainText('Asha Admin')

  await page.goto('/')
  await expect(page.getByTestId('office-day')).toContainText('(claimed)')
})

test('a whole day claimed, only the morning approved: the afternoon stays leave', async ({ page, loginAs }) => {
  const day = lastWorkday()
  const id = await claimedAppeal('staff', day, { marked: 'full_day', part: 'whole', start: '09:00', end: '18:00' })
  await loginAs('admin')
  await openAttendance(page)
  const row = page.getByTestId(`appeal-${id}`)
  await row.getByRole('button', { name: 'Only half' }).click()
  await row.getByRole('button', { name: 'Morning', exact: true }).click()
  await confirm(page, 'Approve')
  await expect(row).toHaveCount(0)

  // The screen moves on before the server has the write, so wait for it.
  await expect.poll(() => storedField(`leave_records/${id}`, 'leaveHalf')).toBe('afternoon')
  expect(await storedField(`leave_records/${id}`, 'leaveType')).toBe('half_day')
  expect((await dutyDays('staff', day))[0]).toMatchObject({ status: 'closed', startAt: at(day, '09:00'), endAt: at(day, '13:00') })
  await page.getByRole('button', { name: 'Decided', exact: true }).click()
  await expect(page.getByTestId(`decided-${id}`)).toContainText('Morning approved — the afternoon is leave')
})

test('still working, answered the next day: a finish time first', async ({ page, loginAs }) => {
  const day = lastWorkday()
  const id = await claimedAppeal('staff', day, { marked: 'half_day', part: 'whole', start: '09:00' })
  await loginAs('admin')
  await openAttendance(page)
  const row = page.getByTestId(`appeal-${id}`)
  await row.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(row).toContainText('Add the time they finished first.')
  await row.getByLabel('They finished at').fill('17:30')
  await row.getByRole('button', { name: 'Approve', exact: true }).click()
  await confirm(page, 'Approve')
  await expect(row).toHaveCount(0)
  await expect.poll(() => leaveStatus(id)).toBe('removed')
  expect((await dutyDays('staff', day))[0]).toMatchObject({ status: 'closed', endAt: at(day, '17:30') })
})

test('rejected: the absence stays, and the answer is on Decided', async ({ page, loginAs }) => {
  const id = await claimedAppeal('staff', lastWorkday(), { marked: 'full_day', part: 'whole', start: '09:00', end: '18:00' })
  await loginAs('admin')
  await openAttendance(page)
  const row = page.getByTestId(`appeal-${id}`)
  await row.getByRole('button', { name: 'Reject', exact: true }).click()
  await confirm(page, 'Reject')
  await expect(row).toHaveCount(0)
  await expect.poll(() => leaveStatus(id)).toBe('active')
  expect(await storedField(`leave_records/${id}`, 'leaveType')).toBe('full_day')
  expect(await dutyDays('staff', lastWorkday())).toHaveLength(0)
  await page.getByRole('button', { name: 'Decided', exact: true }).click()
  await expect(page.getByTestId(`decided-${id}`)).toContainText('Rejected — the full day stays')
})

test('This is wrong on the home screen opens the form for that day, and nobody is said to have approved it', async ({ page, loginAs }) => {
  const id = await autoMarkedLeave('manager', todayLocal(), 'half_day')
  await loginAs('manager', { keepLanding: true })
  await expect(page.getByText(/Marked automatically at .* — no punch-in/)).toBeVisible()
  await expect(page.getByText(/Approved at/)).toHaveCount(0)

  await page.getByRole('button', { name: 'This is wrong', exact: true }).click()
  await expect(page.locator(`#leave-${id}`).getByTestId('appeal-form')).toBeInViewport()

  // Only that button opens it: Attendance on its own is the plain month.
  await page.getByRole('button', { name: /back/i }).first().click()
  await page.getByRole('button', { name: /^Leave & attendance/ }).click()
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await expect(page.locator(`#leave-${id}`)).toBeVisible()
  await expect(page.getByTestId('appeal-form')).toHaveCount(0)
})

test('a field rep: no day is written for them, and Start the day is unlocked', async ({ page, loginAs, asAlso }) => {
  const id = await claimedAppeal('rep', todayLocal(), { marked: 'half_day', part: 'whole', start: '09:00' })
  await loginAs('rep')
  await expect(page.getByRole('button', { name: /Half day — starts at 13:00/ })).toBeDisabled()

  const admin = await asAlso('admin')
  await openAttendance(admin)
  await admin.getByTestId(`appeal-${id}`).getByRole('button', { name: 'Approve', exact: true }).click()
  await confirm(admin, 'Approve')
  await expect(admin.getByTestId(`appeal-${id}`)).toHaveCount(0)

  await expect.poll(() => leaveStatus(id)).toBe('removed')
  expect(await dutyDays('rep', todayLocal())).toHaveLength(0)
  await expect(page.getByRole('button', { name: /Start the day/ })).toBeEnabled()
  await expect(admin.getByTestId('register-row-e2e_rep').locator('td[data-mark="present"]')).toHaveCount(1)
})
