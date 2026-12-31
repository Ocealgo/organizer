/**
 * Firestore security rules — behavioural tests.
 *
 * Run with:  npm run test:rules
 * (starts the Firestore emulator, runs these, tears it down)
 *
 * Each test states an invariant in plain English. Tests named "documents GAP n"
 * assert CURRENT permissive behaviour on purpose — they are there so that when
 * the gap is closed, the test fails loudly and reminds you to flip it.
 */

import { readFileSync } from 'node:fs'
import { before, after, beforeEach, describe, it } from 'node:test'
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing'
import { doc, setDoc, getDoc, updateDoc, deleteDoc, writeBatch, setLogLevel, collection, collectionGroup, query, where, getDocs, deleteField } from 'firebase/firestore'

setLogLevel('error')

const U = {
  rep: 'rep_1',
  rep2: 'rep_2',
  admin: 'admin_1',
  admin2: 'admin_2',    // a second admin, so admin-on-admin has a target
  sa: 'super_1',
  pend: 'pending_1',
  off: 'deactivated_1',
  mgr: 'manager_1',      // sales_manager on the shipped defaults
  mgrPlus: 'manager_2',  // sales_manager with every permission granted
}

/**
 * The shipped manager defaults, imported rather than copied.
 *
 * This was a hand-kept copy, and it had drifted: `assign_work` was added to
 * the real default and never added here, so every rule gated on it was
 * untested — the suite had a manager who could not plan a week and nothing
 * said so. The copy was found out by the first test that needed the
 * permission, which is a slow way to learn.
 *
 * Node strips the types on the way in, so the constant the app ships is the
 * constant the rules are tested against and there is nothing left to keep in
 * step.
 */
import { DEFAULT_SALES_MANAGER_PERMISSIONS as MGR_DEFAULT } from '../../src/auth/permissions.ts'

const MGR_FULL = Object.fromEntries(Object.keys(MGR_DEFAULT).map(k => [k, true]))

let env

const asUser = (uid, token) => env.authenticatedContext(uid, token).firestore()
const asAnon = () => env.unauthenticatedContext().firestore()
const seed = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()))

before(async () => {
  env = await initializeTestEnvironment({
    // 'demo-' prefix => emulator-only project, can never reach production.
    projectId: 'demo-ocealgo',
    firestore: {
      rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'),
      host: '127.0.0.1',
      // RULES_TEST_PORT lets the suite run beside a sandbox that holds 8080.
      port: Number(process.env.RULES_TEST_PORT || 8080),
    },
  })
})

after(async () => {
  if (env) await env.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
  await seed(async (db) => {
    const mk = (uid, role, status, email, permissions) =>
      setDoc(doc(db, 'users', uid), {
        email, name: uid, role, status, createdAt: 1,
        ...(permissions ? { permissions } : {}),
      })
    await Promise.all([
      mk(U.rep, 'offline_sales', 'approved', 'rep@ocealgo.test'),
      mk(U.rep2, 'offline_sales', 'approved', 'rep2@ocealgo.test'),
      mk(U.admin, 'admin', 'approved', 'admin@ocealgo.test'),
      mk(U.admin2, 'admin', 'approved', 'admin2@ocealgo.test'),
      mk(U.sa, 'super_admin', 'approved', 'sa@ocealgo.test'),
      mk(U.pend, 'offline_sales', 'pending', 'pend@ocealgo.test'),
      mk(U.off, 'offline_sales', 'deactivated', 'off@ocealgo.test'),
      mk(U.mgr, 'sales_manager', 'approved', 'mgr@ocealgo.test', MGR_DEFAULT),
      mk(U.mgrPlus, 'sales_manager', 'approved', 'mgr2@ocealgo.test', MGR_FULL),
    ])
  })
})

// ── fixtures ────────────────────────────────────────────────────────────────

const party = (over = {}) => ({
  name: 'Test Shop', type: 'retailer', category: 'FMCG',
  phone: '9876543210', address: 'MG Road', place: 'Kochi',
  district: 'Ernakulam', state: 'Kerala', pincode: '682001',
  pricePerPacket: 0, packetsAllocated: 0, cartonsAllocated: 0,
  lowStockThreshold: 0, status: 'prospect',
  addedBy: U.rep, addedByName: 'rep_1', createdAt: 1,
  ...over,
})

const alloc = (over = {}) => ({
  fromType: 'company', fromId: 'company', fromName: 'Ocealgo',
  partyId: 'p1', partyName: 'Test Shop', partyType: 'retailer',
  productId: 'prod1', productName: 'Baby Wet Wipes',
  packets: 10, cartons: 0, pricePerPacket: 45, totalAmount: 450,
  paymentType: 'credit', plannedDate: '2026-08-01',
  status: 'pending', notes: '',
  createdBy: U.rep, createdByName: 'rep_1',
  createdAt: 1, month: '2026-08', lockedAtCreation: true,
  ...over,
})

// ─────────────────────────────────────────────────────────────────────────────

describe('access gate', () => {
  it('an unauthenticated request cannot read parties', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertFails(getDoc(doc(asAnon(), 'parties', 'p1')))
  })

  it('an unauthenticated request cannot write parties', async () => {
    await assertFails(setDoc(doc(asAnon(), 'parties', 'p9'), party()))
  })

  it('a pending user can read nothing but their own user doc', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertFails(getDoc(doc(asUser(U.pend), 'parties', 'p1')))
    await assertSucceeds(getDoc(doc(asUser(U.pend), 'users', U.pend)))
  })

  it('a deactivated user cannot read parties', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertFails(getDoc(doc(asUser(U.off), 'parties', 'p1')))
  })

  it('an approved rep can read parties', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertSucceeds(getDoc(doc(asUser(U.rep), 'parties', 'p1')))
  })

  it('an unknown collection is denied even to a super admin', async () => {
    await assertFails(setDoc(doc(asUser(U.sa), 'some_new_collection', 'x'), { a: 1 }))
  })
})

describe('privilege escalation — the critical block', () => {
  it('a rep CANNOT promote themselves to super_admin', async () => {
    await assertFails(updateDoc(doc(asUser(U.rep), 'users', U.rep), { role: 'super_admin' }))
  })

  it('a rep CANNOT promote themselves to admin', async () => {
    await assertFails(updateDoc(doc(asUser(U.rep), 'users', U.rep), { role: 'admin' }))
  })

  it('a pending user CANNOT approve their own account', async () => {
    await assertFails(updateDoc(doc(asUser(U.pend), 'users', U.pend), { status: 'approved' }))
  })

  it('a rep CANNOT change another user at all', async () => {
    await assertFails(updateDoc(doc(asUser(U.rep), 'users', U.rep2), { role: 'admin' }))
  })

  it('a rep CAN update their own display name', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'users', U.rep), { name: 'Rep Renamed' }))
  })

  it('an admin CAN approve a pending user', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', U.pend), {
      status: 'approved', role: 'offline_sales',
      approvedAt: 2, approvedBy: U.admin, approvedByName: 'admin_1',
    }))
  })

  it('a super_admin CAN approve a signup — exact payload UserManagement sends', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.sa), 'users', U.pend), {
      status: 'approved',
      role: 'offline_sales',
      approvedAt: 2,
      approvedBy: U.sa,
      approvedByName: 'super_1',
    }))
  })

  it('an admin CAN approve a signup as sales_manager with a permission map', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', U.pend), {
      status: 'approved',
      role: 'sales_manager',
      approvedAt: 2,
      approvedBy: U.admin,
      approvedByName: 'admin_1',
      permissions: MGR_DEFAULT,
    }))
  })

  it('an admin CANNOT grant super_admin', async () => {
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.pend), {
      status: 'approved', role: 'super_admin',
    }))
  })

  it('a super_admin CAN grant super_admin', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.sa), 'users', U.pend), {
      status: 'approved', role: 'super_admin',
    }))
  })

  it('an admin CANNOT modify a super_admin account', async () => {
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.sa), { status: 'deactivated' }))
  })

  it('nobody can delete a super_admin account', async () => {
    await assertFails(deleteDoc(doc(asUser(U.sa), 'users', U.sa)))
  })
})

describe('admin authority stops at other admins', () => {
  // An admin able to switch off their peers can remove everyone in a position
  // to undo it. That reach belongs a level above the people it applies to.
  it('an admin CANNOT deactivate another admin', async () => {
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.admin2), { status: 'deactivated' }))
  })

  it('an admin CANNOT demote another admin', async () => {
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.admin2), { role: 'offline_sales' }))
  })

  it('an admin CANNOT bring a deactivated admin back', async () => {
    await seed(db => updateDoc(doc(db, 'users', U.admin2), { status: 'deactivated' }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.admin2), { status: 'approved' }))
  })

  it('a super_admin CAN deactivate an admin', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.sa), 'users', U.admin2), { status: 'deactivated' }))
  })

  it('an admin keeps every power they had over managers and reps', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', U.mgr), { status: 'deactivated' }))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', U.rep), { role: 'online_sales' }))
  })

  it('a sales manager CANNOT deactivate anyone, admin or rep', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'users', U.admin), { status: 'deactivated' }))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'users', U.rep), { status: 'deactivated' }))
  })
})

describe('your own mobile number', () => {
  // Firebase only puts phone_number on the token once an SMS code has been
  // confirmed, so pinning the field to it means an unverified number cannot
  // reach the database at all — not merely that the form declines to send one.
  const verified = (uid, number) => asUser(uid, {
    email: 'rep@ocealgo.test', phone_number: number,
  })

  it('a rep CAN write the number they just verified', async () => {
    await assertSucceeds(updateDoc(
      doc(verified(U.rep, '+919800000001'), 'users', U.rep), { phone: '+919800000001' }))
  })

  it('a rep CANNOT write a number they did not verify', async () => {
    await assertFails(updateDoc(
      doc(verified(U.rep, '+919800000001'), 'users', U.rep), { phone: '+919899999999' }))
  })

  it('a rep with no verified number CANNOT write one at all', async () => {
    await assertFails(updateDoc(doc(asUser(U.rep), 'users', U.rep), { phone: '+919800000001' }))
  })

  it('a rep CANNOT overwrite a number already on the account with an unverified one', async () => {
    await seed(db => updateDoc(doc(db, 'users', U.rep), { phone: '+919800000002' }))
    await assertFails(updateDoc(
      doc(verified(U.rep, '+919800000001'), 'users', U.rep), { phone: '+919899999999' }))
  })

  it('a rep CANNOT set someone else\'s number, even a verified one', async () => {
    await assertFails(updateDoc(
      doc(verified(U.rep, '+919800000001'), 'users', U.rep2), { phone: '+919800000001' }))
  })

  it('name still travels alongside a number without loosening anything', async () => {
    await assertSucceeds(updateDoc(
      doc(verified(U.rep, '+919800000001'), 'users', U.rep),
      { name: 'Ravi R', phone: '+919800000001' }))
    await assertFails(updateDoc(
      doc(verified(U.rep, '+919800000001'), 'users', U.rep),
      { name: 'Ravi R', role: 'admin' }))
  })
})

describe('a password somebody else reset', () => {
  // The flag is raised by a Cloud Function running with admin rights. A client
  // that could raise it would be able to hold a colleague behind a
  // password-change screen they have no way to satisfy.
  it('a rep CAN clear the flag once they have chosen their own password', async () => {
    await seed(db => updateDoc(doc(db, 'users', U.rep), { mustChangePassword: true }))
    await assertSucceeds(updateDoc(
      doc(asUser(U.rep), 'users', U.rep), { mustChangePassword: false }))
  })

  it('a rep CANNOT raise the flag on themselves', async () => {
    await assertFails(updateDoc(
      doc(asUser(U.rep), 'users', U.rep), { mustChangePassword: true }))
  })

  it('a rep CANNOT raise the flag on a colleague', async () => {
    await assertFails(updateDoc(
      doc(asUser(U.rep), 'users', U.rep2), { mustChangePassword: true }))
  })

  it('clearing the flag cannot smuggle a role change alongside it', async () => {
    await seed(db => updateDoc(doc(db, 'users', U.rep), { mustChangePassword: true }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'users', U.rep), {
      mustChangePassword: false, role: 'admin',
    }))
  })
})

describe('signup', () => {
  it('a new user CAN self-create as a pending sales account', async () => {
    const db = asUser('new_1', { email: 'new@ocealgo.test' })
    await assertSucceeds(setDoc(doc(db, 'users', 'new_1'), {
      email: 'new@ocealgo.test', name: 'New Person',
      role: 'offline_sales', status: 'pending', createdAt: 1,
    }))
  })

  it('a new user CANNOT self-create as an approved super_admin', async () => {
    // This is the SignupPage.tsx hardcoded-email grant. Now blocked.
    const db = asUser('new_2', { email: 'amalau14113@gmail.com' })
    await assertFails(setDoc(doc(db, 'users', 'new_2'), {
      email: 'amalau14113@gmail.com', name: 'Impostor',
      role: 'super_admin', status: 'approved', createdAt: 1,
    }))
  })

  it('a new user CANNOT create a user doc under someone else\'s uid', async () => {
    const db = asUser('new_3', { email: 'n3@ocealgo.test' })
    await assertFails(setDoc(doc(db, 'users', 'victim'), {
      email: 'n3@ocealgo.test', name: 'X',
      role: 'offline_sales', status: 'pending', createdAt: 1,
    }))
  })

  it('a new user CANNOT claim an email other than their verified one', async () => {
    const db = asUser('new_4', { email: 'n4@ocealgo.test' })
    await assertFails(setDoc(doc(db, 'users', 'new_4'), {
      email: 'boss@ocealgo.test', name: 'X',
      role: 'offline_sales', status: 'pending', createdAt: 1,
    }))
  })
})

describe('parties', () => {
  it('a rep CAN add a prospect in their own name', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'parties', 'p_new'), party()))
  })

  it('a rep CANNOT create a party pre-set to active', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'parties', 'p_new'), party({ status: 'active' })))
  })

  it('a rep CANNOT attribute a new party to someone else', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'parties', 'p_new'), party({ addedBy: U.rep2 })))
  })

  it('a rep CAN update a party — status, stock, coordinates, details', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'parties', 'p1'), {
      status: 'active', 'stock.prod1': 40,
      coordinates: { lat: 9.9, lng: 76.2, accuracy: 20, capturedAt: 1 },
    }))
  })

  it('a rep CANNOT change what a party is charged', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertFails(updateDoc(doc(asUser(U.rep), 'parties', 'p1'), { pricePerPacket: 1 }))
  })

  it('an admin CAN set the price a party is charged', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'parties', 'p1'),
      { pricePerPacket: 45 }))
  })

  it('a rep CANNOT delete a party', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertFails(deleteDoc(doc(asUser(U.rep), 'parties', 'p1')))
  })

  it('an admin CAN delete a party', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertSucceeds(deleteDoc(doc(asUser(U.admin), 'parties', 'p1')))
  })
})

describe('allocations — money integrity', () => {
  it('a rep CAN create a valid pending allocation', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'allocations_v2', 'a_new'), alloc()))
  })

  it('a rep CANNOT create an allocation attributed to another rep', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'allocations_v2', 'a_new'),
      alloc({ createdBy: U.rep2 })))
  })

  it('a rep CANNOT create an allocation that is already dispatched', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'allocations_v2', 'a_new'),
      alloc({ status: 'sent', sentAt: 5 })))
  })

  it('a rep CANNOT create an allocation with a pre-set paidAmount', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'allocations_v2', 'a_new'),
      alloc({ paidAmount: 450 })))
  })

  it('an allocation whose totalAmount does not match packets x price is rejected', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'allocations_v2', 'a_new'),
      alloc({ packets: 10, pricePerPacket: 45, totalAmount: 1 })))
  })

  it('a rep CANNOT dispatch an allocation', async () => {
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'), alloc()))
    await assertFails(updateDoc(doc(asUser(U.rep), 'allocations_v2', 'a1'),
      { status: 'sent', sentAt: 9 }))
  })

  it('a rep CANNOT mark a pending allocation paid', async () => {
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'), alloc()))
    await assertFails(updateDoc(doc(asUser(U.rep), 'allocations_v2', 'a1'),
      { status: 'paid', paidAt: 9, paidAmount: 450 }))
  })

  it('a rep CAN cancel their own pending allocation', async () => {
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'), alloc()))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'allocations_v2', 'a1'),
      { status: 'cancelled' }))
  })

  it('a rep CANNOT cancel another rep\'s allocation', async () => {
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'), alloc({ createdBy: U.rep2 })))
    await assertFails(updateDoc(doc(asUser(U.rep), 'allocations_v2', 'a1'),
      { status: 'cancelled' }))
  })

  it('an admin CAN dispatch an allocation', async () => {
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'), alloc()))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'allocations_v2', 'a1'),
      { status: 'sent', sentAt: 9, sentBy: U.admin }))
  })

  it('documents GAP 3: a rep CAN still apply a payment to a sent credit allocation', async () => {
    // Delete this test when payment application moves to a Cloud Function
    // and the compatibility rule is removed from firestore.rules.
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'),
      alloc({ status: 'sent', sentAt: 5 })))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'allocations_v2', 'a1'),
      { paidAmount: 450, status: 'paid', paidAt: 9 }))
  })

  it('a rep CANNOT change the amount of a sent allocation', async () => {
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'),
      alloc({ status: 'sent', sentAt: 5 })))
    await assertFails(updateDoc(doc(asUser(U.rep), 'allocations_v2', 'a1'),
      { totalAmount: 1 }))
  })
})

describe('payment transactions', () => {
  const txn = (over = {}) => ({
    partyId: 'p1', partyName: 'Test Shop', partyType: 'retailer',
    amount: 500, paymentMethod: 'cash',
    collectionType: 'collected_by_salesperson',
    collectedBy: U.rep, collectedByName: 'rep_1',
    status: 'pending_approval', date: '2026-08-01', createdAt: 1,
    ...over,
  })

  it('a rep CAN log a collection as pending_approval in their own name', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'payment_transactions', 't_new'), txn()))
  })

  it('a rep CANNOT log a pre-approved payment', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'payment_transactions', 't_new'),
      txn({ status: 'approved' })))
  })

  it('a rep CANNOT log a payment as already confirmed by admin', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'payment_transactions', 't_new'),
      txn({ confirmedAt: 5 })))
  })

  it('a rep CANNOT attribute a collection to another rep', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'payment_transactions', 't_new'),
      txn({ collectedBy: U.rep2 })))
  })

  it('a rep CAN ask for a change to their own collection, and nothing more', async () => {
    await seed((db) => setDoc(doc(db, 'payment_transactions', 't1'), txn()))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'payment_transactions', 't1'),
      { changeRequest: { kind: 'edit', amount: 600, reason: 'Typed 500', at: 2 } }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'payment_transactions', 't1'), { amount: 600 }))
  })

  it('a rep CANNOT ask for a change to a collection somebody else made', async () => {
    await seed((db) => setDoc(doc(db, 'payment_transactions', 't1'), txn({ collectedBy: U.rep2 })))
    await assertFails(updateDoc(doc(asUser(U.rep), 'payment_transactions', 't1'),
      { changeRequest: { kind: 'edit', amount: 600, reason: 'x', at: 2 } }))
  })

  it('a rep CANNOT approve their own payment', async () => {
    await seed((db) => setDoc(doc(db, 'payment_transactions', 't1'), txn()))
    await assertFails(updateDoc(doc(asUser(U.rep), 'payment_transactions', 't1'),
      { status: 'approved', confirmedAt: 9 }))
  })

  it('an admin CAN confirm a payment', async () => {
    await seed((db) => setDoc(doc(db, 'payment_transactions', 't1'), txn()))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'payment_transactions', 't1'),
      { status: 'approved', confirmedAt: 9, confirmedBy: U.admin }))
  })

  it('a rep CAN delete their own unconfirmed payment (revisit edit flow)', async () => {
    await seed((db) => setDoc(doc(db, 'payment_transactions', 't1'), txn()))
    await assertSucceeds(deleteDoc(doc(asUser(U.rep), 'payment_transactions', 't1')))
  })

  it('a rep CANNOT delete an admin-confirmed payment', async () => {
    await seed((db) => setDoc(doc(db, 'payment_transactions', 't1'),
      txn({ status: 'approved', confirmedAt: 5 })))
    await assertFails(deleteDoc(doc(asUser(U.rep), 'payment_transactions', 't1')))
  })
})

