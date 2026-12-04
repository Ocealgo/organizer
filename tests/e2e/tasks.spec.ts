import { test, expect } from './fixtures/app'
import { reportsTo, task, dayFromToday } from './fixtures/seed'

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

test('an Office worker adds a task for today and ticks it off', async ({ page, loginAs }) => {
  await loginAs('staff')
  const today = page.getByTestId('today-tasks')
  await today.getByRole('button', { name: 'Add a task' }).click()
  await page.getByTestId('task-form').getByPlaceholder('e.g. Design the Diwali poster').fill('Write the newsletter')
  await page.getByRole('button', { name: 'Add task' }).click()
  await expect(today).toContainText("Today's tasks · 1")
  await today.getByRole('button', { name: 'Mark "Write the newsletter" done' }).click()
  await expect(today).toContainText('all done')
})

test('the work screen shows only today; All my tasks shows any week, month or day', async ({ page, loginAs }) => {
  await task('staff', 'staff', dayFromToday(0), 'Due today')
  await task('staff', 'staff', dayFromToday(7), 'Due next week')
  await task('staff', 'staff', dayFromToday(40), 'Due later on')
  await loginAs('staff')

  const today = page.getByTestId('today-tasks')
  await expect(today).toContainText('Due today')
  await expect(today).not.toContainText('Due next week')

  await openAllTasks(page)
  const period = page.getByTestId('task-period')
  // This week by default.
  await expect(page.getByText('Due today')).toBeVisible()
  await expect(page.getByText('Due next week')).toHaveCount(0)

  // Pick next week.
  const next = dayFromToday(7)
  await period.getByTestId('pick-week').getByRole('button').first().click()
  // The picker opens on the month this week starts in, which early in a
  // month is the one before — so step forward until next week's day shows.
  const cell = page.getByRole('gridcell', { name: new RegExp(`^${pickerName(next)}`) })
  for (let i = 0; i < 2 && !(await cell.isVisible()); i++) {
    await page.getByRole('button', { name: 'Next month' }).click()
  }
  await cell.click()
  await expect(page.getByText('Due next week')).toBeVisible()
  await expect(page.getByText('Due today')).toHaveCount(0)

  // Pick the month the later task is in.
  await period.getByRole('button', { name: 'Month', exact: true }).click()
  await period.getByTestId('pick-month').locator('input').fill(dayFromToday(40).slice(0, 7))
  await expect(page.getByText('Due later on')).toBeVisible()

  // Pick one day.
  await period.getByRole('button', { name: 'Day', exact: true }).click()
  await expect(page.getByText('Due today')).toBeVisible()
  await expect(page.getByText('Due later on')).toHaveCount(0)
})

test('a manager gives their reportee a task, and it lands on their day', async ({ page, loginAs, asAlso }) => {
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

test('the person a task is for comments; only its owner moves it, and they hear about it', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'manager', dayFromToday(0), 'Brochure redesign')
  await loginAs('staff')
  // Manoj set it: Sana sees no tick box and no Move to, but can comment.
  await expect(page.getByRole('button', { name: 'Mark "Brochure redesign" done' })).toHaveCount(0)
  await page.getByTestId(`today-${id}`).getByRole('button', { name: /^Brochure redesign/ }).click()
  await expect(page.getByTestId('move-to')).toHaveCount(0)
  await page.getByPlaceholder('Write a comment').fill('Draft is in the shared folder')
  await page.getByRole('button', { name: 'Post' }).click()

  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Notifications/ }).click()
  await expect(mgr.getByText(/Sana Staff on "Brochure redesign": Draft is in the shared folder/)).toBeVisible()
  await mgr.keyboard.press('Escape')
  await mgr.getByRole('button', { name: /^Tasks/ }).first().click()
  await mgr.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await mgr.getByRole('button', { name: /Brochure redesign/ }).click()
  await mgr.getByTestId('move-to').getByRole('button', { name: 'In review', exact: true }).click()
  await expect(mgr.getByTestId('task-history')).toContainText('Manoj Manager moved it from To do to In review')

  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByText(/Manoj Manager moved "Brochure redesign" to In review/)).toBeVisible()
})

test('another manager sees none of it, and cannot pick that reportee', async ({ page, loginAs }) => {
  await reportsTo('staff', 'manager')
  await task('staff', 'manager', dayFromToday(0), 'Manoj team work')
  await loginAs('managerPlus')
  await openDashboardTasks(page)
  await page.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await expect(page.getByText('Manoj team work')).toHaveCount(0)
  await page.getByRole('button', { name: 'New task' }).click()
  // Nobody in the office reports to Meena, so there is nobody else to pick.
  await expect(page.getByTestId('task-form')).toBeVisible()
  await expect(page.getByTestId('task-form').getByText('Sana Staff')).toHaveCount(0)
})

test('only the owner edits or moves a task; the person it is for adds links', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'manager', dayFromToday(0), 'Diwali carousel')
  await loginAs('staff')
  await page.getByTestId(`today-${id}`).getByRole('button', { name: /^Diwali carousel/ }).click()
  const detail = page.getByTestId('task-detail')
  // Manoj set it, so only Manoj edits or moves it; Sana comments and adds links.
  await expect(detail.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
  await expect(detail.getByTestId('move-to')).toHaveCount(0)

  const links = detail.getByTestId('task-links')
  await links.getByLabel('Link', { exact: true }).fill('drive.google.com/drive/folders/abc')
  await links.getByLabel('Link name').fill('Draft slides')
  await links.getByRole('button', { name: 'Add link' }).click()
  await expect(links.getByRole('link', { name: 'Draft slides' })).toHaveAttribute('href', 'https://drive.google.com/drive/folders/abc')
  await expect(detail.getByTestId('task-history')).toContainText('added a link: Draft slides')

  // Manoj, the owner, can edit it and sees the link.
  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Tasks/ }).first().click()
  await mgr.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await mgr.getByRole('button', { name: /Diwali carousel/ }).click()
  await expect(mgr.getByTestId('task-detail').getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
  await expect(mgr.getByTestId('task-links').getByRole('link', { name: 'Draft slides' })).toBeVisible()
})
