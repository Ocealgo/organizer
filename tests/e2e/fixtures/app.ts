import { test as base, expect, Page } from '@playwright/test'
import { resetWorld, seedWorld, USERS, PASSWORD, UserKey } from './seed'
import { shiftClock } from './clock'

/**
 * The shared harness.
 *
 * Every spec gets a freshly wiped and reseeded emulator, so specs can run in
 * any order and a failure never poisons the next one. That costs a second or
 * two per test and buys the ability to trust a red run.
 */

export interface AppFixtures {
  /** Reset and reseed before each test; see the fixture. */
  world: void
  /** Sign in as one of the seeded accounts and wait for the app to settle. */
  /**
   * Sign in. A sales manager lands on Your day; the suite was written from Your
   * team, so that is pressed for them unless `keepLanding` asks to see the
   * landing itself.
   */
  loginAs: (who: UserKey, opts?: { keepLanding?: boolean }) => Promise<void>
  /**
   * A second person, in their own browser context.
   *
   * Firebase Auth persists per browser context, not per tab — two pages in one
   * context share a session, so signing in the second user silently signs the
   * first one out. Any spec covering a hand-off (rep submits, admin reviews)
   * needs genuinely separate contexts.
   */
  asAlso: (who: UserKey) => Promise<Page>
  /** Hand the next file-picker dialog a real JPEG — the web camera fallback. */
  stubCamera: () => Promise<void>
}

/** A 2×2 JPEG. Small enough to inline, real enough for createImageBitmap. */
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
  'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAA' +
  'AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
)

/**
 * Keep the browser off the internet for the one thing that reaches for it.
 *
 * On a phone browser Firebase Auth loads Google's sign-in helper
 * (apis.google.com) before it reports who is signed in, and waits up to 30s
 * for it. The suite runs on emulators and never uses that helper, but a slow
 * or absent connection still left a phone-sized test sitting on "Loading
 * Ocealgo" until it timed out — a different few tests each run, never on
 * desktop. Refused at once here, Auth carries on as it does when the helper
 * fails to load.
 */
