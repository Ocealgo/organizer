import { test, expect } from './fixtures/app'
import { reportsTo, noOneOnDuty } from './fixtures/seed'

/**
 * Office staff start and end their day on the work screen. It is the same
 * duty_sessions record a field day is, marked as an office day, so it shows as
 * present like any other, and the field screens leave it alone.
 */

test.beforeEach(async () => { await noOneOnDuty() })

test('an office worker starts and ends the day', async ({ page, loginAs }) => {
  await loginAs('staff')
  const card = page.getByTestId('office-day')
  await expect(card).toContainText('Start your day')
  await card.getByRole('button', { name: 'Start day' }).click()
  await expect(card).toContainText('On since')

  await card.getByRole('button', { name: 'End day' }).click()
  await page.getByRole('button', { name: 'End day', exact: true }).last().click()
  await expect(card).toContainText('Day done')
})

test('their manager sees them in, and Field staff see nothing new', async ({ page, loginAs, asAlso }) => {
  await reportsTo('staff', 'manager')
  await loginAs('staff')
  await page.getByTestId('office-day').getByRole('button', { name: 'Start day' }).click()
  await expect(page.getByTestId('office-day')).toContainText('On since')

  const mgr = await asAlso('manager')
  await expect(mgr.getByTestId('my-team-e2e_staff')).toContainText('In since')
  // An office day is not someone out in the field.
  await expect(mgr.getByText(/\d+ out now/)).toHaveCount(0)

  const rep = await asAlso('rep')
  await expect(rep.getByTestId('field-greeting')).toBeVisible()
  await expect(rep.getByTestId('office-day')).toHaveCount(0)
})
