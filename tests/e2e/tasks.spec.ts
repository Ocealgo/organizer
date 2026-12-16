import { test, expect } from './fixtures/app'
import { reportsTo, task, dayFromToday, finishedTask, setRole, openDay, todayLocal } from './fixtures/seed'
import { testNow } from './fixtures/clock'

/** A manager works on tasks only once the day is started; here it always is. */
test.beforeEach(async () => {
  await openDay('manager', todayLocal())
  await openDay('managerPlus', todayLocal())
})

/**
 * Tasks: Office work, by the day it shows up on. Office staff, managers and
 * admins have them; Field staff never do. The work screen shows today only;
 * All my tasks covers any day, week or month.
 */

async function openAllTasks(page: any) {
  await page.getByRole('button', { name: /^All my tasks/ }).click()
  await expect(page.getByTestId('tasks-tab')).toBeVisible()
}

async function openDashboardTasks(page: any) {
  await page.getByRole('button', { name: /^Tasks/ }).first().click()
  await expect(page.getByTestId('tasks-tab')).toBeVisible()
}

/** How the pickers name a day, e.g. "Mon, 7 Dec". */
const pickerName = (iso: string) =>
  new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

test('Field staff have no tasks', async ({ page, loginAs }) => {
  await loginAs('rep')
  await expect(page.getByTestId('field-greeting')).toBeVisible()
  await expect(page.getByText(/Today's tasks/)).toHaveCount(0)
})

test('before Start day an Office worker can read their tasks but not change them', async ({ page, loginAs }) => {
  const id = await task('staff', 'staff', dayFromToday(0), 'Price sheet')
  await loginAs('staff')
  const today = page.getByTestId('today-tasks')
  await expect(page.getByTestId('task-gate')).toContainText('Start your day first')
  await expect(today.getByRole('button', { name: 'Add a task' })).toBeDisabled()
  await expect(today.getByRole('button', { name: 'Mark "Price sheet" done' })).toBeDisabled()

  // The task opens, to read; nothing on it moves, and there is no commenting.
  await page.getByTestId(`today-${id}`).getByRole('button', { name: /^Price sheet/ }).click()
  await expect(page.getByTestId('task-detail').getByTestId('task-gate')).toBeVisible()
  // The status shows by Share, but its dropdown is off until the day starts.
  await expect(page.getByTestId('task-status-control')).toContainText('To do')
  await expect(page.getByTestId('task-status-control').getByRole('button')).toHaveAttribute('aria-disabled', 'true')
  // No comments yet, so no Comments section; ⋯ → Add comment is off until the day starts.
  await expect(page.getByTestId('task-comments')).toHaveCount(0)
  await page.getByRole('button', { name: 'Task actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Add comment' })).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await page.goto('/')

  // Once the day is started it all opens up.
  await page.getByTestId('office-day').getByRole('button', { name: 'Start day' }).click()
  await expect(page.getByTestId('task-gate')).toHaveCount(0)
  await expect(today.getByRole('button', { name: 'Add a task' })).toBeEnabled()
  await expect(today.getByRole('button', { name: 'Mark "Price sheet" done' })).toBeEnabled()
})

test('an Office worker adds a task for today and ticks it off', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // tasks are added and ticked Done only in a started day
  await loginAs('staff')
  const today = page.getByTestId('today-tasks')
  await today.getByRole('button', { name: 'Add a task' }).click()
  await page.getByTestId('task-form').getByPlaceholder('e.g. Design the Diwali poster').fill('Write the newsletter')
  await page.getByRole('button', { name: 'Add task' }).click()
  await expect(today).toContainText("Today's tasks · 1")
  await today.getByRole('button', { name: 'Mark "Write the newsletter" done' }).click()
  await page.getByRole('button', { name: 'Mark done', exact: true }).click()
  await expect(today).toContainText('all done')
})

test('the work screen shows only today; All my tasks shows all open work whatever its day, and the last fortnight\'s finished work', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await task('staff', 'staff', dayFromToday(0), 'Due today')
  await task('staff', 'staff', dayFromToday(7), 'Due next week')
  await task('staff', 'staff', dayFromToday(40), 'Due later on')
  await task('staff', 'staff', dayFromToday(-30), 'Left from last month')
  await task('staff', 'staff', dayFromToday(-3), 'Finished lately', { status: 'done', completedAt: testNow() - 2 * 86400000 })
  await task('staff', 'staff', dayFromToday(-30), 'Finished long ago', { status: 'done', completedAt: testNow() - 25 * 86400000 })
  await loginAs('staff')

  const today = page.getByTestId('today-tasks')
  await expect(today).toContainText('Due today')
  await expect(today).not.toContainText('Due next week')

  await openAllTasks(page)
  // No period to pick: the board is what is open now, and what was finished lately.
  await expect(page.getByTestId('task-period')).toHaveCount(0)
  const tab = page.getByTestId('tasks-tab')
  for (const title of ['Due today', 'Due next week', 'Due later on', 'Left from last month', 'Finished lately']) {
    await expect(tab).toContainText(title)
  }
  await expect(tab).not.toContainText('Finished long ago')

  // The list: overdue first, then by due day, then what was finished.
  await page.getByTestId('task-status').getByRole('button', { name: 'List', exact: true }).click()
  const groups = page.locator('[data-testid^="task-group-"]')
  await expect(groups.first()).toHaveAttribute('data-testid', 'task-group-overdue')
  await expect(page.getByTestId('task-group-overdue')).toContainText('Left from last month')
  await expect(groups.last()).toHaveAttribute('data-testid', 'task-group-finished')
  await expect(page.getByTestId('task-group-finished')).toContainText('Finished lately')

  // The period lives on in the Closed view.
  await page.getByTestId('task-status').getByRole('button', { name: 'Overview', exact: true }).click()
  await expect(page.getByTestId('task-period')).toBeVisible()
})

test('a manager gives their reportee a task, and it lands on their day', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  await loginAs('manager')
  await openDashboardTasks(page)
  await page.getByRole('button', { name: 'New task' }).click()
  const form = page.getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Diwali poster')
  await form.getByText('Manoj Manager (you)').click()
  await form.getByText('Sana Staff', { exact: true }).click()
  await page.getByRole('button', { name: 'Add task' }).click()
  await page.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await expect(page.getByRole('button', { name: /Diwali poster/ })).toContainText('Sana Staff')

  const sana = await asAlso('staff')
  await expect(sana.getByTestId('today-tasks')).toContainText("Today's tasks · 1")
  await sana.getByRole('button', { name: /^Notifications/ }).click()
  await expect(sana.getByText(/Manoj Manager gave you a task for .*: Diwali poster/)).toBeVisible()
})

