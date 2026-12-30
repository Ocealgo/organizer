import { test, expect } from './fixtures/app'
import { reportsTo, noOneOnDuty, task, dayFromToday, autoMarkedLeave } from './fixtures/seed'

/**
 * Office staff start and end their day on the work screen. It is the same
 * duty_sessions record a field day is, marked as an office day, so it shows as
 * present like any other, and the field screens leave it alone.
 */

test.beforeEach(async () => { await noOneOnDuty() })

test('an office worker starts the day, ends it from an overview, and can add a note after', async ({ page, loginAs }) => {
  await loginAs('staff')
  const card = page.getByTestId('office-day')
  await expect(card).toContainText('Start your day')
  await card.getByRole('button', { name: 'Start day' }).click()
  await expect(card).toContainText('On since')

  await card.getByRole('button', { name: 'End day' }).click()
  const sheet = page.getByTestId('end-day-sheet')
  await expect(sheet).toContainText('Wrap up your day')
  await expect(sheet.getByTestId('end-day-actions')).toBeVisible()
  // Nothing is asked for: no note, no blocker, no time.
  await expect(sheet.getByRole('textbox')).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Confirm end of day' }).click()
  await expect(card).toContainText('Day done')
  await expect(sheet).toHaveCount(0)

  // A note, for whoever wants one, once the day is over; corrected the same day.
  await card.getByRole('button', { name: 'Add a note' }).click()
  await sheet.getByLabel('A note on today').fill('Called two label printers for quotes')
  await sheet.getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByTestId('office-day-note')).toContainText('Called two label printers for quotes')
  await card.getByRole('button', { name: 'Edit note' }).click()
  await sheet.getByLabel('A note on today').fill('Called two label printers; Ravi chose one')
  await sheet.getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByTestId('office-day-note')).toContainText('Ravi chose one')
})

test('blocking their own task tells their manager, and Monitor office staff shows it', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'staff', dayFromToday(0), 'Write the brochure copy')
  await loginAs('staff')
  await page.getByTestId('office-day').getByRole('button', { name: 'Start day' }).click()
  // The day has to be saved before leaving the page, or the task opens locked.
  await expect(page.getByTestId('office-day')).toContainText('On since')
  await page.goto(`/?go=tasks&task=${id}`)
  await page.getByTestId('task-status-control').getByRole('button').click()
  await page.getByRole('menuitem', { name: 'Blocked', exact: true }).click()
  await expect(page.getByTestId('task-status-control')).toContainText('Blocked')

  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Notifications/ }).click()
  await expect(mgr.getByText('Sana Staff is blocked on "Write the brochure copy"')).toBeVisible()
  await mgr.keyboard.press('Escape')
  await mgr.goto('/')
  // A manager lands on Your day: over to the team side, then Monitor office staff.
  await mgr.getByRole('button', { name: 'Your team', exact: true }).click()
  await mgr.getByRole('button', { name: /^Monitor office staff/ }).first().click()
  await expect(mgr.getByTestId('office-blocked-task-e2e_staff')).toHaveText('Blocked: Write the brochure copy')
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

test('the overview says ending the day leaves open tasks open, and Log more goes to the board with the day running', async ({ page, loginAs }) => {
  await task('staff', 'staff', dayFromToday(0), 'Write the brochure copy')
  await task('staff', 'staff', dayFromToday(0), 'Send the price list')
  await loginAs('staff')
  const card = page.getByTestId('office-day')
  await card.getByRole('button', { name: 'Start day' }).click()
  await card.getByRole('button', { name: 'End day' }).click()

  const sheet = page.getByTestId('end-day-sheet')
  await expect(sheet.getByTestId('end-day-count')).toContainText("0 of 2 of today's tasks done")
  await expect(sheet.getByTestId('end-day-count')).toContainText("The other 2 stay open and carry to tomorrow. Ending the day doesn't complete them.")

  // Cancel leaves the day running.
  await sheet.getByRole('button', { name: 'Cancel' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(card).toContainText('On since')

  await card.getByRole('button', { name: 'End day' }).click()
  await sheet.getByRole('button', { name: 'Log more →' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New task' })).toBeVisible()
  await page.getByRole('button', { name: /Back/ }).first().click()
  await expect(page.getByTestId('office-day')).toContainText('On since')
})

test('a day ended with tasks open reads that way on Monitor office staff', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  await task('staff', 'staff', dayFromToday(0), 'Write the brochure copy')
  await loginAs('staff')
  const card = page.getByTestId('office-day')
  await card.getByRole('button', { name: 'Start day' }).click()
  await card.getByRole('button', { name: 'End day' }).click()
  await page.getByTestId('end-day-sheet').getByRole('button', { name: 'Confirm end of day' }).click()
  await expect(card).toContainText('Day done')

  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: 'Your team', exact: true }).click()
  await mgr.getByRole('button', { name: /^Monitor office staff/ }).first().click()
  await expect(mgr.getByTestId('office-row-e2e_staff').getByTestId('office-ended-open')).toHaveText('Day ended · 0 of 1 tasks done')
})
