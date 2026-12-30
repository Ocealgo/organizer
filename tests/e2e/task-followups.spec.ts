import { test, expect } from './fixtures/app'
import { reportsTo, task, openDay, todayLocal, taskLabels, storedField } from './fixtures/seed'

/**
 * Follow-ups for any task (they used to be for meetings only): made from the
 * task's ⋯ menu, or picked on New task ("Follow-up of"). They show under
 * Linked tasks, which is drawn only when something is linked.
 * A follow-up links back by id; someone who cannot open the original sees its
 * number only.
 */

const link = (id: string) => `/?go=tasks&task=${id}`

test.beforeEach(async () => {
  await reportsTo('staff', 'manager')
  await openDay('staff', todayLocal())
  await openDay('manager', todayLocal())
})

test('Create follow-up starts from the task: its name, person and labels; both ends link to each other', async ({ page, loginAs }) => {
  await taskLabels([{ id: 'print', name: 'Print', color: 'amber' }])
  const id = await task('staff', 'manager', todayLocal(), 'Brochure layout', { labels: ['print'] })
  await loginAs('manager')
  await page.goto(link(id))
  // Nothing linked yet: no Linked tasks at all.
  await expect(page.getByTestId('task-relations')).toHaveCount(0)
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Create follow-up' }).click()
  const form = page.getByTestId('task-linked-form').getByTestId('task-form')
  await expect(form.getByPlaceholder('e.g. Design the Diwali poster')).toHaveValue('Follow-up: Brochure layout')
  await expect(form.getByTestId('label-picker').getByRole('button', { name: 'Print' })).toHaveAttribute('aria-pressed', 'true')
  await expect(form).toContainText('Sana Staff')  // the same person
  await form.getByRole('button', { name: 'Add follow-up' }).click()
  const section = page.getByTestId('task-followups')
  await expect(section).toContainText('Follow-ups · 1')
  await expect(section).toContainText('Follow-up: Brochure layout')

  // The follow-up names where it came from, and opens it.
  await section.getByRole('button', { name: /Follow-up: Brochure layout/ }).click()
  await expect(page.getByTestId('task-followup-of')).toContainText('Follow-up of')
  await expect(page.getByTestId('task-followup-of')).toContainText('Brochure layout')
  await page.getByTestId('task-followup-of').getByRole('button', { name: /^Brochure layout/ }).click()
  await expect(page.getByTestId('task-detail')).toContainText('Brochure layout')
})

test('the ⋯ lists only what this person may do; a done task still takes a follow-up from it', async ({ page, loginAs }) => {
  const id = await task('staff', 'manager', todayLocal(), 'Trade show booth')
  await loginAs('staff')
  await page.goto(link(id))
  await page.getByTestId('task-status-control').getByRole('button').click()
  await page.getByRole('menuitem', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Mark done', exact: true }).click()
  // Sana did not set it: no Edit or Delete for her.
  await page.getByRole('button', { name: 'Task actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Edit task' })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: 'Delete task' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Create follow-up' }).click()
  const form = page.getByTestId('task-linked-form').getByTestId('task-form')
  await expect(form.getByPlaceholder('e.g. Design the Diwali poster')).toHaveValue('Follow-up: Trade show booth')
  await form.getByRole('button', { name: 'Add follow-up' }).click()
  await expect(page.getByTestId('task-followups')).toContainText('Follow-ups · 1')
})

test('New task picks what it follows up; Description grows as it is typed', async ({ page, loginAs }) => {
  const id = await task('staff', 'manager', todayLocal(), 'Dealer meet invite')
  await loginAs('staff')
  await page.getByRole('button', { name: /^All my tasks/ }).click()
  await page.getByRole('button', { name: 'New task' }).click()
  const form = page.getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Dealer meet RSVPs')
  await form.getByLabel('Follow-up of').fill('dealer meet')
  await form.getByRole('button', { name: /^Dealer meet invite/ }).click()
  await expect(form.getByTestId('task-picked')).toContainText('Dealer meet invite')
  // Repeat is not offered for a follow-up.
  await expect(form.getByTestId('task-repeat')).toHaveCount(0)

  const desc = form.getByLabel('Description')
  const before = (await desc.boundingBox())!.height
  await desc.fill(Array.from({ length: 8 }, (_, i) => `Line ${i + 1}`).join('\n'))
  await expect.poll(async () => (await desc.boundingBox())!.height).toBeGreaterThan(before + 40)

  await page.getByRole('button', { name: 'Add task' }).click()
  await page.goto(link(id))
  await expect(page.getByTestId('task-followups')).toContainText('Dealer meet RSVPs')
})

test('someone who cannot open the original sees only its number', async ({ page, loginAs }) => {
  // The manager's own task, then a follow-up of it for Sana.
  const mine = await task('manager', 'manager', todayLocal(), 'Budget for Q1')
  const fu = await task('staff', 'manager', todayLocal(), 'Collect quotes', { followUpOf: mine })
  expect(await storedField(`tasks/${fu}`, 'followUpOf')).toBe(mine)
  await loginAs('staff')
  await page.goto(link(fu))
  await expect(page.getByTestId('task-followup-of')).toContainText('not shared with you')
  await expect(page.getByTestId('task-detail')).not.toContainText('Budget for Q1')
})