test('a comment can be read in full while typed, and its writer edits it afterwards', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'manager', dayFromToday(0), 'Price list update')
  await loginAs('staff')
  await page.getByTestId(`today-${id}`).getByRole('button', { name: /^Price list update/ }).click()
  // No comments yet: no Comments section. The box opens from ⋯ → Add comment.
  await expect(page.getByTestId('task-comments')).toHaveCount(0)
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Add comment' }).click()
  const box = page.getByLabel('Comment', { exact: true })
  const before = (await box.boundingBox())!.height
  await box.fill(Array.from({ length: 8 }, (_, i) => `Point ${i + 1} to check`).join('\n'))
  // The box grows with the text: all of it is in view, nothing to scroll.
  await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(before + 60)
  expect(await box.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
  await box.fill('First price is 120')
  await page.getByRole('button', { name: 'Post' }).click()
  await expect(box).toHaveCount(0)  // cleared and put away as soon as it is posted

  const comments = page.getByTestId('task-comments')
  await comments.getByRole('button', { name: 'Comment actions' }).click()
  await page.getByRole('menuitem', { name: 'Edit comment' }).click()
  await comments.getByLabel('Edit comment text').fill('First price is 125')
  await comments.getByRole('button', { name: 'Save' }).click()
  await expect(comments.getByTestId('task-comment')).toContainText('First price is 125')
  await expect(comments.getByTestId('task-comment')).toContainText('edited')
  await expect(comments).not.toContainText('First price is 120')

  // Written with the usual shorthand, it shows formatted, and the alert reads plain.
  // The ＋ beside the heading opens it too.
  await page.getByTestId('task-comments').getByRole('button', { name: 'Add comment' }).click()
  await page.getByLabel('Comment', { exact: true }).fill('**Leave**\n- 12 EL\n- 12 SL\n\nSee *the proposal*')
  await page.getByRole('button', { name: 'Post' }).click()
  const formatted = comments.getByTestId('task-comment').last()
  await expect(formatted.locator('strong')).toHaveText('Leave')
  await expect(formatted.locator('li')).toHaveText(['12 EL', '12 SL'])
  await expect(formatted.locator('em')).toHaveText('the proposal')
  await expect(formatted).not.toContainText('**')

  // Its writer deletes it, after a confirm; the other stays.
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Add comment' }).click()
  await page.getByLabel('Comment', { exact: true }).fill('Posted on the wrong task')
  await page.getByRole('button', { name: 'Post' }).click()
  await expect(comments.getByTestId('task-comment')).toHaveCount(3)
  await comments.getByTestId('task-comment').last().getByRole('button', { name: 'Comment actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete comment' }).click()
  await page.getByRole('button', { name: 'Delete comment', exact: true }).last().click()
  await expect(comments.getByTestId('task-comment')).toHaveCount(2)
  await expect(comments).not.toContainText('Posted on the wrong task')
  await expect(comments).toContainText('Comments · 2')
  // Both are on the record, without the deleted words.
  await page.getByTestId('task-history').getByRole('button', { name: /History/ }).click()
  await expect(page.getByTestId('task-history')).toContainText('Sana Staff edited a comment')
  await expect(page.getByTestId('task-history')).toContainText('Sana Staff deleted a comment')
  await expect(page.getByTestId('task-history')).not.toContainText('Posted on the wrong task')

  // Comments fold away and come back, and stay as left.
  await page.getByRole('button', { name: 'Hide comments' }).click()
  await expect(comments.getByTestId('task-comment')).toHaveCount(0)
  await expect(page.getByLabel('Comment', { exact: true })).toHaveCount(0)
  await expect(comments).toContainText('Comments · 2')
  await page.goto(`/?go=tasks&task=${id}`)
  await page.getByRole('button', { name: 'Show comments' }).click()
  await expect(comments.getByTestId('task-comment')).toHaveCount(2)

  // Nobody else can change it.
  const mgr = await asAlso('manager')
  await mgr.goto(`/?go=tasks&task=${id}`)
  await expect(mgr.getByTestId('task-comment').first()).toContainText('First price is 125')
  // Their menu holds only Share.
  await mgr.getByTestId('task-comment').first().getByRole('button', { name: 'Comment actions' }).click()
  await expect(mgr.getByRole('menuitem')).toHaveText(['Share link'])
  await mgr.keyboard.press('Escape')
  await expect(mgr.getByRole('menu')).toHaveCount(0)
  await mgr.getByRole('button', { name: /^Notifications/ }).click()
  await expect(mgr.getByText(/Sana Staff on "Price list update": Leave/)).toBeVisible()
})

test('the person a task is for moves it, whoever set it, and whoever set it hears about In review', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'manager', dayFromToday(0), 'Brochure redesign')
  await loginAs('staff')
  // Manoj set it, and Sana still ticks it and moves it.
  await expect(page.getByRole('button', { name: 'Mark "Brochure redesign" done' })).toBeVisible()
  await page.getByTestId(`today-${id}`).getByRole('button', { name: /^Brochure redesign/ }).click()
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Add comment' }).click()
  await page.getByPlaceholder('Write a comment').fill('Draft is in the shared folder')
  await page.getByRole('button', { name: 'Post' }).click()
  // The status dropdown by Share. Closed is never hers to pick.
  await page.getByTestId('task-status-control').getByRole('button').click()
  await expect(page.getByRole('menuitem', { name: 'Closed', exact: true })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'In review', exact: true }).click()
  await expect(page.getByTestId('task-status-control')).toContainText('In review')
  await page.getByTestId('task-history').getByRole('button', { name: /History/ }).click()
  await expect(page.getByTestId('task-history')).toContainText('Sana Staff moved it from To do to In review')

  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Notifications/ }).click()
  await expect(mgr.getByText(/Sana Staff on "Brochure redesign": Draft is in the shared folder/)).toBeVisible()
  await expect(mgr.getByText(/Sana Staff moved "Brochure redesign" to In review/)).toBeVisible()
  await mgr.keyboard.press('Escape')
  await mgr.getByRole('button', { name: /^Tasks/ }).first().click()
  await mgr.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await mgr.getByRole('button', { name: /Brochure redesign/ }).click()
  // Manoj set it: he edits it, but moving it is Sana's.
  await expect(mgr.getByTestId('task-status-control')).toContainText('In review')
  await expect(mgr.getByTestId('task-status-control').getByRole('button')).toHaveCount(0)
  await mgr.getByTestId('task-detail').getByRole('button', { name: 'Task actions' }).click()
  await expect(mgr.getByRole('menuitem', { name: 'Edit task' })).toBeVisible()
})

