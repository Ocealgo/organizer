import { test, expect } from './fixtures/app'
import { testDate } from './fixtures/clock'
import { USERS, autoMarkedLeave, leaveBook, noLeaveRecorded, noOneOnDuty, setAccount } from './fixtures/seed'
import { localDateStr } from '../../src/utils/date'

/**
 * Loss of Pay and the pay list, on last month: it is over, so every day of it
 * has had its chance. The test world's leave policy starts in October 2026
 * (.env.test), which is why there is a last month to look at.
 */
const lastMonth = (() => { const d = testDate(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d })()
/** The nth Monday of last month. */
const monday = (n: number) => {
  const d = new Date(lastMonth)
  while (d.getDay() !== 1) d.setDate(d.getDate() + 1)
  d.setDate(d.getDate() + 7 * n)
  return localDateStr(d)
}
const REP = USERS.rep.uid

test.beforeEach(async () => {
  await noOneOnDuty(); await noLeaveRecorded()
  await setAccount('rep', { joinedOn: '2024-04-01' })
})

/** Attendance, on one of its tabs, on last month. */
async function openTab(page: any, tab: string) {
  await page.getByRole('button', { name: /^Attendance/ }).first().click()
  await page.getByRole('button', { name: tab, exact: true }).click()
}

test('Loss of Pay is listed by day with its reason, and an absence can be counted as sick leave', async ({ page, loginAs }) => {
  await autoMarkedLeave('rep', monday(0), 'full_day')
  await autoMarkedLeave('rep', monday(1), 'half_day')

  await loginAs('admin')
  await openTab(page, 'Pay')
  await page.getByRole('button', { name: 'Previous month' }).click()
  const row = page.getByTestId(`pay-row-${REP}`)
  await expect(row).toContainText('1½ days unpaid')
  await row.getByRole('button').first().click()
  await expect(row.getByText('No punch-in')).toHaveCount(2)
  await expect(row).toContainText('Not deducted. Find out what happened first.')

  const [file] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click(),
  ])
  expect(file.suggestedFilename()).toMatch(/\.xlsx$/)

  // They were ill that Monday and could not ask.
  await page.getByRole('button', { name: 'Leave', exact: true }).click()
  await page.getByRole('button', { name: 'Previous month' }).click()
  await expect(page.getByTestId(`leave-report-lop-${REP}`)).toHaveText('1½')
  await page.getByRole('button', { name: 'Count as sick' }).last().click()
  await page.getByRole('button', { name: 'Count it' }).click()
  await expect.poll(async () => (await leaveBook('rep')).filter(l => l.wasAuto).map(l => [l.category, l.lopDays, 'autoMarked' in l]))
    .toEqual([['SL', 0, false]])
  await expect(page.getByTestId(`leave-report-lop-${REP}`)).not.toHaveText('1½')

  await page.getByRole('button', { name: 'Balances', exact: true }).click()
  await expect(page.getByTestId(`balance-row-${REP}`)).toBeVisible()
})
