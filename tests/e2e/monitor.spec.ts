import { test, expect } from './fixtures/app'
import { readFileSync } from 'node:fs'
import { testDate } from './fixtures/clock'
import {
  companyAllocation, companyStock, noAllocations, noTargetsSet,
  packetTarget, todayLocal, closedDay, openDay, claimedExpense, noOneOnDuty, noWeeksFiled,
  outletVisit, partyPlace, holiday, autoMarkedLeave, approvedLeave, noLeaveRecorded, appealed,
} from './fixtures/seed'

/**
 * The EOD card, and the one thing on it that is a judgement.
 *
 * Everything else the card shows is a fact copied from somewhere else. "Target
 * met" is the screen reaching a conclusion, so it is the part worth holding
 * down — including the case nobody set a target for, which must read as its
 * own answer rather than as a miss.
 */

test.beforeEach(async () => {
  await noTargetsSet()
  await noAllocations()
})

/**
 * Open it and point it at today, explicitly.
 *
 * The screen opens on the last day that could have been worked, which is not
 * today when today is a Sunday — right for a person and wrong for a spec that
 * seeded today. Setting the date says which day is under test instead of
 * inheriting whatever day the suite happens to run on.
 */
async function openMonitor(page: any) {
  await page.getByRole('button', { name: /^Monitor field reps/ }).click()
  await expect(page.getByRole('heading', { name: 'Monitor field reps' })).toBeVisible()
  // Field activity is the first tab; these specs are about the end of the day.
  await page.getByRole('button', { name: 'End of day', exact: true }).click()
  await page.getByLabel('Day').fill(todayLocal())
}

test.describe('the end of a day', () => {
  test('a day that beat its target says so', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()                                   // 24 packets
    await packetTarget('rep', todayLocal().slice(0, 7), 1000, { [todayLocal()]: 20 })

    await loginAs('manager')
    await openMonitor(page)

    await expect(page.getByText('✓ Target met')).toBeVisible()
    // A month with no product split reads as one tile for all products, with
    // the same figures the card always gave.
    const tile = page.getByTestId(`eod-product-e2e_rep-${todayLocal()}-all`)
    await expect(tile).toContainText('All products')
    await expect(tile).toContainText('✓ Met')
    await expect(tile).toContainText('24')
    await expect(tile).toContainText('of 20 packets')
    await expect(tile).toContainText('4 over the target')
    // The day's total stays, quietly, beside Route and Shops.
    await expect(page.getByText('Order placed')).toBeVisible()
    await expect(page.getByText('24 packets · 1 order')).toBeVisible()
  })

  test('a day that fell short says that instead', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()                                   // 24 packets
    await packetTarget('rep', todayLocal().slice(0, 7), 1000, { [todayLocal()]: 80 })

    await loginAs('manager')
    await openMonitor(page)

    await expect(page.getByText('Short', { exact: true })).toBeVisible()
    const tile = page.getByTestId(`eod-product-e2e_rep-${todayLocal()}-all`)
    await expect(tile).toContainText('of 80 packets')
    await expect(tile).toContainText('56 short')
  })

  /**
   * The case that must not read as a failure. Nobody set a figure, so there is
   * nothing to have missed — and a card that said "short" would be the screen
   * blaming a rep for an empty box in the planner.
   */
  test('a day with no target set is not a miss', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()

    await loginAs('manager')
    await openMonitor(page)

    // Nobody expected anything of this day, so it is a quiet one and hidden by
    // default. That is the right default and also why the toggle exists.
    await page.getByRole('button', { name: /Show days nothing happened on/ }).click()

    // Two officers are seeded and neither has a target, so both get a card —
    // hence `.first()`. Exact, because "No target set · 2" is the filter chip
    // and the footer mentions the phrase as well; only a card's own status
    // reads exactly this.
    await expect(page.getByText('No target', { exact: true }).first()).toBeVisible()
    // No target, so no tiles to measure against.
    await expect(page.locator('[data-testid^="eod-product-"]')).toHaveCount(0)

    // The assertion the test exists for: nothing was expected, so nothing can
    // have been missed, and no card may say otherwise.
    await expect(page.getByText('Short', { exact: true })).toHaveCount(0)
  })

  /** Met and missed are countable, which is what the filter chips are for. */
  test('the chips filter down to the days that fell short', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()
    await packetTarget('rep', todayLocal().slice(0, 7), 1000, { [todayLocal()]: 80 })

    await loginAs('manager')
    await openMonitor(page)

    await expect(page.getByRole('button', { name: /^Missed · 1/ })).toBeVisible()
    await page.getByRole('button', { name: /^Met · 0/ }).click()
    await expect(page.getByText('No days to show')).toBeVisible()
  })

  /**
   * A day nobody punched in on is a different fact from a day that went badly,
   * and the card says which.
   */
  test('a day never started is called out', async ({ page, loginAs }) => {
    await packetTarget('rep', todayLocal().slice(0, 7), 1000, { [todayLocal()]: 80 })

    await loginAs('manager')
    await openMonitor(page)

    await expect(page.getByText('Never started the day.')).toBeVisible()
    await expect(page.getByText('No beat assigned')).toBeVisible()
  })

  test('a rep cannot open it', async ({ page, loginAs }) => {
    await loginAs('rep')
    await expect(page.getByRole('button', { name: /^Reports/ })).toHaveCount(0)
  })
})