test('another manager sees none of it, and cannot pick that reportee', async ({ page, loginAs }) => {
  await reportsTo('staff', 'manager')
  await task('staff', 'manager', dayFromToday(0), 'Manoj team work')
  await task('managerPlus', 'admin', dayFromToday(0), 'Meena own work')
  await loginAs('managerPlus')
  await openDashboardTasks(page)
  // Meena has no office team: her own work only, and no My team to pick.
  await expect(page.getByTestId('task-scope')).toHaveCount(0)
  await expect(page.getByText('Meena own work')).toBeVisible()
  await expect(page.getByText('Manoj team work')).toHaveCount(0)
  await page.getByRole('button', { name: 'New task' }).click()
  // Nobody in the office reports to Meena, so there is nobody else to pick.
  await expect(page.getByTestId('task-form')).toBeVisible()
  await expect(page.getByTestId('task-form').getByText('Sana Staff')).toHaveCount(0)
})

test('only whoever set it edits it; the person it is for moves it and starts a checklist from ⋯', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'manager', dayFromToday(0), 'Diwali carousel')
  await loginAs('staff')
  await page.getByTestId(`today-${id}`).getByRole('button', { name: /^Diwali carousel/ }).click()
  const detail = page.getByTestId('task-detail')
  // Manoj set it, so only Manoj edits it; Sana moves it and adds steps.
  await detail.getByRole('button', { name: 'Task actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Create follow-up' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Edit task' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(detail.getByTestId('task-status-control').getByRole('button')).toBeVisible()

  // Empty sections are not drawn: no checklist, labels, files or web links yet.
  await expect(detail.getByTestId('task-checklist')).toHaveCount(0)
  await expect(detail.getByTestId('task-label-section')).toHaveCount(0)
  await expect(detail.getByTestId('task-links')).toHaveCount(0)
  await expect(detail.getByTestId('task-files')).not.toContainText('Files')
  await detail.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Add checklist' }).click()
  const checklist = detail.getByTestId('task-checklist')
  await checklist.getByLabel('New checklist step').fill('Draft slides')
  await checklist.getByRole('button', { name: 'Add step' }).click()
  await expect(checklist).toContainText('Checklist · 0/1')
  // Done puts the box away: the checklist shows only its steps; more come from ⋯.
  await checklist.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(checklist.getByLabel('New checklist step')).toHaveCount(0)
  await detail.getByRole('button', { name: 'Task actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Add checklist' })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: 'Add a step' })).toBeVisible()
  await page.keyboard.press('Escape')

  // Manoj, the owner, can edit it and sees the step.
  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Tasks/ }).first().click()
  await mgr.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await mgr.getByRole('button', { name: /Diwali carousel/ }).click()
  await mgr.getByTestId('task-detail').getByRole('button', { name: 'Task actions' }).click()
  await expect(mgr.getByRole('menuitem', { name: 'Edit task' })).toBeVisible()
  await expect(mgr.getByTestId('task-checklist')).toContainText('Draft slides')
})

// ── Closing ─────────────────────────────────────────────────────────────────
// The worker finishes (Done); their manager or an admin closes (Closed). Done
// already counts as finished, so nothing waits on the manager.

test('a manager closes their reportee\'s Done work from To close, and they are told', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // tasks are added and ticked Done only in a started day
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'manager', dayFromToday(0), 'Press release')
  await loginAs('staff')
  const today = page.getByTestId('today-tasks')
  await today.getByRole('button', { name: 'Mark "Press release" done' }).click()
  await page.getByRole('button', { name: 'Mark done', exact: true }).click()
  await expect(today).toContainText('all done')
  // She cannot close her own work.
  await page.getByTestId(`today-${id}`).getByRole('button', { name: /^Press release/ }).click()
  await expect(page.getByTestId('close-reopen')).toHaveCount(0)

  const mgr = await asAlso('manager')
  await expect(mgr.getByRole('button', { name: /^To close/ })).toContainText('1 waiting')
  await mgr.getByRole('button', { name: /^To close/ }).click()
  const row = mgr.getByTestId(`to-close-${id}`)
  await expect(row).toContainText('Sana Staff')
  await expect(row).toContainText('on time')
  await row.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(mgr.getByText('All caught up')).toBeVisible()

  await page.goto('/')
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByText('Manoj Manager closed "Press release"')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.goto('/')
  // Closed: still finished, and no longer hers to untick.
  await expect(page.getByTestId('today-tasks')).toContainText('Closed by Manoj Manager')
  await expect(page.getByRole('button', { name: 'Mark "Press release" not done' })).toHaveCount(0)
})

test('a closer reopens work with a note; the note is required, counted, and reaches the worker', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  const id = await finishedTask('staff', 'manager', dayFromToday(0), 'Instagram carousel', { closedBy: 'manager' })
  await loginAs('manager')
  await page.getByRole('button', { name: /^Tasks/ }).first().click()
  await page.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await page.getByTestId('task-status').getByRole('button', { name: 'List', exact: true }).click()
  // Closed work is out of the list until asked for.
  await expect(page.getByTestId('task-status').getByRole('button', { name: /^Closed 1/ })).toHaveCount(0)
  await page.getByTestId('show-closed').getByRole('checkbox').check()
  await page.getByTestId('task-status').getByRole('button', { name: /^Closed 1/ }).click()
  await page.getByRole('button', { name: /Instagram carousel/ }).click()
  const box = page.getByTestId('close-reopen')
  await box.getByRole('button', { name: 'Reopen', exact: true }).click()
  const send = box.getByRole('button', { name: 'Reopen to In progress' })
  await expect(send).toBeDisabled()
  await box.getByLabel('Why is it going back').fill('The logo is the old one')
  await send.click()
  await expect(page.getByTestId('task-closing')).toContainText('Reopened 1 time')
  await page.getByTestId('task-history').getByRole('button', { name: /History/ }).click()
  await expect(page.getByTestId('task-history')).toContainText('Manoj Manager reopened it: “The logo is the old one”')

  const sana = await asAlso('staff')
  await sana.getByRole('button', { name: /^Notifications/ }).click()
  await expect(sana.getByText('Manoj Manager reopened "Instagram carousel": The logo is the old one')).toBeVisible()
  await sana.goto('/')
  await expect(sana.getByTestId(`today-${id}`)).toContainText('In progress')
})

