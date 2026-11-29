import { test, expect } from './fixtures/app'
import { reportsTo, monthlyPlan, dayFromToday } from './fixtures/seed'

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
  await expect(page.getByText('Instagram post · 2')).toBeVisible()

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

  const sana = await asAlso('staff')
  await expect(sana.getByRole('button', { name: /^Today's tasks · 3/ })).toBeVisible()
  await sana.getByRole('button', { name: /^Today's tasks/ }).click()
  await sana.getByRole('button', { name: /Instagram post: launch/ }).click()
  await sana.getByTestId('move-to').getByRole('button', { name: 'Done', exact: true }).click()
  await sana.getByRole('button', { name: /Back/ }).first().click()
  await sana.getByRole('button', { name: /Back/ }).first().click()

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
  await openTeamPlans(page)
  await expect(page.getByTestId('plan-of-e2e_staff')).toHaveCount(0)
})

test('Monitor office shows each office worker\'s tasks and plan', async ({ page, loginAs }) => {
  await monthlyPlan('staff', 'submitted', [[0, 'Brochure first draft']])
  await loginAs('manager')
  await page.getByRole('button', { name: /^Reports/ }).first().click()
  await page.getByRole('button', { name: /^Monitor office/ }).click()
  const row = page.getByTestId('office-row-e2e_staff')
  await expect(row).toContainText('Sana Staff')
  await expect(row).toContainText('Waiting for approval')
  await row.click()
  await expect(page.getByTestId('tasks-tab')).toBeVisible()
})