/**
 * What the day took, under what it sold: the meter, the distance between
 * shops, and whether anything was claimed.
 */
test.describe('travel and spend on the card', () => {
  test.beforeEach(async () => {
    await noOneOnDuty()
    await noWeeksFiled()
  })

  test('a worked day shows the meter, and Nil where nothing was recorded', async ({
    page, loginAs,
  }) => {
    await closedDay('rep', todayLocal(), { km: 47 })
    await loginAs('manager')
    await openMonitor(page)

    await expect(page.getByText('47 km', { exact: true })).toBeVisible()
    // No positions were recorded, so there is nothing to join — said, not zero.
    await expect(page.getByText('not enough positions')).toBeVisible()
    await expect(page.getByText('nothing claimed for the day')).toBeVisible()
  })

  /** "Nil", as asked for, rather than a 0 km that reads as a day spent standing still. */
  test('a day never started reads Nil on the meter', async ({ page, loginAs }) => {
    await packetTarget('rep', todayLocal().slice(0, 7), 1000, { [todayLocal()]: 80 })
    await loginAs('manager')
    await openMonitor(page)

    await expect(page.getByText('day not started')).toBeVisible()
    await expect(page.getByText('Nil').first()).toBeVisible()
  })

  test('a claimed day says yes, and how much', async ({ page, loginAs }) => {
    await closedDay('rep', todayLocal(), { km: 47 })
    await claimedExpense('rep', todayLocal(), { allowance: 300, fuel: 211.5 })
    await loginAs('manager')
    await openMonitor(page)

    await expect(page.getByText('Yes · ₹511.5')).toBeVisible()
    await expect(page.getByText('Allowance ₹300 · Fuel ₹211.5')).toBeVisible()
  })
})

/**
 * The report: who is leading, and what sits behind it.
 *
 * The range is set to today alone, so the spec says which day is under test
 * rather than inheriting whatever week the suite happens to run in — on a
 * Sunday the default Monday-to-Saturday week would not contain today at all.
 */
/**
 * A target a product at a time. A day that sold plenty of one product and
 * none of another is not a met day, and the card says which product fell short.
 */