test('Close all shown clears the backlog in one go, and another manager has nothing to close', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  // Done on their own days, so the oldest is the one from three days back.
  for (const n of [1, 2, 3]) await finishedTask('staff', 'staff', dayFromToday(-n), `Old task ${n}`, { doneDaysLate: 0 })
  await loginAs('manager')
  await page.getByRole('button', { name: /^To close/ }).click()
  await expect(page.getByTestId('to-close')).toContainText('3 done and waiting on you, oldest first')
  // Oldest first.
  await expect(page.locator('[data-testid^="to-close-"]').filter({ hasText: 'Old task' }).first()).toContainText('Old task 3')
  await page.getByRole('button', { name: 'Close all shown (3)' }).click()
  await page.getByRole('button', { name: 'Close all', exact: true }).click()
  await expect(page.getByText('All caught up')).toBeVisible()

  // Nobody in the office reports to Meena: she has Tasks, but no To close.
  const other = await asAlso('managerPlus')
  await expect(other.getByTestId('modules-business')).toBeVisible()
  await expect(other.getByRole('button', { name: /^To close/ })).toHaveCount(0)
})

test('the Closed view goes by closing date, with totals, on time or late, and a source filter', async ({ page, loginAs }) => {
  await reportsTo('staff', 'manager')
  await finishedTask('staff', 'manager', dayFromToday(-2), 'Late poster', { closedBy: 'manager', doneDaysLate: 1 })
  await finishedTask('staff', 'staff', dayFromToday(0), 'Early caption', { closedBy: 'manager', doneDaysLate: -1, reopens: 1 })
  await finishedTask('staff', 'staff', dayFromToday(0), 'Waiting newsletter')
  await loginAs('manager')
  await page.getByRole('button', { name: /^Tasks/ }).first().click()
  await page.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await page.getByTestId('task-status').getByRole('button', { name: 'Closed', exact: true }).last().click()
  const view = page.getByTestId('closed-view')
  await expect(view.locator('.oc-stats')).toContainText('2Closed')
  await expect(view.locator('.oc-stats')).toContainText('1On time')
  await expect(view.locator('.oc-stats')).toContainText('1Late')
  await expect(view.locator('.oc-stats')).toContainText('1Waiting to close')
  await expect(view.locator('.oc-stats')).toContainText('1Reopened')
  const table = page.getByTestId('closed-table')
  await expect(table.getByRole('row', { name: /Late poster/ })).toContainText('Late')
  await expect(table.getByRole('row', { name: /Late poster/ })).toContainText('Assigned')
  await expect(table.getByRole('row', { name: /Early caption/ })).toContainText('Self-made')

  await page.getByTestId('closed-source').getByText('Any source').click()
  await page.getByTestId('closed-source').getByText('Self-made', { exact: true }).click()
  await expect(table.getByRole('row', { name: /Late poster/ })).toHaveCount(0)
  await expect(table.getByRole('row', { name: /Early caption/ })).toBeVisible()

  // Exports are files, from the same rows.
  const download = page.waitForEvent('download')
  await view.getByRole('button', { name: 'Excel' }).click()
  expect((await download).suggestedFilename()).toMatch(/^closed-work-.*\.xlsx$/)
})

test('Monitor office staff shows closing totals per person', async ({ page, loginAs }) => {
  await reportsTo('staff', 'manager')
  await finishedTask('staff', 'staff', dayFromToday(0), 'Closed one', { closedBy: 'manager', reopens: 2 })
  await finishedTask('staff', 'staff', dayFromToday(0), 'Waiting one')
  await loginAs('manager')
  await page.getByRole('button', { name: /^Monitor office/ }).click()
  const row = page.getByTestId('office-row-e2e_staff')
  await expect(row.getByTestId('office-closed')).toHaveText('1')
  await expect(row.getByTestId('office-waiting')).toHaveText('1')
  await expect(row.getByTestId('office-reopened')).toHaveText('1')
})

test('a manager ticks board columns off, at least one stays, and the choice is remembered', async ({ page, loginAs }) => {
  await task('manager', 'manager', dayFromToday(0), 'Board card')
  await loginAs('manager')
  await openDashboardTasks(page)
  await page.getByTestId('task-status').getByRole('button', { name: 'Board', exact: true }).click()
  await page.getByTestId('show-closed').getByRole('checkbox').check()
  for (const s of ['todo', 'in_progress', 'in_review', 'blocked', 'done', 'closed']) {
    await expect(page.getByTestId(`task-col-${s}`)).toBeVisible()
  }
  const picker = page.getByTestId('board-columns')
  await picker.getByText(/^To do, In progress/).click()
  for (const name of ['In review', 'Blocked', 'Done', 'Closed', 'In progress']) {
    await page.getByRole('checkbox', { name }).click()
  }
  // The last one stays on.
  await page.getByRole('checkbox', { name: /To do/ }).click()
  await expect(page.getByTestId('task-col-todo')).toBeVisible()
  await expect(page.getByTestId('task-col-closed')).toHaveCount(0)

  await page.reload()
  await openDashboardTasks(page)
  await page.getByTestId('task-status').getByRole('button', { name: 'Board', exact: true }).click()
  await expect(page.getByTestId('task-col-todo')).toBeVisible()
  await expect(page.getByTestId('task-col-done')).toHaveCount(0)
})

test('office staff see every column with no chooser, Closed by that name, and an Overview', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  await finishedTask('staff', 'staff', dayFromToday(0), 'Closed story', { closedBy: 'manager', doneDaysLate: 0 })
  await loginAs('staff')
  await openAllTasks(page)
  await page.getByTestId('task-status').getByRole('button', { name: 'Board', exact: true }).click()
  await expect(page.getByTestId('board-columns')).toHaveCount(0)
  // Closed stays off the board until the box is ticked.
  await expect(page.getByTestId('task-col-closed')).toHaveCount(0)
  await page.getByTestId('show-closed').getByRole('checkbox').check()
  for (const s of ['todo', 'in_progress', 'in_review', 'blocked', 'done', 'closed']) {
    await expect(page.getByTestId(`task-col-${s}`)).toBeVisible()
  }
  await expect(page.getByTestId('task-col-closed')).toContainText('Closed · 1')

  await page.getByTestId('task-status').getByRole('button', { name: 'Overview', exact: true }).click()
  const view = page.getByTestId('closed-view')
  await expect(view).toContainText('By the day it was closed')
  await expect(view.locator('.oc-stats')).toContainText('1Closed')
  await expect(page.getByTestId('closed-table').getByRole('row', { name: /Closed story/ })).toContainText('Manoj Manager')
})