describe('visit logs', () => {
  const log = (uid, over = {}) => ({
    salesPersonId: uid, salesPersonName: uid, date: '2026-08-01',
    visits: [], endOfDayNote: '', totalVisited: 0,
    createdAt: 1, updatedAt: 1, ...over,
  })

  it('a rep CAN read their own visit log', async () => {
    await seed((db) => setDoc(doc(db, 'visit_logs', 'l1'), log(U.rep)))
    await assertSucceeds(getDoc(doc(asUser(U.rep), 'visit_logs', 'l1')))
  })

  it('a rep CANNOT read another rep\'s visit log', async () => {
    await seed((db) => setDoc(doc(db, 'visit_logs', 'l2'), log(U.rep2)))
    await assertFails(getDoc(doc(asUser(U.rep), 'visit_logs', 'l2')))
  })

  it('a rep CAN read a log that was shared with them', async () => {
    await seed((db) => setDoc(doc(db, 'visit_logs', 'l2'),
      log(U.rep2, { sharedWith: [U.rep2, U.rep] })))
    await assertSucceeds(getDoc(doc(asUser(U.rep), 'visit_logs', 'l2')))
  })

  it('an admin CAN read any visit log', async () => {
    await seed((db) => setDoc(doc(db, 'visit_logs', 'l2'), log(U.rep2)))
    await assertSucceeds(getDoc(doc(asUser(U.admin), 'visit_logs', 'l2')))
  })

  it('a rep CANNOT create a log in another rep\'s name', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'visit_logs', 'l_new'), log(U.rep2)))
  })
})

describe('products, stock and settings', () => {
  it('a rep CANNOT create a product', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'products', 'prod_new'),
      { name: 'Rogue', unitLabel: 'packets', defaultPricePerUnit: 1, unitsPerCarton: 12, active: true }))
  })

  it('an admin CAN create a product', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.admin), 'products', 'prod_new'),
      { name: 'New Product', unitLabel: 'packets', defaultPricePerUnit: 45, unitsPerCarton: 12, active: true, createdBy: U.admin, createdAt: 1 }))
  })

  it('a rep CANNOT change the carton size', async () => {
    await seed((db) => setDoc(doc(db, 'config', 'stock'),
      { total: 0, locked: 0, packetsPerCarton: 12, productStock: {}, updatedAt: 1 }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'config', 'stock'), { packetsPerCarton: 1 }))
  })

  it('documents GAP 2: a rep CAN write productStock (needed to lock on create)', async () => {
    // Delete this test when stock locking moves to a Cloud Function.
    await seed((db) => setDoc(doc(db, 'config', 'stock'),
      { total: 0, locked: 0, packetsPerCarton: 12, productStock: {}, updatedAt: 1 }))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'config', 'stock'), {
      'productStock.prod1.locked': 10, updatedAt: 2,
    }))
  })

  it('a rep CANNOT write app settings', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'config', 'settings'), { mapperLink: 'https://evil.test' }))
  })

  it('an admin CANNOT write app settings — super admin only', async () => {
    await assertFails(setDoc(doc(asUser(U.admin), 'config', 'settings'), { mapperLink: 'https://x.test' }))
  })

  it('a super_admin CAN write app settings', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.sa), 'config', 'settings'), { mapperLink: 'https://x.test' }))
  })
})

describe('pay', () => {
  const salary = (uid, adminOnly = false, monthly = 26000) =>
    ({ uid, adminOnly, steps: [{ from: '2027-01', monthly, by: U.sa, byName: 'S', at: 1 }] })
  const month = (uid, over = {}) => ({
    uid, name: 'X', month: '2026-01', adminOnly: false, monthly: 26000, daysInMonth: 31, employedDays: 31, base: 26000,
    lop: 2, lines: [{ date: '2026-01-05', days: 2, why: 'No punch-in' }], deduction: 1677, net: 24323, nothing: false,
    lockedAt: 1, lockedBy: U.admin, lockedByName: 'A', ...over,
  })
  const at = (user, uid) => doc(asUser(user), 'salaries', uid)
  const locked = (user, uid, m = '2026-01') => doc(asUser(user), 'pay_months', `${m}_${uid}`)
  const all = (user, name, ...by) => getDocs(query(collection(asUser(user), name), ...by))
  const fill = () => seed(async (db) => {
    for (const [uid, only] of [[U.rep, false], [U.rep2, false], [U.mgrPlus, false], [U.admin, true], [U.admin2, true]]) {
      await setDoc(doc(db, 'salaries', uid), salary(uid, only))
      await setDoc(doc(db, 'pay_months', `2026-01_${uid}`), month(uid, { adminOnly: only }))
    }
  })

  it('everyone CAN read their own salary and months, and staff and managers nobody else\'s', async () => {
    await fill()
    for (const who of [U.rep, U.mgrPlus]) {
      await assertSucceeds(getDoc(at(who, who)))
      await assertSucceeds(getDoc(locked(who, who)))
      await assertSucceeds(all(who, 'pay_months', where('uid', '==', who)))
      await assertFails(getDoc(at(who, U.rep2)))
      await assertFails(getDoc(locked(who, U.rep2)))
      await assertFails(all(who, 'salaries'))
      await assertFails(all(who, 'salaries', where('adminOnly', '==', false)))
      await assertFails(all(who, 'pay_months', where('month', '==', '2026-01')))
    }
    // Not set yet is an answer, not an error.
    await assertSucceeds(getDoc(at(U.mgr, U.mgr)))
    await assertFails(getDoc(at(U.off, U.off)))
    await assertFails(getDoc(doc(asAnon(), 'salaries', U.rep)))
  })

  it('an admin CAN see and set staff and managers\', and only see their own', async () => {
    await fill()
    await assertSucceeds(all(U.admin, 'salaries', where('adminOnly', '==', false)))
    await assertSucceeds(all(U.admin, 'pay_months', where('month', '==', '2026-01'), where('adminOnly', '==', false)))
    await assertSucceeds(getDoc(at(U.admin, U.admin)))
    // The pay list asks for its viewer's own this way.
    for (const name of ['salaries', 'pay_months'])
      await assertSucceeds(all(U.admin, name, where('uid', '==', U.admin)))
    await assertFails(all(U.admin, 'salaries', where('uid', '==', U.admin2)))
    await assertSucceeds(setDoc(at(U.admin, U.rep), salary(U.rep, false, 30000)))
    await assertSucceeds(setDoc(at(U.admin, U.mgr), salary(U.mgr)))
    await assertFails(setDoc(at(U.admin, U.admin), salary(U.admin, true, 90000)))
    // Nor by calling it something else.
    await assertFails(setDoc(at(U.admin, U.admin), salary(U.admin, false, 90000)))
  })

  it('an admin CANNOT see or set another admin\'s, and a super admin CAN', async () => {
    await fill()
    await assertFails(getDoc(at(U.admin, U.admin2)))
    await assertFails(getDoc(locked(U.admin, U.admin2)))
    await assertFails(all(U.admin, 'salaries'))
    await assertFails(all(U.admin, 'pay_months', where('month', '==', '2026-01')))
    await assertFails(setDoc(at(U.admin, U.admin2), salary(U.admin2, true, 1)))
    await assertSucceeds(all(U.sa, 'salaries'))
    await assertSucceeds(all(U.sa, 'pay_months', where('month', '==', '2026-01')))
    await assertSucceeds(setDoc(at(U.sa, U.admin2), salary(U.admin2, true, 90000)))
    // Left visible to the other admins by mistake: refused.
    await assertFails(setDoc(at(U.sa, U.admin2), salary(U.admin2, false, 90000)))
  })

  it('nobody else CAN set a salary, their own included', async () => {
    await fill()
    for (const who of [U.rep, U.mgrPlus]) {
      await assertFails(setDoc(at(who, who), salary(who, false, 90000)))
      await assertFails(setDoc(at(who, U.rep2), salary(U.rep2)))
      await assertFails(updateDoc(at(who, who), { adminOnly: true }))
      await assertFails(setDoc(locked(who, who, '2026-02'), month(who, { month: '2026-02', lockedBy: who })))
      await assertFails(deleteDoc(locked(who, who)))
    }
  })

  it('making somebody an admin takes their salary out of the other admins\' sight, in one write', async () => {
    await fill()
    const promote = (flag) => {
      const db = asUser(U.admin), batch = writeBatch(db)
      batch.update(doc(db, 'users', U.rep), { role: 'admin' })
      batch.update(doc(db, 'salaries', U.rep), { adminOnly: flag })
      return batch.commit()
    }
    await assertFails(promote(false))
    await assertFails(updateDoc(at(U.admin, U.rep), { adminOnly: true })) // still a rep
    await assertSucceeds(promote(true))
    await assertFails(getDoc(at(U.admin, U.rep)))
  })

  it('a month CAN be locked once it is over, by whoever pays that person, and never edited', async () => {
    await fill()
    const lock = (who, uid, over = {}) => {
      const m = month(uid, { month: '2026-02', lockedBy: who, ...over })
      return setDoc(locked(who, uid, m.month), m)
    }
    await assertSucceeds(lock(U.admin, U.rep))
    await assertFails(lock(U.admin, U.admin, { adminOnly: true }))
    await assertFails(lock(U.admin, U.admin2, { adminOnly: true }))
    await assertSucceeds(lock(U.sa, U.admin2, { adminOnly: true }))
    const thisMonth = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7)
    await assertFails(lock(U.admin, U.rep2, { month: thisMonth }))
    await assertFails(lock(U.admin, U.rep2, { net: 26000 }))      // does not add up
    await assertFails(lock(U.admin, U.rep2, { lockedBy: U.sa }))  // in somebody else's name
    await assertFails(updateDoc(locked(U.admin, U.rep), { net: 1 }))
    await assertSucceeds(deleteDoc(locked(U.admin, U.rep)))
    await assertFails(deleteDoc(locked(U.admin, U.admin)))
  })
})

describe('leave', () => {
  const leave = (uid, over = {}) => ({
    uid, name: uid, role: 'offline_sales', date: '2026-08-01',
    leaveType: 'full_day', status: 'pending_approval',
    markedAt: 1, markedBy: uid, markedByName: uid, ...over,
  })

  it('a rep CAN request their own leave', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'leave_records', 'lv_new'), leave(U.rep)))
  })

  it('a rep CANNOT self-approve a leave request', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'leave_records', 'lv_new'),
      leave(U.rep, { status: 'active' })))
  })

  it('a rep CANNOT approve their own pending leave', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv1'), leave(U.rep)))
    await assertFails(updateDoc(doc(asUser(U.rep), 'leave_records', 'lv1'), { status: 'active' }))
  })

  it('a rep CAN request unmark on their own active leave', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv1'), leave(U.rep, { status: 'active' })))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'leave_records', 'lv1'),
      { status: 'unmark_requested', unmarkRequestedAt: 9 }))
  })

  // A request is written as one batch, a day each. 31 days is the longest one.
  const month = (over) => Array.from({ length: 31 }, (_, i) =>
    leave(U.rep, { date: `2027-03-${String(i + 1).padStart(2, '0')}`, category: 'EL', requestId: 'r1', note: 'Home', ...over }))
  const each = (user, data, fn) => {
    const db = asUser(user), batch = writeBatch(db)
    data.forEach((d, i) => fn(batch, doc(db, 'leave_records', `r1_${i}`), d))
    return batch.commit()
  }

  it('a month-long request CAN be sent, approved by a manager, and cancelled before it starts', async () => {
    await assertSucceeds(each(U.rep, month(), (b, ref, d) => b.set(ref, d)))
    await assertSucceeds(each(U.mgrPlus, month(), (b, ref) => b.update(ref, { status: 'active', lopDays: 1 })))
    // Dated from tomorrow, so it is still ahead whenever this runs.
    const ahead = (i) => new Date(Date.now() + (i + 1) * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    await seed(async (db) => {
      for (const [i, d] of month({ status: 'active' }).entries())
        await setDoc(doc(db, 'leave_records', `r1_${i}`), { ...d, date: ahead(i) })
    })
    await assertSucceeds(each(U.rep, month(), (b, ref) => b.update(ref, { status: 'removed', auditLog: [] })))
  })

  it('a rep CANNOT say what a request costs, answer it, or call it automatic', async () => {
    const mine = doc(asUser(U.rep), 'leave_records', 'lv_new')
    for (const extra of [{ lopDays: 0 }, { autoMarked: true }, { decision: { part: 'whole' } }, { rejectReason: 'x' },
      { category: 'XL' }, { leaveHalf: 'morning' }, { markedBy: U.admin }, { date: 'soon' }])
      await assertFails(setDoc(mine, leave(U.rep, extra)))
    await assertSucceeds(setDoc(mine, leave(U.rep, { leaveType: 'half_day', leaveHalf: 'afternoon', category: 'SL' })))
  })

  it('sick leave later than tomorrow CANNOT be asked for without a reason', async () => {
    const at = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    const ask = (id, over) => setDoc(doc(asUser(U.rep), 'leave_records', id), leave(U.rep, { category: 'SL', ...over }))
    await assertSucceeds(ask('s0', { date: at(0) }))
    await assertSucceeds(ask('s1', { date: at(1) }))
    await assertFails(ask('s2', { date: at(2) }))
    await assertFails(ask('s2', { date: at(2), note: '   ' }))
    await assertSucceeds(ask('s2', { date: at(2), note: 'Eye operation' }))
    // Earned leave, and requests from before leave had types, need none.
    await assertSucceeds(ask('s3', { date: at(9), category: 'EL' }))
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'leave_records', 's4'), leave(U.rep, { date: at(9), reason: 'Sick' })))
    await assertSucceeds(each(U.rep, month({ category: 'SL', date: at(9) }), (b, ref, d) => b.set(ref, d)))
  })

  it('a rep CAN withdraw their own waiting request, and nothing else', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'leave_records', 'mine'), leave(U.rep))
      await setDoc(doc(db, 'leave_records', 'theirs'), leave(U.rep2))
      await setDoc(doc(db, 'leave_records', 'approved'), leave(U.rep, { status: 'active' }))
    })
    await assertSucceeds(deleteDoc(doc(asUser(U.rep), 'leave_records', 'mine')))
    await assertFails(deleteDoc(doc(asUser(U.rep), 'leave_records', 'theirs')))
    await assertFails(deleteDoc(doc(asUser(U.rep), 'leave_records', 'approved')))
  })

  it('a rep CAN cancel approved leave before its day, and only that', async () => {
    const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    const put = (over) => seed((db) => setDoc(doc(db, 'leave_records', 'lv1'), leave(U.rep, { status: 'active', ...over })))
    const cancel = (over = {}, by = U.rep) => updateDoc(doc(asUser(by), 'leave_records', 'lv1'), { status: 'removed', auditLog: [], ...over })
    await put({ date: day(1), lopDays: 1 })
    await assertFails(cancel({}, U.rep2))
    await assertFails(cancel({ lopDays: 0 }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'leave_records', 'lv1'), { lopDays: 0 }))
    await assertSucceeds(cancel())
    await put({ date: day(0) })
    await assertFails(cancel())
    await put({ date: day(-1) })
    await assertFails(cancel())
    await put({ date: day(1), autoMarked: true })
    await assertFails(cancel())
  })

  it('a rep CAN ask to cancel a half day whose half they chose', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv1'),
      leave(U.rep, { status: 'active', leaveType: 'half_day', leaveHalf: 'afternoon' })))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'leave_records', 'lv1'), { status: 'unmark_requested', unmarkRequestedAt: 9 }))
  })

  it('only an admin CAN set the day somebody joined', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', U.rep), { joinedOn: '2027-02-01' }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'users', U.rep), { joinedOn: '2020-01-01' }))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'users', U.rep), { joinedOn: '2020-01-01' }))
  })

  it('an admin CAN approve a leave request', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv1'), leave(U.rep)))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'leave_records', 'lv1'), { status: 'active' }))
  })

  it('a rep CANNOT read another rep\'s leave record', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv2'), leave(U.rep2)))
    await assertFails(getDoc(doc(asUser(U.rep), 'leave_records', 'lv2')))
  })

  // Managers work in the field too, which means they take leave and file
  // expenses against the very permissions they hold over everyone else.
  it('a manager CAN approve an officer\'s leave', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv1'), leave(U.rep)))
    await assertSucceeds(updateDoc(doc(asUser(U.mgrPlus), 'leave_records', 'lv1'), { status: 'active' }))
  })

  it('a manager CANNOT approve their OWN leave', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv1'),
      leave(U.mgrPlus, { role: 'sales_manager' })))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'leave_records', 'lv1'), { status: 'active' }))
  })

  it('a manager CANNOT approve another manager\'s leave', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv1'),
      leave(U.mgr, { role: 'sales_manager' })))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'leave_records', 'lv1'), { status: 'active' }))
  })

  it('an admin CAN approve a manager\'s leave', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv1'),
      leave(U.mgrPlus, { role: 'sales_manager' })))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'leave_records', 'lv1'), { status: 'active' }))
  })

  it('a manager CANNOT grant themselves leave outright', async () => {
    await assertFails(setDoc(doc(asUser(U.mgrPlus), 'leave_records', 'lv_new'),
      leave(U.mgrPlus, { role: 'sales_manager', status: 'active' })))
  })
})

describe('a manager who also works in the field', () => {
  // Everything here was reachable before only because managers never filed
  // anything. Once they do, holding the permission that clears a claim and
  // being the person making it is the same account.
  const report = (uid, over = {}) => ({
    userId: uid, name: uid, weekStart: '2026-08-17',
    total: 450, status: 'submitted', createdAt: 1, ...over,
  })

  // A manager verifies; only an admin marks money as paid.
  it('a manager CANNOT clear an officer\'s expense report with money in it', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.rep, { totalAmount: 450 })))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'),
      { status: 'cleared', totalAmount: 450 }))
  })

  it('a manager CAN verify an officer\'s week and ask an admin to clear it', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.rep, { totalAmount: 450 })))
    await assertSucceeds(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'), {
      verifiedAt: 2, verifiedBy: U.mgrPlus, verifiedByName: 'manager_2',
      clearRequest: { toUid: U.admin, toName: 'admin', byUid: U.mgrPlus, byName: 'manager_2', at: 2 },
    }))
  })

  it('a manager CAN still send an officer\'s week back', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.rep, { totalAmount: 450 })))
    await assertSucceeds(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'),
      { status: 'rejected', rejectNote: 'Fuel bill missing' }))
  })

  it('a manager CAN acknowledge an officer\'s nil week, where nothing is paid', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'),
      report(U.rep, { nilReturn: true, totalAmount: 0 })))
    await assertSucceeds(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'),
      { status: 'cleared', totalAmount: 0 }))
  })

  it('a manager CANNOT change a week an admin has already cleared', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'),
      report(U.rep, { status: 'cleared', totalAmount: 450 })))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'),
      { status: 'rejected' }))
  })

  it('an admin CAN clear an officer\'s week, verified or not', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.rep, { totalAmount: 450 })))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'expense_reports', 'er1'),
      { status: 'cleared', totalAmount: 450 }))
  })

  it('a manager CANNOT clear their OWN expense report', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.mgrPlus)))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'),
      { status: 'cleared' }))
  })

  it('a manager CANNOT clear a peer manager\'s expense report', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.mgr)))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'),
      { status: 'cleared' }))
  })

  it('an admin CAN clear a manager\'s expense report', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.mgrPlus)))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'expense_reports', 'er1'),
      { status: 'cleared' }))
  })

  it('a manager CANNOT clear an admin\'s expense report', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.admin)))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'),
      { status: 'cleared' }))
  })

  it('a manager CAN still file and edit their own draft', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er_new'),
      report(U.mgrPlus, { status: 'draft' })))
  })

  // The field spine itself was never role-gated — it keys on uid — so a
  // manager could already punch in. This states it, so that stays true.
  it('a manager CAN start a duty day like an officer', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.mgrPlus), 'duty_sessions', 'ds_mgr'), {
      uid: U.mgrPlus, name: 'manager_2', date: '2026-08-19', status: 'active',
      startAt: 1, startOdometerKm: 1000, odometerStatus: 'recorded',
      startOdometerPhoto: 'https://storage.test/odo.jpg',
    }))
  })

  it('a manager CANNOT start a duty day in somebody else\'s name', async () => {
    await assertFails(setDoc(doc(asUser(U.mgrPlus), 'duty_sessions', 'ds_rep'), {
      uid: U.rep, name: 'rep_1', date: '2026-08-19', status: 'active',
      startAt: 1, startOdometerKm: 1000, odometerStatus: 'recorded',
      startOdometerPhoto: 'https://storage.test/odo.jpg',
    }))
  })
})

