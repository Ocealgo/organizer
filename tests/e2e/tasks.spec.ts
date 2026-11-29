import { test, expect } from './fixtures/app'
import { reportsTo, task, dayFromToday } from './fixtures/seed'

/**
 * Tasks: Office work, by the day it shows up on. Office staff, managers and
 * admins have them; Field staff never do.
 */

async function openMyTasks(page: any) {
  await page.getByRole('button', { name: /^Today's tasks/ }).click()
  await expect(page.getByTestId('tasks-tab')).toBeVisible()
}

async function openDashboardTasks(page: any) {
  await page.getByRole('button', { name: /^Tasks/ }).first().click()
  await expect(page.getByTestId('tasks-tab')).toBeVisible()
}

test('Field staff have no tasks', async ({ page, loginAs }) => {
  await loginAs('rep')
  await expect(page.getByTestId('field-greeting')).toBeVisible()
  await expect(page.getByText(/Today's tasks/)).toHaveCount(0)
})

test('an Office worker adds a task for today and finishes it', async ({ page, loginAs }) => {
  await loginAs('staff')
  await openMyTasks(page)
  await page.getByRole('button', { name: 'New task' }).click()
  await page.getByTestId('task-form').getByPlaceholder('e.g. Design the Diwali poster').fill('Write the newsletter')
  await page.getByRole('button', { name: 'Add task' }).click()
  const row = page.getByRole('button', { name: /Write the newsletter/ })
  await expect(row).toContainText('To do')

  await row.click()
  await page.getByTestId('move-to').getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByTestId('task-history')).toContainText('moved it from To do to Done')
  await page.getByRole('button', { name: /Back/ }).first().click()
  await expect(page.getByRole('button', { name: /Write the newsletter/ })).toContainText('Done')
})

test('Today, Week and Custom show the tasks dated in them', async ({ page, loginAs }) => {
  await task('staff', 'staff', dayFromToday(0), 'Due today')
  await task('staff', 'staff', dayFromToday(1), 'Due tomorrow')
  await task('staff', 'staff', dayFromToday(40), 'Due next month')
  await loginAs('staff')
  await openMyTasks(page)
  const period = page.getByTestId('task-period')

  await expect(page.getByText('Due today')).toBeVisible()
  await expect(page.getByText('Due tomorrow')).toHaveCount(0)

  // The suite's today is never a Sunday, so tomorrow is in this week.
  await period.getByRole('button', { name: 'Week', exact: true }).click()
  await expect(page.getByText('Due tomorrow')).toBeVisible()
  await expect(page.getByText('Due next month')).toHaveCount(0)

  await period.getByRole('button', { name: 'Custom', exact: true }).click()
  await expect(page.getByText('Due next month')).toHaveCount(0)
  // From today to 45 days on (the To box defaults to a week ahead).
  const inputs = period.locator('input[type="date"]')
  await inputs.nth(1).fill(dayFromToday(45))
  await expect(page.getByText('Due next month')).toBeVisible()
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
  await expect(sana.getByRole('button', { name: /^Today's tasks · 1/ })).toBeVisible()
  await sana.getByRole('button', { name: /^Notifications/ }).click()
  await expect(sana.getByText(/Manoj Manager gave you a task for .*: Diwali poster/)).toBeVisible()
})

test('comments reach the other side, and history says who did what', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'manager', dayFromToday(0), 'Brochure redesign')
  await loginAs('staff')
  await openMyTasks(page)
  await page.getByTestId(`task-${id}`).click()
  await page.getByPlaceholder('Write a comment').fill('Draft is in the shared folder')
  await page.getByRole('button', { name: 'Post' }).click()
  await page.getByTestId('move-to').getByRole('button', { name: 'In review', exact: true }).click()
  await expect(page.getByTestId('task-history')).toContainText('Sana Staff moved it from To do to In review')

  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Notifications/ }).click()
  await expect(mgr.getByText(/Sana Staff moved "Brochure redesign" to In review/)).toBeVisible()
  await expect(mgr.getByText(/Sana Staff on "Brochure redesign": Draft is in the shared folder/)).toBeVisible()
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
