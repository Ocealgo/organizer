import { test, expect } from './fixtures/app'
import { reportsTo, monthlyPlan, dayFromToday, task, openDay, todayLocal } from './fixtures/seed'

/**
 * The month, planned: the worker uploads or types it, their manager approves,
 * approval creates the tasks on their days, and the month is closed at the end.
 */

const month = () => dayFromToday(0).slice(0, 7)

async function openMyPlan(page: any) {
  await page.getByRole('button', { name: /^My plan/ }).click()
  await expect(page.getByTestId('my-plan')).toBeVisible()
}

async function openTeamPlans(page: any) {
  await page.getByRole('button', { name: /^Team plans/ }).first().click()
  await expect(page.getByTestId('plans-list')).toBeVisible()
}

test.beforeEach(async () => { await reportsTo('staff', 'manager') })

test('Field staff have no plan', async ({ page, loginAs }) => {
  await loginAs('rep')
  await expect(page.getByTestId('field-greeting')).toBeVisible()
  await expect(page.getByText('My plan')).toHaveCount(0)
})

test('an uploaded sheet is checked row by row, sent for approval, and can be sent back', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await loginAs('staff')
  await openMyPlan(page)
  const m = month()
  const other = m.endsWith('-12') ? `${+m.slice(0, 4) + 1}-01` : `${m.slice(0, 5)}${String(+m.slice(5) + 1).padStart(2, '0')}`
  const csv = [
    'Date,Task,Duty,Priority,Notes',
    `${dayFromToday(0)},Instagram post: new pack,Instagram post,medium,`,
    `${m}-01,Instagram post: review,Instagram post,low,`,
    `${m}-02,Diwali poster,,high,Gold palette`,
    `${other}-03,Next month thing,,medium,`,
    `${m}-04,,,medium,`,
  ].join('\n')
  await page.getByTestId('plan-file').setInputFiles({ name: 'plan.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })

  const preview = page.getByTestId('plan-preview')
  await expect(preview).toContainText('3 rows ready · 2 skipped')
  await expect(preview).toContainText('is not in this month')
  await expect(preview).toContainText('No task written')
  await preview.getByRole('button', { name: 'Use these rows' }).click()
  await expect(page.getByTestId('plan-row')).toHaveCount(3)
  await expect(page.getByTestId('plan-summary')).toContainText('Instagram post · 2')

  await page.getByRole('button', { name: 'Send for approval' }).click()
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByText(/Waiting for Manoj Manager to approve it/)).toBeVisible()

  const mgr = await asAlso('manager')
  await openTeamPlans(mgr)
  await expect(mgr.getByTestId('plan-of-e2e_staff')).toContainText('Waiting for approval')
  await mgr.getByTestId('plan-of-e2e_staff').click()
  await mgr.getByTestId('plan-review').locator('textarea').fill('Add the brochure too')
  await mgr.getByRole('button', { name: 'Send back' }).click()

  await expect(page.getByText('Sent back by Manoj Manager: Add the brochure too')).toBeVisible()
  await expect(page.getByTestId('plan-row')).toHaveCount(3)
})