test.describe('a target per product', () => {
  test.beforeEach(async () => { await noOneOnDuty() })

  const both = (wipes: number, mini: number) => packetTarget(
    'rep', todayLocal().slice(0, 7), 1000, undefined, undefined,
    { prod_wipes: { [todayLocal()]: wipes }, prod_mini: { [todayLocal()]: mini } })
  const sold = async () => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()                                   // 24 of the 72s
    await companyAllocation({ productId: 'prod_mini', productName: 'Baby Wet Wipes 30s',
                              packets: 12, totalAmount: 360, pricePerPacket: 30 })
  }
  const tile = (page: any, id: string) => page.getByTestId(`eod-product-e2e_rep-${todayLocal()}-${id}`)
  const verdict = (page: any) => page.getByTestId(`eod-verdict-e2e_rep-${todayLocal()}`)

  test('every product met: all targets met, each tile says Met', async ({ page, loginAs }) => {
    await sold()
    await both(20, 10)
    await loginAs('manager')
    await openMonitor(page)

    await expect(verdict(page)).toHaveText('✓ All targets met')
    await expect(tile(page, 'prod_wipes')).toContainText('Baby Wet Wipes 72s')
    await expect(tile(page, 'prod_wipes')).toContainText('✓ Met')
    await expect(tile(page, 'prod_mini')).toContainText('✓ Met')
    await expect(tile(page, 'prod_mini')).toContainText('2 over the target')
    await expect(page.getByRole('button', { name: /^Met · 1/ })).toBeVisible()
  })

  test('one of two met: says how many, and what the other is short by', async ({ page, loginAs }) => {
    await sold()
    await both(20, 20)
    await closedDay('rep', todayLocal(), { km: 47 })
    await loginAs('manager')
    await openMonitor(page)

    await expect(verdict(page)).toHaveText('1 of 2 targets met')
    await expect(tile(page, 'prod_wipes')).toContainText('✓ Met')
    await expect(tile(page, 'prod_mini')).toContainText('8 short')
    await expect(tile(page, 'prod_mini')).not.toContainText('✓ Met')
    // Not every target was met, so it is a missed day, not a met one.
    await expect(page.getByRole('button', { name: /^Missed · 1/ })).toBeVisible()
  })

  test('none met on a finished day: short on every target', async ({ page, loginAs }) => {
    await sold()
    await both(30, 20)
    await closedDay('rep', todayLocal(), { km: 47 })
    await loginAs('manager')
    await openMonitor(page)

    await expect(verdict(page)).toHaveText('Short on every target')
    await expect(tile(page, 'prod_wipes')).toContainText('6 short')
    await expect(tile(page, 'prod_mini')).toContainText('8 short')
  })

  test('none met while still out: so far, and to go rather than short', async ({ page, loginAs }) => {
    await sold()
    await both(30, 20)
    await openDay('rep', todayLocal())
    await loginAs('manager')
    await openMonitor(page)

    await expect(verdict(page)).toHaveText('So far · none met')
    await expect(tile(page, 'prod_wipes')).toContainText('6 to go')
    await expect(page.getByText('6 short')).toHaveCount(0)
  })
})

/**
 * The card says where the day stands, in the words Field activity uses, so the
 * two screens never disagree about whether somebody is still out.
 */
test.describe('where the day stands', () => {
  test('a day still open says so, and is not short yet', async ({ page, loginAs }) => {
    await openDay('rep', todayLocal())
    await packetTarget('rep', todayLocal().slice(0, 7), 1000, { [todayLocal()]: 30 })
    await loginAs('manager')
    await openMonitor(page)

    await expect(page.getByTestId(`eod-day-e2e_rep-${todayLocal()}`)).toContainText('Still out · since')
    await expect(page.getByText('So far · 0 of 30')).toBeVisible()
    await expect(page.getByText('Short', { exact: true })).toHaveCount(0)
    await expect(page.getByText('pending — day still open')).toBeVisible()
  })

  test('a finished day says when it ran', async ({ page, loginAs }) => {
    await closedDay('rep', todayLocal(), { km: 47 })
    await loginAs('manager')
    await openMonitor(page)
    await expect(page.getByTestId(`eod-day-e2e_rep-${todayLocal()}`)).toContainText('Finished ·')
  })

  test('a day the system closed shows when, and says it was automatic', async ({ page, loginAs }) => {
    await closedDay('rep', todayLocal(), { km: null, autoClosed: true })
    await loginAs('manager')
    await openMonitor(page)
    // The time it ran, start to the moment the job closed it.
    await expect(page.getByTestId(`eod-day-e2e_rep-${todayLocal()}`)).toContainText('–')
    await expect(page.getByText('Auto-closed', { exact: true })).toBeVisible()
    await expect(page.getByText('closed automatically — no closing reading')).toBeVisible()
  })
})

