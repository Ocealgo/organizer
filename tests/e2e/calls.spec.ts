import { test, expect, clickStable } from './fixtures/app'
import type { Page } from '@playwright/test'
import {
  openDay, todayLocal, dayFromToday, lead, callsTo, storedField, reportsTo, noOneOnDuty,
} from './fixtures/seed'

/**
 * Calls and messages: to a shop in Network, or to a lead — a number that is
 * not a shop yet.
 *
 * Every call is logged, answered or not, as reached or not and then what came
 * of it. That is what lets calls made, follow-ups owed and orders be read as
 * one funnel later: the one call in ten that leads somewhere is only visible
 * against the nine that did not.
 */

const NEW_NUMBER = '9123456780'

test.beforeEach(async () => {
  await noOneOnDuty()
})

async function openCalls(page: Page) {
  await clickStable(page.getByRole('button', { name: /Log a call or message/ }))
  await expect(page.getByRole('heading', { name: 'Who did you call?' })).toBeVisible()
}

async function newNumber(page: Page, phone: string, name?: string) {
  await page.getByRole('button', { name: 'A new number, not in Network' }).click()
  await page.getByPlaceholder('10-digit number').fill(phone)
  if (name) await page.getByPlaceholder('The shop or the person').fill(name)
}

test('a new number nobody answers is kept as a lead, and calling it back with interest sets the call-back day', async ({ page, loginAs }) => {
  await openDay('rep', todayLocal())
  await loginAs('rep')
  await openCalls(page)

  await newNumber(page, NEW_NUMBER, 'Lakshmi Medicals')
  await page.getByRole('button', { name: 'Log a call to them' }).click()
  await expect(page.getByRole('heading', { name: 'Lakshmi Medicals' })).toBeVisible()

  // Nothing is asked of a call nobody picked up beyond saying so.
  await page.getByRole('button', { name: 'No answer', exact: true }).click()
  await page.getByRole('button', { name: 'Log this call' }).click()

  await expect(page.getByRole('heading', { name: 'Who did you call?' })).toBeVisible()
  await expect.poll(() => storedField(`leads/${NEW_NUMBER}`, 'lastResult')).toBe('no_answer')
  expect(await storedField(`leads/${NEW_NUMBER}`, 'ownerUid')).toBe('e2e_rep')
  expect(await storedField(`leads/${NEW_NUMBER}`, 'status')).toBe('open')

  // Back from the leads list, reached this time, and interested.
  await page.getByRole('button', { name: /Lakshmi Medicals/ }).first().click()
  await page.getByRole('button', { name: 'Spoke to them' }).click()
  await page.getByRole('button', { name: 'Interested, follow up' }).click()
  await expect(page.getByText('Pick the day to call them back.')).toBeVisible()
  const callBack = dayFromToday(3)
  await page.getByLabel('Call them back on').fill(callBack)
  await page.getByRole('button', { name: 'Log this call' }).click()

  await expect.poll(() => storedField(`leads/${NEW_NUMBER}`, 'followUpDate')).toBe(callBack)
  await expect(page.getByText(`Call back on ${callBack}`)).toBeVisible()

  const calls = await callsTo(NEW_NUMBER)
  expect(calls.map(c => c.result)).toEqual(['no_answer', 'interested'])
  expect(calls[1].followUpDate).toBe(callBack)
  // A lead's call is not a shop's: no visit outcome rides along on it.
  expect(calls[1].outcomeCategory).toBeUndefined()
  expect(calls[1].partyId).toBeUndefined()
})

test('a lead that says no cannot be logged without a reason', async ({ page, loginAs }) => {
  await lead('rep', NEW_NUMBER, 'Sreeja Stores')
  await openDay('rep', todayLocal())
  await loginAs('rep')
  await openCalls(page)

  await page.getByRole('button', { name: /Sreeja Stores/ }).first().click()
  await page.getByRole('button', { name: 'Spoke to them' }).click()
  await page.getByRole('button', { name: 'Not interested' }).click()
  await expect(page.getByRole('button', { name: 'Log this call' })).toBeDisabled()
  await expect(page.getByText('Pick the reason.')).toBeVisible()
})