test('a content calendar (Week, Day, Format, Content idea) becomes dated tasks and lines', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await loginAs('staff')
  await openMyPlan(page)
  // The marketing team's calendar, as it is laid out: a heading per week, then rows.
  const csv = [
    'Day,Format,Content idea',
    'WEEK 1 — Brand introduction & awareness,,',
    'Mon,Regular reel,Product based',
    'Wed,poster,Brand introduction: a clear visual explaining what OCEALGO offers.',
    'Sat,Carousel 1,4-slide brand introduction',
    'WEEK 2 — Product education,,',
    'Mon,poster,Baby wipes showcase',
    'Wed,Influencer reel,Influencer first-look',
    'Sat,Carousel 2,4-slide how-to-use guide',
    'Funday,Carousel 3,Not a real day',
  ].join('\n')
  await page.getByTestId('plan-file').setInputFiles({ name: 'calendar.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })

  const preview = page.getByTestId('plan-preview')
  await expect(preview).toContainText('6 rows ready · 1 skipped')
  await expect(preview).toContainText('"Funday" is not a day of the week')
  // "Carousel 1" and "Carousel 2" both count toward one Carousel line.
  await expect(preview.getByTestId('plan-summary')).toContainText('Carousel · 2')
  await expect(preview.getByTestId('plan-summary')).toContainText('Poster · 2')
  await preview.getByRole('button', { name: 'Use these rows' }).click()
  await expect(page.getByTestId('plan-week-1').getByTestId('plan-row')).toHaveCount(3)
  await expect(page.getByTestId('plan-week-2').getByTestId('plan-row')).toHaveCount(3)
})

test('a repeating task fills every chosen day of the month', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await loginAs('staff')
  await openMyPlan(page)
  const m = month()
  const days = new Date(+m.slice(0, 4), +m.slice(5), 0).getDate()
  await page.getByRole('button', { name: 'Add a repeating task' }).click()
  const form = page.getByTestId('repeat-form')
  await form.getByLabel('Repeating task').fill('Stories (3 frames)')
  await form.getByLabel('Repeating line').fill('Stories')
  await form.getByRole('button', { name: `Add ${days} tasks` }).click()
  await expect(page.getByTestId('plan-summary')).toContainText(`Stories · ${days}`)

  // A month of rows is paged, 15 at a time, and can be looked at a week at a time.
  await expect(page.getByTestId('plan-row')).toHaveCount(15)
  await expect(page.getByTestId('pager')).toContainText(`1–15 of ${days}`)
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.getByTestId('pager')).toContainText(`16–30 of ${days}`)
  await page.getByTestId('week-tab-2').click()
  await expect(page.getByTestId('plan-row')).toHaveCount(7)
  await expect(page.getByTestId('pager')).toHaveCount(0)
  // Find narrows within the week.
  await page.getByLabel('Find a task').fill('nothing like this')
  await expect(page.getByText('No tasks match')).toBeVisible()
  await page.getByLabel('Find a task').fill('stories')
  await expect(page.getByTestId('plan-row')).toHaveCount(7)

  // Priority is a pill: one tap moves it on.
  const pill = page.getByTestId('plan-row').first().getByTestId('priority-pill')
  await expect(pill).toHaveText('Medium')
  await pill.click()
  await expect(pill).toHaveText('High')
})

test('approving creates the tasks on their days, Done counts toward the plan, and the month is closed', async ({ page, loginAs, asAlso }) => {
  await monthlyPlan('staff', 'submitted', [
    [0, 'Instagram post: launch', 'Instagram post'],
    [0, 'Instagram post: offer', 'Instagram post'],
    [0, 'Brochure first draft'],
  ])
  await loginAs('manager')
  await openTeamPlans(page)
  await page.getByTestId('plan-of-e2e_staff').click()
  await page.getByRole('button', { name: /^Approve/ }).click()
  await page.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page.getByText(/3 tasks are on Sana Staff's days/)).toBeVisible()
  await page.getByRole('button', { name: 'OK' }).click().catch(() => {})

  await openDay('staff', todayLocal())  // ticking Done needs a started day
  const sana = await asAlso('staff')
  await expect(sana.getByTestId('today-tasks')).toContainText("Today's tasks · 3")
  await sana.getByRole('button', { name: 'Mark "Instagram post: launch" done' }).click()
  await sana.getByRole('button', { name: 'Mark done', exact: true }).click()

  await openMyPlan(sana)
  const progress = sana.getByTestId('plan-progress')
  await expect(progress).toContainText('Progress · 1 of 3 done')
  await expect(progress).toContainText('1 / 2')
  await sana.getByRole('button', { name: 'Submit the month' }).click()
  await sana.getByRole('button', { name: 'Submit', exact: true }).click()

  const mgr = await asAlso('manager')
  await openTeamPlans(mgr)
  await expect(mgr.getByTestId('plan-of-e2e_staff')).toContainText('Month submitted')
  await mgr.getByTestId('plan-of-e2e_staff').click()
  await mgr.getByRole('button', { name: 'Close the month' }).click()
  await mgr.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(sana.getByText(/Closed by Manoj Manager/)).toBeVisible()
})

test('another manager does not see the plan', async ({ page, loginAs }) => {
  await monthlyPlan('staff', 'submitted', [[0, 'Brochure first draft']])
  await loginAs('managerPlus')
  // Nobody in the office reports to Meena, so she has no Team plans (only her own Tasks).
  await expect(page.getByTestId('modules-business')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Team plans/ })).toHaveCount(0)
})