describe('expenses', () => {
  const entry = (uid, over = {}) => ({
    reportId: 'r1', userId: uid, date: '2026-08-01',
    type: 'variable', category: 'bus_fare', amount: 100, createdAt: 1, ...over,
  })

  const week = (uid, status) => ({
    userId: uid, userName: uid, weekStart: '2026-07-27', weekEnd: '2026-08-02',
    status, totalAmount: 100, createdAt: 1,
  })

  it('a rep CAN create their own expense entry', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'r1'), week(U.rep, 'draft')))
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'expense_entries', 'e_new'), entry(U.rep)))
  })

  it('a rep CANNOT add an entry to a submitted week', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'r1'), week(U.rep, 'submitted')))
    await assertFails(setDoc(doc(asUser(U.rep), 'expense_entries', 'e_new'), entry(U.rep)))
  })

  it('a rep CANNOT edit or remove an entry of a submitted week', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'expense_reports', 'r1'), week(U.rep, 'submitted'))
      await setDoc(doc(db, 'expense_entries', 'e1'), entry(U.rep))
    })
    await assertFails(updateDoc(doc(asUser(U.rep), 'expense_entries', 'e1'), { amount: 900 }))
    await assertFails(deleteDoc(doc(asUser(U.rep), 'expense_entries', 'e1')))
  })

  it('a rep CAN edit an entry once the week is sent back', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'expense_reports', 'r1'), week(U.rep, 'rejected'))
      await setDoc(doc(db, 'expense_entries', 'e1'), entry(U.rep))
    })
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'expense_entries', 'e1'), { amount: 120 }))
  })

  it('a rep CAN ask to reopen their submitted week, and nothing more', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'r1'), week(U.rep, 'submitted')))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'expense_reports', 'r1'),
      { reopenRequest: { reason: 'Missed a bus fare', at: 2, byName: 'rep_1' } }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'expense_reports', 'r1'),
      { reopenRequest: { reason: 'x', at: 3 }, status: 'rejected' }))
  })

  it('a rep CANNOT create an expense entry for another user', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'expense_entries', 'e_new'), entry(U.rep2)))
  })

  it('a rep CANNOT read another rep\'s expense entry', async () => {
    await seed((db) => setDoc(doc(db, 'expense_entries', 'e2'), entry(U.rep2)))
    await assertFails(getDoc(doc(asUser(U.rep), 'expense_entries', 'e2')))
  })

  it('an admin CAN read any expense entry', async () => {
    await seed((db) => setDoc(doc(db, 'expense_entries', 'e2'), entry(U.rep2)))
    await assertSucceeds(getDoc(doc(asUser(U.admin), 'expense_entries', 'e2')))
  })

  it('a rep CANNOT edit a submitted report', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'r1'), {
      userId: U.rep, userName: 'rep_1', weekStart: '2026-07-27', weekEnd: '2026-08-02',
      status: 'submitted', totalAmount: 500, createdAt: 1,
    }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'expense_reports', 'r1'), { totalAmount: 99999 }))
  })

  it('a rep CANNOT clear their own report', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'r1'), {
      userId: U.rep, userName: 'rep_1', weekStart: '2026-07-27', weekEnd: '2026-08-02',
      status: 'submitted', totalAmount: 500, createdAt: 1,
    }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'expense_reports', 'r1'), { status: 'cleared' }))
  })

  // The ₹/km fuel rate and the daily allowances live here. Setting them decides
  // what every future claim is worth, so it rides on clear_expenses — the same
  // permission as signing a report off — not on merely being able to see them.
  it('a rep CANNOT set the expense rates', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'expense_config', 'main'), { hq: 200, ratePerKm: 999 }))
  })

  it('a manager on the shipped defaults CANNOT set the expense rates', async () => {
    // view_expenses is on by default, clear_expenses is not. Seeing the rates
    // must not imply setting them.
    await assertFails(setDoc(doc(asUser(U.mgr), 'expense_config', 'main'), { hq: 200, ratePerKm: 999 }))
  })

  it('a manager granted clear_expenses CAN set the expense rates', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.mgrPlus), 'expense_config', 'main'), {
      hq: 200, ex: 300, os: 450, ratePerKm: 4.5, updatedAt: 1, updatedBy: U.mgrPlus,
    }))
  })

  it('an admin CAN set the expense rates', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.admin), 'expense_config', 'main'), {
      hq: 200, ex: 300, os: 450, ratePerKm: 4.5, updatedAt: 1, updatedBy: U.admin,
    }))
  })

  it('anyone approved CAN read the rates — a rep needs them to see what a claim comes to', async () => {
    await seed((db) => setDoc(doc(db, 'expense_config', 'main'), { hq: 200, ex: 300, os: 450, ratePerKm: 4.5 }))
    await assertSucceeds(getDoc(doc(asUser(U.rep), 'expense_config', 'main')))
  })

  // A nil return is created as a draft like any other week, then submitted.
  it('a rep CAN declare a nil return for their own week', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'r1'), {
      userId: U.rep, userName: 'rep_1', weekStart: '2026-07-27', weekEnd: '2026-08-02',
      status: 'draft', totalAmount: 0, createdAt: 1,
    }))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'expense_reports', 'r1'), {
      status: 'submitted', totalAmount: 0, nilReturn: true, submittedAt: 2,
    }))
  })

  it('a rep CANNOT declare a nil return on somebody else\'s week', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'r2'), {
      userId: U.rep2, userName: 'rep_2', weekStart: '2026-07-27', weekEnd: '2026-08-02',
      status: 'draft', totalAmount: 0, createdAt: 1,
    }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'expense_reports', 'r2'), {
      status: 'submitted', totalAmount: 0, nilReturn: true, submittedAt: 2,
    }))
  })
})

describe('monthly sales targets', () => {
  const target = (over = {}) => ({
    uid: U.rep, name: 'rep_1', month: '2026-10', units: 2000,
    setBy: U.mgr, setByName: 'manager_1', setAt: 1,
    ...over,
  })

  it('a manager on defaults CAN set a target', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.mgr), 'sales_targets', `${U.rep}_2026-10`), target()))
  })

  it('an admin CAN set a target', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.admin), 'sales_targets', `${U.rep}_2026-10`), target()))
  })

  // A target somebody sets for themselves is not a target, it is an intention.
  it('a rep CANNOT set their own target', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'sales_targets', `${U.rep}_2026-10`), target()))
  })

  it('a rep CANNOT set a target for anybody else either', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'sales_targets', `${U.rep2}_2026-10`),
      target({ uid: U.rep2 })))
  })

  it('a rep CAN read their own', async () => {
    await seed((db) => setDoc(doc(db, 'sales_targets', `${U.rep}_2026-10`), target()))
    await assertSucceeds(getDoc(doc(asUser(U.rep), 'sales_targets', `${U.rep}_2026-10`)))
  })

  // Nobody's number is secret from the team, but it is not theirs to change.
  it('a manager CAN list a whole month', async () => {
    await seed((db) => setDoc(doc(db, 'sales_targets', `${U.rep}_2026-10`), target()))
    await assertSucceeds(getDocs(query(collection(asUser(U.mgr), 'sales_targets'),
      where('month', '==', '2026-10'))))
  })

  // Zero is a real answer meaning "no target this month". Below zero is not.
  it('a negative target is refused', async () => {
    await assertFails(setDoc(doc(asUser(U.mgr), 'sales_targets', `${U.rep}_2026-10`),
      target({ units: -5 })))
  })

  it('zero is allowed, because deciding on none is a decision', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.mgr), 'sales_targets', `${U.rep}_2026-10`),
      target({ units: 0 })))
  })

  // Separated from create/update in the rules on purpose: on a delete there is
  // no request.resource to read units from, so a single `write` would have
  // refused this for no stated reason.
  it('a manager CAN remove a target', async () => {
    await seed((db) => setDoc(doc(db, 'sales_targets', `${U.rep}_2026-10`), target()))
    await assertSucceeds(deleteDoc(doc(asUser(U.mgr), 'sales_targets', `${U.rep}_2026-10`)))
  })

  it('a rep CANNOT remove one', async () => {
    await seed((db) => setDoc(doc(db, 'sales_targets', `${U.rep}_2026-10`), target()))
    await assertFails(deleteDoc(doc(asUser(U.rep), 'sales_targets', `${U.rep}_2026-10`)))
  })
})

describe('sales manager — permission enforcement', () => {
  it('a manager CANNOT widen their own permissions', async () => {
    // The whole feature rests on this one.
    //
    // It has to ask for something the defaults do not already grant, or it is
    // not a widening at all. This used to raise dispatch_allocations, and when
    // that shipped on by default the payload became identical to what was
    // stored — a write that changes no keys, which the rules allow because
    // there is nothing in it to refuse. It would have gone on passing while
    // testing nothing. mark_paid is a money permission and stays off, so
    // asking for it is a real escalation.
    await assertFails(updateDoc(doc(asUser(U.mgr), 'users', U.mgr), {
      permissions: { ...MGR_DEFAULT, mark_paid: true },
    }))
  })

  it('a manager CANNOT change their own role', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgr), 'users', U.mgr), { role: 'admin' }))
  })

  it('a manager CANNOT edit another manager\'s permissions', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgr), 'users', U.mgrPlus), {
      permissions: { ...MGR_FULL },
    }))
  })

  it('an admin CAN tune a manager\'s permissions', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', U.mgr), {
      permissions: { ...MGR_DEFAULT, mark_paid: true },
    }))
  })

  it('a manager on defaults CAN read parties but CANNOT delete one', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'parties', 'p1')))
    await assertFails(deleteDoc(doc(asUser(U.mgr), 'parties', 'p1')))
  })

  it('a manager granted delete_parties CAN delete a party', async () => {
    await seed((db) => setDoc(doc(db, 'parties', 'p1'), party()))
    await assertSucceeds(deleteDoc(doc(asUser(U.mgrPlus), 'parties', 'p1')))
  })

  // Sending the stock ships on by default now. Off, the work did not stop
  // happening — it moved to an admin, who dispatched allocations a manager had
  // already decided on.
  it('a manager on defaults CAN dispatch an allocation', async () => {
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'), alloc()))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'allocations_v2', 'a1'),
      { status: 'sent', sentAt: 9 }))
  })

  // The default moved; the permission still decides. An admin who takes
  // dispatch away from somebody has to actually have taken it away.
  it('a manager with dispatch_allocations withheld CANNOT dispatch', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'users', U.mgr), {
        email: 'mgr@ocealgo.test', name: U.mgr, role: 'sales_manager',
        status: 'approved', createdAt: 1,
        permissions: { ...MGR_DEFAULT, dispatch_allocations: false },
      })
      await setDoc(doc(db, 'allocations_v2', 'a1'), alloc())
    })
    await assertFails(updateDoc(doc(asUser(U.mgr), 'allocations_v2', 'a1'),
      { status: 'sent', sentAt: 9 }))
  })

  it('a manager granted dispatch_allocations CAN dispatch', async () => {
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'), alloc()))
    await assertSucceeds(updateDoc(doc(asUser(U.mgrPlus), 'allocations_v2', 'a1'),
      { status: 'sent', sentAt: 9 }))
  })

  it('a manager on defaults CANNOT mark an allocation paid', async () => {
    await seed((db) => setDoc(doc(db, 'allocations_v2', 'a1'),
      alloc({ status: 'sent', sentAt: 5 })))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'allocations_v2', 'a1'),
      { status: 'paid', paidAt: 9, paidAmount: 450 }))
  })

  it('a manager on defaults CANNOT confirm a payment', async () => {
    await seed((db) => setDoc(doc(db, 'payment_transactions', 't1'), {
      partyId: 'p1', partyName: 'Test Shop', partyType: 'retailer',
      amount: 500, paymentMethod: 'cash', collectionType: 'collected_by_salesperson',
      collectedBy: U.rep, collectedByName: 'rep_1',
      status: 'pending_approval', date: '2026-08-01', createdAt: 1,
    }))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'payment_transactions', 't1'),
      { status: 'approved', confirmedAt: 9 }))
  })

  it('a manager on defaults CANNOT create or edit products', async () => {
    await assertFails(setDoc(doc(asUser(U.mgr), 'products', 'prod_new'),
      { name: 'X', unitLabel: 'packets', defaultPricePerUnit: 1, unitsPerCarton: 12, active: true }))
  })

  it('a manager on defaults CANNOT edit company stock', async () => {
    await seed((db) => setDoc(doc(db, 'config', 'stock'),
      { total: 0, locked: 0, packetsPerCarton: 12, productStock: {}, updatedAt: 1 }))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'config', 'stock'), { packetsPerCarton: 99 }))
  })

  it('a manager without view_workspace CANNOT read reminders', async () => {
    await seed((db) => setDoc(doc(db, 'reminders', 'rm1'),
      { title: 'Private', date: '2026-08-01', category: 'Finance', type: 'manual', done: false, createdAt: 1 }))
    await assertFails(getDoc(doc(asUser(U.mgr), 'reminders', 'rm1')))
  })

  it('a manager granted view_workspace CAN read reminders', async () => {
    await seed((db) => setDoc(doc(db, 'reminders', 'rm1'),
      { title: 'Private', date: '2026-08-01', category: 'Finance', type: 'manual', done: false, createdAt: 1 }))
    await assertSucceeds(getDoc(doc(asUser(U.mgrPlus), 'reminders', 'rm1')))
  })

  it('a manager with view_reports CAN read any rep\'s visit log', async () => {
    await seed((db) => setDoc(doc(db, 'visit_logs', 'l1'), {
      salesPersonId: U.rep, salesPersonName: 'rep_1', date: '2026-08-01',
      visits: [], endOfDayNote: '', totalVisited: 0, createdAt: 1, updatedAt: 1,
    }))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'visit_logs', 'l1')))
  })

  it('a manager with view_reports CAN read team leave and expenses', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'leave_records', 'lv1'), {
        uid: U.rep, name: 'rep_1', role: 'offline_sales', date: '2026-08-01',
        leaveType: 'full_day', status: 'active', markedAt: 1, markedBy: U.rep, markedByName: 'rep_1',
      })
      await setDoc(doc(db, 'expense_entries', 'e1'), {
        reportId: 'r1', userId: U.rep, date: '2026-08-01',
        type: 'variable', category: 'bus_fare', amount: 100, createdAt: 1,
      })
    })
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'leave_records', 'lv1')))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'expense_entries', 'e1')))
  })
})

describe('sales manager — approving signups', () => {
  it('CAN approve a pending signup into offline_sales', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'users', U.pend), {
      status: 'approved', role: 'offline_sales',
      approvedAt: 2, approvedBy: U.mgr, approvedByName: 'manager_1',
    }))
  })

  it('CAN approve a pending signup as Office staff', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'users', U.pend), {
      status: 'approved', role: 'staff',
      approvedAt: 2, approvedBy: U.mgr, approvedByName: 'manager_1',
    }))
  })

  it('CANNOT approve a signup onto a retired role', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgr), 'users', U.pend), {
      status: 'approved', role: 'online_marketing',
    }))
  })

  it('CAN reject a pending signup', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'users', U.pend), { status: 'rejected' }))
  })

  it('CANNOT approve a signup into admin', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgr), 'users', U.pend), {
      status: 'approved', role: 'admin',
    }))
  })

  it('CANNOT approve a signup into sales_manager', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgr), 'users', U.pend), {
      status: 'approved', role: 'sales_manager',
    }))
  })

  it('CANNOT grant permissions while approving', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgr), 'users', U.pend), {
      status: 'approved', role: 'offline_sales', permissions: MGR_FULL,
    }))
  })

  it('CANNOT change an already-approved user', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgr), 'users', U.rep), {
      status: 'deactivated',
    }))
  })

  it('CANNOT deactivate anyone', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgr), 'users', U.rep2), { status: 'deactivated' }))
  })

  it('a rep with no permissions CANNOT approve a signup', async () => {
    await assertFails(updateDoc(doc(asUser(U.rep), 'users', U.pend), {
      status: 'approved', role: 'offline_sales',
    }))
  })
})

describe('field app — duty sessions', () => {
  const duty = (uid, over = {}) => ({
    uid, name: uid, date: '2026-08-01',
    startAt: 1000, startOdometerKm: 12000,
    startOdometerPhoto: `field/${uid}/s1/start.jpg`,
    startLocation: { lat: 9.93, lng: 76.26, accuracy: 12, capturedAt: 1000 },
    status: 'active', createdAt: 1000,
    ...over,
  })

  it('an officer CAN open their own duty session', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), duty(U.rep)))
  })

  it('an officer CAN start a day with a broken meter, given a reason', async () => {
    const { startOdometerKm, startOdometerPhoto, ...noMeter } = duty(U.rep)
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), {
      ...noMeter, odometerStatus: 'not_working', odometerIssueNote: 'Meter cable snapped',
    }))
  })

  it('an officer CAN start a day with no vehicle at all', async () => {
    const { startOdometerKm, startOdometerPhoto, ...noMeter } = duty(U.rep)
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), {
      ...noMeter, odometerStatus: 'no_vehicle', odometerIssueNote: 'On the bus today',
    }))
  })

  it('an officer CANNOT skip the meter without saying why', async () => {
    const { startOdometerKm, startOdometerPhoto, ...noMeter } = duty(U.rep)
    await assertFails(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), {
      ...noMeter, odometerStatus: 'not_working',
    }))
  })

  it('an officer CANNOT claim the meter works and then omit the reading', async () => {
    const { startOdometerKm, ...noReading } = duty(U.rep)
    await assertFails(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), {
      ...noReading, odometerStatus: 'recorded',
    }))
  })

  it('an officer CAN start a day whose meter photo did not upload, saying why', async () => {
    const { startOdometerPhoto, ...noPhoto } = duty(U.rep)
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), {
      ...noPhoto, startOdometerPhotoFailed: 'storage/quota-exceeded',
    }))
  })

  it('an officer CANNOT give a reading with neither a photo nor a failed upload', async () => {
    const { startOdometerPhoto, ...noPhoto } = duty(U.rep)
    await assertFails(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), noPhoto))
  })

  it('a day can be recorded with no location at all', async () => {
    const { startLocation, ...noGps } = duty(U.rep)
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), noGps))
  })

  it('an officer CANNOT open a session in someone else\'s name', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), duty(U.rep2)))
  })

  it('an officer CANNOT open a session that is already closed out', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'),
      duty(U.rep, { endOdometerKm: 12200, status: 'closed' })))
  })

  it('an officer CAN close their own open session', async () => {
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'd1'), duty(U.rep)))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'), {
      endAt: 5000, endOdometerKm: 12180, endOdometerPhoto: 'field/rep_1/s1/end.jpg',
      claimedDistanceKm: 180, status: 'closed',
    }))
  })

  it('an officer CANNOT rewrite their starting odometer reading', async () => {
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'd1'), duty(U.rep)))
    await assertFails(updateDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'),
      { startOdometerKm: 11000 }))
  })

  it('an officer CANNOT swap out the starting odometer photo', async () => {
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'd1'), duty(U.rep)))
    await assertFails(updateDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'),
      { startOdometerPhoto: 'field/rep_1/s1/other.jpg' }))
  })

  it('an officer CANNOT reopen a closed session', async () => {
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'd1'),
      duty(U.rep, { status: 'closed', endOdometerKm: 12180 })))
    await assertFails(updateDoc(doc(asUser(U.rep), 'duty_sessions', 'd1'),
      { endOdometerKm: 12500 }))
  })

  it('an officer CANNOT touch another officer\'s session', async () => {
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'd2'), duty(U.rep2)))
    await assertFails(updateDoc(doc(asUser(U.rep), 'duty_sessions', 'd2'), { status: 'closed' }))
    await assertFails(getDoc(doc(asUser(U.rep), 'duty_sessions', 'd2')))
  })

  it('a manager with view_reports CAN read any session', async () => {
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'd2'), duty(U.rep2)))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'duty_sessions', 'd2')))
  })

  // The attendance register is a duty day per cell; whoever approves leave
  // has to see the days it is about, even without the reports.
  it('a manager with only view_leave CAN read any session', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'duty_sessions', 'd2'), duty(U.rep2))
      await updateDoc(doc(db, 'users', U.mgr), { permissions: { view_leave: true } })
    })
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'duty_sessions', 'd2')))
  })

  it('a rep CAN ask for their own plan on a day nobody assigned one', async () => {
    await assertSucceeds(getDoc(doc(asUser(U.rep), 'work_plans', `${U.rep}_2026-08-01`)))
  })

  it("a rep CANNOT ask after another rep's missing plan", async () => {
    await assertFails(getDoc(doc(asUser(U.rep), 'work_plans', `${U.rep2}_2026-08-01`)))
  })

  it("a manager with neither view_leave nor view_reports CANNOT read another rep's session", async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'duty_sessions', 'd2'), duty(U.rep2))
      await updateDoc(doc(db, 'users', U.mgr), { permissions: {} })
    })
    await assertFails(getDoc(doc(asUser(U.mgr), 'duty_sessions', 'd2')))
  })
})