test('a task can have a target date; it shows on the day and overdue counts from it', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  // Started two days ago with a target of yesterday: overdue since yesterday.
  await task('staff', 'manager', dayFromToday(-2), 'Late brochure', { targetDate: dayFromToday(-1) })
  // Started two days ago with a target three days out: not overdue yet.
  await task('staff', 'manager', dayFromToday(-2), 'Long report', { targetDate: dayFromToday(3) })
  await loginAs('manager')
  await openDashboardTasks(page)
  await page.getByRole('button', { name: 'New task' }).click()
  const form = page.getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Festival banner')
  await form.getByLabel('Target date').fill(dayFromToday(4))
  await page.getByRole('button', { name: 'Add task' }).click()
  await page.getByRole('button', { name: /Festival banner/ }).click()
  await expect(page.getByTestId('task-detail')).toContainText(`target ${pickerName(dayFromToday(4))}`)

  const sana = await asAlso('staff')
  await openAllTasks(sana)
  await expect(sana.getByRole('button', { name: /Late brochure/ })).toContainText('overdue 1 day')
  await expect(sana.getByRole('button', { name: /Long report/ })).not.toContainText('overdue')
  await expect(sana.getByRole('button', { name: /Long report/ })).toContainText('target')
})

test('an admin picks Mine, My team or Everyone; a manager only Mine or My team', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  await task('staff', 'manager', dayFromToday(0), 'Manoj team work')
  await loginAs('admin')
  await openDashboardTasks(page)
  const scope = page.getByTestId('task-scope')
  await expect(scope.getByRole('button')).toHaveText(['Mine', 'My team', 'Everyone'])
  // Sana reports to Manoj, not to Asha: Everyone, not My team.
  await scope.getByRole('button', { name: 'My team', exact: true }).click()
  await expect(page.getByText('Manoj team work')).toHaveCount(0)
  await scope.getByRole('button', { name: 'Everyone', exact: true }).click()
  await expect(page.getByText('Manoj team work')).toBeVisible()

  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Tasks/ }).first().click()
  await expect(mgr.getByTestId('task-scope').getByRole('button')).toHaveText(['Mine', 'My team'])
})

// ── Unfinished work stays in view ───────────────────────────────────────────

test('unfinished work from earlier days stays on the work screen until it is done', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // tasks are added and ticked Done only in a started day
  const old = await task('staff', 'staff', dayFromToday(-3), 'Old brochure')
  await task('staff', 'staff', dayFromToday(-2), 'Long report', { targetDate: dayFromToday(3) })
  await task('staff', 'staff', dayFromToday(-4), 'Finished flyer', { status: 'done', completedAt: Date.now() })
  await loginAs('staff')

  const earlier = page.getByTestId('earlier-tasks')
  await expect(earlier).toContainText('Still open from earlier · 2')
  await expect(earlier).toContainText('1 overdue')
  await expect(earlier.getByTestId(`earlier-${old}`)).toContainText('overdue 3 days')
  // Not late yet: its target is later this week.
  await expect(earlier).toContainText(/Long report.*planned/)
  await expect(earlier).not.toContainText('Finished flyer')

  await earlier.getByRole('button', { name: 'Mark "Old brochure" done' }).click()

  await page.getByRole('button', { name: 'Mark done', exact: true }).click()
  await expect(earlier).toContainText('Still open from earlier · 1')
  await expect(earlier).not.toContainText('Old brochure')
})

test('a manager picks one person, and Overdue finds their work from last month', async ({ page, loginAs }) => {
  await setRole('rep2', 'staff')
  await reportsTo('staff', 'manager')
  await reportsTo('rep2', 'manager')
  await task('staff', 'manager', dayFromToday(-40), 'Sana old poster')
  await task('rep2', 'manager', dayFromToday(0), 'Priya newsletter')
  await loginAs('manager')
  await openDashboardTasks(page)
  await page.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()

  // Both are open, whatever day they were planned for.
  await expect(page.getByText('Priya newsletter')).toBeVisible()
  await expect(page.getByText('Sana old poster')).toBeVisible()

  // Overdue is a List filter; the board is the default.
  await page.getByTestId('task-status').getByRole('button', { name: 'List', exact: true }).click()
  await page.getByTestId('task-status').getByRole('button', { name: /^Overdue 1/ }).click()
  const overdue = page.getByTestId('task-overdue')
  await expect(overdue).toContainText('Sana old poster')
  await expect(overdue).toContainText('overdue 40 days')

  // One person: the dropdown says how they stand.
  const pick = page.getByTestId('task-person')
  await pick.getByText('Everyone on my team').click()
  await expect(pick.getByText('1 open · 1 overdue')).toBeVisible()
  await pick.getByText('Priya Rep', { exact: true }).click()
  await expect(page.getByTestId('tasks-tab')).toContainText('Nothing overdue')
  await page.getByTestId('task-status').getByRole('button', { name: /^All/ }).click()
  await expect(page.getByText('Priya newsletter')).toBeVisible()
})

test('the calendar puts work on its due day and marks what is overdue', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  const lateDay = dayFromToday(-2)
  await task('staff', 'staff', lateDay, 'Late flyer')
  await task('staff', 'staff', dayFromToday(0), 'Done slide', { status: 'done', completedAt: Date.now() })
  // Planned for today, due in two days: it sits on its due day.
  const dueDay = dayFromToday(2)
  await task('staff', 'staff', dayFromToday(0), 'Due later', { targetDate: dueDay })
  await loginAs('staff')
  await openAllTasks(page)
  await page.getByRole('button', { name: 'Calendar', exact: true }).click()
  const cal = page.getByTestId('task-calendar')
  await expect(cal).toBeVisible()

  const goTo = async (iso: string) => {
    const want = new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
    for (let i = 0; i < 2 && (await cal.getByTestId('cal-month').textContent()) !== want; i++) {
      await cal.getByRole('button', { name: iso < dayFromToday(0) ? 'Previous month' : 'Next month' }).click()
    }
    await expect(cal.getByTestId('cal-month')).toHaveText(want)
  }

  await goTo(lateDay)
  await cal.getByTestId(`cal-${lateDay}`).click()
  await expect(cal.getByTestId('cal-day')).toContainText('Late flyer')
  await expect(cal.getByTestId('cal-day')).toContainText('overdue 2 days')
  await expect(cal.getByTestId(`cal-${lateDay}`).locator('[data-overdue]')).toHaveCount(1)

  await goTo(dueDay)
  await expect(cal.getByTestId(`cal-${dueDay}`)).toContainText('Due later')
  await expect(cal.getByTestId(`cal-${dayFromToday(0)}`)).not.toContainText('Due later')
})