/** A declared holiday says so on the day, and a card with nothing on it says why. */
test('a holiday is named on the day and on the card', async ({ page, loginAs }) => {
  await holiday(todayLocal(), 'Vijayadashami')
  await packetTarget('rep', todayLocal().slice(0, 7), 1000, { [todayLocal()]: 30 })
  await loginAs('manager')
  await openMonitor(page)
  await expect(page.getByTestId(`holiday-${todayLocal()}`)).toContainText('Vijayadashami')
  await expect(page.getByTestId(`eod-day-e2e_rep-${todayLocal()}`)).toContainText('Holiday — Vijayadashami')

  // The filter says so too: under the field, and red in its calendar.
  await expect(page.getByTestId('day-off-note')).toContainText('Holiday — Vijayadashami')
  await page.getByLabel('Day', { exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Choose a day' })
    .getByRole('gridcell', { name: `${todayLocal()}, holiday: Vijayadashami` })).toBeVisible()
})

test.describe('the report', () => {
  async function openReport(page: any) {
    await page.getByRole('button', { name: /^Monitor field reps/ }).click()
    await page.getByRole('button', { name: 'Report', exact: true }).click()
    await page.getByRole('button', { name: 'A range' }).click()
    await page.getByLabel('From').fill(todayLocal())
    await page.getByLabel('To', { exact: true }).fill(todayLocal())
  }

  test('ranks the reps and lists what sits behind the bar', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()                                   // 24 packets, ₹1,440
    await packetTarget('rep', todayLocal().slice(0, 7), 1000, { [todayLocal()]: 20 })

    await loginAs('manager')
    await openReport(page)

    const row = page.getByTestId('report-row-e2e_rep')
    await expect(row).toContainText('24')
    await expect(row).toContainText('₹1,440')
    await expect(row).toContainText('1 / 1')
    // The bar carries its own number, and its readout the rest.
    await expect(page.getByRole('group', { name: /^1st, Ravi.*: 24 pkts\. 1 order · 1 of 1 days met/ }))
      .toBeVisible()
    await expect(page.getByText('Leading:')).toContainText('Ravi Rep · 24 pkts')
  })

  /**
   * The leaderboard can be read three ways, and they need not agree: more
   * orders is not more packets. Level reps share a place.
   */
  test('ranks by orders placed, and level reps share first', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()                                          // Ravi: one order, 24
    await companyAllocation({ createdBy: 'e2e_rep2', createdByName: 'Priya Rep', packets: 12 })

    await loginAs('manager')
    await openReport(page)
    await page.getByRole('group', { name: 'Rank by' }).getByRole('button', { name: 'Orders placed' }).click()

    await expect(page.getByText('Level at the top:')).toContainText('1 order')
    await expect(page.getByRole('group', { name: /^1st, Ravi Rep: 1 order/ })).toBeVisible()
    await expect(page.getByRole('group', { name: /^1st, Priya Rep: 1 order/ })).toBeVisible()

    // By packets they are not level, and the places say so.
    await page.getByRole('group', { name: 'Rank by' }).getByRole('button', { name: 'Packets' }).click()
    await expect(page.getByRole('group', { name: /^1st, Ravi Rep: 24 pkts/ })).toBeVisible()
    await expect(page.getByRole('group', { name: /^2nd, Priya Rep: 12 pkts/ })).toBeVisible()
  })

  /**
   * Areas stay short: two and a count, the rest a tap away. A place typed
   * twice with different capitals or spaces is one place.
   */
  test('a long list of areas collapses, and the same place typed twice counts once', async ({ page, loginAs }) => {
    await partyPlace('party_shop', 'Aluva')
    await partyPlace('party_pharmacy', 'aluva ')
    await partyPlace('party_dist', 'Kaloor')
    await outletVisit('rep', todayLocal(), 'party_shop', false)
    await outletVisit('rep', todayLocal(), 'party_pharmacy', false)
    await outletVisit('rep', todayLocal(), 'party_dist', false)

    await loginAs('manager')
    await openReport(page)
    const area = page.getByTestId('report-row-e2e_rep').locator('td').nth(1)
    // Aluva and aluva are one place, so two in all: no "more" to offer.
    await expect(area).toHaveText('Aluva, Kaloor')

    await partyPlace('party_dist', 'Vyttila')
    await partyPlace('party_pharmacy', 'Kaloor')
    // A reload lands a manager back on Your day; the report is on Your team.
    await page.reload()
    await page.getByRole('button', { name: 'Your team', exact: true }).click()
    await openReport(page)
    await expect(area).toContainText('Aluva, Kaloor')
    await area.getByRole('button', { name: '+ 1 more' }).click()
    await expect(area).toContainText('Vyttila')
  })

  /** One day on its own: the figures follow the day picked, and so does the PDF. */
  test('a single day can be reported, and downloaded', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()                                   // Ravi, today: 24 packets

    await loginAs('manager')
    await page.getByRole('button', { name: /^Monitor field reps/ }).click()
    await page.getByRole('button', { name: 'Report', exact: true }).click()
    await page.getByRole('button', { name: 'A day', exact: true }).click()

    const day = page.getByLabel('Day', { exact: true })
    const row = page.getByTestId('report-row-e2e_rep')
    await day.fill(todayLocal())
    await expect(row).toContainText('₹1,440')

    // Another day has none of it — the report follows the day picked.
    const before = testDate(); before.setDate(before.getDate() - 1)
    const yesterday = `${before.getFullYear()}-${String(before.getMonth() + 1).padStart(2, '0')}-${String(before.getDate()).padStart(2, '0')}`
    await day.fill(yesterday)
    await expect(row).toContainText('₹0')

    await day.fill(todayLocal())
    await expect(row).toContainText('₹1,440')
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download PDF' }).click(),
    ])
    expect(file.suggestedFilename()).toBe(`ocealgo-rep-report_${todayLocal()}_${todayLocal()}.pdf`)
  })

  /** The week is shown as a week: tapping any day picks its Monday to Sunday, the same week on every tab. */
  test('a week is picked on a calendar that shows the whole week', async ({ page, loginAs }) => {
    await loginAs('manager')
    await page.getByRole('button', { name: /^Monitor field reps/ }).click()
    await page.getByRole('button', { name: 'Report', exact: true }).click()

    await page.getByRole('button', { name: 'A week', exact: true }).click()
    await page.getByRole('button', { name: /^Week: / }).click()
    const picker = page.getByRole('dialog', { name: 'Choose a week' })
    await expect(picker).toBeVisible()

    // The calendar's first full row, whatever month it is: its Wednesday picks its week.
    const wednesday = picker.getByRole('gridcell').nth(9)
    await wednesday.click()
    await expect(picker).toHaveCount(0)

    // Reopened, all seven days of that week are marked chosen, its Sunday too.
    await page.getByRole('button', { name: /^Week: / }).click()
    await expect(picker.getByRole('gridcell', { selected: true })).toHaveCount(7)
    await expect(picker.getByRole('gridcell').nth(13)).toHaveAttribute('aria-selected', 'true')
  })

  /**
   * The PDF carries what the screen shows — the leaderboard and the table —
   * under a header naming the window, so it still makes sense once sent on.
   */
  test('downloads as a PDF of the same report', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()                                   // Ravi: 24 packets, ₹1,440

    await loginAs('manager')
    await openReport(page)
    const button = page.getByRole('button', { name: 'Download PDF' })
    await expect(button).toBeEnabled()

    const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
    expect(file.suggestedFilename()).toBe(`ocealgo-rep-report_${todayLocal()}_${todayLocal()}.pdf`)

    // jsPDF writes its text uncompressed, so the content can be read straight off the bytes.
    const bytes = readFileSync(await file.path())
    const text = bytes.toString('latin1')
    expect(text.startsWith('%PDF-')).toBe(true)
    expect(text).toContain('(Ocealgo')
    expect(text).toContain('(1st)')
    expect(text).toContain('(Ravi Rep)')
    expect(text).toContain('(Rs 1,440)')
  })

  test('a product filter narrows the orders and the target to that product', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()                                   // all of it prod_wipes
    await packetTarget('rep', todayLocal().slice(0, 7), 1000, { [todayLocal()]: 20 })

    await loginAs('manager')
    await openReport(page)
    await page.getByText('All products', { exact: true }).first().click()
    await page.getByRole('checkbox', { name: 'Baby Wet Wipes 30s' }).click()

    const row = page.getByTestId('report-row-e2e_rep')
    await expect(row).toContainText('₹0')
    // An old-shape target has no per-product split, so there is nothing for
    // the 30s to have been held to — "Not set", not a miss.
    await expect(row).toContainText('Not set')

    // Tick the 72s as well: the order is one of the two, so it counts again.
    await page.getByRole('checkbox', { name: 'Baby Wet Wipes 72s' }).click()
    await expect(row).toContainText('₹1,440')
  })
})