describe('field app — location trace', () => {
  const ping = (uid, over = {}) => ({
    uid, sessionId: 'd1', date: '2026-08-01',
    lat: 9.93, lng: 76.26, accuracy: 15, at: 1200, ...over,
  })

  it('an officer CAN append their own pings', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'location_pings', 'p1'), ping(U.rep)))
  })

  it('an officer CANNOT append pings under another uid', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'location_pings', 'p1'), ping(U.rep2)))
  })

  it('the trace is immutable — nobody can edit a ping', async () => {
    await seed((db) => setDoc(doc(db, 'location_pings', 'p1'), ping(U.rep)))
    await assertFails(updateDoc(doc(asUser(U.rep), 'location_pings', 'p1'), { lat: 0 }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'location_pings', 'p1'), { lat: 0 }))
  })

  it('only a super admin can delete pings — retention, not user action', async () => {
    await seed((db) => setDoc(doc(db, 'location_pings', 'p1'), ping(U.rep)))
    await assertFails(deleteDoc(doc(asUser(U.rep), 'location_pings', 'p1')))
    await assertFails(deleteDoc(doc(asUser(U.admin), 'location_pings', 'p1')))
    await assertSucceeds(deleteDoc(doc(asUser(U.sa), 'location_pings', 'p1')))
  })
})

describe('field app — outlet visits', () => {
  const visit = (uid, over = {}) => ({
    sessionId: 'd1', uid, name: uid, date: '2026-08-01',
    partyId: 'p1', partyName: 'Test Shop', outletType: 'grocery',
    punchInAt: 2000,
    punchInLocation: { lat: 9.93, lng: 76.26, accuracy: 14, capturedAt: 2000 },
    stock: [], competitors: [], photos: [],
    orderPlaced: false, status: 'open', createdAt: 2000,
    ...over,
  })

  it('an officer CAN punch in to an outlet', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'outlet_visits', 'v1'), visit(U.rep)))
  })

  it('an officer CANNOT create a visit already punched out', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'outlet_visits', 'v1'),
      visit(U.rep, { punchOutAt: 3000, status: 'closed' })))
  })

  it('an officer CAN punch out with remarks', async () => {
    await seed((db) => setDoc(doc(db, 'outlet_visits', 'v1'), visit(U.rep)))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'outlet_visits', 'v1'), {
      remarksCategory: 'no_order_competitor',
      remarksReason: 'Heavy competitor discounting',
      remarksText: 'Owner says the rival brand is running a 20 percent scheme this month.',
      punchOutAt: 3000, durationMinutes: 17, status: 'closed',
    }))
  })

  it('an officer CANNOT move the punch-in time or location after the fact', async () => {
    await seed((db) => setDoc(doc(db, 'outlet_visits', 'v1'), visit(U.rep)))
    await assertFails(updateDoc(doc(asUser(U.rep), 'outlet_visits', 'v1'), { punchInAt: 1 }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'outlet_visits', 'v1'),
      { punchInLocation: { lat: 0, lng: 0, accuracy: 1, capturedAt: 1 } }))
  })

  it('an officer CANNOT reassign a visit to a different outlet', async () => {
    await seed((db) => setDoc(doc(db, 'outlet_visits', 'v1'), visit(U.rep)))
    await assertFails(updateDoc(doc(asUser(U.rep), 'outlet_visits', 'v1'), { partyId: 'p2' }))
  })

  // Read rules that name resource.data.uid constrain queries, not just gets:
  // Firestore rejects a list unless the query itself proves every result will
  // satisfy the rule. The app resumes an open visit by (sessionId, status), so
  // it has to carry uid as well or the whole listener is denied and the screen
  // silently shows nothing.
  it('an officer CANNOT list visits without filtering on their own uid', async () => {
    await seed((db) => setDoc(doc(db, 'outlet_visits', 'v1'), visit(U.rep)))
    await assertFails(getDocs(query(
      collection(asUser(U.rep), 'outlet_visits'),
      where('sessionId', '==', 's1'),
      where('status', '==', 'open'),
    )))
  })

  it('an officer CAN list their own open visits when the query carries uid', async () => {
    await seed((db) => setDoc(doc(db, 'outlet_visits', 'v1'), visit(U.rep)))
    await assertSucceeds(getDocs(query(
      collection(asUser(U.rep), 'outlet_visits'),
      where('uid', '==', U.rep),
      where('sessionId', '==', 's1'),
      where('status', '==', 'open'),
    )))
  })

  it('an officer CANNOT edit a visit once punched out', async () => {
    await seed((db) => setDoc(doc(db, 'outlet_visits', 'v1'),
      visit(U.rep, { status: 'closed', punchOutAt: 3000 })))
    await assertFails(updateDoc(doc(asUser(U.rep), 'outlet_visits', 'v1'),
      { remarksText: 'rewriting history after the fact' }))
  })

  it('a manager with view_reports CAN read any outlet visit', async () => {
    await seed((db) => setDoc(doc(db, 'outlet_visits', 'v2'), visit(U.rep2)))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'outlet_visits', 'v2')))
    await assertFails(getDoc(doc(asUser(U.rep), 'outlet_visits', 'v2')))
  })
})

describe('stock ledger', () => {
  const line = (uid, over = {}) => ({
    partyId: 'p1', partyName: 'Test Shop',
    productId: 'prod1', productName: 'Baby Wet Wipes',
    date: '2026-08-01', at: 1000,
    delta: -12, balanceAfter: 88, reason: 'sale',
    refType: 'revisit', byUid: uid, byName: uid, createdAt: 1000,
    ...over,
  })

  it('an approved user CAN append a ledger line in their own name', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.rep), 'stock_ledger', 'l1'), line(U.rep)))
  })

  it('a ledger line CANNOT be attributed to someone else', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'stock_ledger', 'l1'), line(U.rep2)))
  })

  it('a line without a numeric delta is rejected', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'stock_ledger', 'l1'),
      line(U.rep, { delta: 'twelve' })))
  })

  it('the ledger is append-only — nobody can edit a line, not even an admin', async () => {
    await seed((db) => setDoc(doc(db, 'stock_ledger', 'l1'), line(U.rep)))
    await assertFails(updateDoc(doc(asUser(U.rep), 'stock_ledger', 'l1'), { delta: 0 }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'stock_ledger', 'l1'), { delta: 0 }))
  })

  it('only a super admin can delete a line', async () => {
    await seed((db) => setDoc(doc(db, 'stock_ledger', 'l1'), line(U.rep)))
    await assertFails(deleteDoc(doc(asUser(U.admin), 'stock_ledger', 'l1')))
    await assertSucceeds(deleteDoc(doc(asUser(U.sa), 'stock_ledger', 'l1')))
  })

  it('a manager CAN read the ledger — reports are built on it', async () => {
    await seed((db) => setDoc(doc(db, 'stock_ledger', 'l1'), line(U.rep)))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'stock_ledger', 'l1')))
  })
})

describe('field app — routes', () => {
  const route = { name: 'Kochi North', outletIds: ['p1'], assignedTo: ['rep_1'], active: true, createdBy: 'admin_1', createdByName: 'admin_1', createdAt: 1 }

  it('any approved user CAN read routes — they pick their beat from them', async () => {
    await seed((db) => setDoc(doc(db, 'sales_routes', 'r1'), route))
    await assertSucceeds(getDoc(doc(asUser(U.rep), 'sales_routes', 'r1')))
  })

  it('an officer CANNOT create or edit a route', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'sales_routes', 'r2'), route))
  })

  it('an admin CAN create a route', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.admin), 'sales_routes', 'r2'), route))
  })
})

describe('workspace and audit trail', () => {
  it('a rep CANNOT read admin reminders', async () => {
    await seed((db) => setDoc(doc(db, 'reminders', 'rm1'),
      { title: 'Private', date: '2026-08-01', category: 'Finance', type: 'manual', done: false, createdAt: 1 }))
    await assertFails(getDoc(doc(asUser(U.rep), 'reminders', 'rm1')))
  })

  it('a rep CANNOT forge a dispatch record', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'dispatches', 'd_new'),
      { partyId: 'p1', packets: 10, totalAmount: 450, dispatchedBy: U.rep, dispatchedAt: 1, createdAt: 1 }))
  })

  it('a dispatch record is immutable even for an admin', async () => {
    await seed((db) => setDoc(doc(db, 'dispatches', 'd1'),
      { partyId: 'p1', packets: 10, totalAmount: 450, dispatchedBy: U.admin, dispatchedAt: 1, createdAt: 1 }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'dispatches', 'd1'), { packets: 1 }))
  })

  it('a rep CAN mark an alert read but CANNOT rewrite its message', async () => {
    await seed((db) => setDoc(doc(db, 'alerts', 'al1'),
      { type: 'new_party', message: 'original', relatedId: 'x', read: false, createdAt: 1 }))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'alerts', 'al1'), { read: true }))
    await assertFails(updateDoc(doc(asUser(U.rep), 'alerts', 'al1'), { message: 'tampered' }))
  })
})

describe('manager log change history', () => {
  const line = (over = {}) => ({
    activityId: 'ma1', uid: U.mgr, name: 'manager_1', date: '2026-11-02',
    action: 'added', by: U.mgr, byName: 'manager_1', at: 1,
    after: { kind: 'meeting', title: 'Team review' },
    ...over,
  })

  // The log is read-only history since Dec 2026, so no new lines are written.
  it('a manager CANNOT write a line about their own log any more', async () => {
    await assertFails(setDoc(doc(asUser(U.mgr), 'manager_activity_audit', 'a1'), line()))
  })

  it('a manager CANNOT write a line about another manager’s log', async () => {
    await assertFails(setDoc(doc(asUser(U.mgr), 'manager_activity_audit', 'a1'),
      line({ uid: U.mgrPlus, name: 'manager_2' })))
  })

  it('a manager CANNOT write a line in somebody else’s name', async () => {
    await assertFails(setDoc(doc(asUser(U.mgr), 'manager_activity_audit', 'a1'),
      line({ by: U.admin, byName: 'admin_1' })))
  })

  it('a rep CANNOT write a line', async () => {
    await assertFails(setDoc(doc(asUser(U.rep), 'manager_activity_audit', 'a1'),
      line({ uid: U.rep, by: U.rep })))
  })

  it('an admin CANNOT write a line about a manager’s log any more', async () => {
    await assertFails(setDoc(doc(asUser(U.admin), 'manager_activity_audit', 'a1'),
      line({ by: U.admin, byName: 'admin_1', action: 'deleted' })))
  })

  it('only an admin CAN read the history — not the manager it is about', async () => {
    await seed((db) => setDoc(doc(db, 'manager_activity_audit', 'a1'), line()))
    await assertSucceeds(getDoc(doc(asUser(U.admin), 'manager_activity_audit', 'a1')))
    await assertFails(getDoc(doc(asUser(U.mgr), 'manager_activity_audit', 'a1')))
  })

  it('a line CANNOT be edited or deleted, even by an admin', async () => {
    await seed((db) => setDoc(doc(db, 'manager_activity_audit', 'a1'), line()))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'manager_activity_audit', 'a1'), { action: 'edited' }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'manager_activity_audit', 'a1'), { action: 'edited' }))
    await assertFails(deleteDoc(doc(asUser(U.admin), 'manager_activity_audit', 'a1')))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Reporting lines. users/{uid}.managerId names who a person reports to. A
