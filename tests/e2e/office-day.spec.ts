import { test, expect } from './fixtures/app'
import { reportsTo, noOneOnDuty, task, dayFromToday, autoMarkedLeave } from './fixtures/seed'

/**
 * Office staff start and end their day on the work screen. It is the same
 * duty_sessions record a field day is, marked as an office day, so it shows as
 * present like any other, and the field screens leave it alone.
 */

test.beforeEach(async () => { await noOneOnDuty() })

test('an office worker starts the day, and ends it with a note of what they got done', async ({ page, loginAs }) => {
  await loginAs('staff')
  const card = page.getByTestId('office-day')
  await expect(card).toContainText('Start your day')
  await card.getByRole('button', { name: 'Start day' }).click()
  await expect(card).toContainText('On since')

  await card.getByRole('button', { name: 'End day' }).click()
  const sheet = page.getByTestId('end-day-sheet')
  const end = sheet.getByRole('button', { name: 'End day' })
  // The note is what ends the day: without it the button stays off.
  await expect(end).toBeDisabled()
  await sheet.getByLabel('What did you get done today').fill('Called two label printers for quotes')
  await end.click()
  await expect(card).toContainText('Day done')
  await expect(page.getByTestId('office-day-note')).toContainText('Called two label printers for quotes')

  // Corrected the same day.
  await card.getByRole('button', { name: 'Edit note' }).click()
  await sheet.getByLabel('What did you get done today').fill('Called two label printers; Ravi chose one')
  await sheet.getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByTestId('office-day-note')).toContainText('Ravi chose one')
})

test('a blocker reaches their manager, and the note and logged work show in Monitor office staff', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  await task('staff', 'staff', dayFromToday(0), 'Write the brochure copy')
  await loginAs('staff')

  const card = page.getByTestId('office-day')
  await card.getByRole('button', { name: 'Start day' }).click()
  await card.getByRole('button', { name: 'End day' }).click()
  const sheet = page.getByTestId('end-day-sheet')
  await sheet.getByLabel('What did you get done today').fill('Vendor meeting, then brochure research')
  // Something done that was never a task, logged with the day.
  const logs = sheet.getByTestId('end-day-logs')
  await logs.getByLabel("Work that wasn't a task").fill('Meeting with the packaging vendor')
  await logs.getByRole('button', { name: '1h', exact: true }).click()
  await logs.getByRole('button', { name: 'Add another' }).click()
  await expect(logs).toContainText('Meeting with the packaging vendor · 1h')
  await sheet.getByLabel('Anything blocking you').fill('Waiting on label proofs from the printer')
  await sheet.getByRole('button', { name: 'End day' }).click()
  const today = page.getByTestId('today-tasks')
  await expect(today).toContainText('Meeting with the packaging vendor')
  await expect(today).toContainText('Logged · 1h')
  await expect(today).toContainText('1h logged')
  // Logging lives in the end of the day now, not as a button of its own.
  await expect(page.getByRole('button', { name: 'Log what I did' })).toHaveCount(0)
  await expect(page.getByTestId('office-day-note')).toContainText('Blocked: Waiting on label proofs')

  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Notifications/ }).click()
  await expect(mgr.getByText('Sana Staff is blocked: Waiting on label proofs from the printer')).toBeVisible()
  await mgr.goto('/?go=office')
  const row = mgr.getByTestId('office-row-e2e_staff')
  await expect(row.getByTestId('office-logged')).toHaveText('1 · 1h')
  await expect(row.getByTestId('office-notes')).toHaveText('⚠ Blocked')
  await expect(mgr.getByTestId('office-note-e2e_staff')).toContainText('Vendor meeting, then brochure research')
  await expect(mgr.getByTestId('office-note-e2e_staff')).toContainText('Blocked: Waiting on label proofs')
})

test('their manager sees them in, and Field staff see nothing new', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  await loginAs('staff')
  await page.getByTestId('office-day').getByRole('button', { name: 'Start day' }).click()
  await expect(page.getByTestId('office-day')).toContainText('On since')

  const mgr = await asAlso('manager')
  await expect(mgr.getByTestId('my-team-e2e_staff')).toContainText('In since')
  // An office day is not someone out in the field.
  await expect(mgr.getByText(/\d+ out now/)).toHaveCount(0)

  const rep = await asAlso('rep')
  await expect(rep.getByTestId('field-greeting')).toBeVisible()
  await expect(rep.getByTestId('office-day')).toHaveCount(0)
})

/**
 * Office staff are held to the same cutoffs as a field rep's punch-in. The
 * suite runs at 11am, between the half-day (10:00) and full-day (14:00) times.
 */
test('before starting, the box says when today becomes a day off', async ({ page, loginAs }) => {
  await loginAs('staff')
  await expect(page.getByTestId('office-day-start-note'))
    .toContainText('Start by 14:00, or today is recorded as a full day off.')
  await expect(page.getByTestId('office-day').getByRole('button', { name: 'Start day' })).toBeEnabled()
})

test('a half day marked for a missed start holds Start day until the afternoon, as for a rep', async ({ page, loginAs }) => {
  await autoMarkedLeave('staff', dayFromToday(0), 'half_day')
  await loginAs('staff')
  const card = page.getByTestId('office-day')
  await expect(card).toContainText('Half day — starts at 13:00')
  await expect(card.getByRole('button', { name: 'Start day' })).toBeDisabled()
})