test('a manager on a field day adds a task for themselves from Your day', async ({ page, loginAs }) => {
  await task('manager', 'manager', dayFromToday(-3), 'Old follow-up')
  await loginAs('manager')
  await page.getByRole('button', { name: 'Your day' }).click()

  // Their own count, overdue included, sits on the My tasks row under Today.
  const row = page.getByRole('button', { name: /^My tasks/ })
  await expect(row).toContainText('1 open · 1 overdue')
  await row.click()

  // Their own board, New task at the top.
  await expect(page.getByTestId('task-board')).toBeVisible()
  await page.getByRole('button', { name: 'New task' }).click()
  await page.getByTestId('task-form').getByPlaceholder('e.g. Design the Diwali poster').fill('Call the distributor')
  await page.getByRole('button', { name: 'Add task' }).click()
  await expect(page.getByTestId('tasks-tab')).toContainText('Call the distributor')

  await page.getByRole('button', { name: /Back/ }).first().click()
  await expect(page.getByRole('button', { name: /^My tasks/ })).toContainText('2 open · 1 overdue')
})

test('a rep has no My tasks row', async ({ page, loginAs }) => {
  await loginAs('rep')
  await expect(page.getByTestId('field-greeting')).toBeVisible()
  await expect(page.getByRole('button', { name: /^My tasks/ })).toHaveCount(0)
})

test('List hides closed work until Show closed is ticked', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await finishedTask('staff', 'staff', dayFromToday(0), 'Signed-off brief', { closedBy: 'manager' })
  await task('staff', 'staff', dayFromToday(0), 'Still to write')
  await loginAs('staff')
  await openAllTasks(page)
  await page.getByTestId('task-status').getByRole('button', { name: 'List', exact: true }).click()
  const box = page.getByTestId('show-closed').getByRole('checkbox')
  await expect(box).not.toBeChecked()
  await expect(page.getByTestId('tasks-tab')).toContainText('Still to write')
  await expect(page.getByRole('button', { name: /Signed-off brief/ })).toHaveCount(0)
  await box.check()
  await expect(page.getByRole('button', { name: /Signed-off brief/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Signed-off brief/ })).toContainText('Closed')
})

test('the board is the default; a card drags to a column it may go to, and a forbidden column says why', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'staff', dayFromToday(0), 'Drag me along')
  const doneId = await finishedTask('staff', 'staff', dayFromToday(0), 'Finished piece')
  await loginAs('staff')
  await openAllTasks(page)
  await expect(page.getByTestId('task-board')).toBeVisible()

  const drag = async (cardId: string, col: string) => {
    const from = (await page.getByTestId(`card-${cardId}`).boundingBox())!
    await page.mouse.move(from.x + 20, from.y + 15)
    await page.mouse.down()
    await page.mouse.move(from.x + 40, from.y + 30, { steps: 4 })
    await page.getByTestId(`task-col-${col}`).scrollIntoViewIfNeeded()
    const to = (await page.getByTestId(`task-col-${col}`).boundingBox())!
    await page.mouse.move(to.x + 60, to.y + 60, { steps: 6 })
  }

  await drag(id, 'in_progress')
  await page.mouse.up()
  await expect(page.getByTestId('task-col-in_progress').getByTestId(`card-${id}`)).toBeVisible()
  await expect(page.getByTestId('task-detail')).toHaveCount(0)

  // Closing is her manager's: the column is marked while she holds the card.
  await page.getByTestId('show-closed').getByRole('checkbox').check()
  await drag(doneId, 'closed')
  await expect(page.getByTestId('task-col-closed')).toHaveAttribute('data-blocked', 'true')
  await expect(page.getByTestId('drop-refused')).toContainText('your manager closes your work')
  await page.mouse.up()
  await expect(page.getByTestId('task-col-done').getByTestId(`card-${doneId}`)).toBeVisible()
})

// ── Checklists, estimates, templates, repeating, mentions ───────────────────

test('a task carries a checklist and an estimate; ticking shows progress, Done asks while steps are open', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // tasks are added and ticked Done only in a started day
  await loginAs('staff')
  await openAllTasks(page)
  await page.getByRole('button', { name: 'New task' }).click()
  const form = page.getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Launch post')
  for (const l of ['Draft copy', 'Pick photo']) {
    await form.getByLabel('Checklist line').fill(l)
    await form.getByLabel('Checklist line').press('Enter')
  }
  await form.getByTestId('task-estimate').getByText('No estimate').click()
  await page.getByText('2h', { exact: true }).last().click()
  await form.getByRole('button', { name: 'Add task' }).click()

  const card = page.getByRole('button', { name: /Launch post/ })
  await expect(card).toContainText('☑ 0/2')
  await expect(card).toContainText('est 2h')
  await card.click()
  await page.getByRole('checkbox', { name: 'Draft copy' }).click()
  await expect(page.getByTestId('task-checklist')).toContainText('Checklist · 1/2')
  await expect(page.getByTestId('task-checklist')).toContainText('Sana Staff')

  // Logging time is on ⋯.
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Log time' }).click()
  await page.getByTestId('task-time').getByRole('button', { name: '30m', exact: true }).click()
  await page.getByRole('button', { name: 'Log time' }).click()
  await expect(page.getByTestId('task-time')).toContainText('Estimated 2h · 30m spent')

  await page.getByTestId('task-status-control').getByRole('button').click()
  await page.getByRole('menuitem', { name: 'Done', exact: true }).click()
  await expect(page.getByText('1 of 2 checklist steps are not ticked.')).toBeVisible()
  await page.getByRole('button', { name: 'Mark done' }).click()
  await expect(page.getByTestId('task-status-control')).toContainText('Done')
})

test('a task saved as a template starts the next one', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // tasks are added and ticked Done only in a started day
  await loginAs('staff')
  await openAllTasks(page)
  await page.getByRole('button', { name: 'New task' }).click()
  let form = page.getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Product launch post')
  await form.getByLabel('Checklist line').fill('Draft copy')
  await form.getByLabel('Checklist line').press('Enter')
  await form.getByText('Also save as a template').click()
  await form.getByLabel('Template name').fill('Launch post')
  await form.getByRole('button', { name: 'Add task' }).click()
  await expect(page.getByTestId('task-form')).toHaveCount(0)

  await page.getByRole('button', { name: 'New task' }).click()
  form = page.getByTestId('task-form')
  await form.getByTestId('task-template').getByText('Pick a template').click()
  await page.getByText('Launch post', { exact: true }).last().click()
  await expect(form.getByPlaceholder('e.g. Design the Diwali poster')).toHaveValue('Product launch post')
  await expect(form.getByTestId('checklist-lines')).toContainText('Draft copy')
})