// sales manager signs off only for their own reportees; admins for everyone;
// a person with no manager keeps the old rule (every test above runs on a
// world with no managers set, and is the proof that nothing moved for them).
// ─────────────────────────────────────────────────────────────────────────────
describe('reporting lines', () => {
  const STAFF = 'staff_1'
  // rep_1 reports to manager_1. rep_2 stays unassigned. staff_1 reports to manager_2.
  const assign = () => seed(async (db) => {
    await updateDoc(doc(db, 'users', U.rep), { managerId: U.mgr, managerName: 'manager_1' })
    await setDoc(doc(db, 'users', STAFF), {
      email: 'staff@ocealgo.test', name: STAFF, role: 'staff', status: 'approved',
      createdAt: 1, managerId: U.mgrPlus, managerName: 'manager_2',
    })
  })
  const report = (uid, over = {}) => ({
    userId: uid, name: uid, weekStart: '2026-08-17',
    total: 450, status: 'submitted', createdAt: 1, ...over,
  })
  const verify = (by) => ({
    verifiedAt: 2, verifiedBy: by, verifiedByName: by,
    clearRequest: { toUid: U.admin, toName: 'admin', byUid: by, byName: by, at: 2 },
  })
  const leave = (uid, over = {}) => ({
    uid, name: uid, role: 'offline_sales', date: '2026-08-01',
    leaveType: 'full_day', status: 'pending_approval',
    markedAt: 1, markedBy: uid, markedByName: uid, ...over,
  })

  beforeEach(assign)

  // ── setting the line ──
  it('an admin CAN set a rep\'s manager to a sales manager', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', U.rep2),
      { managerId: U.mgr, managerName: 'manager_1' }))
  })

  it('an admin CAN set a rep\'s manager to an admin', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', U.rep2), { managerId: U.admin2 }))
  })

  it('an admin CANNOT make a rep report to another rep', async () => {
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.rep2), { managerId: U.rep }))
  })

  it('an admin CANNOT make someone report to themselves', async () => {
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.rep2), { managerId: U.rep2 }))
  })

  it('a sales manager reports to the admins as a group, so nobody can be named for them', async () => {
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.mgr), { managerId: U.mgrPlus }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.mgr), { managerId: U.admin }))
  })

  it('making a rep a sales manager while they still have a named manager is refused', async () => {
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.rep), { role: 'sales_manager' }))
  })

  it('an admin CANNOT make someone report to a deactivated account', async () => {
    await seed((db) => updateDoc(doc(db, 'users', U.off), { role: 'sales_manager' }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'users', U.rep2), { managerId: U.off }))
  })

  it('a stale line (manager since deactivated) does not block an unrelated admin edit', async () => {
    await seed((db) => updateDoc(doc(db, 'users', U.mgr), { status: 'deactivated' }))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', U.rep), { status: 'deactivated' }))
  })

  it('promoting someone to admin while they still have a manager is refused', async () => {
    await assertFails(updateDoc(doc(asUser(U.sa), 'users', U.rep), { role: 'admin' }))
  })

  it('an admin CAN set a designation', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', STAFF),
      { designationId: 'd1', designation: 'Digital Marketing Executive' }))
  })

  it('a user CANNOT change their own manager or designation', async () => {
    await assertFails(updateDoc(doc(asUser(U.rep), 'users', U.rep), { managerId: U.mgrPlus }))
    await assertFails(updateDoc(doc(asUser(STAFF), 'users', STAFF), { designation: 'Boss' }))
  })

  it('a manager CANNOT reassign an approved rep', async () => {
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'users', U.rep), { managerId: U.mgrPlus }))
  })

  it('a signup CANNOT pick its own manager', async () => {
    await assertFails(setDoc(doc(asUser('new_1', { email: 'n@ocealgo.test' }), 'users', 'new_1'), {
      email: 'n@ocealgo.test', name: 'n', role: 'offline_sales', status: 'pending',
      createdAt: 1, managerId: U.mgr,
    }))
  })

  it('a manager approving a signup CAN become its manager, but not name another', async () => {
    const approve = (by, managerId) => updateDoc(doc(asUser(by), 'users', U.pend), {
      status: 'approved', role: 'offline_sales', approvedAt: 2, approvedBy: by, managerId,
    })
    await assertFails(approve(U.mgrPlus, U.mgr))
    await assertSucceeds(approve(U.mgrPlus, U.mgrPlus))
  })

  // ── expenses ──
  it('a rep\'s OWN manager CAN verify their week', async () => {
    await seed(async (db) => {
      await updateDoc(doc(db, 'users', U.mgr), { permissions: MGR_FULL })
      await setDoc(doc(db, 'expense_reports', 'er1'), report(U.rep))
    })
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'expense_reports', 'er1'), verify(U.mgr)))
  })

  it('a DIFFERENT manager CANNOT verify that rep\'s week', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.rep)))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'), verify(U.mgrPlus)))
  })

  it('any manager with the permission CAN still verify an unassigned rep', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.rep2)))
    await assertSucceeds(updateDoc(doc(asUser(U.mgrPlus), 'expense_reports', 'er1'), verify(U.mgrPlus)))
  })

  it('an admin CAN verify anyone\'s week regardless of manager', async () => {
    await seed((db) => setDoc(doc(db, 'expense_reports', 'er1'), report(U.rep)))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'expense_reports', 'er1'), verify(U.admin)))
  })

  // ── leave ──
  it('only the rep\'s own manager CAN approve their leave', async () => {
    await seed(async (db) => {
      await updateDoc(doc(db, 'users', U.mgr), { permissions: MGR_FULL })
      await setDoc(doc(db, 'leave_records', 'lv1'), leave(U.rep))
    })
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'leave_records', 'lv1'), { status: 'active' }))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'leave_records', 'lv1'), { status: 'active' }))
  })

  it('a staff member CAN request leave, and their manager CAN approve it', async () => {
    await assertSucceeds(setDoc(doc(asUser(STAFF), 'leave_records', 'lv_s'),
      leave(STAFF, { role: 'staff' })))
    await assertSucceeds(updateDoc(doc(asUser(U.mgrPlus), 'leave_records', 'lv_s'), { status: 'active' }))
  })

  // ── planning ──
  it('a manager CAN plan their own reportee\'s day but NOT another manager\'s', async () => {
    const plan = (uid) => ({ uid, date: '2026-08-03', routeId: 'r1', assignedBy: 'x', createdAt: 1 })
    await assertSucceeds(setDoc(doc(asUser(U.mgr), 'work_plans', `${U.rep}_2026-08-03`), plan(U.rep)))
    await assertFails(setDoc(doc(asUser(U.mgrPlus), 'work_plans', `${U.rep}_2026-08-03`), plan(U.rep)))
    await assertSucceeds(setDoc(doc(asUser(U.mgrPlus), 'work_plans', `${U.rep2}_2026-08-03`), plan(U.rep2)))
  })

  it('a manager CANNOT set a target for another manager\'s reportee', async () => {
    const t = { uid: U.rep, month: '2026-08', units: 100, createdAt: 1 }
    await assertFails(setDoc(doc(asUser(U.mgrPlus), 'sales_targets', `${U.rep}_2026-08`), t))
    await assertSucceeds(setDoc(doc(asUser(U.mgr), 'sales_targets', `${U.rep}_2026-08`), t))
  })

  // ── payments ──
  it('a manager CANNOT confirm a payment collected by another manager\'s reportee', async () => {
    const txn = { amount: 500, status: 'pending_approval', collectedBy: U.rep, partyId: 'p1', createdAt: 1 }
    await seed((db) => setDoc(doc(db, 'payment_transactions', 't1'), txn))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'payment_transactions', 't1'), { status: 'confirmed' }))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'payment_transactions', 't1'), { status: 'confirmed' }))
  })

  // ── designations ──
  it('anyone approved CAN read designations; only an admin CAN write them', async () => {
    await seed((db) => setDoc(doc(db, 'designations', 'd1'), { name: 'Designer', active: true, createdAt: 1, createdBy: U.admin }))
    await assertSucceeds(getDoc(doc(asUser(STAFF), 'designations', 'd1')))
    await assertFails(setDoc(doc(asUser(U.mgrPlus), 'designations', 'd2'), { name: 'x', active: true }))
    await assertSucceeds(setDoc(doc(asUser(U.admin), 'designations', 'd2'), { name: 'x', active: true, createdAt: 1, createdBy: U.admin }))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Tasks. Office staff, managers and admins have them; Field staff never do.
// viewerUids = [assignee, reporter, assignee's manager] decides who reads.
// ─────────────────────────────────────────────────────────────────────────────
describe('tasks', () => {
  // office_1 reports to manager_1, office_2 to manager_2, office_3 to nobody.
  const O1 = 'office_1', O2 = 'office_2', O3 = 'office_3'
  beforeEach(() => seed(async (db) => {
    const mk = (uid, managerId) => setDoc(doc(db, 'users', uid), {
      email: `${uid}@ocealgo.test`, name: uid, role: 'staff', status: 'approved', createdAt: 1,
      ...(managerId ? { managerId, managerName: managerId } : {}),
    })
    await Promise.all([mk(O1, U.mgr), mk(O2, U.mgrPlus), mk(O3)])
  }))

  const viewers = (assignee, reporter) => {
    const mgrOf = { [O1]: U.mgr, [O2]: U.mgrPlus }[assignee]
    return [...new Set([assignee, reporter, ...(mgrOf ? [mgrOf] : [])])]
  }
  const task = (assignee, reporter, over = {}) => ({
    title: 'Design the Diwali poster', date: '2026-12-05', status: 'todo', priority: 'medium',
    assigneeUid: assignee, assigneeName: assignee, reporterUid: reporter, reporterName: reporter,
    viewerUids: viewers(assignee, reporter), commentCount: 0, createdAt: 1, ...over,
  })
  const put = (by, id, data) => setDoc(doc(asUser(by), 'tasks', id), data)
  const seedTask = (id, data) => seed((db) => setDoc(doc(db, 'tasks', id), data))

  // ── creating ──
  it('an Office worker CAN give themselves a task', async () => {
    await assertSucceeds(put(O1, 't1', task(O1, O1)))
  })

  it('a Field worker CANNOT make a task, even for themselves', async () => {
    await assertFails(put(U.rep, 't1', { ...task(U.rep, U.rep), viewerUids: [U.rep] }))
  })

  it('nobody CAN give a task to Field staff, not even an admin', async () => {
    await assertFails(put(U.admin, 't1', { ...task(U.rep, U.admin), viewerUids: [U.rep, U.admin] }))
  })

  it('an Office worker CANNOT give a task to a colleague', async () => {
    await assertFails(put(O1, 't1', task(O2, O1)))
  })

  it('a manager CAN give a task to their own reportee and to unassigned staff', async () => {
    await assertSucceeds(put(U.mgr, 't1', task(O1, U.mgr)))
    await assertSucceeds(put(U.mgr, 't2', task(O3, U.mgr)))
  })

  it('a manager CANNOT give a task to another manager\'s reportee', async () => {
    await assertFails(put(U.mgr, 't1', task(O2, U.mgr)))
  })

  it('an admin CAN give a task to anyone in the office', async () => {
    await assertSucceeds(put(U.admin, 't1', task(O2, U.admin)))
  })

  it('a task CANNOT claim somebody else set it', async () => {
    await assertFails(put(O1, 't1', task(O1, U.mgr)))
  })

  it('the viewer list CANNOT leave out the manager, or add a stranger', async () => {
    await assertFails(put(O1, 't1', { ...task(O1, O1), viewerUids: [O1] }))
    await assertFails(put(O1, 't2', { ...task(O1, O1), viewerUids: [O1, U.mgr, U.mgrPlus] }))
  })

  it('a hand-made task CANNOT claim to come from a plan that does not exist', async () => {
    await assertFails(put(O1, 't1', task(O1, O1, { planId: `${O1}_2026-12` })))
  })

  // ── reading ──
  it('the assignee, the reporter and the assignee\'s manager CAN read it; another manager CANNOT', async () => {
    await seedTask('t1', task(O1, U.admin))
    await assertSucceeds(getDoc(doc(asUser(O1), 'tasks', 't1')))
    await assertSucceeds(getDoc(doc(asUser(U.admin), 'tasks', 't1')))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'tasks', 't1')))
    await assertFails(getDoc(doc(asUser(U.mgrPlus), 'tasks', 't1')))
    await assertFails(getDoc(doc(asUser(O2), 'tasks', 't1')))
  })

  it('a list query CAN ask for "tasks I can see", and CANNOT ask for everyone\'s', async () => {
    await seedTask('t1', task(O1, O1))
    await assertSucceeds(getDocs(query(collection(asUser(U.mgr), 'tasks'), where('viewerUids', 'array-contains', U.mgr))))
    await assertFails(getDocs(collection(asUser(U.mgr), 'tasks')))
    await assertSucceeds(getDocs(collection(asUser(U.admin), 'tasks')))
  })

  // ── changing ──
  it('the person it is for CAN move it, whoever set it; they CANNOT rewrite it', async () => {
    await seedTask('t1', task(O1, U.mgr))
    await assertSucceeds(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'in_progress', updatedAt: 2 }))
    await assertSucceeds(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'done', completedAt: 3, updatedAt: 3 }))
    await assertSucceeds(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'todo', completedAt: null, updatedAt: 4 }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { title: 'Something easier' }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { date: '2026-12-31' }))
  })

  it('whoever set it CANNOT move it when it is somebody else\'s, only edit it', async () => {
    await seedTask('t1', task(O1, U.mgr))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), { status: 'in_progress', updatedAt: 2 }))
    // Nor sneak a move in with an edit.
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), { title: 'Poster', status: 'done', completedAt: 2 }))
  })

  it('Done CANNOT be marked without when, and nothing else CAN carry a Done time', async () => {
    await seedTask('t1', task(O1, O1))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'done', updatedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'in_review', completedAt: 2, updatedAt: 2 }))
  })

  it('whoever set it CAN edit it; another manager CANNOT', async () => {
    await seedTask('t1', task(O1, U.mgr))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), { title: 'Diwali poster, final', updatedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'tasks', 't1'), { title: 'Mine now' }))
  })

  it('reassigning follows the same rules as assigning', async () => {
    await seedTask('t1', task(O1, U.mgr))
    // to another manager's reportee: refused
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'),
      { assigneeUid: O2, assigneeName: O2, viewerUids: viewers(O2, U.mgr) }))
    // to unassigned staff: fine
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'),
      { assigneeUid: O3, assigneeName: O3, viewerUids: viewers(O3, U.mgr) }))
  })

  // ── target date ──
  it('a task CAN carry a target date on or after its day, and only whoever set it CAN change it', async () => {
    await assertSucceeds(put(O1, 't1', task(O1, O1, { targetDate: '2026-12-09' })))
    await assertFails(put(O1, 't2', task(O1, O1, { targetDate: '2026-12-01' })))
    await assertFails(put(O1, 't3', task(O1, O1, { targetDate: 'next week' })))
    await seedTask('t4', task(O1, U.mgr))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 't4'), { targetDate: '2026-12-10', updatedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't4'), { targetDate: '2026-12-20', updatedAt: 3 }))
  })

  // ── checklist, estimate, time ──
  const items = (...done) => done.map((d, i) => ({ id: `i${i}`, text: `step ${i}`, done: d }))

  it('a task CAN carry a checklist of up to 20 lines and an estimate; not more, not nonsense', async () => {
    await assertSucceeds(put(O1, 't1', task(O1, O1, { checklist: items(false, false), estimateMins: 120 })))
    await assertFails(put(O1, 't2', task(O1, O1, { checklist: items(...Array(21).fill(false)) })))
    await assertFails(put(O1, 't3', task(O1, O1, { estimateMins: 0 })))
    await assertFails(put(O1, 't4', task(O1, O1, { estimateMins: 6001 })))
    // Time spent is logged afterwards, never born with the task.
    await assertFails(put(O1, 't5', task(O1, O1, { spentMins: 30 })))
  })

  it('the assignee, whoever set it and the closer CAN tick the checklist; nobody else, and not once closed', async () => {
    await seedTask('t1', task(O1, O1, { checklist: items(false, false) }))
    const tick = (by) => updateDoc(doc(asUser(by), 'tasks', 't1'), { checklist: items(true, false), updatedAt: 2 })
    await assertSucceeds(tick(O1))
    await assertSucceeds(tick(U.mgr))
    await assertFails(tick(U.mgrPlus))
    await assertFails(tick(O2))
    // Ticking is not a back door to anything else.
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), { checklist: items(true), title: 'x', updatedAt: 3 }))
    await seedTask('t2', doneTask(O1, O1, { status: 'closed', closedAt: 5, closedByUid: U.mgr, closedByName: U.mgr, checklist: items(false) }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't2'), { checklist: items(true), updatedAt: 6 }))
  })

  it('only the assignee CAN log time, and only ever adding to it', async () => {
    await seedTask('t1', task(O1, U.mgr, { spentMins: 30 }))
    await assertSucceeds(updateDoc(doc(asUser(O1), 'tasks', 't1'), { spentMins: 60, updatedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { spentMins: 10, updatedAt: 3 }))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), { spentMins: 90, updatedAt: 4 }))
  })

  it('whoever set it CAN change the estimate; the assignee CANNOT', async () => {
    await seedTask('t1', task(O1, U.mgr))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), { estimateMins: 240, updatedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { estimateMins: 480, updatedAt: 3 }))
  })

  // ── repeating tasks ──
  const series = (assignee, reporter, over = {}) => ({
    title: 'Weekly stock report', priority: 'medium', repeat: { every: 'week', weekdays: [1] }, startDate: '2026-12-07',
    assigneeUid: assignee, assigneeName: assignee, reporterUid: reporter, reporterName: reporter,
    viewerUids: viewers(assignee, reporter), active: true, createdAt: 1, ...over,
  })

  it('a repeating task CAN be set up by whoever may give the work; not for someone they may not', async () => {
    await assertSucceeds(setDoc(doc(asUser(U.mgr), 'task_series', 's1'), series(O1, U.mgr)))
    await assertSucceeds(setDoc(doc(asUser(O1), 'task_series', 's2'), series(O1, O1)))
    await assertFails(setDoc(doc(asUser(U.mgrPlus), 'task_series', 's3'), series(O1, U.mgrPlus)))
    await assertFails(setDoc(doc(asUser(O1), 'task_series', 's4'), series(O2, O1)))
    await assertFails(setDoc(doc(asUser(U.mgr), 'task_series', 's5'), series(O1, O1)))
  })

  it('a repeating task\'s day CAN be made by whoever set it up, with the series-and-day id only', async () => {
    await seed((db) => setDoc(doc(db, 'task_series', 's1'), series(O1, U.mgr)))
    const day = task(O1, U.mgr, { date: '2026-12-07', seriesId: 's1' })
    await assertFails(put(U.mgr, 'random', day))
    await assertFails(put(O1, 's1_2026-12-07', task(O1, O1, { date: '2026-12-07', seriesId: 's1' })))
    await assertSucceeds(put(U.mgr, 's1_2026-12-07', day))
  })

  it('a repeating task CAN be stopped by whoever set it up or the closer, not by the assignee; never edited', async () => {
    await seed((db) => setDoc(doc(db, 'task_series', 's1'), series(O1, O1)))
    await seed((db) => setDoc(doc(db, 'task_series', 's2'), series(O1, U.admin, { viewerUids: viewers(O1, U.admin) })))
    const stop = { active: false, stoppedByName: 'x', updatedAt: 2 }
    await assertFails(updateDoc(doc(asUser(O1), 'task_series', 's1'), { title: 'Other', updatedAt: 2 }))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'task_series', 's1'), stop))
    await assertFails(updateDoc(doc(asUser(O1), 'task_series', 's2'), stop))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'task_series', 's2'), stop))
  })

  it('only the people on a repeating task CAN read it', async () => {
    await seed((db) => setDoc(doc(db, 'task_series', 's1'), series(O1, O1)))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'task_series', 's1')))
    await assertFails(getDoc(doc(asUser(U.mgrPlus), 'task_series', 's1')))
    await assertSucceeds(getDocs(query(collection(asUser(O1), 'task_series'),
      where('viewerUids', 'array-contains', O1), where('active', '==', true))))
  })

  // ── templates ──
  it('a template is its owner\'s alone', async () => {
    const tpl = (owner) => ({ ownerUid: owner, name: 'Launch post', title: 'Launch post', priority: 'high',
      checklist: ['Draft', 'Photo'], createdAt: 1 })
    await assertSucceeds(setDoc(doc(asUser(O1), 'task_templates', 'p1'), tpl(O1)))
    await assertFails(setDoc(doc(asUser(O1), 'task_templates', 'p2'), tpl(O2)))
    await assertFails(getDoc(doc(asUser(O2), 'task_templates', 'p1')))
    await assertSucceeds(getDocs(query(collection(asUser(O1), 'task_templates'), where('ownerUid', '==', O1))))
    await assertFails(updateDoc(doc(asUser(O1), 'task_templates', 'p1'), { name: 'x' }))
    await assertFails(deleteDoc(doc(asUser(O2), 'task_templates', 'p1')))
    await assertSucceeds(deleteDoc(doc(asUser(O1), 'task_templates', 'p1')))
  })

  // ── your own day ──
  it('anyone CAN read, across tasks, the history lines they wrote; not anybody else\'s', async () => {
    await seedTask('t1', task(O1, U.mgr))
    await seed((db) => setDoc(doc(db, 'tasks', 't1', 'history', 'h1'), { action: 'created', by: U.mgr, byName: 'm', at: 10 }))
    await seed((db) => setDoc(doc(db, 'tasks', 't1', 'history', 'h2'), { action: 'status', by: O1, byName: 'o', at: 11 }))
    const mine = (who, by) => getDocs(query(collectionGroup(asUser(who), 'history'),
      where('by', '==', by), where('at', '>=', 0), where('at', '<=', 100)))
    await assertSucceeds(mine(U.mgr, U.mgr))
    await assertSucceeds(mine(O1, O1))
    await assertFails(mine(O1, U.mgr))
    await assertSucceeds(mine(U.admin, O1))
  })

  it('a note on the day is its writer\'s, under their own id and date; an admin CAN read it', async () => {
    const note = (uid, date = '2026-12-12') => ({ uid, name: uid, date, note: 'Afternoon on the dispute', updatedAt: 1 })
    await assertSucceeds(setDoc(doc(asUser(U.mgr), 'day_notes', `${U.mgr}_2026-12-12`), note(U.mgr)))
    await assertFails(setDoc(doc(asUser(U.mgr), 'day_notes', `${O1}_2026-12-12`), note(O1)))
    await assertFails(setDoc(doc(asUser(U.mgr), 'day_notes', `${U.mgr}_2026-12-11`), note(U.mgr)))
    await assertFails(setDoc(doc(asUser(U.mgr), 'day_notes', `${U.mgr}_2026-12-12`), { ...note(U.mgr), note: 'x'.repeat(2001) }))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'day_notes', `${U.mgr}_2026-12-12`)))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'day_notes', `${U.mgr}_2026-12-01`)))
    await assertFails(getDoc(doc(asUser(O1), 'day_notes', `${U.mgr}_2026-12-12`)))
    await assertSucceeds(getDoc(doc(asUser(U.admin), 'day_notes', `${U.mgr}_2026-12-12`)))
  })

  // ── closing and reopening ──
  const close = (by) => ({ status: 'closed', closedAt: 5, closedByUid: by, closedByName: by, updatedAt: 5 })
  const reopen = (count, note = 'The colours are off') => ({
    status: 'in_progress', reopenCount: count, lastReopenNote: note,
    completedAt: null, closedAt: null, closedByUid: null, closedByName: null, updatedAt: 6,
  })
  const doneTask = (assignee, reporter, over = {}) => task(assignee, reporter, { status: 'done', completedAt: 4, ...over })

  // ── done on an earlier day ──
  const ist = (day, hhmm = '09:40') => Date.parse(`${day}T${hhmm}:00+05:30`)
  const markDone = (by, id, doneOn, completedAt = ist('2026-12-10')) =>
    updateDoc(doc(asUser(by), 'tasks', id), { status: 'done', completedAt, updatedAt: completedAt, ...(doneOn ? { doneOn } : {}) })
  const planned = (over = {}) => task(O1, U.mgr, { date: '2026-12-08', createdAt: ist('2026-12-07'), ...over })

  it('the assignee CAN mark it Done for an earlier day, back to its planned day or the day it was made', async () => {
    await seedTask('t1', planned())
    await assertSucceeds(markDone(O1, 't1', '2026-12-09'))
    await seedTask('t2', planned())
    await assertSucceeds(markDone(O1, 't2', '2026-12-07'))
    // Made after its planned day: the planned day still counts.
    await seedTask('t3', planned({ createdAt: ist('2026-12-10') }))
    await assertSucceeds(markDone(O1, 't3', '2026-12-08'))
    // Just past midnight in India, still the day before in UTC.
    await seedTask('t4', planned())
    await assertSucceeds(markDone(O1, 't4', '2026-12-09', ist('2026-12-10', '00:30')))
  })

  it('a done day CANNOT be too early, today or later, or not a date', async () => {
    await seedTask('t1', planned())
    await assertFails(markDone(O1, 't1', '2026-12-06'))
    await assertFails(markDone(O1, 't1', '2026-12-10'))
    await assertFails(markDone(O1, 't1', '2026-12-11'))
    await assertFails(markDone(O1, 't1', 'yesterday'))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'done', completedAt: ist('2026-12-10'), doneOn: 20261209 }))
  })

  it('a done day CANNOT be given by anyone else, with another status, or at birth; the assignee CAN change it until it is closed', async () => {
    await seedTask('t1', planned())
    await assertFails(markDone(U.mgr, 't1', '2026-12-09'))
    await assertFails(markDone(O2, 't1', '2026-12-09'))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'in_review', doneOn: '2026-12-09', updatedAt: 2 }))
    await assertFails(put(O1, 't2', task(O1, O1, { status: 'done', completedAt: ist('2026-12-10'), doneOn: '2026-12-09' })))
    await assertSucceeds(markDone(O1, 't1', '2026-12-09'))
    const change = (by, doneOn) => updateDoc(doc(asUser(by), 'tasks', 't1'), { doneOn, updatedAt: 3 })
    await assertSucceeds(change(O1, '2026-12-08'))
    await assertFails(change(O1, '2026-12-06'))
    await assertFails(change(O1, '2026-12-10'))
    await assertFails(change(U.mgr, '2026-12-09'))
    await assertSucceeds(change(O1, deleteField()))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), close(U.mgr)))
    await assertFails(change(O1, '2026-12-09'))
  })

  it('leaving Done, or a reopen, clears the done day and CANNOT leave it behind; closing keeps it', async () => {
    const back = { status: 'done', completedAt: ist('2026-12-10'), doneOn: '2026-12-09' }
    const undo = { status: 'todo', completedAt: null, updatedAt: 5 }
    await seedTask('t1', planned(back))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), undo))
    await assertSucceeds(updateDoc(doc(asUser(O1), 'tasks', 't1'), { ...undo, doneOn: deleteField() }))
    await seedTask('t2', planned(back))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't2'), reopen(1)))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 't2'), { ...reopen(1), doneOn: deleteField() }))
    await seedTask('t3', planned(back))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 't3'), close(U.mgr)))
  })

  it('the assignee\'s own manager CAN close Done work; another manager CANNOT', async () => {
    await seedTask('t1', doneTask(O1, O1))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'tasks', 't1'), close(U.mgrPlus)))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), close(U.mgr)))
  })

  it('an admin and a super admin CAN close anyone\'s Done work', async () => {
    await seedTask('t1', doneTask(O1, O1))
    await seedTask('t2', doneTask(O3, O3))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'tasks', 't1'), close(U.admin)))
    await assertSucceeds(updateDoc(doc(asUser(U.sa), 'tasks', 't2'), close(U.sa)))
  })

  it('the assignee CANNOT close their own work, nor can whoever set it unless they close it', async () => {
    await seedTask('t1', doneTask(O1, O1))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), close(O1)))
    // Staff nobody manages: only an admin closes theirs.
    await seedTask('t2', doneTask(O3, U.mgr, { viewerUids: viewers(O3, U.mgr) }))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't2'), close(U.mgr)))
  })

  it('an admin CAN close their own task; a manager CANNOT close their own', async () => {
    await seedTask('t1', { ...doneTask(U.admin, U.admin), viewerUids: [U.admin] })
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'tasks', 't1'), close(U.admin)))
    await seedTask('t2', { ...doneTask(U.mgr, U.mgr), viewerUids: [U.mgr] })
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't2'), close(U.mgr)))
  })

  it('only Done work CAN be closed, and the closer CANNOT stamp somebody else\'s name', async () => {
    await seedTask('t1', task(O1, O1, { status: 'in_review' }))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), close(U.mgr)))
    await seedTask('t2', doneTask(O1, O1))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't2'), close(U.admin)))
  })

  it('a task CANNOT be made already closed', async () => {
    await assertFails(put(O1, 't1', task(O1, O1, { status: 'closed' })))
    await assertFails(put(O1, 't2', task(O1, O1, { reopenCount: 3 })))
  })

  it('a closer CAN reopen Done or Closed work with a note, and the count goes up by one', async () => {
    await seedTask('t1', doneTask(O1, O1))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), reopen(1)))
    await seedTask('t2', doneTask(O1, O1, { status: 'closed', closedAt: 5, closedByUid: U.mgr, closedByName: U.mgr, reopenCount: 1 }))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'tasks', 't2'), reopen(2)))
  })

  it('a reopen CANNOT skip the note, fake the count, or come from the assignee or another manager', async () => {
    await seedTask('t1', doneTask(O1, O1))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), reopen(1, '')))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), reopen(0)))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), reopen(5)))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), reopen(1)))
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'tasks', 't1'), reopen(1)))
  })

  it('a closed task is read-only: no move, no edit; comments and links still CAN be added', async () => {
    await seedTask('t1', doneTask(O1, U.mgr, { status: 'closed', closedAt: 5, closedByUid: U.mgr, closedByName: U.mgr }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'todo', completedAt: null, updatedAt: 6 }))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), { title: 'Changed after closing', updatedAt: 6 }))
    await assertSucceeds(setDoc(doc(asUser(O1), 'tasks', 't1', 'comments', 'c1'), { text: 'Thanks', byUid: O1, byName: O1, at: 6 }))
    await assertSucceeds(updateDoc(doc(asUser(O1), 'tasks', 't1'), { commentCount: 1, updatedAt: 6 }))
    await assertSucceeds(setDoc(doc(asUser(O1), 'tasks', 't1', 'links', 'l1'), { url: 'https://x.test', byUid: O1, byName: O1, at: 6 }))
  })

  it('the assignee CANNOT move a closed task back to Done or anywhere else', async () => {
    await seedTask('t1', doneTask(O1, O1, { status: 'closed', closedAt: 5, closedByUid: U.mgr, closedByName: U.mgr }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'done', completedAt: 7, updatedAt: 7 }))
  })

  // ── comments and history ──
  it('anyone who can see a task CAN comment; nobody else CAN', async () => {
    await seedTask('t1', task(O1, U.mgr))
    const c = (by) => setDoc(doc(asUser(by), 'tasks', 't1', 'comments', `c_${by}`), { text: 'On it', byUid: by, byName: by, at: 2 })
    await assertSucceeds(c(O1))
    await assertSucceeds(c(U.mgr))
    await assertFails(c(U.mgrPlus))
  })

  it('a comment CANNOT be posted in somebody else\'s name, or edited by them', async () => {
    await seedTask('t1', task(O1, U.mgr))
    await assertFails(setDoc(doc(asUser(O1), 'tasks', 't1', 'comments', 'c1'), { text: 'x', byUid: U.mgr, byName: 'm', at: 2 }))
    await seed((db) => setDoc(doc(db, 'tasks', 't1', 'comments', 'c2'), { text: 'Mine', byUid: U.mgr, byName: 'm', at: 2 }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1', 'comments', 'c2'), { text: 'Edited', editedAt: 3 }))
  })

  it('history CAN be added by a viewer, and CANNOT be edited or deleted, even by an admin', async () => {
    await seedTask('t1', task(O1, U.mgr))
    const h = doc(asUser(O1), 'tasks', 't1', 'history', 'h1')
    await assertSucceeds(setDoc(h, { action: 'status', from: 'todo', to: 'done', by: O1, byName: O1, at: 2 }))
    await assertFails(setDoc(doc(asUser(U.mgrPlus), 'tasks', 't1', 'history', 'h2'), { action: 'edited', by: U.mgrPlus, byName: 'x', at: 2 }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'tasks', 't1', 'history', 'h1'), { to: 'todo' }))
    await assertFails(deleteDoc(doc(asUser(U.admin), 'tasks', 't1', 'history', 'h1')))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Monthly plans. The worker builds and submits; their manager or an admin
// approves (which creates the tasks), sends back, and closes the month.
// ─────────────────────────────────────────────────────────────────────────────
describe('monthly plans', () => {
  const O1 = 'office_1', O2 = 'office_2', O3 = 'office_3'
  const M = '2026-12'
  beforeEach(() => seed(async (db) => {
    const mk = (uid, managerId) => setDoc(doc(db, 'users', uid), {
      email: `${uid}@ocealgo.test`, name: uid, role: 'staff', status: 'approved', createdAt: 1,
      ...(managerId ? { managerId, managerName: managerId } : {}),
    })
    await Promise.all([mk(O1, U.mgr), mk(O2, U.mgrPlus), mk(O3)])
  }))
  const mgrOf = { [O1]: U.mgr, [O2]: U.mgrPlus }
  const plan = (uid, over = {}) => ({
    uid, name: uid, month: M, managerId: mgrOf[uid] ?? null, status: 'draft',
    rows: [{ key: 'r1', date: '2026-12-02', title: 'Instagram post', duty: 'Instagram post', priority: 'medium' }],
    lines: [{ key: 'instagram-post', title: 'Instagram post', target: 1 }],
    createdAt: 1, ...over,
  })
  const pid = (uid) => `${uid}_${M}`
  const seedPlan = (uid, over) => seed((db) => setDoc(doc(db, 'monthly_plans', pid(uid)), plan(uid, over)))
  const planTask = (assignee, reporter, over = {}) => ({
    title: 'Instagram post', date: '2026-12-02', status: 'todo', priority: 'medium',
    assigneeUid: assignee, assigneeName: assignee, reporterUid: reporter, reporterName: reporter,
    viewerUids: [...new Set([assignee, reporter, ...(mgrOf[assignee] ? [mgrOf[assignee]] : [])])],
    commentCount: 0, createdAt: 1, planId: pid(assignee), planLineKey: 'instagram-post', ...over,
  })

  it('a worker CAN start their own plan as a draft; a Field worker CANNOT', async () => {
    await assertSucceeds(setDoc(doc(asUser(O1), 'monthly_plans', pid(O1)), plan(O1)))
    await assertFails(setDoc(doc(asUser(U.rep), 'monthly_plans', `${U.rep}_${M}`), { ...plan(U.rep), managerId: null }))
  })

  it('a plan CANNOT be started for somebody else, or already approved, or with the wrong manager', async () => {
    await assertFails(setDoc(doc(asUser(O1), 'monthly_plans', pid(O2)), plan(O2)))
    await assertFails(setDoc(doc(asUser(O1), 'monthly_plans', pid(O1)), plan(O1, { status: 'approved' })))
    await assertFails(setDoc(doc(asUser(O1), 'monthly_plans', pid(O1)), plan(O1, { managerId: U.mgrPlus })))
  })

  it('a worker CAN reach their own month before it exists', async () => {
    await assertSucceeds(getDoc(doc(asUser(O1), 'monthly_plans', pid(O1))))
  })

  it('a worker CAN submit, and CANNOT approve their own plan', async () => {
    await seedPlan(O1)
    await assertSucceeds(updateDoc(doc(asUser(O1), 'monthly_plans', pid(O1)), { status: 'submitted', submittedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(O1), 'monthly_plans', pid(O1)), { status: 'approved' }))
  })

  it('a submitted plan is locked to its worker', async () => {
    await seedPlan(O1, { status: 'submitted' })
    await assertFails(updateDoc(doc(asUser(O1), 'monthly_plans', pid(O1)), { rows: [] }))
  })

  it('their own manager CAN approve or send back; another manager CANNOT', async () => {
    await seedPlan(O1, { status: 'submitted' })
    await assertFails(updateDoc(doc(asUser(U.mgrPlus), 'monthly_plans', pid(O1)), { status: 'approved' }))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'monthly_plans', pid(O1)),
      { status: 'returned', returnNote: 'Add the brochure', returnedAt: 2 }))
  })

  it('any manager CAN review the plan of someone with no manager; an admin CAN review anyone\'s', async () => {
    await seedPlan(O3, { status: 'submitted' })
    await assertSucceeds(updateDoc(doc(asUser(U.mgrPlus), 'monthly_plans', pid(O3)), { status: 'approved', approvedAt: 2 }))
    await seedPlan(O2, { status: 'submitted' })
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'monthly_plans', pid(O2)), { status: 'approved', approvedAt: 2 }))
  })

  it('a manager CAN list their team\'s plans, and CANNOT read another manager\'s', async () => {
    await seedPlan(O1); await seedPlan(O2)
    await assertSucceeds(getDocs(query(collection(asUser(U.mgr), 'monthly_plans'), where('managerId', '==', U.mgr))))
    await assertFails(getDoc(doc(asUser(U.mgr), 'monthly_plans', pid(O2))))
  })

  it('approving CAN create the plan\'s tasks; a task CANNOT be forged into an unapproved plan', async () => {
    await seedPlan(O1, { status: 'submitted' })
    await assertFails(setDoc(doc(asUser(U.mgr), 'tasks', 'plan_x_r1'), planTask(O1, O1)))
    await seed((db) => updateDoc(doc(db, 'monthly_plans', pid(O1)), { status: 'approved' }))
    await assertSucceeds(setDoc(doc(asUser(U.mgr), 'tasks', 'plan_x_r1'), planTask(O1, O1)))
  })

  it('a plan task is owned by the worker who planned it, not by the approver', async () => {
    await seedPlan(O1, { status: 'approved' })
    await assertFails(setDoc(doc(asUser(U.mgr), 'tasks', 'plan_x_r2'), planTask(O1, U.mgr)))
  })

  it('a plan task CANNOT point at somebody else\'s plan, or be made by the worker themselves', async () => {
    await seedPlan(O1, { status: 'approved' })
    await assertFails(setDoc(doc(asUser(U.mgr), 'tasks', 't1'), planTask(O3, O3, { planId: pid(O1) })))
    await assertFails(setDoc(doc(asUser(O1), 'tasks', 't2'), planTask(O1, O1)))
  })

  it('the worker CAN submit the month; only the reviewer CAN close it', async () => {
    await seedPlan(O1, { status: 'approved' })
    await assertSucceeds(updateDoc(doc(asUser(O1), 'monthly_plans', pid(O1)), { status: 'month_submitted', monthSubmittedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(O1), 'monthly_plans', pid(O1)), { status: 'closed' }))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'monthly_plans', pid(O1)),
      { status: 'closed', closedAt: 3, achieved: { 'instagram-post': 1 } }))
  })

  it('only an admin CAN reopen a closed month', async () => {
    await seedPlan(O1, { status: 'closed' })
    await assertFails(updateDoc(doc(asUser(U.mgr), 'monthly_plans', pid(O1)), { status: 'approved' }))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'monthly_plans', pid(O1)), { status: 'approved' }))
  })

  it('plan history CANNOT be edited or deleted', async () => {
    await seedPlan(O1)
    const h = doc(asUser(O1), 'monthly_plans', pid(O1), 'history', 'h1')
    await assertSucceeds(setDoc(h, { action: 'submitted', by: O1, byName: O1, at: 2 }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'monthly_plans', pid(O1), 'history', 'h1'), { action: 'x' }))
    await assertFails(deleteDoc(doc(asUser(U.admin), 'monthly_plans', pid(O1), 'history', 'h1')))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Office start/end of day: the same duty_sessions record, no vehicle.
// ─────────────────────────────────────────────────────────────────────────────
describe('office day', () => {
  const O = 'office_day_1'
  beforeEach(() => seed((db) => setDoc(doc(db, 'users', O), {
    email: 'od@ocealgo.test', name: O, role: 'staff', status: 'approved', createdAt: 1,
  })))
  const day = (uid, over = {}) => ({
    uid, name: uid, date: '2026-12-07', kind: 'office', startAt: 1, status: 'active', createdAt: 1,
    odometerStatus: 'no_vehicle', odometerIssueNote: 'Office day', ...over,
  })

  it('an Office worker CAN start their day with no meter reading, and end it with a note', async () => {
    await assertSucceeds(setDoc(doc(asUser(O), 'duty_sessions', 'd1'), day(O)))
    await assertSucceeds(updateDoc(doc(asUser(O), 'duty_sessions', 'd1'),
      { endAt: 2, status: 'closed', endNote: 'Calls with two printers', blockers: '' }))
  })

  it('an office day CAN be ended with an empty note, but not with no note field at all; a field day still CAN', async () => {
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'd1'), day(O)))
    await assertFails(updateDoc(doc(asUser(O), 'duty_sessions', 'd1'), { endAt: 2, status: 'closed' }))
    await assertFails(updateDoc(doc(asUser(O), 'duty_sessions', 'd1'), { endAt: 2, status: 'closed', endNote: 'x'.repeat(2001) }))
    await assertSucceeds(updateDoc(doc(asUser(O), 'duty_sessions', 'd1'), { endAt: 2, status: 'closed', endNote: '' }))
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'f1'), {
      uid: U.rep, name: U.rep, date: '2026-12-07', startAt: 1, status: 'active', createdAt: 1,
      odometerStatus: 'no_vehicle', odometerIssueNote: 'Bus',
    }))
    await assertSucceeds(updateDoc(doc(asUser(U.rep), 'duty_sessions', 'f1'), { endAt: 2, status: 'closed' }))
  })

  it('the note CAN be corrected for a day after ending, by its owner only, and nothing else with it', async () => {
    const endAt = Date.now() - 60_000
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'd1'), day(O, { status: 'closed', endAt, endNote: 'First go' })))
    await assertSucceeds(updateDoc(doc(asUser(O), 'duty_sessions', 'd1'),
      { endNote: 'Second go', blockers: 'Waiting on label proofs', noteEditedAt: Date.now() }))
    await assertFails(updateDoc(doc(asUser(O), 'duty_sessions', 'd1'), { endNote: 'Same', endAt: endAt + 3600_000 }))
    // The note is optional, so clearing it on correction is allowed.
    await assertSucceeds(updateDoc(doc(asUser(O), 'duty_sessions', 'd1'), { endNote: '' }))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'duty_sessions', 'd1'), { endNote: 'Manager wrote this' }))
  })

  it('the note CANNOT be changed more than a day after the day ended', async () => {
    await seed((db) => setDoc(doc(db, 'duty_sessions', 'd1'),
      day(O, { status: 'closed', endAt: Date.now() - 2 * 86400000, endNote: 'Old' })))
    await assertFails(updateDoc(doc(asUser(O), 'duty_sessions', 'd1'), { endNote: 'Rewritten later' }))
  })

  it('nobody CAN start a day for somebody else', async () => {
    await assertFails(setDoc(doc(asUser(O), 'duty_sessions', 'd2'), day(U.rep)))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Appeals against an automatic absence: who may claim, who may answer, and the
// duty day an approval may write.
// ─────────────────────────────────────────────────────────────────────────────
describe('absence appeals', () => {
  const O = 'appeal_office_1' // office staff, reports to manager_1
  const DAY = '2026-12-07'
  const claim = { part: 'whole', startAt: 100 }
  beforeEach(() => seed((db) => setDoc(doc(db, 'users', O), {
    email: 'ao@ocealgo.test', name: O, role: 'staff', status: 'approved', createdAt: 1, managerId: U.mgr,
  })))
  const absence = (uid, over = {}) => ({
    uid, name: uid, role: 'staff', date: DAY, leaveType: 'half_day', status: 'active', autoMarked: true,
    markedAt: 1, markedBy: 'system', markedByName: 'Automatic', auditLog: [], ...over,
  })
  const put = (data, id = 'lv1') => seed((db) => setDoc(doc(db, 'leave_records', id), data))
  const waiting = (uid, over = {}) => put(absence(uid, { status: 'unmark_requested', claim, ...over }))
  const appeal = (over = {}) => ({ status: 'unmark_requested', unmarkRequestedAt: 9, unmarkReason: 'Phone died', claim, auditLog: [], ...over })

  /** The batch an approval writes: the leave answered, and the day it opens. */
  const approve = (by, uid, { day = {}, leave = {}, alone = false } = {}) => {
    const db = asUser(by)
    const batch = writeBatch(db)
    if (!alone) batch.update(doc(db, 'leave_records', 'lv1'), {
      status: 'removed', decision: { part: 'whole', by, byName: by, at: 200, startAt: 100 }, ...leave,
    })
    batch.set(doc(db, 'duty_sessions', 'appeal_lv1'), {
      uid, name: uid, date: DAY, kind: 'office', startAt: 100, status: 'active', createdAt: 200,
      odometerStatus: 'no_vehicle', odometerIssueNote: 'From an approved appeal', fromAppeal: 'lv1', ...day,
    })
    return batch.commit()
  }

  it('the owner CAN appeal with the hours claimed', async () => {
    await put(absence(O))
    await assertSucceeds(updateDoc(doc(asUser(O), 'leave_records', 'lv1'), appeal()))
  })

  it('the owner CANNOT change anything else while appealing', async () => {
    await put(absence(O))
    const mine = doc(asUser(O), 'leave_records', 'lv1')
    for (const extra of [{ date: '2026-12-08' }, { leaveType: 'full_day' }, { autoMarked: false }, { leaveHalf: 'afternoon' },
      { decision: { part: 'whole' } }, { uid: U.rep }, { note: 'x' }])
      await assertFails(updateDoc(mine, appeal(extra)))
  })

  it('the claim has to be a claim', async () => {
    await put(absence(O))
    const mine = doc(asUser(O), 'leave_records', 'lv1')
    for (const bad of [{ part: 'evening', startAt: 1 }, { part: 'whole' }, { part: 'whole', startAt: 5, endAt: 4 }, { part: 'whole', startAt: 1, by: 'me' }])
      await assertFails(updateDoc(mine, appeal({ claim: bad })))
  })

  it('half already approved CANNOT be appealed again', async () => {
    await put(absence(O, { leaveHalf: 'afternoon' }))
    await assertFails(updateDoc(doc(asUser(O), 'leave_records', 'lv1'), appeal()))
  })

  it('nobody CAN approve their own appeal: not the owner, a manager, or an admin', async () => {
    for (const uid of [O, U.mgrPlus, U.admin]) {
      await waiting(uid)
      await assertFails(updateDoc(doc(asUser(uid), 'leave_records', 'lv1'), { status: 'removed' }))
      await assertFails(updateDoc(doc(asUser(uid), 'leave_records', 'lv1'), { status: 'active', leaveHalf: 'afternoon' }))
      await assertFails(approve(uid, uid))
    }
    // Nor skip the appeal and take the absence off directly.
    await put(absence(U.admin))
    await assertFails(updateDoc(doc(asUser(U.admin), 'leave_records', 'lv1'), { status: 'removed' }))
  })

  it('their manager CAN approve an office worker\'s appeal and start their day in one batch', async () => {
    await waiting(O)
    await assertSucceeds(approve(U.mgr, O))
  })

  it('an admin CAN do the same for a sales manager, already finished', async () => {
    await waiting(U.mgr, { role: 'sales_manager' })
    await assertSucceeds(approve(U.admin, U.mgr, { day: { status: 'closed', endAt: 150 } }))
  })

  it('a day CANNOT be written for a field rep, even by an admin', async () => {
    await waiting(U.rep, { role: 'offline_sales' })
    await assertFails(approve(U.admin, U.rep))
  })

  it('somebody else\'s manager CANNOT, nor one manager for another, nor a colleague', async () => {
    await waiting(O)
    await assertFails(approve(U.mgrPlus, O))
    await assertFails(approve(U.rep, O))
    await waiting(U.mgr, { role: 'sales_manager' })
    await assertFails(approve(U.mgrPlus, U.mgr))
  })

  it('the appeal has to be a waiting automatic absence, of that person, on that date', async () => {
    await put(absence(O))
    await assertFails(approve(U.mgr, O))
    await waiting(O, { autoMarked: false })
    await assertFails(approve(U.mgr, O))
    await waiting(U.rep2)
    await assertFails(approve(U.admin, O))
    await waiting(O)
    await assertFails(approve(U.mgr, O, { day: { date: '2026-12-08' } }))
    await assertFails(approve(U.mgr, O, { day: { fromAppeal: 'nothing' } }))
  })

  it('the day CANNOT be written without answering the appeal, or with other hours or a meter reading', async () => {
    await waiting(O)
    await assertFails(approve(U.mgr, O, { alone: true }))
    await assertFails(approve(U.mgr, O, { leave: { status: 'unmark_requested' } }))
    await assertFails(approve(U.mgr, O, { day: { startAt: 50 } }))
    await assertFails(approve(U.mgr, O, { day: { odometerStatus: 'recorded', startOdometerKm: 10, startOdometerPhoto: 'x' } }))
    await assertFails(approve(U.mgr, O, { day: { status: 'closed' } }))
  })

  it('nobody CAN say their own day came from an appeal', async () => {
    await assertFails(setDoc(doc(asUser(O), 'duty_sessions', 'd1'), {
      uid: O, name: O, date: DAY, kind: 'office', startAt: 1, status: 'active', createdAt: 1,
      odometerStatus: 'no_vehicle', odometerIssueNote: 'Office day', fromAppeal: 'lv1',
    }))
  })

  it('the person CAN end the day an appeal started', async () => {
    await waiting(O)
    await approve(U.mgr, O)
    await assertSucceeds(updateDoc(doc(asUser(O), 'duty_sessions', 'appeal_lv1'), { endAt: 300, status: 'closed', endNote: '' }))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Only a task's owner (whoever created it) edits it; links on a task.
// ─────────────────────────────────────────────────────────────────────────────
describe('task ownership and links', () => {
  const O1 = 'own_office_1' // reports to manager_1
  beforeEach(() => seed(async (db) => {
    await setDoc(doc(db, 'users', O1), { email: 'o@ocealgo.test', name: O1, role: 'staff', status: 'approved', createdAt: 1, managerId: U.mgr, managerName: 'manager_1' })
  }))
  const task = (reporter, over = {}) => ({
    title: 'Poster', date: '2026-12-07', status: 'todo', priority: 'medium',
    assigneeUid: O1, assigneeName: O1, reporterUid: reporter, reporterName: reporter,
    viewerUids: [...new Set([O1, reporter, U.mgr])], commentCount: 0, createdAt: 1, ...over,
  })
  const seedTask = (data) => seed((db) => setDoc(doc(db, 'tasks', 't1'), data))

  it('the owner CAN edit; the assignee\'s manager and an admin CANNOT edit somebody else\'s task', async () => {
    await seedTask(task(O1))
    await assertSucceeds(updateDoc(doc(asUser(O1), 'tasks', 't1'), { title: 'Poster v2', updatedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 't1'), { title: 'Manager edit' }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'tasks', 't1'), { title: 'Admin edit' }))
  })

  it('the person a task is for CAN move it when someone else set it, but CANNOT edit it', async () => {
    await seedTask(task(U.mgr))
    await assertSucceeds(updateDoc(doc(asUser(O1), 'tasks', 't1'), { status: 'done', updatedAt: 2, completedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { priority: 'urgent' }))
    await assertSucceeds(setDoc(doc(asUser(O1), 'tasks', 't1', 'comments', 'c1'), { text: 'Done, please check', byUid: O1, byName: O1, at: 2 }))
  })

  it('an admin CAN do the housekeeping: who may see it, and handing it over', async () => {
    await seedTask(task(O1))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'tasks', 't1'), { viewerUids: [O1, U.mgr], updatedAt: 2 }))
  })

  it('anyone on the task CAN add a link; an outsider CANNOT; a link must be a web address', async () => {
    await seedTask(task(O1))
    const link = (by, url, id) => setDoc(doc(asUser(by), 'tasks', 't1', 'links', id), { url, label: 'Draft', byUid: by, byName: by, at: 2 })
    await assertSucceeds(link(O1, 'https://drive.google.com/x', 'l1'))
    await assertSucceeds(link(U.mgr, 'https://canva.com/y', 'l2'))
    await assertFails(link(U.mgrPlus, 'https://canva.com/z', 'l3'))
    await assertFails(link(O1, 'javascript:alert(1)', 'l4'))
  })

  it('logged work CAN be your own, done, with a time; CANNOT be logged for someone else or left undone', async () => {
    const logged = (over = {}) => task(O1, { status: 'done', logged: true, minutes: 30, completedAt: 1, ...over })
    await assertSucceeds(setDoc(doc(asUser(O1), 'tasks', 'lg1'), logged()))
    await assertSucceeds(setDoc(doc(asUser(O1), 'tasks', 'lg2'), (({ minutes, ...rest }) => rest)(logged())))
    await assertFails(setDoc(doc(asUser(O1), 'tasks', 'lg3'), logged({ status: 'todo' })))
    await assertFails(setDoc(doc(asUser(O1), 'tasks', 'lg4'), logged({ minutes: 721 })))
    // A manager cannot write work into somebody's day as if they did it.
    await assertFails(setDoc(doc(asUser(U.mgr), 'tasks', 'lg5'),
      task(U.mgr, { status: 'done', logged: true })))
    // Time spent belongs to logged work only.
    await assertFails(setDoc(doc(asUser(O1), 'tasks', 'lg6'), task(O1, { minutes: 30 })))
  })

  it('a logged task CANNOT be turned into a planned one, or a planned one into logged', async () => {
    await seedTask(task(O1, { status: 'done', logged: true }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1'), { logged: false }))
    await seed((db) => setDoc(doc(db, 'tasks', 't2'), task(O1)))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't2'), { logged: true }))
  })

  it('a link CAN be removed by whoever added it or the task owner, by nobody else', async () => {
    await seedTask(task(U.admin, { viewerUids: [O1, U.admin, U.mgr] }))
    await seed((db) => setDoc(doc(db, 'tasks', 't1', 'links', 'l1'), { url: 'https://x.test', byUid: O1, byName: O1, at: 2 }))
    await assertFails(deleteDoc(doc(asUser(U.mgr), 'tasks', 't1', 'links', 'l1')))
    await assertSucceeds(deleteDoc(doc(asUser(O1), 'tasks', 't1', 'links', 'l1')))
  })

  // The record of a file; the bytes are guarded by storage.rules, covered in
  // tests/e2e/task-files.spec.ts against the Storage emulator.
  const fileRec = (by, id, over = {}) => ({
    name: 'brief.pdf', path: `tasks/t1/${id}/brief.pdf`, size: 2048, contentType: 'application/pdf',
    byUid: by, byName: by, at: 2, ...over,
  })
  const putFile = (by, id, over) => setDoc(doc(asUser(by), 'tasks', 't1', 'files', id), fileRec(by, id, over))

  it('anyone on the task CAN record a file; an outsider CANNOT read or add one', async () => {
    await seedTask(task(O1))
    await assertSucceeds(putFile(O1, 'f1'))
    await assertSucceeds(putFile(U.mgr, 'f2'))
    await assertFails(putFile(U.mgrPlus, 'f3'))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'tasks', 't1', 'files', 'f1')))
    await assertFails(getDoc(doc(asUser(U.mgrPlus), 'tasks', 't1', 'files', 'f1')))
  })

  it('a file record CANNOT point anywhere but its own place, be over 15 MB, carry extra fields, or be edited', async () => {
    await seedTask(task(O1))
    await assertFails(putFile(O1, 'f1', { path: 'tasks/t2/f1/brief.pdf' }))
    await assertFails(putFile(O1, 'f1', { path: 'field/own_office_1/x.jpg' }))
    await assertFails(putFile(O1, 'f1', { path: 'tasks/t1/other/brief.pdf' }))
    await assertFails(putFile(O1, 'f1', { size: 15 * 1024 * 1024 + 1 }))
    await assertFails(putFile(O1, 'f1', { url: 'https://x.test' }))
    await assertFails(setDoc(doc(asUser(O1), 'tasks', 't1', 'files', 'f1'), { ...fileRec(U.mgr, 'f1') }))
    await assertSucceeds(putFile(O1, 'f1'))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 't1', 'files', 'f1'), { name: 'renamed.pdf' }))
  })

  it('a file CAN be removed by whoever added it, the task owner or an admin, by nobody else', async () => {
    await seedTask(task(U.admin2, { viewerUids: [O1, U.admin2, U.mgr] }))
    const seedFile = (id) => seed((db) => setDoc(doc(db, 'tasks', 't1', 'files', id), fileRec(O1, id)))
    await seedFile('f1'); await seedFile('f2'); await seedFile('f3')
    await assertFails(deleteDoc(doc(asUser(U.mgr), 'tasks', 't1', 'files', 'f1')))
    await assertSucceeds(deleteDoc(doc(asUser(O1), 'tasks', 't1', 'files', 'f1')))
    await assertSucceeds(deleteDoc(doc(asUser(U.admin2), 'tasks', 't1', 'files', 'f2')))
    await assertSucceeds(deleteDoc(doc(asUser(U.admin), 'tasks', 't1', 'files', 'f3')))
  })
})

