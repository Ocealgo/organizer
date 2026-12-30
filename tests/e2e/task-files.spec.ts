import { test, expect } from './fixtures/app'
import { reportsTo, task, dayFromToday, PASSWORD, USERS, openDay, todayLocal } from './fixtures/seed'
import { initializeApp, deleteApp, type FirebaseApp } from 'firebase/app'
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth'
import { getStorage, connectStorageEmulator, ref, getBytes, uploadBytes } from 'firebase/storage'

/** A manager works on tasks only once the day is started; here it always is. */
test.beforeEach(async () => {
  await openDay('manager', todayLocal())
  await openDay('managerPlus', todayLocal())
})

/**
 * Files on a task: attached when it is created or later, opened by the people
 * who can see the task, and by nobody else. The Storage side is tested with
 * the client SDK straight against the emulator, as each person, so it is the
 * rules that refuse and not only the screen.
 */

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')
/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

/** Signed in as `who`, talking to the Storage emulator through the rules. */
async function storageAs(who: keyof typeof USERS): Promise<{ app: FirebaseApp; storage: ReturnType<typeof getStorage> }> {
  const app = initializeApp({ apiKey: 'demo-key', projectId: 'demo-ocealgo', storageBucket: 'demo-ocealgo.appspot.com' }, `files-${who}-${Date.now()}`)
  const auth = getAuth(app)
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
  await signInWithEmailAndPassword(auth, USERS[who].email, PASSWORD)
  const storage = getStorage(app)
  connectStorageEmulator(storage, '127.0.0.1', 9199)
  return { app, storage }
}

test('a manager attaches a PDF and a picture to a new task; the worker is told and opens both', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  await loginAs('manager')
  await page.getByRole('button', { name: /^Tasks/ }).first().click()
  await page.getByRole('button', { name: 'New task' }).click()
  const form = page.getByTestId('task-form')
  await form.getByPlaceholder('e.g. Design the Diwali poster').fill('Diwali poster')
  await form.getByText('Manoj Manager (you)').click()
  await form.getByText('Sana Staff', { exact: true }).click()

  await form.getByTestId('task-form-file-input').setInputFiles([
    { name: 'brief.pdf', mimeType: 'application/pdf', buffer: PDF },
    { name: 'reference.png', mimeType: 'image/png', buffer: PNG },
    // Refused by the screen before it is ever sent.
    { name: 'setup.exe', mimeType: 'application/x-msdownload', buffer: Buffer.from('MZ') },
  ])
  await expect(form.getByTestId('task-form-files')).toContainText('brief.pdf')
  await expect(form.getByTestId('task-form-files')).toContainText('reference.png')
  await expect(form).toContainText('setup.exe: not a picture, PDF, Excel, Word, PowerPoint or text file')
  await form.getByRole('button', { name: 'Add task' }).click()
  await expect(form).toHaveCount(0)

  const sana = await asAlso('staff')
  await sana.getByRole('button', { name: /^Notifications/ }).click()
  await expect(sana.getByText('Manoj Manager gave you a task for', { exact: false })).toContainText('Diwali poster · 2 files')
  await sana.keyboard.press('Escape')
  await sana.getByRole('button', { name: /^Diwali poster/ }).first().click()

  const files = sana.getByTestId('task-files')
  await expect(files).toContainText('Files · 2')
  const pdfLink = files.getByRole('link', { name: 'brief.pdf' })
  await expect(pdfLink).toHaveAttribute('href', /brief\.pdf/)
  // The link really serves the file.
  const res = await sana.request.get((await pdfLink.getAttribute('href'))!)
  expect(res.ok()).toBe(true)
  expect((await res.body()).subarray(0, 5).toString()).toBe('%PDF-')
  await expect(files.getByRole('link', { name: 'Open reference.png' }).locator('img')).toBeVisible()
  await sana.getByTestId('task-history').getByRole('button', { name: /History/ }).click()
  await expect(sana.getByTestId('task-history')).toContainText('attached brief.pdf')
  // Sana did not add them and did not set the task: they are not hers to remove.
  await expect(files.getByRole('button', { name: /^Remove file/ })).toHaveCount(0)
})

