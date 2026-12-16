import { test, expect } from './fixtures/app'
import { reportsTo, task, openDay, todayLocal, USERS, PASSWORD, makeSuperAdmin } from './fixtures/seed'

/**
 * A task's link, shared (WhatsApp, a message, anywhere) and opened.
 *
 * Share copies the link on a computer and opens the phone's share sheet on a
 * phone. The link opens the task for anybody who may already see it, signed
 * in or not yet; it gives nobody new access, and says so to those it cannot
 * open for.
 */

const link = (id: string) => `/?go=tasks&task=${id}`

/** Records what Share hands the share sheet or the clipboard, in place of both. */
async function recordSharing(page: any) {
  await page.addInitScript(() => {
    const w = window as any
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: unknown) => { w.__shared = data },
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { w.__copied = text } },
    })
  })
}

test.beforeEach(async () => {
  await openDay('manager', todayLocal())
  await reportsTo('staff', 'manager')
})

test('Share copies the task\'s link on a computer, and hands it to the share sheet on a phone', async ({ page, loginAs }, info) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  const id = await task('staff', 'manager', todayLocal(), 'Packaging mock-up')
  await recordSharing(page)
  await loginAs('staff')
  await page.goto(link(id))
  const detail = page.getByTestId('task-detail')
  await expect(detail).toContainText('Packaging mock-up')

  // Share is on the task's ⋯.
  await detail.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Share a link to this task' }).click()
  if (info.project.name === 'mobile') {
    await expect.poll(() => page.evaluate(() => (window as any).__shared)).toBeTruthy()
    const shared = await page.evaluate(() => (window as any).__shared)
    expect(shared.url).toMatch(new RegExp(`/\\?go=tasks&task=${id}$`))
    expect(shared.text).toMatch(/^Task #\w+ · Packaging mock-up$/)
    // The share sheet says what happened; the page adds nothing.
    await expect(page.getByTestId('toast')).not.toContainText('Link copied')
  } else {
    await expect(page.getByTestId('toast')).toContainText('Link copied')
    const copied = await page.evaluate(() => (window as any).__copied as string)
    expect(copied).toMatch(new RegExp(`^Task #\\w+ · Packaging mock-up\\nhttps?://[^/]+/\\?go=tasks&task=${id}$`))
  }
})

test('the manager of the person it is for opens the shared link on the task', async ({ page, loginAs }) => {
  const id = await task('staff', 'manager', todayLocal(), 'Festival poster')
  await loginAs('manager')
  await page.goto(link(id))
  await expect(page.getByTestId('task-detail')).toContainText('Festival poster')
  // Followed once: the address no longer carries it, so a refresh is home.
  await expect(page).toHaveURL(/\/$/)
})

test('signed out, the link waits through signing in and then opens the task', async ({ page }) => {
  const id = await task('staff', 'manager', todayLocal(), 'Brochure layout')
  await page.goto(link(id))
  await page.getByPlaceholder('you@example.com').waitFor({ timeout: 30_000 })
  await page.getByPlaceholder('you@example.com').fill(USERS.staff.email)
  await page.getByPlaceholder(/password/i).first().fill(PASSWORD)
  await page.getByRole('button', { name: /sign in/i }).click()
  await expect(page.getByTestId('task-detail')).toContainText('Brochure layout')
})

test('somebody the task is not shared with is told so, and how to be added', async ({ page, loginAs }) => {
  const id = await task('staff', 'manager', todayLocal(), 'Pouch label final')
  await loginAs('managerPlus')
  await page.goto(link(id))
  const missing = page.getByTestId('task-missing')
  await expect(missing).toContainText('Can’t open this task')
  await expect(missing).toContainText('mentioning you in a comment')
  await expect(page.getByText('Pouch label final')).toHaveCount(0)
})