async function offTheInternet(ctx: import('@playwright/test').BrowserContext): Promise<void> {
  await ctx.route(/^https:\/\/apis\.google\.com\//, route => route.abort())
}

export const test = base.extend<AppFixtures>({
  /**
   * A freshly wiped and reseeded world, before every test in every file.
   *
   * A fixture, not a `test.beforeEach` in this module. A hook declared in a
   * shared module is registered once, with the first spec file that imports it
   * in a worker — every later file then ran on whatever the one before left
   * behind. That was the isolation flake: a ₹/km rate set by one file was
   * still there when the next asserted there was none. Being automatic and
   * test-scoped, this runs before each test and before each file's own hooks.
   */
  world: [async ({}, use) => {
    await resetWorld()
    await seedWorld()
    await use()
  }, { auto: true }],

  // Geolocation is recorded on punch-in and punch-out. A fixed fix keeps the
  // distances in assertions stable.
  contextOptions: async ({ contextOptions }, use) => {
    await use({
      ...contextOptions,
      permissions: ['geolocation'],
      geolocation: { latitude: 9.9312, longitude: 76.2673, accuracy: 12 },
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
    })
  },

  // The browser runs on the suite's clock, the same day the seeds write.
  context: async ({ context }, use) => {
    await shiftClock(context)
    await offTheInternet(context)
    await use(context)
  },

  page: async ({ page }, use) => {
    // A console error in the app is a test failure waiting to happen, so they
    // are collected and surfaced rather than lost in the browser.
    const errors: string[] = []
    page.on('pageerror', e => errors.push(String(e)))
    await use(page)
    if (errors.length) {
      // Attached rather than thrown: the assertion that already failed is the
      // more useful signal, and this explains it.
      // eslint-disable-next-line no-console
      console.error('[page errors]\n' + errors.join('\n'))
    }
  },

  loginAs: async ({ page }, use) => {
    await use(async (who: UserKey, opts?: { keepLanding?: boolean }) => {
      const u = USERS[who]
      await page.goto('/')
      // A fresh browser against the emulators can sit on "Loading Ocealgo" a
      // little past the default 10s while auth reports in — about once a run.
      // Waited for here, generously, rather than failing the spec that
      // happened to draw it; a real hang still fails, at 30s.
      await page.getByPlaceholder('you@example.com').waitFor({ timeout: 30_000 })
      await page.getByPlaceholder('you@example.com').fill(u.email)
      await page.getByPlaceholder(/password/i).first().fill(PASSWORD)
      await page.getByRole('button', { name: /sign in/i }).click()
      // The shell only renders once the user document has resolved.
      await expect(page.getByText('Ocealgo').first()).toBeVisible()
      await expect(page.getByText('Loading Ocealgo')).toHaveCount(0)
      if (u.role === 'sales_manager' && !opts?.keepLanding)
        await page.getByRole('button', { name: 'Your team', exact: true }).click()
    })
  },

  asAlso: async ({ browser, baseURL }, use) => {
    const opened: import('@playwright/test').BrowserContext[] = []
    await use(async (who: UserKey) => {
      const ctx = await browser.newContext({
        baseURL,
        permissions: ['geolocation'],
        geolocation: { latitude: 9.9312, longitude: 76.2673, accuracy: 12 },
        locale: 'en-IN',
        timezoneId: 'Asia/Kolkata',
      })
      opened.push(ctx)
      await shiftClock(ctx)
      await offTheInternet(ctx)
      const p = await ctx.newPage()
      const u = USERS[who]
      await p.goto('/')
      // A fresh browser against the emulators can sit on "Loading Ocealgo" a
      // little past the default 10s while auth reports in — about once a run.
      // Waited for here, generously, rather than failing the spec that
      // happened to draw it; a real hang still fails, at 30s.
      await p.getByPlaceholder('you@example.com').waitFor({ timeout: 30_000 })
      await p.getByPlaceholder('you@example.com').fill(u.email)
      await p.getByPlaceholder(/password/i).first().fill(PASSWORD)
      await p.getByRole('button', { name: /sign in/i }).click()
      await expect(p.getByText('Loading Ocealgo')).toHaveCount(0)
      if (u.role === 'sales_manager')
        await p.getByRole('button', { name: 'Your team', exact: true }).click()
      return p
    })
    for (const ctx of opened) await ctx.close()
  },

  stubCamera: async ({ page }, use) => {
    await use(async () => {
      page.once('filechooser', async (chooser) => {
        await chooser.setFiles({
          name: 'odometer.jpg', mimeType: 'image/jpeg', buffer: TINY_JPEG,
        })
      })
    })
  },
})

/**
 * Click something that a late-arriving snapshot may re-render underneath you.
 *
 * Several screens paint from static state and then re-render as their Firestore
 * listeners resolve, which detaches the node Playwright had already resolved.
 * Playwright retries a detached click, but on a cold emulator the churn can
 * outlast a single action timeout. Retrying the whole resolve-and-click is the
 * honest fix; raising the timeout only makes the flake slower.
 */
export async function clickStable(locator: import('@playwright/test').Locator) {
  await expect(async () => {
    await locator.click({ timeout: 2_000 })
  }).toPass({ timeout: 20_000 })
}

/**
 * Open the app on the sign-in form, and wait for it.
 *
 * A fresh browser against the emulators can sit on "Loading Ocealgo" a little
 * past the default 10s — about once a run, in whichever spec drew it. Waited
 * for here, generously, so that spec does not fail for it; a real hang still
 * fails, at 30s.
 */
export async function openSignIn(page: Page) {
  await page.goto('/')
  await page.getByPlaceholder('you@example.com').waitFor({ timeout: 30_000 })
}

export { expect }
export type { Page }