test('a number someone else already called is added to their lead, which stays theirs', async ({ page, loginAs }) => {
  await lead('rep2', NEW_NUMBER, 'Joseph Agencies')
  await openDay('rep', todayLocal())
  await loginAs('rep')
  await openCalls(page)

  await newNumber(page, NEW_NUMBER)
  await expect(page.getByText(/Already a lead: Joseph Agencies, Priya Rep’s/)).toBeVisible()
  await page.getByRole('button', { name: 'Log a call to them' }).click()
  await page.getByRole('button', { name: 'Busy, call back' }).click()
  await page.getByRole('button', { name: 'Log this call' }).click()

  await expect.poll(() => storedField(`leads/${NEW_NUMBER}`, 'lastResult')).toBe('busy')
  expect(await storedField(`leads/${NEW_NUMBER}`, 'ownerUid')).toBe('e2e_rep2')
  const calls = await callsTo(NEW_NUMBER)
  expect(calls).toHaveLength(1)
  expect(calls[0].uid).toBe('e2e_rep')
})

test('a number that is a shop in Network is called as that shop', async ({ page, loginAs }) => {
  await openDay('rep', todayLocal())
  await loginAs('rep')
  await openCalls(page)

  // Anand Stores in the seed.
  await newNumber(page, '9000000002')
  await expect(page.getByText(/This number is Anand Stores/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Log a call to them' })).toBeDisabled()
  await page.getByRole('button', { name: 'Log the call to Anand Stores' }).click()
  await expect(page.getByRole('heading', { name: 'Anand Stores' })).toBeVisible()

  // A shop that does not order gives the visit's no-order reason, as before.
  await page.getByRole('button', { name: 'Spoke to them' }).click()
  await page.getByRole('button', { name: 'No order', exact: true }).click()
  await expect(page.getByText('Pick why there was no order.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Not a fit' })).toHaveCount(0)
})

test('a lead that orders is added to Network and the order is booked against the new shop', async ({ page, loginAs }) => {
  await lead('rep', NEW_NUMBER, 'Nila Baby Store', { area: 'Edappally' })
  await openDay('rep', todayLocal())
  await loginAs('rep')
  await openCalls(page)

  await page.getByRole('button', { name: /Nila Baby Store/ }).first().click()
  await page.getByRole('button', { name: 'Spoke to them' }).click()
  await page.getByRole('button', { name: 'Ordered' }).click()
  await expect(page.getByText('Add them to Network first, then book the order.')).toBeVisible()
  await page.getByRole('button', { name: 'Add to Network' }).click()

  // What is known about the lead is already filled in.
  await expect(page.getByPlaceholder('Rajan Enterprises')).toHaveValue('Nila Baby Store')
  await expect(page.getByPlaceholder('10-digit mobile number')).toHaveValue(NEW_NUMBER)
  await expect(page.getByPlaceholder('Koramangala')).toHaveValue('Edappally')
  await page.getByRole('button', { name: 'Save retailer' }).click()

  await expect(page.getByRole('heading', { name: 'Nila Baby Store' })).toBeVisible()
  await expect.poll(() => storedField(`leads/${NEW_NUMBER}`, 'status')).toBe('converted')
  expect(await storedField(`leads/${NEW_NUMBER}`, 'partyId')).toBeTruthy()
  await expect(page.getByText('Book the order they placed.')).toBeVisible()
})

test("a manager sees the leads their own people made, with whose they are", async ({ page, loginAs, asAlso }) => {
  await reportsTo('rep', 'manager')
  await openDay('rep', todayLocal())
  await openDay('manager', todayLocal())

  // Made through the app, so the rules' check on who lists it is what runs.
  const rep = await asAlso('rep')
  await openCalls(rep)
  await newNumber(rep, NEW_NUMBER, 'Thomas Traders')
  await rep.getByRole('button', { name: 'Log a call to them' }).click()
  await rep.getByRole('button', { name: 'Wrong number' }).click()
  await rep.getByRole('button', { name: 'Log this call' }).click()
  await expect.poll(() => storedField(`leads/${NEW_NUMBER}`, 'viewerUids')).toEqual(['e2e_rep', 'e2e_manager'])

  await loginAs('manager')
  await page.getByRole('button', { name: 'Your day' }).click()
  await openCalls(page)
  const row = page.getByRole('button', { name: /Thomas Traders/ })
  await expect(row).toContainText('Ravi Rep’s')
  await expect(row).toContainText('Closed — wrong number')
})
