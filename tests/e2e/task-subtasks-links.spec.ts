import { test, expect } from './fixtures/app'
import { reportsTo, task, openDay, todayLocal, storedField } from './fixtures/seed'

/**
 * Sub-tasks (one level, counted on the parent by the server) and links
 * between tasks (related, blocked by, blocks; the server writes the far end,
 * moves a task newly blocked to Blocked, and says when it can go ahead).
 * Runs with the functions emulator: functions/taskLinks.js. Each is started
 * from the task's ⋯ menu and shows under Linked tasks.
 */

const link = (id: string) => `/?go=tasks&task=${id}`

test.beforeEach(async () => {
  await reportsTo('staff', 'manager')
  await openDay('staff', todayLocal())
  await openDay('manager', todayLocal())
})

test('a manager splits a task into sub-tasks; the parent counts them as they are done', async ({ page, loginAs, asAlso }) => {
  const id = await task('staff', 'manager', todayLocal(), 'Launch kit')
  await loginAs('manager')
  await page.goto(link(id))
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Add sub-task' }).click()
  // The heading sits on the box around the form.
  await expect(page.getByTestId('task-linked-form')).toContainText('Sub-task of “Launch kit”')
  const form = page.getByTestId('task-linked-form').getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Print the leaflets')
  await form.getByRole('button', { name: 'Add sub-task' }).click()
  const subs = page.getByTestId('task-subtasks')
  await expect(subs).toContainText('Print the leaflets')
  await expect(subs).toContainText('Sub-tasks · 0 of 1 done')

  // The sub-task names its parent, and has no sub-tasks of its own.
  await subs.getByRole('button', { name: /Print the leaflets/ }).click()
  await expect(page.getByTestId('task-parent')).toContainText('Launch kit')
  await expect(page.getByTestId('task-subtasks')).toHaveCount(0)
  await page.getByRole('button', { name: 'Task actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Add sub-task' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // Sana finishes it; the parent says so.
  const sana = await asAlso('staff')
  await sana.getByTestId('today-tasks').getByRole('button', { name: /^Print the leaflets/ }).click()
  await sana.getByTestId('task-status-control').getByRole('button').click()
  await sana.getByRole('menuitem', { name: 'Done', exact: true }).click()
  await sana.getByRole('button', { name: 'Mark done', exact: true }).click()
  await page.goto(link(id))
  await expect(page.getByTestId('task-subtasks')).toContainText('Sub-tasks · 1 of 1 done')
})

test('closing a parent with an open sub-task warns, and is still allowed', async ({ page, loginAs }) => {
  const id = await task('staff', 'manager', todayLocal(), 'Store opening', { status: 'done', completedAt: Date.now() })
  await task('staff', 'manager', todayLocal(), 'Banner', { parentId: id })
  await expect.poll(() => storedField(`tasks/${id}`, 'subTotal')).toBe(1)
  await loginAs('manager')
  await page.goto(link(id))
  await page.getByTestId('close-reopen').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByText('1 sub-task is still open. Close this one anyway?')).toBeVisible()
  await page.getByRole('button', { name: 'Close anyway' }).click()
  await expect.poll(() => storedField(`tasks/${id}`, 'status')).toBe('closed')
})

test('linking a task as blocked moves it to Blocked; the other end shows it; done, its person is told', async ({ page, loginAs }) => {
  const waiting = await task('staff', 'manager', todayLocal(), 'Social posts')
  const blocker = await task('staff', 'manager', todayLocal(), 'Product photos')
  await loginAs('staff')
  await page.goto(link(waiting))
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Link a task' }).click()
  const rel = page.getByTestId('task-relations')
  await rel.getByRole('button', { name: 'Blocked by', exact: true }).click()
  await rel.getByLabel('Task to link').fill('product')
  await rel.getByRole('button', { name: /^Product photos/ }).click()
  await rel.getByRole('button', { name: 'Link', exact: true }).click()
  await expect(page.getByTestId('task-blocked-by').getByTestId('task-relation')).toContainText('Product photos')
  await expect.poll(() => storedField(`tasks/${waiting}`, 'status')).toBe('blocked')
  await expect(page.getByTestId('task-waiting')).toContainText('Waiting on 1 unfinished task')

  // The blocker shows the other end.
  await page.goto(link(blocker))
  await expect(page.getByTestId('task-blocks').getByTestId('task-relation')).toContainText('Social posts')

  // Done: the waiting task's person hears, and it no longer waits.
  await page.getByTestId('task-status-control').getByRole('button').click()
  await page.getByRole('menuitem', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Mark done', exact: true }).click()
  await expect.poll(() => storedField(`tasks/${waiting}`, 'openBlockers')).toBe(0)
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByText(/“Product photos” is done: “Social posts” was waiting on it/)).toBeVisible()
})

test('unlinking takes the link off both ends; a linked task someone cannot open shows only its number', async ({ page, loginAs }) => {
  const a = await task('staff', 'manager', todayLocal(), 'Price list')
  const b = await task('staff', 'manager', todayLocal(), 'Dealer letters')
  const theirs = await task('manager', 'manager', todayLocal(), 'Manager budget')
  await loginAs('staff')
  await page.goto(link(a))
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Link a task' }).click()
  const rel = page.getByTestId('task-relations')
  await rel.getByLabel('Task to link').fill('dealer')
  await rel.getByRole('button', { name: /^Dealer letters/ }).click()
  await rel.getByRole('button', { name: 'Link', exact: true }).click()
  await expect.poll(async () => JSON.stringify(await storedField(`tasks/${b}`, 'relations'))).toContain(a)

  await expect(page.getByTestId('task-related')).toContainText('Dealer letters')
  await rel.getByRole('button', { name: /^Link actions/ }).click()
  await page.getByRole('menuitem', { name: /^Unlink/ }).click()
  // Nothing linked now: the whole section goes.
  await expect(page.getByTestId('task-relations')).toHaveCount(0)
  await expect.poll(async () => JSON.stringify(await storedField(`tasks/${b}`, 'relations') ?? [])).not.toContain(a)

  // A link to work Sana is not on (made by the manager, on the manager's side).
  const c = await task('staff', 'manager', todayLocal(), 'Catalogue', { relations: [{ id: theirs, type: 'related' }] })
  await page.goto(link(c))
  await expect(page.getByTestId('task-relation')).toContainText('not shared with you')
  await expect(page.getByTestId('task-relations')).not.toContainText('Manager budget')
})