test('a repeating task makes today\'s task at once when today is one of its days, and can be stopped', async ({ page, loginAs }) => {
  await openDay('staff', todayLocal())  // tasks are added and ticked Done only in a started day
  await loginAs('staff')
  await openAllTasks(page)
  await page.getByRole('button', { name: 'New task' }).click()
  const form = page.getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Daily stock note')
  await form.getByTestId('task-repeat').getByRole('button', { name: 'Every working day' }).click()
  await expect(form.getByTestId('task-repeat')).toContainText('Every working day (Mon–Sat)')
  await form.getByRole('button', { name: 'Start repeating' }).click()

  // The clock is pinned to a working day: today's one is made at once.
  const card = page.getByRole('button', { name: /Daily stock note/ })
  await expect(card).toContainText('repeats')
  const list = page.getByTestId('task-series-list')
  await list.getByRole('button', { name: /Repeating · 1/ }).click()
  await expect(list).toContainText('Every working day')

  await card.click()
  await expect(page.getByTestId('task-series')).toContainText('Repeats: Every working day')
  await page.getByTestId('task-series').getByRole('button', { name: 'Stop repeating' }).click()
  await page.getByRole('button', { name: 'Stop repeating' }).last().click()
  await expect(page.getByTestId('task-series')).toContainText('Stopped repeating')
})

test('naming someone on the task with @ tells them they were mentioned', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'staff', dayFromToday(0), 'Festival poster')
  await loginAs('staff')
  await page.goto(`/?go=tasks&task=${id}`)
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Add comment' }).click()
  await page.getByLabel('Comment', { exact: true }).fill('Can you check this @Man')
  await page.getByTestId('mention-suggestions').getByRole('button', { name: '@Manoj Manager' }).click()
  await expect(page.getByLabel('Comment', { exact: true })).toHaveValue('Can you check this @Manoj Manager ')
  await page.getByRole('button', { name: 'Post' }).click()
  await expect(page.getByTestId('task-comments')).toContainText('@Manoj Manager')

  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Notifications/ }).click()
  await expect(mgr.getByText('Sana Staff mentioned you on "Festival poster": Can you check this @Manoj Manager')).toBeVisible()
})

test('time put in can be logged against each task when ending the day', async ({ page, loginAs }) => {
  const id = await task('staff', 'staff', dayFromToday(0), 'Brochure layout', { estimateMins: 60 })
  await loginAs('staff')
  await page.getByTestId('office-day').getByRole('button', { name: 'Start day' }).click()
  await page.getByTestId('office-day').getByRole('button', { name: 'End day' }).click()
  const sheet = page.getByTestId('end-day-task-time')
  await expect(sheet).toContainText('Brochure layout')
  await expect(sheet).toContainText('est 1h')
  await sheet.getByRole('button', { name: '2h', exact: true }).click()
  await page.getByLabel('Additional note on the day').fill('Layouts')
  await page.getByTestId('end-day-sheet').getByRole('button', { name: 'End day' }).click()
  await page.goto(`/?go=tasks&task=${id}`)
  await expect(page.getByTestId('task-time')).toContainText('Estimated 1h · 2h spent · 1h over')
})

// ── The day, filled in from tasks ───────────────────────────────────────────

test('My activity fills in from the manager\'s own task actions that day, with a note of their own', async ({ page, loginAs }) => {
  // Yesterday's work is not today's.
  await task('manager', 'manager', dayFromToday(-1), 'Old follow-up')
  await loginAs('manager')
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()
  await page.getByRole('button', { name: 'New task' }).click()
  await page.getByTestId('task-form').getByPlaceholder('e.g. Design the Diwali poster').fill('Call the distributor')
  await page.getByTestId('task-form').getByRole('button', { name: 'Add task' }).click()
  await page.getByRole('button', { name: /Call the distributor/ }).click()
  await page.getByTestId('task-status-control').getByRole('button').click()
  await page.getByRole('menuitem', { name: 'In progress', exact: true }).click()
  await page.getByRole('button', { name: /Back/ }).first().click()
  await page.getByRole('button', { name: /Back/ }).first().click()

  await page.getByRole('button', { name: /^My activity/ }).click()
  await page.getByRole('button', { name: 'A day', exact: true }).click()
  const day = page.getByTestId('day-actions')
  await expect(day.getByTestId('day-line-created')).toContainText('Call the distributor')
  await expect(day.getByTestId('day-line-status_in_progress')).toContainText('Call the distributor')
  await expect(day).not.toContainText('Old follow-up')

  await page.getByLabel('Additional note on the day').fill('Afternoon went on the stock dispute.')
  await page.getByTestId('day-note').getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByTestId('day-note')).toContainText('Saved')
  await page.reload()
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My activity/ }).click()
  await page.getByRole('button', { name: 'A day', exact: true }).click()
  await expect(page.getByLabel('Additional note on the day')).toHaveValue('Afternoon went on the stock dispute.')
})

test('office staff see the day\'s task actions when ending the day', async ({ page, loginAs }) => {
  const id = await task('staff', 'staff', dayFromToday(0), 'Brochure layout')
  await loginAs('staff')
  await page.getByTestId('office-day').getByRole('button', { name: 'Start day' }).click()
  await page.getByTestId('today-tasks').getByRole('button', { name: 'Mark "Brochure layout" done' }).click()
  await page.getByRole('button', { name: 'Mark done', exact: true }).click()
  await page.getByTestId('office-day').getByRole('button', { name: 'End day' }).click()
  await expect(page.getByTestId('end-day-actions').getByTestId('day-line-status_done')).toContainText('Brochure layout')
  expect(id).toBeTruthy()
})