/**
 * Field activity lives only in Monitor field reps, as its first tab — the Reports
 * menu no longer has a row of its own for it.
 */
test.describe('field activity', () => {
  test('is the first tab of Monitor field reps, and not a row of its own', async ({ page, loginAs }) => {
    await loginAs('manager')
    await page.getByRole('button', { name: /^Reports/ }).first().click()
    await expect(page.getByRole('button', { name: /^Field activity/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await page.getByRole('button', { name: /^Monitor field reps/ }).click()

    // The tabs, in order, and the first one open.
    const tabs = page.getByRole('button', { name: /^(Field activity|End of day|Report)$/ })
    await expect(tabs).toHaveText(['Field activity', 'End of day', 'Report'])

    await expect(page.getByRole('heading', { name: 'Monitor field reps' })).toBeVisible()
    await expect(page.getByText('Attendance, meter readings and every outlet visit with its remarks.')).toBeVisible()
    // Its own filters, and one header — the tab's, not a second page's.
    await expect(page.getByText('Who', { exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Field activity' })).toHaveCount(0)

    // Its week is on the calendar too, all seven days of it.
    await page.getByRole('button', { name: 'A week', exact: true }).click()
    await page.getByRole('button', { name: /^Week: / }).click()
    await expect(page.getByRole('dialog', { name: 'Choose a week' })
      .getByRole('gridcell', { selected: true })).toHaveCount(7)

    // And the other tabs are one tap away, on the same dates.
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Report', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Download PDF' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'A week', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })

  /** One When for the three tabs: a day picked on one is the day on the others. */
  test('the dates are picked once, above the tabs, and kept across them', async ({ page, loginAs }) => {
    await companyStock('prod_wipes', 500)
    await companyAllocation()                                   // Ravi, today: 24 packets, ₹1,440
    const before = testDate(); before.setDate(before.getDate() - 1)
    const yesterday = `${before.getFullYear()}-${String(before.getMonth() + 1).padStart(2, '0')}-${String(before.getDate()).padStart(2, '0')}`

    await loginAs('manager')
    await page.getByRole('button', { name: /^Monitor field reps/ }).click()
    await expect(page.getByTestId('when-picker')).toHaveCount(1)
    await page.getByLabel('Day', { exact: true }).fill(yesterday)

    for (const tab of ['End of day', 'Report', 'Field activity']) {
      await page.getByRole('button', { name: tab, exact: true }).click()
      // Still one picker, still the day chosen on the first tab.
      await expect(page.getByTestId('when-picker')).toHaveCount(1)
      await expect(page.getByLabel('Day', { exact: true })).toHaveValue(yesterday)
    }
    // The Report follows it: yesterday had none of today's order.
    await page.getByRole('button', { name: 'Report', exact: true }).click()
    await expect(page.getByTestId('report-row-e2e_rep')).toContainText('₹0')
    await page.getByLabel('Day', { exact: true }).fill(todayLocal())
    await expect(page.getByTestId('report-row-e2e_rep')).toContainText('₹1,440')
  })
})

test.describe('attendance in Monitor field reps', () => {
  test.beforeEach(async () => { await noOneOnDuty(); await noLeaveRecorded() })

  test('Field activity names everybody for the day, absent ones too', async ({ page, loginAs }) => {
    await closedDay('rep', todayLocal(), { km: 47 })
    const id = await autoMarkedLeave('rep2', todayLocal(), 'full_day')
    await appealed(id)
    await loginAs('admin')
    await page.getByRole('button', { name: /^Monitor field reps/ }).click()

    await expect(page.getByTestId('field-attendance-line')).toContainText('1 in')
    await expect(page.getByTestId('field-attendance-line')).toContainText('1 appeal waiting')
    // The list is closed until asked for; the line above is always there.
    await expect(page.getByTestId('field-att-e2e_rep')).toHaveCount(0)
    await page.getByTestId('field-attendance-toggle').click()
    await expect(page.getByTestId('field-att-e2e_rep')).toContainText('Present')
    await expect(page.getByTestId('field-att-e2e_rep2')).toContainText('Absent — appeal waiting')
  })

  test('End of day shows a card for a rep who did not work, and why', async ({ page, loginAs }) => {
    await approvedLeave('rep2', todayLocal(), 'full_day')
    await loginAs('admin')
    await openMonitor(page)
    await expect(page.getByTestId(`eod-day-e2e_rep2-${todayLocal()}`)).toContainText('On leave — full day')
  })

  test('the Report counts days present', async ({ page, loginAs }) => {
    await closedDay('rep', todayLocal(), { km: 47 })
    await loginAs('admin')
    await page.getByRole('button', { name: /^Monitor field reps/ }).click()
    await page.getByRole('button', { name: 'Report', exact: true }).click()
    await page.getByRole('button', { name: 'A range' }).click()
    await page.getByLabel('From').fill(todayLocal())
    await page.getByLabel('To', { exact: true }).fill(todayLocal())
    await expect(page.getByTestId('report-att-e2e_rep')).toContainText('1 / 1')
  })
})