test('a field rep is told tasks are not part of the field app', async ({ page, loginAs }) => {
  const id = await task('staff', 'manager', todayLocal(), 'Story template')
  await loginAs('rep')
  await page.goto(link(id))
  await expect(page.getByTestId('task-link-field')).toContainText('Tasks aren’t part of the field app')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByTestId('field-greeting')).toBeVisible()
})

test('a super admin switches Share off for every task, and a link sent before still opens', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  const id = await task('staff', 'manager', todayLocal(), 'Banner resize')
  await makeSuperAdmin('admin')
  await loginAs('admin')
  await page.getByRole('button', { name: /^Settings/ }).first().click()
  const box = page.getByTestId('settings-task-sharing')
  await box.getByRole('button', { name: 'Off' }).click()
  await expect(box.getByRole('status')).toHaveText('Share is off for every task.')

  const staff = await asAlso('staff')
  await staff.goto(link(id))
  const detail = staff.getByTestId('task-detail')
  await expect(detail).toContainText('Banner resize')
  await detail.getByRole('button', { name: 'Task actions' }).click()
  await expect(staff.getByRole('menuitem', { name: 'Share a link to this task' })).toHaveCount(0)

  // Back on: the open menu gains it without a reload.
  await box.getByRole('button', { name: 'On' }).click()
  await expect(box.getByRole('status')).toHaveText('Share is on for every task.')
  await expect(staff.getByRole('menuitem', { name: 'Share a link to this task' })).toBeVisible()
})

test('a comment has its own link: it opens the task at that comment, and says so if the comment was deleted', async ({ page, loginAs, asAlso }, info) => {
  await openDay('staff', todayLocal())
  const id = await task('staff', 'manager', todayLocal(), 'Retailer brochure')
  await recordSharing(page)
  await loginAs('staff')
  await page.goto(link(id))
  await page.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menuitem', { name: 'Add comment' }).click()
  await page.getByLabel('Comment', { exact: true }).fill('Final copy is in the folder')
  await page.getByRole('button', { name: 'Post' }).click()
  const comment = page.getByTestId('task-comment')
  await comment.getByRole('button', { name: 'Comment actions' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Edit', 'Share link', 'Delete'])
  await page.getByRole('menuitem', { name: 'Share a link to this comment' }).click()
  const url = info.project.name === 'mobile'
    ? await expect.poll(() => page.evaluate(() => (window as any).__shared?.url)).toBeTruthy()
        .then(() => page.evaluate(() => (window as any).__shared.url as string))
    : await expect.poll(() => page.evaluate(() => (window as any).__copied)).toBeTruthy()
        .then(() => page.evaluate(() => ((window as any).__copied as string).split('\n')[1]))
  expect(url).toMatch(new RegExp(`/\\?go=tasks&task=${id}&comment=[\\w-]+$`))
  if (info.project.name !== 'mobile') await expect(comment.getByTestId('comment-share-status')).toHaveText('Link copied')

  // The manager opens it: the task, scrolled to that comment, lit up.
  const mgr = await asAlso('manager')
  await mgr.goto(new URL(url).pathname + new URL(url).search)
  await expect(mgr.getByTestId('task-comment')).toHaveAttribute('data-highlighted', 'true')
  await expect(mgr.getByTestId('task-comment')).toBeInViewport()
  // The comment comes off the address, so it does not light up again.
  // (A manager's home clears the address as it loads; the comment is read before that.)
  await expect.poll(() => mgr.evaluate(() => location.search)).not.toContain('comment')

  // Deleted, the link still opens the task and says the comment is gone.
  await comment.getByRole('button', { name: 'Comment actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete comment' }).click()
  await page.getByRole('button', { name: 'Delete comment', exact: true }).last().click()
  await expect(page.getByTestId('task-comment')).toHaveCount(0)
  await mgr.goto(new URL(url).pathname + new URL(url).search)
  await expect(mgr.getByTestId('comment-missing')).toBeVisible()
  await expect(mgr.getByTestId('task-detail')).toContainText('Retailer brochure')
})