test('two tasks with the same name are told apart by their code, and either can be found by it', async ({ page, loginAs }) => {
  await task('manager', 'manager', dayFromToday(0), 'Call the distributor')
  await task('manager', 'manager', dayFromToday(1), 'Call the distributor')
  await task('manager', 'manager', dayFromToday(1), 'Print the price list')
  await loginAs('manager')
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()

  const cards = page.locator('[data-testid^="card-"]')
  await expect(cards).toHaveCount(3)
  const same = cards.filter({ hasText: 'Call the distributor' })
  const codes = await same.evaluateAll(els => els.map(e => e.textContent?.match(/#([0-9A-Z]{6})/)?.[1]))
  expect(codes[0]).toBeTruthy()
  expect(codes[0]).not.toBe(codes[1])

  // By name: both; by code: just the one.
  const search = page.getByTestId('task-search')
  await search.fill('distributor')
  await expect(cards).toHaveCount(2)
  await search.fill(`#${codes[1]}`)
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText(`#${codes[1]}`)

  // The task page carries the same code.
  await cards.first().click()
  await expect(page.getByText(`Task #${codes[1]}`, { exact: false })).toBeVisible()
})

test('a follow-up from a meeting goes to an office worker, who never sees the meeting', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  await loginAs('manager')
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()
  await page.getByRole('button', { name: 'New task' }).click()
  await page.getByTestId('task-kind').getByRole('button', { name: 'Meeting' }).click()
  await page.getByTestId('task-form').getByPlaceholder('e.g. Team review').fill('Kochi distributor review')
  await page.getByTestId('task-form').getByRole('button', { name: 'Add meeting' }).click()
  await page.locator('[data-testid^="card-"]').filter({ hasText: 'Kochi distributor review' }).click()

  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Add follow-up' }).click()
  const form = page.getByTestId('task-linked-form').getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Send Kochi the price list')
  await form.getByText(/\(you\)/).click()
  await page.getByRole('option', { name: /Sana Staff/ }).click()
  await form.getByRole('button', { name: 'Add follow-up' }).click()
  await expect(page.getByTestId('task-followups')).toContainText('Send Kochi the price list')

  const staff = await asAlso('staff')
  await expect(staff.getByText('Send Kochi the price list').first()).toBeVisible()
  await expect(staff.getByText('Kochi distributor review')).toHaveCount(0)
})

test('whoever set a task deletes it after confirming, and the person it was for is told', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  await task('staff', 'manager', dayFromToday(0), 'Throwaway brief')
  await loginAs('manager')
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()
  await page.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await page.locator('[data-testid^="card-"]').filter({ hasText: 'Throwaway brief' }).click()

  // Delete is on the task's ⋯. Cancel keeps it.
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete task' }).click()
  await expect(page.getByText('Delete this task?')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('task-detail')).toBeVisible()

  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete task' }).click()
  await page.getByRole('button', { name: 'Delete task' }).click()
  await expect(page.getByTestId('tasks-tab')).toBeVisible()
  await expect(page.getByText('Throwaway brief')).toHaveCount(0)

  const staff = await asAlso('staff')
  await staff.getByRole('button', { name: /^Notifications/ }).click()
  await expect(staff.getByText(/deleted the task “Throwaway brief”/)).toBeVisible()
})

/** The manager asks Asha Admin from My tasks. */
async function askAdmin(page: import('@playwright/test').Page, what: string) {
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()
  await page.getByRole('button', { name: 'New task' }).click()
  await page.getByTestId('task-kind').getByRole('button', { name: 'Ask an admin' }).click()
  await page.getByTestId('task-ask-of').getByText('Pick an admin').click()
  await page.getByRole('option', { name: /Asha Admin/ }).click()
  await page.getByTestId('task-form').getByPlaceholder('e.g. Design the Diwali poster').fill(what)
  await page.getByTestId('task-form').getByRole('button', { name: 'Send request' }).click()
  await expect(page.getByTestId('task-asked')).toContainText('1 waiting')
}

test('a manager asks an admin; the admin accepts and it becomes their task', async ({ page, loginAs, asAlso }) => {
  await loginAs('manager')
  await askAdmin(page, 'Approve the new rate card')

  const admin = await asAlso('admin')
  await expect(admin.getByRole('button', { name: /^Tasks/ }).first()).toContainText('1 request to answer')
  await admin.getByRole('button', { name: /^Tasks/ }).first().click()
  await admin.getByTestId('task-requests').getByText('Approve the new rate card').click()
  await admin.getByTestId('task-request').getByRole('button', { name: 'Accept' }).click()
  await expect(admin.getByTestId('task-request')).toContainText('It is your task now.')

  await page.reload()
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()
  await expect(page.getByTestId('task-asked')).toContainText('0 waiting')
})

test('an admin declines a request with a reason, and the manager sees why', async ({ page, loginAs, asAlso }) => {
  await loginAs('manager')
  await askAdmin(page, 'Extra van for Saturday')

  const admin = await asAlso('admin')
  await admin.getByRole('button', { name: /^Tasks/ }).first().click()
  await admin.getByTestId('task-requests').getByText('Extra van for Saturday').click()
  await admin.getByTestId('task-request').getByRole('button', { name: 'Decline' }).click()
  await admin.getByLabel('Why you are declining').fill('Both vans are booked')
  await admin.getByTestId('task-request').getByRole('button', { name: /Decline/ }).last().click()
  await expect(admin.getByTestId('task-request')).toContainText('Both vans are booked')

  await page.reload()
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()
  await page.getByTestId('task-asked').getByText(/Asked of admins/).click()
  await expect(page.getByTestId('task-asked')).toContainText('Both vans are booked')
})

test('a meeting names only the people who report to the manager — not admins, not people with no manager', async ({ page, loginAs }) => {
  await reportsTo('rep', 'manager')
  await loginAs('manager')
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()
  await page.getByRole('button', { name: 'New task' }).click()
  await page.getByTestId('task-kind').getByRole('button', { name: 'Meeting' }).click()
  await page.getByText('Choose people').click()
  await expect(page.getByRole('checkbox', { name: /Ravi Rep/ })).toBeVisible()
  for (const other of [/Priya Rep/, /Sana Staff/, /Asha Admin/, /Meena Manager/]) {
    await expect(page.getByRole('checkbox', { name: other })).toHaveCount(0)
  }
})

test('mentioning someone not on a task adds them to it; they find it under Shared with you', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  await task('staff', 'manager', dayFromToday(0), 'Stall layout')
  await loginAs('manager')
  await page.getByRole('button', { name: 'Your day' }).click()
  await page.getByRole('button', { name: /^My tasks/ }).click()
  await page.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await page.locator('[data-testid^="card-"]').filter({ hasText: 'Stall layout' }).click()
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Add comment' }).click()
  await page.getByLabel('Comment', { exact: true }).fill('Need your sign-off @Asha')
  await page.getByTestId('mention-suggestions').getByRole('button', { name: /Asha Admin · not on it yet/ }).click()
  await expect(page.getByTestId('mention-joining')).toContainText('Posting adds Asha Admin')
  await page.getByRole('button', { name: 'Post' }).click()
  await expect(page.getByTestId('task-added')).toContainText('Asha Admin')

  const admin = await asAlso('admin')
  await admin.getByRole('button', { name: /^Notifications/ }).click()
  await expect(admin.getByText(/added you to "Stall layout"/)).toBeVisible()
})