describe('manager log: read-only history', () => {
  const entry = (kind, over = {}) => ({
    uid: U.mgr, name: 'Manoj', date: '2026-12-07', kind, title: 'x', withUids: [U.rep], createdAt: 1, ...over,
  })
  beforeEach(() => seed((db) => setDoc(doc(db, 'manager_activities', 'm1'), entry('meeting'))))

  it('nobody CAN add, edit or delete an entry any more, admins included', async () => {
    await assertFails(setDoc(doc(asUser(U.mgr), 'manager_activities', 'a1'), entry('meeting')))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'manager_activities', 'm1'), { title: 'y', updatedAt: 2 }))
    await assertFails(deleteDoc(doc(asUser(U.mgr), 'manager_activities', 'm1')))
    await assertFails(updateDoc(doc(asUser(U.admin), 'manager_activities', 'm1'), { title: 'y' }))
    await assertFails(setDoc(doc(asUser(U.mgr), 'manager_activity_audit', 'x'), { by: U.mgr, uid: U.mgr, date: '2026-12-07', at: 1 }))
  })

  it('the manager and admins CAN read it; a rep named in it CANNOT', async () => {
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'manager_activities', 'm1')))
    await assertSucceeds(getDoc(doc(asUser(U.admin), 'manager_activities', 'm1')))
    await assertFails(getDoc(doc(asUser(U.rep), 'manager_activities', 'm1')))
  })
})