test('the worker adds a file later; whoever set it is told; it can be removed by the one who added it', async ({ page, loginAs, asAlso }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'manager', dayFromToday(0), 'Price sheet')
  await loginAs('staff')
  await page.getByTestId(`today-${id}`).getByRole('button', { name: /^Price sheet/ }).click()
  const files = page.getByTestId('task-files')
  await files.getByTestId('task-file-input').setInputFiles([
    { name: 'prices.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('PK\x03\x04 sheet') },
  ])
  // Picked files wait for Update; nothing is uploaded until then.
  await expect(files.getByTestId('task-files-staged')).toContainText('prices.xlsx')
  await expect(files).toContainText('Files · 0')
  await files.getByRole('button', { name: 'Update' }).click()
  await expect(files).toContainText('Files · 1')
  await expect(files.getByRole('link', { name: 'prices.xlsx' })).toBeVisible()

  const mgr = await asAlso('manager')
  await mgr.getByRole('button', { name: /^Notifications/ }).click()
  await expect(mgr.getByText('Sana Staff attached prices.xlsx to "Price sheet"')).toBeVisible()

  await files.getByRole('button', { name: 'Remove file prices.xlsx' }).click()
  // With no files left the section draws nothing at all.
  await expect(files.getByTestId('task-file')).toHaveCount(0)
  await expect(files).not.toContainText('prices.xlsx')
  await page.getByTestId('task-history').getByRole('button', { name: /History/ }).click()
  await expect(page.getByTestId('task-history')).toContainText('removed the file prices.xlsx')
})

test('Storage itself: only people on the task read a file; no oversized or unlisted files; no removing what is not yours', async ({ loginAs }) => {
  await openDay('staff', todayLocal())  // office staff work on tasks only in a started day
  await reportsTo('staff', 'manager')
  const id = await task('staff', 'manager', dayFromToday(0), 'Secret brief')
  await loginAs('staff') // the world is seeded; the screen is not needed here
  const path = `tasks/${id}/f1/brief.pdf`

  const sana = await storageAs('staff')
  const meena = await storageAs('managerPlus') // a manager, but not Sana's
  const admin = await storageAs('admin')
  const ravi = await storageAs('rep')
  try {
    await uploadBytes(ref(sana.storage, path), PDF, { contentType: 'application/pdf', customMetadata: { byUid: USERS.staff.uid } })

    // Read: on the task, or an admin.
    await expect(getBytes(ref(sana.storage, path))).resolves.toBeTruthy()
    await expect(getBytes(ref(admin.storage, path))).resolves.toBeTruthy()
    await expect(getBytes(ref(meena.storage, path))).rejects.toThrow(/unauthorized|403/i)
    await expect(getBytes(ref(ravi.storage, path))).rejects.toThrow(/unauthorized|403/i)

    // Upload: on the task, a listed type, 15 MB at most, signed as yourself.
    await expect(uploadBytes(ref(meena.storage, `tasks/${id}/f2/x.pdf`), PDF,
      { contentType: 'application/pdf', customMetadata: { byUid: USERS.managerPlus.uid } })).rejects.toThrow(/unauthorized|403/i)
    await expect(uploadBytes(ref(sana.storage, `tasks/${id}/f3/setup.exe`), Buffer.from('MZ'),
      { contentType: 'application/x-msdownload', customMetadata: { byUid: USERS.staff.uid } })).rejects.toThrow(/unauthorized|403/i)
    await expect(uploadBytes(ref(sana.storage, `tasks/${id}/f4/huge.pdf`), Buffer.alloc(15 * 1024 * 1024 + 1),
      { contentType: 'application/pdf', customMetadata: { byUid: USERS.staff.uid } })).rejects.toThrow(/unauthorized|403/i)
    await expect(uploadBytes(ref(sana.storage, `tasks/${id}/f5/x.pdf`), PDF,
      { contentType: 'application/pdf', customMetadata: { byUid: USERS.manager.uid } })).rejects.toThrow(/unauthorized|403/i)
    // Never overwritten in place.
    await expect(uploadBytes(ref(sana.storage, path), PDF,
      { contentType: 'application/pdf', customMetadata: { byUid: USERS.staff.uid } })).rejects.toThrow(/unauthorized|403/i)
  } finally {
    await Promise.all([sana, meena, admin, ravi].map(s => deleteApp(s.app)))
  }
})
