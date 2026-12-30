import { test, expect } from './fixtures/app'
import { reportsTo, task, openDay, todayLocal, makeSuperAdmin, taskLabels, storedField } from './fixtures/seed'

/**
 * Task labels: one list kept by a super admin (Settings → Task labels); up to
 * three on a task, set by the people on it; shown on lists and boards, which
 * filter by them.
 */

const LABELS = [
  { id: 'design', name: 'Design', color: 'purple' },
  { id: 'print', name: 'Print', color: 'amber' },
  { id: 'social', name: 'Social', color: 'pink' },
  { id: 'urgent', name: 'Urgent client', color: 'red' },
]

/** Tasks, from the dashboard. */
async function openDashboardTasks(page: any) {
  await page.getByRole('button', { name: /^Tasks/ }).first().click()
  await expect(page.getByTestId('tasks-tab')).toBeVisible()
}

test.beforeEach(async () => {
  await reportsTo('staff', 'manager')
  await openDay('staff', todayLocal())
})

test('a super admin keeps the label list on Settings', async ({ page, loginAs }) => {
  await makeSuperAdmin('admin')
  await loginAs('admin')
  await page.getByRole('button', { name: /^Settings/ }).first().click()
  const box = page.getByTestId('settings-task-labels')
  await box.getByRole('button', { name: 'Add a label' }).click()
  await box.getByLabel('Label 1 name').fill('Design')
  await box.getByRole('radiogroup', { name: 'Label 1 colour' }).getByRole('radio', { name: 'Purple' }).click()
  await box.getByRole('button', { name: 'Add a label' }).click()
  await box.getByLabel('Label 2 name').fill('design')
  // Two of the same name are refused.
  await expect(box.getByRole('button', { name: 'Save labels' })).toBeDisabled()
  await box.getByLabel('Label 2 name').fill('Print')
  await box.getByRole('radiogroup', { name: 'Label 2 colour' }).getByRole('radio', { name: 'Amber' }).click()
  await box.getByRole('button', { name: 'Save labels' }).click()
  await expect(box.getByRole('status')).toHaveText('Saved. Everybody sees the change.')
  const saved = await storedField('config/settings', 'taskLabels') as { name: string; color: string }[]
  expect(saved.map(l => [l.name, l.color])).toEqual([['Design', 'purple'], ['Print', 'amber']])

  // Deleting one asks first.
  await box.getByRole('button', { name: 'Delete label Print' }).click()
  await box.getByRole('button', { name: 'Save labels' }).click()
  await page.getByRole('button', { name: 'Delete and save' }).click()
  await expect(box.getByRole('status')).toHaveText('Saved. Everybody sees the change.')
  expect(((await storedField('config/settings', 'taskLabels')) as unknown[]).length).toBe(1)
})

test('a manager labels a new task; it shows on the person\'s work, and All my tasks filters by label', async ({ page, loginAs, asAlso }) => {
  await taskLabels(LABELS)
  await openDay('manager', todayLocal())
  await task('staff', 'manager', todayLocal(), 'Newsletter copy')  // no labels: filtered out below
  await loginAs('manager')
  await openDashboardTasks(page)
  await page.getByRole('button', { name: 'New task' }).click()
  const form = page.getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Diwali poster')
  await form.getByText('Manoj Manager (you)').click()
  await form.getByText('Sana Staff', { exact: true }).click()
  const picker = form.getByTestId('label-picker')
  for (const n of ['Design', 'Print', 'Social']) await picker.getByRole('button', { name: n }).click()
  // Three is the most.
  await expect(picker.getByRole('button', { name: 'Urgent client' })).toBeDisabled()
  await page.getByRole('button', { name: 'Add task' }).click()
  await page.getByTestId('task-scope').getByRole('button', { name: 'My team', exact: true }).click()
  await expect(page.getByRole('button', { name: /Diwali poster/ }).getByTestId('task-label')).toHaveText(['Design', 'Print', 'Social'])

  // The person it is for sees the labels on Your work.
  const sana = await asAlso('staff')
  const today = sana.getByTestId('today-tasks')
  await expect(today.getByText('Diwali poster')).toBeVisible()
  await expect(today.getByTestId('task-label')).toHaveText(['Design', 'Print', 'Social'])

  // All my tasks narrows to one label.
  await sana.getByRole('button', { name: /^All my tasks/ }).click()
  await expect(sana.getByText('Newsletter copy')).toBeVisible()
  await sana.getByTestId('label-filter').getByRole('button', { name: 'Print' }).click()
  await expect(sana.getByText('Diwali poster')).toBeVisible()
  await expect(sana.getByText('Newsletter copy')).toHaveCount(0)
})

test('the person a task is for changes its labels, and it is on the history', async ({ page, loginAs }) => {
  await taskLabels(LABELS)
  const id = await task('staff', 'manager', todayLocal(), 'Product catalogue', { labels: ['design'] })
  await loginAs('staff')
  await page.goto(`/?go=tasks&task=${id}`)
  const sec = page.getByTestId('task-label-section')
  await expect(sec.getByTestId('task-label')).toHaveText(['Design'])
  // Changing them is on the task's ⋯.
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Change labels' }).click()
  await sec.getByTestId('label-picker').getByRole('button', { name: 'Design' }).click()
  await sec.getByTestId('label-picker').getByRole('button', { name: 'Urgent client' }).click()
  await sec.getByRole('button', { name: 'Save labels' }).click()
  await expect(sec.getByTestId('task-label')).toHaveText(['Urgent client'])
  expect(await storedField(`tasks/${id}`, 'labels')).toEqual(['urgent'])
  await page.getByTestId('task-history').getByRole('button', { name: /History/ }).click()
  await expect(page.getByTestId('task-history')).toContainText('Sana Staff set the labels: Urgent client')
})

test('a label the super admin deletes comes off every task that had it', async ({ page, loginAs }) => {
  await taskLabels(LABELS)
  const id = await task('staff', 'manager', todayLocal(), 'Shelf talker', { labels: ['design', 'print'] })
  await taskLabels(LABELS.filter(l => l.id !== 'print'))
  await loginAs('staff')
  await page.goto(`/?go=tasks&task=${id}`)
  await expect(page.getByTestId('task-label-section').getByTestId('task-label')).toHaveText(['Design'])
})
