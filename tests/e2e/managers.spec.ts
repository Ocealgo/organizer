import { readFileSync } from 'node:fs'
import { test, expect } from './fixtures/app'
import { managerActivity, openDay, todayLocal, task, dayFromToday } from './fixtures/seed'
import { testDate } from './fixtures/clock'

/**
 * Monitor managers: what the managers did, read back by an admin.
 *
 * Its own row in Reports rather than a tab of Monitor field reps — other people, an
 * admin's question about them, and entries only an admin may read. So the row
 * is there for an admin and absent for a manager, and the PDF carries what the
 * screen shows.
 */
async function openManagers(page: any) {
  await page.getByRole('button', { name: /^Monitor managers/ }).click()
  await expect(page.getByRole('heading', { name: 'Monitor managers' })).toBeVisible()
}

/** One manager's day: their name, how the day went, and what they logged under it. */
const managerDay = (page: any, name: string, text: string | RegExp) =>
  page.getByTestId('manager-day').filter({ hasText: name }).filter({ hasText: text })

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

test('an admin reads it in Reports, and it is no longer a dashboard tile', async ({ page, loginAs }) => {
  await managerActivity('manager', todayLocal(), { title: 'Monday team review', notes: 'Onam scheme agreed.' })

  await loginAs('admin')
  await expect(page.getByRole('button', { name: /^Manager activity/ })).toHaveCount(0)
  await openManagers(page)

  await expect(managerDay(page, 'Manoj Manager', 'Monday team review')).toBeVisible()
  await expect(page.getByText('Onam scheme agreed.')).toBeVisible()
})

test('a sales manager does not see the row', async ({ page, loginAs }) => {
  await loginAs('manager')
  await expect(page.getByRole('button', { name: /^Monitor field reps/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Monitor managers/ })).toHaveCount(0)
})

test('downloads as a PDF of the entries shown', async ({ page, loginAs }) => {
  await managerActivity('manager', todayLocal(), {
    kind: 'joint_field', title: 'Out with Ravi', withUids: ['e2e_rep'], withNames: ['Ravi Rep'], minutes: 240,
  })

  await loginAs('admin')
  await openManagers(page)
  const button = page.getByRole('button', { name: 'Download PDF' })
  await expect(button).toBeEnabled()

  const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
  expect(file.suggestedFilename()).toMatch(/^ocealgo-monitor-managers_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.pdf$/)

  // jsPDF writes its text uncompressed, so the content can be read off the bytes.
  const text = readFileSync(await file.path()).toString('latin1')
  expect(text.startsWith('%PDF-')).toBe(true)
  expect(text).toContain('(Manoj Manager)')
  expect(text).toContain('(Out with a rep)')
  expect(text).toContain('(Out with Ravi)')
  expect(text).toContain('(240 min)')
})

/** The same "When" as Monitor field reps: a day, a week, a month or a range, and the list follows it. */
test('the When filter narrows the entries to the window picked', async ({ page, loginAs }) => {
  const d = testDate(); d.setDate(d.getDate() - 10)
  const earlier = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  await managerActivity('manager', todayLocal(), { title: 'Today review' })
  await managerActivity('manager', earlier, { title: 'Older review' })

  await loginAs('admin')
  await openManagers(page)

  // A week opens on this one: today in, ten days ago out.
  await expect(managerDay(page, 'Manoj Manager', 'Today review')).toBeVisible()
  await expect(managerDay(page, 'Manoj Manager', 'Older review')).toHaveCount(0)

  // A range reaching back takes in both.
  await page.getByRole('button', { name: 'A range', exact: true }).click()
  await page.getByLabel('From').fill(earlier)
  await page.getByLabel('To', { exact: true }).fill(todayLocal())
  await expect(managerDay(page, 'Manoj Manager', 'Older review')).toBeVisible()
  await expect(managerDay(page, 'Manoj Manager', 'Today review')).toBeVisible()

  // A day is that day alone.
  await page.getByRole('button', { name: 'A day', exact: true }).click()
  await page.getByLabel('Day').fill(earlier)
  await expect(managerDay(page, 'Manoj Manager', 'Older review')).toBeVisible()
  await expect(managerDay(page, 'Manoj Manager', 'Today review')).toHaveCount(0)
})