describe('meetings and days out with a rep, as tasks', () => {
  const O1 = 'office_m1' // reports to manager_1
  beforeEach(() => seed(async (db) => {
    await setDoc(doc(db, 'users', O1), {
      email: 'om1@ocealgo.test', name: O1, role: 'staff', status: 'approved', createdAt: 1, managerId: U.mgr, managerName: U.mgr,
    })
  }))
  const meeting = (over = {}) => ({
    title: 'Team review', date: '2026-12-07', status: 'todo', priority: 'medium',
    assigneeUid: U.mgr, assigneeName: 'Manoj', reporterUid: U.mgr, reporterName: 'Manoj',
    viewerUids: [U.mgr], commentCount: 0, createdAt: 1,
    kind: 'meeting', withUids: [U.rep, O1], withNames: ['Ravi', 'Office'], ...over,
  })
  const put = (by, id, data) => setDoc(doc(asUser(by), 'tasks', id), data)

  it('a manager CAN plan a meeting or record one as done, naming people and a party', async () => {
    await assertSucceeds(put(U.mgr, 'm1', meeting()))
    await assertSucceeds(put(U.mgr, 'm2', meeting({ status: 'done', completedAt: 2, partyId: 'p1', partyName: 'Sri Traders' })))
  })

  it('a day out names exactly one rep', async () => {
    await assertSucceeds(put(U.mgr, 'j1', meeting({ kind: 'joint_field', withUids: [U.rep], withNames: ['Ravi'] })))
    await assertFails(put(U.mgr, 'j2', meeting({ kind: 'joint_field', withUids: [], withNames: [] })))
    await assertFails(put(U.mgr, 'j3', meeting({ kind: 'joint_field' })))
    await assertFails(put(U.mgr, 'j4', meeting({ kind: 'joint_field', withUids: [U.rep], withNames: ['Ravi'], partyId: 'p', partyName: 'x' })))
  })

  it('a meeting is seen by its manager alone: viewers CANNOT include anyone else', async () => {
    await assertFails(put(U.mgr, 'm1', meeting({ viewerUids: [U.mgr, U.rep] })))
    await assertFails(put(U.mgr, 'm1', meeting({ viewerUids: [U.mgr, U.admin] })))
  })

  it('only a sales manager CAN make one, and only for themselves', async () => {
    await assertFails(put(O1, 'm1', meeting({ assigneeUid: O1, reporterUid: O1, viewerUids: [O1] })))
    await assertFails(put(U.mgr, 'm1', meeting({ assigneeUid: O1, viewerUids: [O1] })))
    await assertFails(put(U.mgr, 'm1', meeting({ kind: 'office' })))
  })

  it('an ordinary task CANNOT carry meeting fields', async () => {
    const { kind, ...plain } = meeting({ viewerUids: [U.mgr] })
    await assertFails(put(U.mgr, 't1', plain))
  })

  it('the people named, and the manager\'s colleagues, CANNOT read it; admins CAN', async () => {
    await seed((db) => setDoc(doc(db, 'tasks', 'm1'), meeting()))
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'tasks', 'm1')))
    await assertSucceeds(getDoc(doc(asUser(U.admin), 'tasks', 'm1')))
    await assertFails(getDoc(doc(asUser(O1), 'tasks', 'm1')))
    await assertFails(getDoc(doc(asUser(U.rep), 'tasks', 'm1')))
    await assertFails(getDoc(doc(asUser(U.mgrPlus), 'tasks', 'm1')))
  })

  it('its manager CAN edit and finish it; an admin CANNOT hand it to someone else', async () => {
    await seed((db) => setDoc(doc(db, 'tasks', 'm1'), meeting()))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 'm1'), { title: 'Team review (moved)', updatedAt: 2 }))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 'm1'), { status: 'done', completedAt: 3, updatedAt: 3 }))
    await assertFails(updateDoc(doc(asUser(U.admin), 'tasks', 'm1'),
      { assigneeUid: O1, assigneeName: O1, viewerUids: [O1], updatedAt: 4 }))
  })

  it('a follow-up CAN be made from any task its maker can open (a meeting: only its manager); NOT from one they cannot, or that is not there', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'tasks', 'm1'), meeting())
      await setDoc(doc(db, 'tasks', 'plain'), {
        title: 'x', date: '2026-12-07', status: 'todo', priority: 'medium', assigneeUid: U.mgr, assigneeName: 'M',
        reporterUid: U.mgr, reporterName: 'M', viewerUids: [U.mgr], commentCount: 0, createdAt: 1,
      })
      // Somebody else's work the manager is not on.
      await setDoc(doc(db, 'tasks', 'hidden'), {
        title: 'y', date: '2026-12-07', status: 'todo', priority: 'medium', assigneeUid: 'someone', assigneeName: 'S',
        reporterUid: 'someone', reporterName: 'S', viewerUids: ['someone'], commentCount: 0, createdAt: 1,
      })
    })
    const follow = (over = {}) => ({
      title: 'Send the price list', date: '2026-12-08', status: 'todo', priority: 'medium',
      assigneeUid: O1, assigneeName: O1, reporterUid: U.mgr, reporterName: 'Manoj',
      viewerUids: [O1, U.mgr], commentCount: 0, createdAt: 1, followUpOf: 'm1', ...over,
    })
    await assertSucceeds(put(U.mgr, 'f1', follow()))
    await assertSucceeds(put(U.mgr, 'f2', follow({ followUpOf: 'plain' })))
    await assertFails(put(U.mgr, 'f4', follow({ followUpOf: 'hidden' })))
    await assertFails(put(U.mgr, 'f5', follow({ followUpOf: 'nowhere' })))
    // The meeting is its manager's alone: the rep cannot follow it up.
    await assertFails(put(O1, 'f3', follow({ assigneeUid: O1, reporterUid: O1, viewerUids: [O1, U.mgr] })))
  })
})

describe('sub-tasks and links between tasks', () => {
  const O1 = 'office_s1' // reports to manager_1
  beforeEach(() => seed(async (db) => {
    await setDoc(doc(db, 'users', O1), {
      email: 'os1@ocealgo.test', name: O1, role: 'staff', status: 'approved', createdAt: 1, managerId: U.mgr, managerName: U.mgr,
    })
    const base = { date: '2026-12-07', status: 'todo', priority: 'medium', commentCount: 0, createdAt: 1 }
    await setDoc(doc(db, 'tasks', 'parent'), { ...base, title: 'Launch kit', assigneeUid: O1, assigneeName: O1,
      reporterUid: U.mgr, reporterName: 'M', viewerUids: [O1, U.mgr] })
    await setDoc(doc(db, 'tasks', 'child'), { ...base, title: 'Print run', assigneeUid: O1, assigneeName: O1,
      reporterUid: U.mgr, reporterName: 'M', viewerUids: [O1, U.mgr], parentId: 'parent' })
    await setDoc(doc(db, 'tasks', 'hidden'), { ...base, title: 'Not theirs', assigneeUid: 'someone', assigneeName: 'S',
      reporterUid: 'someone', reporterName: 'S', viewerUids: ['someone'] })
  }))
  const sub = (over = {}) => ({
    title: 'Design the box', date: '2026-12-08', status: 'todo', priority: 'medium',
    assigneeUid: O1, assigneeName: O1, reporterUid: U.mgr, reporterName: 'Manoj',
    viewerUids: [O1, U.mgr], commentCount: 0, createdAt: 1, parentId: 'parent', ...over,
  })
  const put = (by, id, data) => setDoc(doc(asUser(by), 'tasks', id), data)

  it('a sub-task CAN be made under a task its maker can open; NOT under a sub-task (one level), one they cannot open, or nothing', async () => {
    await assertSucceeds(put(U.mgr, 's1', sub()))
    await assertFails(put(U.mgr, 's2', sub({ parentId: 'child' })))
    await assertFails(put(U.mgr, 's3', sub({ parentId: 'hidden' })))
    await assertFails(put(U.mgr, 's4', sub({ parentId: 'nowhere' })))
  })

  it('the counts and links the server keeps CANNOT be written by the app at birth', async () => {
    await assertFails(put(U.mgr, 's5', sub({ subTotal: 9 })))
    await assertFails(put(U.mgr, 's6', sub({ openBlockers: 0 })))
    await assertFails(put(U.mgr, 's7', sub({ relations: [{ id: 'parent', type: 'related' }] })))
  })

  it('the people on a task CAN link it (up to ten); others CANNOT, and nobody writes the server counts', async () => {
    const rel = (n) => ({ relations: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, type: 'related' })), updatedAt: 2 })
    await assertSucceeds(updateDoc(doc(asUser(O1), 'tasks', 'parent'), rel(1)))
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 'parent'), rel(2)))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 'parent'), rel(11)))
    await assertFails(updateDoc(doc(asUser(U.rep), 'tasks', 'parent'), rel(1)))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 'parent'), { subTotal: 3, updatedAt: 2 }))
    await assertFails(updateDoc(doc(asUser(O1), 'tasks', 'parent'), { openBlockers: 0, updatedAt: 2 }))
  })
})

describe('deleting a task', () => {
  const O1 = 'office_d1' // reports to manager_1
  const t = (over = {}) => ({
    title: 'Poster', date: '2026-12-07', status: 'todo', priority: 'medium',
    assigneeUid: O1, assigneeName: O1, reporterUid: U.mgr, reporterName: U.mgr,
    viewerUids: [O1, U.mgr], commentCount: 0, createdAt: 1, ...over,
  })
  beforeEach(() => seed(async (db) => {
    await setDoc(doc(db, 'users', O1), {
      email: 'od1@ocealgo.test', name: O1, role: 'staff', status: 'approved', createdAt: 1, managerId: U.mgr, managerName: U.mgr,
    })
    await setDoc(doc(db, 'tasks', 'open'), t())
    await setDoc(doc(db, 'tasks', 'done'), t({ status: 'done', completedAt: 2 }))
    await setDoc(doc(db, 'tasks', 'closed'), t({ status: 'closed', completedAt: 2, closedAt: 3, closedByUid: U.mgr, closedByName: U.mgr }))
  }))

  it('whoever set it CAN delete it, open or done', async () => {
    await assertSucceeds(deleteDoc(doc(asUser(U.mgr), 'tasks', 'open')))
    await assertSucceeds(deleteDoc(doc(asUser(U.mgr), 'tasks', 'done')))
  })

  it('whoever set it CANNOT delete it once closed; an admin CAN', async () => {
    await assertFails(deleteDoc(doc(asUser(U.mgr), 'tasks', 'closed')))
    await assertSucceeds(deleteDoc(doc(asUser(U.admin), 'tasks', 'closed')))
  })

  it('the person it is for CANNOT delete it, nor can another manager', async () => {
    await assertFails(deleteDoc(doc(asUser(O1), 'tasks', 'open')))
    await assertFails(deleteDoc(doc(asUser(U.mgrPlus), 'tasks', 'open')))
  })
})