test('Monitor office shows each office worker\'s tasks and plan', async ({ page, loginAs }) => {
  await monthlyPlan('staff', 'submitted', [[0, 'Brochure first draft']])
  await loginAs('manager')
  await page.getByRole('button', { name: /^Monitor office/ }).click()
  const row = page.getByTestId('office-row-e2e_staff')
  await expect(row).toContainText('Sana Staff')
  await expect(row).toContainText('Waiting for approval')
  await row.click()
  await expect(page.getByTestId('tasks-tab')).toBeVisible()
})

test('a plan for another month waits on the manager with its month named', async ({ page, loginAs }) => {
  // Sent now, for next month: it must not hide behind this month's list.
  const next = dayFromToday(35).slice(0, 7)
  const label = new Date(next + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
  await monthlyPlan('staff', 'submitted', [[35, 'Next month poster']])
  await loginAs('manager')
  await expect(page.getByRole('button', { name: /^Team plans/ }).first()).toContainText('1 to review')
  await openTeamPlans(page)
  const waiting = page.getByTestId('plans-waiting')
  await expect(waiting).toContainText(`Sana Staff asked for approval of ${label}`)
  await waiting.getByRole('button', { name: /Sana Staff/ }).click()
  await expect(page.getByTestId('plan-review')).toContainText(`Plan for ${label}`)
  await expect(page.getByTestId('plan-review')).toContainText('Next month poster')
})

test('Monitor office staff: today by default, and any week or month can be picked', async ({ page, loginAs }) => {
  await loginAs('manager')
  await page.getByRole('button', { name: /^Monitor office staff/ }).click()
  const mon = page.getByTestId('office-monitor')
  await expect(mon).toContainText('Today · attendance, tasks and monthly plans')
  const period = page.getByTestId('office-period')
  await period.getByRole('button', { name: 'Week', exact: true }).click()
  await expect(mon).toContainText('This week ·')
  await period.getByRole('button', { name: 'Month', exact: true }).click()
  await expect(mon).toContainText('This month ·')
  const next = dayFromToday(35).slice(0, 7)
  await page.getByTestId('office-month').locator('input').fill(next)
  await expect(mon).toContainText(new Date(next + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }))
})

test('Team plans: pick a period and people, and see the team on a board', async ({ page, loginAs }) => {
  await task('staff', 'staff', dayFromToday(0), 'Board poster')
  await loginAs('manager')
  await openTeamPlans(page)
  // Everyone is chosen to start with.
  await expect(page.getByTestId('plans-people')).toContainText('Everyone')
  await page.getByTestId('plans-period').getByRole('button', { name: 'Week', exact: true }).click()
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  const board = page.getByTestId('team-board')
  await expect(board.getByTestId('board-col-todo')).toContainText('Board poster')
  await expect(board.getByTestId('board-col-todo')).toContainText('Sana Staff')

  // Untick Sana: her card leaves the board.
  await page.getByTestId('plans-people').getByText('Everyone').first().click()
  await page.getByRole('checkbox', { name: /Sana Staff/ }).click()
  await expect(page.getByText('No tasks in this stretch')).toBeVisible()
})