/**
 * Every manager shows for every working day, not only the days they logged —
 * the silent day is the one an admin needs to see.
 */
test('a manager who started the day and logged nothing is not flagged; their task work shows under the line', async ({ page, loginAs }) => {
  await openDay('manager', todayLocal())

  await loginAs('admin')
  await openManagers(page)

  const day = managerDay(page, 'Manoj Manager', /out since/)
  await expect(day).toBeVisible()
  await expect(managerDay(page, 'Manoj Manager', 'nothing logged')).toHaveCount(0)
  await expect(day.getByTestId('manager-day-tasks')).toContainText('Nothing done on tasks this day.')
})

test('a manager who did not start a past working day shows as absent', async ({ page, loginAs }) => {
  // The last working day before today: a Sunday is a day off, not an absence.
  const d = testDate(); d.setDate(d.getDate() - 1)
  if (d.getDay() === 0) d.setDate(d.getDate() - 1)

  await loginAs('admin')
  await openManagers(page)
  await page.getByRole('button', { name: 'A day', exact: true }).click()
  await page.getByLabel('Day').fill(ymd(d))

  await expect(managerDay(page, 'Manoj Manager', 'Absent — did not start the day')).toBeVisible()
})

test('a manager cannot work on tasks before starting the day, and can as soon as it is started', async ({ page, loginAs }) => {
  await task('manager', 'manager', dayFromToday(0), 'Call the distributor')
  await loginAs('manager')
  await page.getByRole('button', { name: 'Your day', exact: true }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()

  // Seen, but locked.
  await expect(page.getByTestId('task-gate')).toContainText('Start your day first')
  await expect(page.getByRole('button', { name: 'New task' })).toBeDisabled()
  await page.locator('[data-testid^="card-"]').filter({ hasText: 'Call the distributor' }).click()
  await expect(page.getByTestId('task-detail').getByTestId('task-gate')).toBeVisible()
  // The status is one control now, and it does not open.
  const status = page.getByTestId('task-status-control').getByRole('button')
  await expect(status).toBeDisabled()

  // The day started (from anywhere): the same page opens up.
  await openDay('manager', todayLocal())
  await expect(page.getByTestId('task-gate')).toHaveCount(0)
  await expect(status).toBeEnabled()
  await status.click()
  await expect(page.getByRole('menuitem', { name: 'In progress', exact: true })).toBeVisible()
})

test('a manager makes a meeting from New task, and the admin sees it in Monitor managers', async ({ page, loginAs, asAlso }) => {
  await openDay('manager', todayLocal())
  await loginAs('manager')
  // What I did is gone: meetings are tasks.
  await page.getByRole('button', { name: 'Your day', exact: true }).click()
  await expect(page.getByRole('button', { name: /^What I did/ })).toHaveCount(0)
  await page.getByRole('button', { name: /^My tasks/ }).click()
  await page.getByRole('button', { name: 'New task' }).click()
  await page.getByTestId('task-kind').getByRole('button', { name: 'Meeting' }).click()
  await page.getByTestId('task-form').getByPlaceholder('e.g. Team review').fill('Monday team review')
  await page.getByTestId('task-happened').getByRole('checkbox').check()
  await page.getByTestId('task-form').getByRole('button', { name: 'Add meeting' }).click()
  await expect(page.locator('[data-testid^="card-"]').filter({ hasText: 'Monday team review' })).toContainText('Meeting')

  const admin = await asAlso('admin')
  await openManagers(admin)
  await expect(managerDay(admin, 'Manoj Manager', 'Monday team review')).toBeVisible()
})