describe('a manager asking an admin: a request, not an order', () => {
  const O1 = 'office_r1' // reports to manager_1
  const ask = (over = {}) => ({
    title: 'Approve the new rate card', date: '2026-12-07', status: 'todo', priority: 'medium',
    assigneeUid: U.admin, assigneeName: 'Admin', reporterUid: U.mgr, reporterName: 'Manoj',
    viewerUids: [U.admin, U.mgr], commentCount: 0, createdAt: 1, request: 'pending', ...over,
  })
  const put = (by, id, data) => setDoc(doc(asUser(by), 'tasks', id), data)
  const upd = (by, id, data) => updateDoc(doc(asUser(by), 'tasks', id), data)
  beforeEach(() => seed(async (db) => {
    await setDoc(doc(db, 'users', O1), {
      email: 'or1@ocealgo.test', name: O1, role: 'staff', status: 'approved', createdAt: 1, managerId: U.mgr, managerName: U.mgr,
    })
    await setDoc(doc(db, 'tasks', 'pending'), ask())
    await setDoc(doc(db, 'tasks', 'accepted'), ask({ request: 'accepted', requestAt: 2 }))
    await setDoc(doc(db, 'tasks', 'declined'), ask({ request: 'declined', requestAt: 2, requestNote: 'Not this month' }))
  }))

  it('a manager CAN ask an admin or a super admin, with an optional needed-by day', async () => {
    await assertSucceeds(put(U.mgr, 'r1', ask()))
    await assertSucceeds(put(U.mgr, 'r2', ask({ neededBy: '2026-12-10' })))
    await assertSucceeds(put(U.mgr, 'r3', ask({ assigneeUid: U.sa, assigneeName: 'Super', viewerUids: [U.sa, U.mgr] })))
  })

  it('a manager CANNOT ask staff or a rep, nor send it already answered, nor with a target date', async () => {
    await assertFails(put(U.mgr, 'r1', ask({ assigneeUid: O1, assigneeName: O1, viewerUids: [O1, U.mgr] })))
    await assertFails(put(U.mgr, 'r2', ask({ request: 'accepted' })))
    await assertFails(put(U.mgr, 'r3', ask({ targetDate: '2026-12-09' })))
    await assertFails(put(U.mgr, 'r4', ask({ neededBy: 'soon' })))
    await assertFails(put(U.mgr, 'r5', ask({ status: 'in_progress' })))
  })

  it('only a sales manager CAN ask; staff and admins CANNOT', async () => {
    await assertFails(put(O1, 'r1', ask({ reporterUid: O1, reporterName: O1, viewerUids: [U.admin, O1] })))
    await assertFails(put(U.admin2, 'r2', ask({ reporterUid: U.admin2, viewerUids: [U.admin, U.admin2] })))
  })

  it('a plain task CANNOT carry request fields', async () => {
    const { request, ...plain } = ask({ assigneeUid: O1, assigneeName: O1, viewerUids: [O1, U.mgr] })
    await assertSucceeds(put(U.mgr, 'p1', plain))
    await assertFails(put(U.mgr, 'p2', { ...plain, neededBy: '2026-12-10' }))
  })

  it('the admin asked CAN accept, or decline with a reason; a reason is needed', async () => {
    await assertSucceeds(upd(U.admin, 'pending', { request: 'accepted', requestAt: 3, updatedAt: 3 }))
  })
  it('declining needs a reason', async () => {
    await assertFails(upd(U.admin, 'pending', { request: 'declined', requestAt: 3, updatedAt: 3 }))
    await assertFails(upd(U.admin, 'pending', { request: 'declined', requestNote: '', requestAt: 3, updatedAt: 3 }))
    await assertSucceeds(upd(U.admin, 'pending', { request: 'declined', requestNote: 'Not this month', requestAt: 3, updatedAt: 3 }))
  })

  it('another admin CANNOT answer it; the manager CANNOT accept it for them', async () => {
    await assertFails(upd(U.admin2, 'pending', { request: 'accepted', requestAt: 3, updatedAt: 3 }))
    await assertFails(upd(U.mgr, 'pending', { request: 'accepted', requestAt: 3, updatedAt: 3 }))
  })

  it('the manager CAN withdraw it while pending, not after an answer', async () => {
    await assertSucceeds(upd(U.mgr, 'pending', { request: 'withdrawn', requestAt: 3, updatedAt: 3 }))
    await assertFails(upd(U.mgr, 'accepted', { request: 'withdrawn', requestAt: 3, updatedAt: 3 }))
    await assertFails(upd(U.admin, 'declined', { request: 'accepted', requestAt: 3, updatedAt: 3 }))
  })

  it('the manager CANNOT edit or delete it', async () => {
    await assertFails(upd(U.mgr, 'pending', { title: 'Changed', updatedAt: 3 }))
    await assertFails(upd(U.mgr, 'accepted', { priority: 'urgent', updatedAt: 3 }))
    await assertFails(deleteDoc(doc(asUser(U.mgr), 'tasks', 'pending')))
  })

  it('the admin CANNOT work on a pending or declined request', async () => {
    await assertFails(upd(U.admin, 'pending', { status: 'in_progress', updatedAt: 3 }))
    await assertFails(upd(U.admin, 'declined', { status: 'in_progress', updatedAt: 3 }))
    await assertFails(upd(U.admin, 'pending', { spentMins: 30, updatedAt: 3 }))
  })

  it('once accepted, the admin CAN move it and edit it', async () => {
    await assertSucceeds(upd(U.admin, 'accepted', { status: 'in_progress', updatedAt: 3 }))
    await assertSucceeds(upd(U.admin, 'accepted', { title: 'Rate card v2', targetDate: '2026-12-12', updatedAt: 4 }))
  })

  it('both sides CAN read it', async () => {
    await assertSucceeds(getDoc(doc(asUser(U.mgr), 'tasks', 'pending')))
    await assertSucceeds(getDoc(doc(asUser(U.admin), 'tasks', 'pending')))
    await assertFails(getDoc(doc(asUser(O1), 'tasks', 'pending')))
  })
})

describe('a mention in a comment brings someone onto a task', () => {
  const O1 = 'office_b1'   // reports to manager_1
  const O2 = 'office_b2'   // nobody's
  const O3 = 'office_b3'   // reports to manager_2
  const base = {
    title: 'Poster', date: '2026-12-07', status: 'todo', priority: 'medium',
    assigneeUid: O1, assigneeName: O1, reporterUid: U.mgr, reporterName: U.mgr,
    viewerUids: [O1, U.mgr], commentCount: 2, createdAt: 1,
  }
  const bring = (by, id, added, viewers, count = 3) =>
    updateDoc(doc(asUser(by), 'tasks', id), { commentCount: count, addedUids: added, viewerUids: viewers, updatedAt: 5 })
  beforeEach(() => seed(async (db) => {
    const u = (id, extra = {}) => setDoc(doc(db, 'users', id), {
      email: `${id}@ocealgo.test`, name: id, role: 'staff', status: 'approved', createdAt: 1, ...extra })
    await u(O1, { managerId: U.mgr, managerName: U.mgr })
    await u(O2)
    await u(O3, { managerId: U.mgrPlus, managerName: U.mgrPlus })
    await setDoc(doc(db, 'tasks', 't'), base)
    await setDoc(doc(db, 'tasks', 'shared'), { ...base, addedUids: [O2], viewerUids: [O1, U.mgr, O2] })
    await setDoc(doc(db, 'tasks', 'm'), {
      ...base, assigneeUid: U.mgr, viewerUids: [U.mgr], kind: 'meeting', withUids: [], withNames: [] })
  }))

  it('a manager CAN bring in an admin or someone with no manager, and they can then read it', async () => {
    await assertSucceeds(bring(U.mgr, 't', [U.admin, O2], [O1, U.mgr, U.admin, O2]))
    await assertSucceeds(getDoc(doc(asUser(O2), 'tasks', 't')))
  })

  it('a manager CANNOT bring in another manager, their people, or field staff', async () => {
    await assertFails(bring(U.mgr, 't', [U.mgrPlus], [O1, U.mgr, U.mgrPlus]))
    await assertFails(bring(U.mgr, 't', [O3], [O1, U.mgr, O3]))
    await assertFails(bring(U.mgr, 't', [U.rep], [O1, U.mgr, U.rep]))
  })

  it('office staff on the task CAN bring someone in', async () => {
    await assertSucceeds(bring(O1, 't', [O3], [O1, U.mgr, O3]))
  })

  it('the comment count goes up by one, and viewers match exactly', async () => {
    await assertFails(bring(U.mgr, 't', [O2], [O1, U.mgr, O2], 2))
    await assertFails(bring(U.mgr, 't', [O2], [O1, U.mgr]))
    await assertFails(bring(U.mgr, 't', [O2], [O1, U.mgr, O2, O3]))
  })

  it('at most three at once; earlier ones stay; nobody already on it', async () => {
    await assertFails(bring(O1, 't', [O2, O3, U.admin, U.admin2], [O1, U.mgr, O2, O3, U.admin, U.admin2]))
    await assertSucceeds(bring(O1, 'shared', [O2, O3], [O1, U.mgr, O2, O3]))
    await assertFails(bring(O1, 'shared', [O3], [O1, U.mgr, O3]))
    await assertFails(bring(O1, 't', [U.mgr], [O1, U.mgr]))
  })

  it('someone not on the task CANNOT bring anyone in', async () => {
    await assertFails(bring(O3, 't', [O2], [O1, U.mgr, O2]))
  })

  it('a meeting CANNOT take anyone in', async () => {
    await assertFails(bring(U.mgr, 'm', [O2], [U.mgr, O2]))
  })

  it('a task CANNOT be born with people added', async () => {
    await assertFails(setDoc(doc(asUser(U.mgr), 'tasks', 'n'), { ...base, commentCount: 0, addedUids: [O2], viewerUids: [O1, U.mgr, O2] }))
  })

  it('whoever set it still edits and reassigns it, keeping those added', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.mgr), 'tasks', 'shared'), { title: 'Poster v2', updatedAt: 6 }))
    await assertFails(updateDoc(doc(asUser(U.mgr), 'tasks', 'shared'), { viewerUids: [O1, U.mgr], updatedAt: 6 }))
  })

  it('someone added CAN comment on it, and CANNOT move it', async () => {
    await assertSucceeds(setDoc(doc(asUser(O2), 'tasks', 'shared', 'comments', 'c1'), { text: 'On it', byUid: O2, byName: O2, at: 1 }))
    await assertFails(updateDoc(doc(asUser(O2), 'tasks', 'shared'), { status: 'in_progress', updatedAt: 6 }))
  })
})

// An accountant is an office Staff account with one switch an admin turned on
// in Users: permissions.view_leave. It opens the register's two team-wide
// reads and not a single write.
describe('an office Staff account reading the attendance register', () => {
  const ACC = 'accountant_1'   // office staff, register switched on
  const PLAIN = 'office_1'     // office staff, no switch
  const FIELD = 'field_sw'     // field staff holding the same map by accident

  const leave = (uid, over = {}) => ({
    uid, name: uid, role: 'offline_sales', date: '2026-08-01',
    leaveType: 'full_day', status: 'pending_approval',
    markedAt: 1, markedBy: uid, markedByName: uid, ...over,
  })
  const duty = (uid, over = {}) => ({
    uid, name: uid, date: '2026-08-01', startAt: 1000, startOdometerKm: 12000,
    startOdometerPhoto: `field/${uid}/s1/start.jpg`, status: 'active', createdAt: 1000, ...over,
  })

  beforeEach(() => seed(async (db) => {
    const mk = (uid, role, permissions) => setDoc(doc(db, 'users', uid), {
      email: `${uid}@ocealgo.test`, name: uid, role, status: 'approved', createdAt: 1,
      ...(permissions ? { permissions } : {}),
    })
    await Promise.all([
      mk(ACC, 'staff', { view_leave: true }),
      mk(PLAIN, 'staff'),
      mk(FIELD, 'offline_sales', { view_leave: true }),
      setDoc(doc(db, 'leave_records', 'lv1'), leave(U.rep)),
      setDoc(doc(db, 'leave_records', 'lv_mgr'), leave(U.mgr, { role: 'sales_manager', status: 'active' })),
      setDoc(doc(db, 'duty_sessions', 'd1'), duty(U.rep)),
      setDoc(doc(db, 'duty_sessions', 'd_mgr'), duty(U.mgr)),
      setDoc(doc(db, 'holidays', 'h1'), { date: '2026-08-15', name: 'Independence Day' }),
    ])
  }))

  it('with the switch on CAN read the whole month of duty days, as the register asks for them', async () => {
    await assertSucceeds(getDocs(query(collection(asUser(ACC), 'duty_sessions'),
      where('date', '>=', '2026-08-01'), where('date', '<=', '2026-08-31'))))
  })

  it("with the switch on CAN read everyone's leave, a manager's included", async () => {
    await assertSucceeds(getDocs(collection(asUser(ACC), 'leave_records')))
    await assertSucceeds(getDoc(doc(asUser(ACC), 'leave_records', 'lv_mgr')))
  })

  it('with the switch on CAN read the holidays and the people', async () => {
    await assertSucceeds(getDocs(collection(asUser(ACC), 'holidays')))
    await assertSucceeds(getDocs(collection(asUser(ACC), 'users')))
  })

  it("without the switch CANNOT read anyone else's duty days or leave", async () => {
    await assertFails(getDoc(doc(asUser(PLAIN), 'duty_sessions', 'd1')))
    await assertFails(getDoc(doc(asUser(PLAIN), 'leave_records', 'lv1')))
    await assertFails(getDocs(collection(asUser(PLAIN), 'leave_records')))
  })

  it('a switch set to false is the same as none', async () => {
    await seed((db) => updateDoc(doc(db, 'users', ACC), { permissions: { view_leave: false } }))
    await assertFails(getDoc(doc(asUser(ACC), 'duty_sessions', 'd1')))
    await assertFails(getDoc(doc(asUser(ACC), 'leave_records', 'lv1')))
  })

  it('the switch means nothing on a field account', async () => {
    await assertFails(getDoc(doc(asUser(FIELD), 'duty_sessions', 'd1')))
    await assertFails(getDoc(doc(asUser(FIELD), 'leave_records', 'lv1')))
  })

  it('the switch means nothing once the account is deactivated', async () => {
    await seed((db) => updateDoc(doc(db, 'users', ACC), { status: 'deactivated' }))
    await assertFails(getDoc(doc(asUser(ACC), 'duty_sessions', 'd1')))
    await assertFails(getDoc(doc(asUser(ACC), 'leave_records', 'lv1')))
  })

  it('CANNOT approve, reject, remove or delete leave', async () => {
    const lv = doc(asUser(ACC), 'leave_records', 'lv1')
    await assertFails(updateDoc(lv, { status: 'active' }))
    await assertFails(updateDoc(lv, { status: 'rejected' }))
    await assertFails(updateDoc(doc(asUser(ACC), 'leave_records', 'lv_mgr'), { status: 'removed' }))
    await assertFails(deleteDoc(lv))
  })

  it('CANNOT mark leave for somebody else', async () => {
    await assertFails(setDoc(doc(asUser(ACC), 'leave_records', 'lv_new'), leave(U.rep2, { status: 'active' })))
  })

  it('CANNOT declare, change or delete a holiday', async () => {
    await assertFails(setDoc(doc(asUser(ACC), 'holidays', 'h2'), { date: '2026-08-20', name: 'Made up' }))
    await assertFails(updateDoc(doc(asUser(ACC), 'holidays', 'h1'), { name: 'Renamed' }))
    await assertFails(deleteDoc(doc(asUser(ACC), 'holidays', 'h1')))
  })

  it("CANNOT change or delete anyone's duty day", async () => {
    await assertFails(updateDoc(doc(asUser(ACC), 'duty_sessions', 'd1'), { status: 'closed', endAt: 5000 }))
    await assertFails(deleteDoc(doc(asUser(ACC), 'duty_sessions', 'd1')))
  })

  it('CANNOT decide an absence appeal', async () => {
    await seed((db) => setDoc(doc(db, 'leave_records', 'lv_ap'),
      leave(U.rep, { autoMarked: true, status: 'unmark_requested', unmarkReason: 'Phone died' })))
    await assertFails(updateDoc(doc(asUser(ACC), 'leave_records', 'lv_ap'), { status: 'removed' }))
    await assertFails(updateDoc(doc(asUser(ACC), 'leave_records', 'lv_ap'), { status: 'active' }))
  })

  it('CANNOT switch the register on for themselves or a colleague', async () => {
    await assertFails(updateDoc(doc(asUser(PLAIN), 'users', PLAIN), { permissions: { view_leave: true } }))
    await assertFails(updateDoc(doc(asUser(ACC), 'users', PLAIN), { permissions: { view_leave: true } }))
  })

  it('an admin CAN switch it on, and off again', async () => {
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', PLAIN), { permissions: { view_leave: true } }))
    await assertSucceeds(getDoc(doc(asUser(PLAIN), 'duty_sessions', 'd1')))
    await assertSucceeds(updateDoc(doc(asUser(U.admin), 'users', PLAIN), { permissions: { view_leave: false } }))
    await assertFails(getDoc(doc(asUser(PLAIN), 'duty_sessions', 'd1')))
  })

  // ── the second switch: salaries ──────────────────────────────────────────
  const PAY = 'accountant_pay'   // office staff with only the pay switch
  const salary = (uid, adminOnly = false) =>
    ({ uid, adminOnly, steps: [{ from: '2027-01', monthly: 26000, by: U.sa, byName: 'S', at: 1 }] })
  const payMonth = (uid, over = {}) => ({
    uid, name: 'X', month: '2026-01', adminOnly: false, monthly: 26000, daysInMonth: 31, employedDays: 31, base: 26000,
    lop: 0, lines: [], deduction: 0, net: 26000, nothing: false,
    lockedAt: 1, lockedBy: U.admin, lockedByName: 'A', ...over,
  })
  const withPay = () => seed(async (db) => {
    await setDoc(doc(db, 'users', PAY), {
      email: 'pay@ocealgo.test', name: PAY, role: 'staff', status: 'approved', createdAt: 1,
      permissions: { view_pay: true },
    })
    for (const [uid, only] of [[U.rep, false], [U.mgr, false], [U.admin, true]]) {
      await setDoc(doc(db, 'salaries', uid), salary(uid, only))
      await setDoc(doc(db, 'pay_months', `2026-01_${uid}`), payMonth(uid, { adminOnly: only }))
    }
  })
  const listed = (uid, name, ...by) => getDocs(query(collection(asUser(uid), name), ...by))

  it('with the pay switch CAN read the salaries and locked months of staff and managers', async () => {
    await withPay()
    await assertSucceeds(listed(PAY, 'salaries', where('adminOnly', '==', false)))
    await assertSucceeds(listed(PAY, 'pay_months', where('adminOnly', '==', false), where('month', '==', '2026-01')))
    await assertSucceeds(getDoc(doc(asUser(PAY), 'salaries', U.mgr)))
    await assertSucceeds(getDoc(doc(asUser(PAY), 'pay_months', `2026-01_${U.rep}`)))
  })

  it("with the pay switch CANNOT read an admin's salary or month, nor list everything", async () => {
    await withPay()
    await assertFails(getDoc(doc(asUser(PAY), 'salaries', U.admin)))
    await assertFails(getDoc(doc(asUser(PAY), 'pay_months', `2026-01_${U.admin}`)))
    await assertFails(listed(PAY, 'salaries'))
    await assertFails(listed(PAY, 'pay_months'))
  })

  it('with the pay switch CAN read the duty days and leave the pay is worked out from', async () => {
    await withPay()
    await assertSucceeds(getDocs(collection(asUser(PAY), 'leave_records')))
    await assertSucceeds(getDoc(doc(asUser(PAY), 'duty_sessions', 'd1')))
  })

  it('with the pay switch CANNOT set a salary, lock a month or unlock one', async () => {
    await withPay()
    await assertFails(setDoc(doc(asUser(PAY), 'salaries', U.rep2), salary(U.rep2)))
    await assertFails(setDoc(doc(asUser(PAY), 'salaries', U.rep), salary(U.rep)))
    await assertFails(setDoc(doc(asUser(PAY), 'salaries', PAY), salary(PAY)))
    await assertFails(setDoc(doc(asUser(PAY), 'pay_months', `2026-01_${U.rep2}`),
      payMonth(U.rep2, { lockedBy: PAY })))
    await assertFails(deleteDoc(doc(asUser(PAY), 'pay_months', `2026-01_${U.rep}`)))
    await assertFails(deleteDoc(doc(asUser(PAY), 'salaries', U.rep)))
  })

  it('the register switch alone does NOT open the salaries', async () => {
    await withPay()
    await assertFails(listed(ACC, 'salaries', where('adminOnly', '==', false)))
    await assertFails(getDoc(doc(asUser(ACC), 'salaries', U.rep)))
    await assertFails(listed(ACC, 'pay_months', where('adminOnly', '==', false)))
  })

  it('the pay switch means nothing on a field account, a manager, or once deactivated', async () => {
    await withPay()
    await seed(async (db) => {
      await updateDoc(doc(db, 'users', FIELD), { permissions: { view_pay: true } })
      await updateDoc(doc(db, 'users', U.mgrPlus), { 'permissions.view_pay': true })
    })
    for (const who of [FIELD, U.mgrPlus]) {
      await assertFails(listed(who, 'salaries', where('adminOnly', '==', false)))
      await assertFails(getDoc(doc(asUser(who), 'salaries', U.rep)))
    }
    await seed((db) => updateDoc(doc(db, 'users', PAY), { status: 'deactivated' }))
    await assertFails(listed(PAY, 'salaries', where('adminOnly', '==', false)))
  })

  it('the switch opens nothing else: not expenses, visits or the location trace', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'expense_reports', 'er1'), { userId: U.rep, status: 'draft' })
      await setDoc(doc(db, 'outlet_visits', 'v1'), { uid: U.rep, status: 'open' })
      await setDoc(doc(db, 'location_pings', 'p1'), { uid: U.rep, at: 1 })
    })
    await assertFails(getDoc(doc(asUser(ACC), 'expense_reports', 'er1')))
    await assertFails(getDoc(doc(asUser(ACC), 'outlet_visits', 'v1')))
    await assertFails(getDoc(doc(asUser(ACC), 'location_pings', 'p1')))
  })
})
