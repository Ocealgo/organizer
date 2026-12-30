import { test, expect } from './fixtures/app'
import { USERS } from './fixtures/seed'

/**
 * The location ask on opening the app.
 *
 * The suite grants location to every browser it opens, so these tests take it
 * away first — which leaves Chromium in the "never asked" state a new rep's
 * phone is in.
 */

test.describe('asking for location on opening the app', () => {
  test('a rep without location is asked, and can carry on without it', async ({ page, context, loginAs }) => {
    await context.clearPermissions()
    await loginAs('rep')

    const gate = page.getByTestId('location-gate')
    await expect(gate).toBeVisible()
    await expect(gate.getByRole('heading', { name: 'Switch on location' })).toBeVisible()

    // A request, never a lock.
    await gate.getByRole('button', { name: 'Not now' }).click()
    await expect(gate).toHaveCount(0)
    await expect(page.getByTestId('field-greeting').filter({ hasText: USERS.rep.name })).toBeVisible()

    // Skipped for this opening only — a reload within it does not ask again.
    await page.reload()
    await expect(page.getByTestId('field-greeting').filter({ hasText: USERS.rep.name })).toBeVisible()
    await expect(gate).toHaveCount(0)
  })

  test('allowing location lets the rep straight through', async ({ page, context, loginAs }) => {
    await context.clearPermissions()
    await loginAs('rep')

    const gate = page.getByTestId('location-gate')
    await expect(gate).toBeVisible()

    // Stands in for the rep tapping Allow on the browser's prompt.
    await context.grantPermissions(['geolocation'])
    await gate.getByRole('button', { name: 'Turn on location' }).click()
    await expect(gate).toHaveCount(0)
    await expect(page.getByTestId('field-greeting').filter({ hasText: USERS.rep.name })).toBeVisible()
  })

  test('a manager is asked too', async ({ page, context, loginAs }) => {
    await context.clearPermissions()
    // The ask covers the whole screen, Your team included, so nothing is
    // pressed behind it.
    await loginAs('manager', { keepLanding: true })
    await expect(page.getByTestId('location-gate')).toBeVisible()
  })

  test('an admin is never asked', async ({ page, context, loginAs }) => {
    await context.clearPermissions()
    await loginAs('admin')
    await expect(page.getByText('Needs you today', { exact: true })).toBeVisible()
    await expect(page.getByTestId('location-gate')).toHaveCount(0)
  })

  test('a rep whose location already works sees nothing', async ({ page, loginAs }) => {
    await loginAs('rep')
    await expect(page.getByTestId('field-greeting').filter({ hasText: USERS.rep.name })).toBeVisible()
    await expect(page.getByTestId('location-gate')).toHaveCount(0)
  })
})
