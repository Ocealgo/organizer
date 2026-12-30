import { test, expect } from './fixtures/app'
import { reportsTo, task, dayFromToday, finishedTask } from './fixtures/seed'

/**
 * The Office work report: planned against finished, on time, who did what and
 * where their work came from, closing speed and blockers. Everything on it is
 * read from tasks, day records and plans that already exist.
 *
 * Seeded on today only, so the month and the week both contain it whatever
 * day the suite runs.
 */

async function openReport(page: any) {
  await page.getByRole('button', { name: /^Office work report/ }).click()
  await expect(page.getByTestId('office-report')).toBeVisible()
}

test.beforeEach(async () => { await reportsTo('staff', 'manager') })

test('the headline and the table count finished, on time and logged work for the team', async ({ page, loginAs }) => {
  await finishedTask('staff', 'manager', dayFromToday(0), 'Poster', { closedBy: 'manager', doneDaysLate: 0 })
  await finishedTask('staff', 'staff', dayFromToday(0), 'Caption set', { doneDaysLate: 0 })
  await task('staff', 'staff', dayFromToday(0), 'Newsletter')
  await task('staff', 'staff', dayFromToday(0), 'Printer call', { status: 'done', logged: true, minutes: 45, completedAt: Date.now() })

  await loginAs('manager')
  await openReport(page)
  const head = page.getByTestId('office-headline')
  // Planned work only: the logged call is counted as logged, not as planned.
  await expect(head).toContainText('2 / 3')
  await expect(head).toContainText('100%')
  await expect(head).toContainText('45m')

  const row = page.getByTestId('office-report-row-e2e_staff')
  await expect(row).toContainText('2 / 3')
  // Source mix: one assigned, two self-made, one logged.
  await expect(row.locator('td').nth(8)).toHaveText('1')
  await expect(row.locator('td').nth(9)).toHaveText('2')
  await expect(row.locator('td').nth(11)).toHaveText('1')

  // Closing speed names who closed it.
  await expect(page.getByTestId('office-closing')).toContainText('Manoj Manager')

  // A person's row opens their tasks.
  await row.click()
  await expect(page.getByTestId('tasks-tab')).toBeVisible()
})

test('ranking switches measure, and the plan section says when nobody has a plan', async ({ page, loginAs }) => {
  await finishedTask('staff', 'staff', dayFromToday(0), 'Story', { doneDaysLate: 0 })
  await loginAs('manager')
  await openReport(page)
  const ranked = page.getByTestId('office-ranked')
  await expect(ranked).toContainText('Sana Staff')
  await ranked.getByRole('button', { name: 'Plan %', exact: true }).click()
  await expect(ranked).toContainText('Nobody has an approved plan this month.')
  await expect(page.getByText(/Everything above works without one/)).toBeVisible()
})

test('another manager sees none of Sana\'s work; an admin sees it under Everyone', async ({ page, loginAs, asAlso }) => {
  await finishedTask('staff', 'staff', dayFromToday(0), 'Story', { doneDaysLate: 0 })
  // Nobody in the office reports to Meena, so the report is not offered to
  // her at all: Office work keeps only her own Tasks.
  await loginAs('managerPlus')
  await expect(page.getByTestId('modules-office').getByRole('button', { name: /^Tasks/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Office work report/ })).toHaveCount(0)

  const admin = await asAlso('admin')
  await openReport(admin)
  await expect(admin.getByText('No office staff to show')).toBeVisible()
  await admin.getByTestId('office-report-scope').getByRole('button', { name: 'Everyone', exact: true }).click()
  await expect(admin.getByTestId('office-report-row-e2e_staff')).toBeVisible()
})
