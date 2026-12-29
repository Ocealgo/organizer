import { test, expect } from './fixtures/app'
import { reportsTo, task, dayFromToday, openDay, todayLocal, storedField } from './fixtures/seed'

/**
 * Marking a task Done asks which day it was done: today unless changed. On the
 * task it can be corrected after, with Change date, until it is closed. It decides whether the work was on time, and the history keeps it.
 */

const link = (id: string) => `/?go=tasks&task=${id}`
const dayMonth = (iso: string) =>
  new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

test.beforeEach(async () => {
  await reportsTo('staff', 'manager')
  await openDay('staff', todayLocal())
  await openDay('manager', todayLocal())
})

test('from the work screen: an earlier day is kept, and the manager sees it on time and when it was entered', async ({ page, loginAs, asAlso }) => {
  const due = dayFromToday(-2)
  const id = await task('staff', 'staff', due, 'Dealer price list')
  await loginAs('staff')
  await page.getByRole('button', { name: 'Mark "Dealer price list" done' }).click()
  const day = page.getByLabel('Done on')
  await expect(day).toHaveValue(todayLocal())
  // Neither the future nor before the task's day.
  const confirm = page.getByRole('button', { name: 'Mark done', exact: true })
  await day.fill(dayFromToday(1))
  await expect(confirm).toBeDisabled()
  await day.fill(dayFromToday(-3))
  await expect(confirm).toBeDisabled()
  await day.fill(due)
  await confirm.click()
  await expect.poll(() => storedField(`tasks/${id}`, 'doneOn')).toBe(due)

  const mgr = await asAlso('manager')
  await mgr.goto(link(id))
  await expect(mgr.getByTestId('task-closing')).toContainText(`Done ${dayMonth(due)} · entered`)
  await mgr.getByTestId('task-history').getByRole('button').click()
  await expect(mgr.getByTestId('task-history')).toContainText(`to Done, done on ${dayMonth(due)}`)
})

test('from the task: Done asks, warning first and date below; Change date corrects it, and undoing clears it', async ({ page, loginAs }) => {
  const due = dayFromToday(-1)
  const id = await task('staff', 'staff', due, 'Stock sheet',
    { checklist: [{ id: 'c1', text: 'Count the pouches', done: false }] })
  await loginAs('staff')
  await page.goto(link(id))
  const move = async (name: string) => {
    await page.getByTestId('task-status-control').getByRole('button').click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  await move('Done')
  await expect(page.getByText('1 of 1 checklist steps are not ticked.')).toBeVisible()
  await expect(page.getByLabel('Done on')).toHaveValue(todayLocal())
  expect(await storedField(`tasks/${id}`, 'status')).toBe('todo')
  await page.getByRole('button', { name: 'Mark done', exact: true }).click()
  await expect.poll(() => storedField(`tasks/${id}`, 'status')).toBe('done')
  expect(await storedField(`tasks/${id}`, 'doneOn')).toBeUndefined()
  await expect(page.getByTestId('task-closing')).not.toContainText('entered')

  await page.getByRole('button', { name: 'Change date', exact: true }).click()
  await page.getByLabel('Done on').fill(due)
  await page.getByRole('button', { name: 'Save date', exact: true }).click()
  await expect.poll(() => storedField(`tasks/${id}`, 'doneOn')).toBe(due)
  await page.getByTestId('task-history').getByRole('button').click()
  await expect(page.getByTestId('task-history')).toContainText(`changed the done date from ${dayMonth(todayLocal())} to ${dayMonth(due)}`)
  await move('To do')
  await expect.poll(() => storedField(`tasks/${id}`, 'doneOn')).toBeUndefined()
})

test('cancelling marks nothing done', async ({ page, loginAs }) => {
  const id = await task('staff', 'staff', todayLocal(), 'Poster draft')
  await loginAs('staff')
  await page.getByRole('button', { name: 'Mark "Poster draft" done' }).click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByTestId('done-on')).toHaveCount(0)
  expect(await storedField(`tasks/${id}`, 'status')).toBe('todo')
})
