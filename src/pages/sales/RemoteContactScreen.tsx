import { useState, useEffect } from 'react'
import { collection, addDoc, doc, updateDoc, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import {
  AppUser, DutySession, Party, Product, RemoteContact, UnifiedAllocation,
  OrderChannel, ORDER_CHANNEL_LABEL,
  VisitOutcomeCategory, VISIT_OUTCOME_LABEL, VISIT_OUTCOME_REASONS, NO_ORDER_CATEGORIES,
  CallResult, NOT_REACHED_LABEL, callResultLabel, callOutcomeText,
  LEAD_NOT_INTERESTED_REASONS, Lead, normalizePhone,
} from '../../types'
import { useTheme } from '../../context/ThemeContext'
import CustomSelect from '../../components/CustomSelect'
import DateInput from '../../components/DateInput'
import QuickAddParty from '../../components/QuickAddParty'
import { bookAllocation, cancelAllocation } from '../../data/bookAllocation'
import { ensureLead, findLead, myLeadsQuery, recordCallOnLead, convertLead, NewLead } from '../../data/leads'
import OrderForm, { OrderLine, OrderTerms } from './OrderForm'
import { supplierOptions, defaultSupplierId } from '../../data/supplierOptions'
import {
  PageHeader, Eyebrow, ChipGroup, GhostButton, PrimaryButton, EmptyState, Field, Note, inputStyle,
} from '../../components/ui'
import { localDateStr } from '../../utils/date'

interface Props {
  appUser: AppUser
  session: DutySession
  onBack: () => void
  /** Open straight on this lead or shop: the call a call-back task asks for. */
  start?: { leadId?: string; partyId?: string }
}

/** Every way of reaching a shop except going to it. */
const CHANNELS: Exclude<OrderChannel, 'field_visit'>[] = ['phone', 'whatsapp', 'email', 'office']

/** The first question: were they reached at all. */
type Reach = 'reached' | 'no_answer' | 'busy' | 'wrong_number'
/** The second, once they were. */
type Outcome = 'ordered' | 'interested' | 'not_interested' | 'not_a_fit'

/**
 * Logging a call or a message: to a shop in Network, or to a lead, a number
 * that is not a shop yet.
 *
 * This is not a visit and is deliberately not shaped like one. A visit is a
 * place you stood, evidenced by a position, a distance from the shop's pin and
 * a punch in and out. A contact is a conversation, evidenced by nothing at all
 * beyond the caller's word — so it takes no location, has no duration, cannot
 * be geofenced, and is never counted as coverage anywhere.
 *
 * What it is for is the half of the work that used to vanish. Most calls to a
 * new number go nowhere, and the one in ten that leads somewhere only shows
 * up if the other nine were written down too: so every call is logged, the
 * ones nobody answered included, as reached or not and then what came of it.
 *
 * A lead that orders is added to Network on the spot, as a prospect like any
 * shop added in the field, and the order is booked against it.
 */
export default function RemoteContactScreen({ appUser, session, onBack, start }: Props) {
  const { t } = useTheme()

  const [parties, setParties] = useState<Party[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [leads, setLeads] = useState<Lead[]>([])
  const [today, setToday] = useState<RemoteContact[]>([])
  const [allocations, setAllocations] = useState<UnifiedAllocation[]>([])

  const [search, setSearch] = useState('')

  // Who the call is to. A shop (party), a lead already on file (lead), or a
  // new number not saved yet (draft): a lead is only made once something is
  // saved against it. A lead that becomes a shop in this call has both.
  const [party, setParty] = useState<Party | null>(null)
  const [lead, setLead] = useState<Lead | null>(null)
  const [draft, setDraft] = useState<NewLead | null>(null)
  const [mode, setMode] = useState<'pick' | 'new_lead' | 'log' | 'add_to_network'>('pick')

  // The new-number form.
  const [newName, setNewName] = useState('')
  const [newPhone, setNewPhone] = useState('')
  const [newArea, setNewArea] = useState('')
  const [found, setFound] = useState<Lead | null>(null)
  const [looking, setLooking] = useState(false)

  const [channel, setChannel] = useState<Exclude<OrderChannel, 'field_visit'>>('phone')
  const [reach, setReach] = useState<Reach | ''>('')
  const [outcome, setOutcome] = useState<Outcome | ''>('')
  const [contactPerson, setContactPerson] = useState('')
  const [followUpDate, setFollowUpDate] = useState('')
  const [category, setCategory] = useState<VisitOutcomeCategory | ''>('')
  const [reason, setReason] = useState('')
  const [remarks, setRemarks] = useState('')

  // The order, if one came of it. Same questions the shop floor asks.
  const [orderOpen, setOrderOpen] = useState(false)
  const [orderSourceId, setOrderSourceId] = useState('')
  const [placedIds, setPlacedIds] = useState<string[]>([])

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const u1 = onSnapshot(collection(db, 'parties'), s =>
      setParties(s.docs.map(d => ({ id: d.id, ...d.data() } as Party))))
    const u2 = onSnapshot(collection(db, 'products'), s =>
      setProducts(s.docs.map(d => ({ id: d.id, ...d.data() } as Product)).filter(p => p.active)))
    const u3 = onSnapshot(myLeadsQuery(appUser), s =>
      setLeads(s.docs.map(d => ({ id: d.id, ...d.data() } as Lead))))
    return () => { u1(); u2(); u3() }
  }, [appUser])

  // Everything logged against this day, so a caller can see their own round.
  useEffect(() => {
    if (!session.id) return
    const q = query(
      collection(db, 'remote_contacts'),
      where('uid', '==', appUser.uid),
      where('sessionId', '==', session.id),
    )
    return onSnapshot(q, snap =>
      setToday(snap.docs.map(d => ({ id: d.id, ...d.data() } as RemoteContact))
        .sort((a, b) => b.at - a.at)))
  }, [session.id, appUser.uid])

  useEffect(() => {
    if (!party?.id) { setAllocations([]); return }
    const q = query(collection(db, 'allocations_v2'), where('partyId', '==', party.id))
    return onSnapshot(q, snap =>
      setAllocations(snap.docs.map(d => ({ id: d.id, ...d.data() } as UnifiedAllocation))))
  }, [party?.id])

  // Opened from a call-back task: go straight to that lead or shop, once the
  // shops are in (a lead that became a shop is called as the shop).
  const [started, setStarted] = useState(false)
  useEffect(() => {
    if (started || !start || parties.length === 0) return
    setStarted(true)
    if (start.partyId) {
      const p = parties.find(x => x.id === start.partyId)
      if (p) pickParty(p)
      return
    }
    if (start.leadId) {
      findLead(start.leadId)
        .then(l => { if (l) pickLead(l) })
        .catch(e => console.error('[RemoteContact] could not open the lead', e))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, parties, started])

  // The new-number form looks the number up as soon as it is a whole one:
  // a shop with that number, or a lead somebody already made for it.
  const phoneDigits = normalizePhone(newPhone)
  const shopWithPhone = phoneDigits
    ? parties.find(p => normalizePhone(p.phone ?? '') === phoneDigits) ?? null
    : null
  useEffect(() => {
    setFound(null)
    if (!phoneDigits || mode !== 'new_lead') return
    let live = true
    setLooking(true)
    findLead(phoneDigits)
      .then(l => { if (live) setFound(l) })
      .catch(e => console.error('[RemoteContact] lead lookup failed', e))
      .finally(() => { if (live) setLooking(false) })
    return () => { live = false }
  }, [phoneDigits, mode])

  const isLead = !!(lead || draft)
  const who = party?.name ?? lead?.name ?? draft?.name ?? ''

  const supplyChoices = supplierOptions(parties, party, allocations)
  const orderSource = orderSourceId
    ? parties.find(p => p.id === orderSourceId) ?? null
    : null
  const placed = allocations
    .filter(a => placedIds.includes(a.id!) && a.status !== 'cancelled')
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))

  const result: CallResult | null =
    reach === '' ? null : reach !== 'reached' ? reach : outcome === '' ? null : outcome

  const reasons = category ? VISIT_OUTCOME_REASONS[category] : []
  const todayStr = localDateStr()

  const blocker = !reach ? 'Say whether you reached them.'
    : reach === 'reached' && !outcome ? 'Say what came of it.'
    : outcome === 'ordered' && !party ? 'Add them to Network first, then book the order.'
    : outcome === 'ordered' && placed.length === 0 ? 'Book the order they placed.'
    : outcome !== 'ordered' && placed.length > 0 ? 'Remove the orders above, or pick Ordered.'
    : outcome === 'interested' && !followUpDate ? 'Pick the day to call them back.'
    : outcome === 'interested' && followUpDate < todayStr ? 'The call-back day cannot be in the past.'
    : outcome === 'not_interested' && !isLead && !category ? 'Pick why there was no order.'
    : outcome === 'not_interested' && !reason ? 'Pick the reason.'
    : null

  async function bookLine(line: OrderLine, terms: OrderTerms): Promise<string> {
    if (!party) throw new Error('Add them to Network first.')
    return bookAllocation({
      party, product: line.product, packets: line.packets,
      supplier: orderSource,
      pricePerPacket: line.pricePerPacket,
      paymentType: terms.paymentType,
      plannedDate: terms.plannedDate,
      creditDueDate: terms.creditDueDate,
      notes: `Taken ${ORDER_CHANNEL_LABEL[channel].toLowerCase()}`,
      by: appUser,
      packetsPerCarton: line.product.unitsPerCarton || 1,
      channel,
    })
  }

  async function removeOrder(a: UnifiedAllocation) {
    setBusy(true); setError(null)
    try {
      await cancelAllocation({
        id: a.id!, productId: a.productId, packets: a.packets,
        fromType: a.fromType, lockedAtCreation: a.lockedAtCreation,
      })
      setPlacedIds(ids => ids.filter(x => x !== a.id))
    } catch (e: any) {
      console.error('[RemoteContact] could not remove the order', e)
      setError(e?.message || 'Could not remove the order.')
    } finally { setBusy(false) }
  }

  /** The lead just became a shop: note it on the lead and carry on with the order. */
  async function addedToNetwork(p: Party) {
    setBusy(true); setError(null)
    try {
      const l = lead ?? (draft ? await ensureLead(draft, appUser) : null)
      if (l) { await convertLead(l, p.id!, p.name); setLead({ ...l, status: 'converted', partyId: p.id, partyName: p.name }) }
      setDraft(null)
      setParty(p)
      setMode('log')
      // A shop this new has no history to pick a supplier from; the default
      // is worked out from the shop alone.
      setOrderSourceId(defaultSupplierId(p, []))
      setOrderOpen(true)
    } catch (e: any) {
      console.error('[RemoteContact] could not mark the lead as a shop', e)
      setError(e?.message || 'The shop was added, but the lead could not be updated.')
      setParty(p); setMode('log')
    } finally { setBusy(false) }
  }

  /**
   * Written once, then left alone. A conversation is not amended afterwards —
   * a second conversation is a second record, which is also what the rules say.
   */
  async function save() {
    if (!result || blocker || !session.id) return
    setBusy(true); setError(null)
    try {
      const l = lead ?? (draft ? await ensureLead(draft, appUser) : null)
      const reached = reach === 'reached'
      const visitCategory: VisitOutcomeCategory | undefined =
        !party ? undefined
        : result === 'ordered' ? 'order_booked'
        : result === 'not_interested' && !l && category ? category
        : undefined

      const payload: Omit<RemoteContact, 'id'> = {
        uid: appUser.uid,
        name: appUser.name,
        role: appUser.role,
        sessionId: session.id,
        date: todayStr,
        ...(party ? { partyId: party.id! } : {}),
        ...(l ? { leadId: l.id! } : {}),
        partyName: party?.name ?? l?.name ?? who,
        channel,
        ...(reached && contactPerson.trim() ? { contactPerson: contactPerson.trim() } : {}),
        result,
        ...(result === 'interested' ? { followUpDate } : {}),
        ...(visitCategory ? { outcomeCategory: visitCategory } : {}),
        ...(result === 'not_interested' && reason ? { outcomeReason: reason } : {}),
        ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
        ...(placedIds.length ? { allocationIds: placedIds } : {}),
        at: Date.now(),
        createdAt: Date.now(),
      }
      const ref = await addDoc(collection(db, 'remote_contacts'), payload)

      // Point the orders back at the conversation that produced them.
      for (const id of placedIds) {
        await updateDoc(doc(db, 'allocations_v2', id), { remoteContactId: ref.id })
      }
      if (l) await recordCallOnLead(l, result, followUpDate || undefined, appUser)
      resetForm()
    } catch (e: any) {
      console.error('[RemoteContact] could not save', e)
      setError(e?.message || 'Could not save this call.')
    } finally { setBusy(false) }
  }

  function resetForm() {
    setParty(null); setLead(null); setDraft(null); setSearch(''); setMode('pick')
    setNewName(''); setNewPhone(''); setNewArea(''); setFound(null)
    setChannel('phone'); setReach(''); setOutcome(''); setContactPerson('')
    setFollowUpDate(''); setCategory(''); setReason(''); setRemarks('')
    setOrderOpen(false); setOrderSourceId(''); setPlacedIds([]); setError(null)
  }

  function pickParty(p: Party) { setParty(p); setLead(null); setDraft(null); setMode('log') }

  function pickLead(l: Lead) {
    // A lead that already became a shop is called as that shop.
    const shop = l.partyId ? parties.find(p => p.id === l.partyId) : undefined
    if (shop) { pickParty(shop); return }
    setLead(l); setParty(null); setDraft(null); setMode('log')
  }

  function startNewNumber() {
    const s = search.trim()
    if (/^[\d\s+-]+$/.test(s)) { setNewPhone(s.replace(/\D/g, '')); setNewName('') }
    else { setNewName(s); setNewPhone('') }
    setNewArea(''); setMode('new_lead')
  }

  // ── a lead becoming a shop ────────────────────────────────────────────────
  if (mode === 'add_to_network') {
    return (
      <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
        <PageHeader eyebrow="Lead" title="Add to Network" onBack={() => setMode('log')}
          subtitle={`${who} is ordering, so they become a shop. They are added as a prospect, like any shop added in the field.`} />
        <div style={{ padding: '24px 20px' }}>
          <QuickAddParty
            parties={parties}
            coordinates={null}
            source="call"
            initial={{ name: who, phone: lead?.phone ?? draft?.phone, place: lead?.area ?? draft?.area }}
            onCancel={() => setMode('log')}
            onCreated={addedToNetwork} />
          {error && <div style={{ fontSize: 13, color: t.warn, marginTop: 10 }}>{error}</div>}
        </div>
      </div>
    )
  }

  // ── a new number ──────────────────────────────────────────────────────────
  if (mode === 'new_lead') {
    const nameOk = !!newName.trim()
    // The same lead, whoever made it. One that became a shop is that shop.
    const foundShop = found?.partyId ? parties.find(p => p.id === found.partyId) ?? null : null
    const goShop = shopWithPhone ?? foundShop
    const canGo = !!phoneDigits && !looking && !goShop && (nameOk || !!found)
    return (
      <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
        <PageHeader eyebrow="Lead" title="A new number" onBack={() => setMode('pick')}
          subtitle="Someone who is not a shop in Network yet. They are kept as a lead, out of Network, until they order." />
        <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 460 }}>
          <Field label="Phone number" required missing={!phoneDigits}>
            <input type="tel" inputMode="numeric" value={newPhone}
              onChange={e => setNewPhone(e.target.value.replace(/[^\d+\s-]/g, '').slice(0, 16))}
              placeholder="10-digit number" style={inputStyle(t, { missing: !phoneDigits })} />
          </Field>

          {goShop && (
            <Note>
              This number is {goShop.name}{goShop.place ? `, ${goShop.place}` : ''}, a shop in Network.
              <div style={{ marginTop: 10 }}>
                <GhostButton onClick={() => pickParty(goShop)}>Log the call to {goShop.name}</GhostButton>
              </div>
            </Note>
          )}
          {!goShop && found && (
            <Note>
              Already a lead: {found.name}{found.area ? `, ${found.area}` : ''}
              {found.ownerUid === appUser.uid ? ', yours.' : `, ${found.ownerName}’s.`}
              {' '}Your call is added to it.
            </Note>
          )}

          {!found && (
            <>
              <Field label="Name" required missing={!nameOk}>
                <input value={newName} onChange={e => setNewName(e.target.value)}
                  placeholder="The shop or the person" style={inputStyle(t, { missing: !nameOk })} />
              </Field>
              <Field label="Area" hint="Optional — where they are.">
                <input value={newArea} onChange={e => setNewArea(e.target.value)}
                  placeholder="Kakkanad" style={inputStyle(t)} />
              </Field>
            </>
          )}

          <div>
            <PrimaryButton disabled={!canGo} onClick={() => {
              if (found) { pickLead(found); return }
              setDraft({ name: newName.trim(), phone: phoneDigits!, area: newArea.trim() || undefined })
              setLead(null); setParty(null); setMode('log')
            }}>
              {looking ? 'Checking the number…' : 'Log a call to them'}
            </PrimaryButton>
          </div>
        </div>
      </div>
    )
  }

  // ── pick a shop or a lead ─────────────────────────────────────────────────
  if (mode === 'pick') {
    const q = search.trim().toLowerCase()
    const qDigits = search.replace(/\D/g, '')
    const list = parties
      .filter(p => !q ||
        p.name.toLowerCase().includes(q) ||
        (p.place ?? '').toLowerCase().includes(q) ||
        (qDigits.length >= 4 && (p.phone ?? '').includes(qDigits)))
      .slice(0, 40)
    // Leads still being worked, the ones owed a call back first.
    const leadList = leads
      .filter(l => l.status !== 'converted')
      .filter(l => !q ||
        l.name.toLowerCase().includes(q) ||
        (l.area ?? '').toLowerCase().includes(q) ||
        (qDigits.length >= 4 && l.phone.includes(qDigits)))
      .sort((a, b) =>
        (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1)
        || (a.followUpDate ?? '9999').localeCompare(b.followUpDate ?? '9999')
        || (b.lastContactAt ?? b.createdAt) - (a.lastContactAt ?? a.createdAt))
      .slice(0, 40)

    const rowStyle = {
      display: 'block', width: '100%', textAlign: 'left' as const, background: 'none',
      border: 'none', borderTop: `0.5px solid ${t.border}`, padding: '15px 10px', cursor: 'pointer',
    }

    return (
      <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
        <PageHeader eyebrow="Contact" title="Who did you call?" onBack={onBack}
          subtitle="A call or a message, logged against your day, answered or not. It is not a visit and is never counted as one." />

        <div style={{ padding: '20px 20px 0', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search by name, place or number" style={inputStyle(t)} />
          <div>
            <GhostButton onClick={startNewNumber}>A new number, not in Network</GhostButton>
          </div>
        </div>

        {leadList.length > 0 && (
          <div style={{ padding: '24px 20px 0' }}>
            <div style={{ marginBottom: 10 }}><Eyebrow>Leads ({leadList.length})</Eyebrow></div>
            <div className="oc-list-flush" style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {leadList.map(l => {
                const late = l.status === 'open' && l.followUpDate && l.followUpDate < todayStr
                const state = l.status === 'closed'
                  ? `Closed${l.lastResult ? ` — ${callResultLabel(l.lastResult, true).toLowerCase()}` : ''}`
                  : l.followUpDate
                    ? `${late ? 'Overdue — call back was' : 'Call back on'} ${l.followUpDate}`
                    : l.lastResult ? callResultLabel(l.lastResult, true) : 'Not called yet'
                return (
                  <button key={l.id} className="oc-row" onClick={() => pickLead(l)} style={rowStyle}>
                    <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: t.text }}>{l.name}</span>
                    <span style={{ display: 'block', fontSize: 13, color: t.text3, marginTop: 3 }}>
                      {l.phone}{l.area ? ` · ${l.area}` : ''}
                      {l.ownerUid !== appUser.uid ? ` · ${l.ownerName}’s` : ''}
                    </span>
                    <span style={{ display: 'block', fontSize: 13, color: late ? t.warn : t.text2, marginTop: 3 }}>
                      {state}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <div style={{ padding: '24px 20px 0' }}>
          <div style={{ marginBottom: 10 }}><Eyebrow>Shops in Network</Eyebrow></div>
          {list.length === 0 ? (
            <EmptyState title="No outlets found"
              body="Nothing matches that. If they are not a shop yet, log them as a new number." />
          ) : (
            <div className="oc-list-flush" style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {list.map(p => (
                <button key={p.id} className="oc-row" onClick={() => pickParty(p)} style={rowStyle}>
                  <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: t.text }}>{p.name}</span>
                  <span style={{ display: 'block', fontSize: 13, color: t.text3, marginTop: 3 }}>
                    {p.type === 'distributor' ? 'Distributor' : 'Retailer'}{p.place ? ` · ${p.place}` : ''}
                    {p.phone ? ` · ${p.phone}` : ''}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {today.length > 0 && (
          <div style={{ padding: '28px 20px 0' }}>
            <div style={{ marginBottom: 10 }}><Eyebrow>Logged today ({today.length})</Eyebrow></div>
            <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {today.map(c => (
                <div key={c.id} style={{ borderTop: `0.5px solid ${t.border}`, padding: '12px 0' }}>
                  <div style={{ fontSize: 14, color: t.text }}>
                    {c.partyName}{c.leadId && !c.partyId ? ' · lead' : ''}
                  </div>
                  <div style={{ fontSize: 12, color: t.text3, marginTop: 3, lineHeight: 1.5 }}>
                    {ORDER_CHANNEL_LABEL[c.channel]}
                    {c.contactPerson ? ` · ${c.contactPerson}` : ''}
                    {' · '}{callOutcomeText(c)}
                    {c.allocationIds?.length
                      ? ` · ${c.allocationIds.length} ${c.allocationIds.length === 1 ? 'order' : 'orders'}`
                      : ''}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  // ── log the call ──────────────────────────────────────────────────────────
  const outcomes: Outcome[] = isLead && !party
    ? ['ordered', 'interested', 'not_interested', 'not_a_fit']
    : isLead
      // Became a shop in this call: it is ordering.
      ? ['ordered']
      : ['ordered', 'interested', 'not_interested']
  const subtitle = party
    ? [party.place, party.phone].filter(Boolean).join(' · ')
    : [lead?.area ?? draft?.area, lead?.phone ?? draft?.phone].filter(Boolean).join(' · ')

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow={isLead ? 'Lead' : 'Contact'} title={who}
        onBack={() => resetForm()} subtitle={subtitle} />

      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column',
                    gap: 26, maxWidth: 620 }}>

        <div>
          <div style={{ marginBottom: 10 }}><Eyebrow>How you reached out</Eyebrow></div>
          <ChipGroup value={channel} onChange={setChannel}
            options={CHANNELS.map(c => ({ id: c, label: ORDER_CHANNEL_LABEL[c] }))} />
        </div>

        <div>
          <div style={{ marginBottom: 10 }}><Eyebrow required missing={!reach}>Did you reach them?</Eyebrow></div>
          <ChipGroup<Reach | ''> value={reach}
            onChange={r => { setReach(r); if (r !== 'reached') setOutcome('') }}
            options={[
              { id: 'reached', label: 'Spoke to them' },
              { id: 'no_answer', label: NOT_REACHED_LABEL.no_answer },
              { id: 'busy', label: NOT_REACHED_LABEL.busy },
              { id: 'wrong_number', label: NOT_REACHED_LABEL.wrong_number },
            ]} />
        </div>

        {reach === 'reached' && (
          <>
            <div>
              <div style={{ marginBottom: 10 }}><Eyebrow>Who you spoke to</Eyebrow></div>
              <input value={contactPerson} onChange={e => setContactPerson(e.target.value)}
                placeholder="Their name (optional)" style={inputStyle(t)} />
              <div style={{ fontSize: 12, color: t.text3, marginTop: 8, lineHeight: 1.6 }}>
                A call leaves no trace the way a visit does. A name is the one thing that
                settles it later if anybody asks who placed the order.
              </div>
            </div>

            <div>
              <div style={{ marginBottom: 10 }}><Eyebrow required missing={!outcome}>What came of it</Eyebrow></div>
              <ChipGroup<Outcome | ''> value={outcome}
                onChange={o => { setOutcome(o); setCategory(''); setReason('') }}
                options={outcomes.map(o => ({ id: o, label: callResultLabel(o, isLead && !party) }))} />
            </div>

            {outcome === 'ordered' && !party && (
              <Note>
                Ordering makes {who} a shop. Add them to Network first; the order is booked against them.
                <div style={{ marginTop: 10 }}>
                  <GhostButton onClick={() => setMode('add_to_network')}>Add to Network</GhostButton>
                </div>
              </Note>
            )}

            {outcome === 'interested' && (
              <Field label="Call them back on" required missing={!followUpDate}>
                <DateInput type="date" value={followUpDate} min={todayStr} onChange={setFollowUpDate}
                  ariaLabel="Call them back on" />
              </Field>
            )}

            {outcome === 'not_interested' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {!isLead && (
                  <CustomSelect value={category}
                    onChange={v => { setCategory(v as VisitOutcomeCategory); setReason('') }}
                    placeholder="Why no order — required"
                    options={NO_ORDER_CATEGORIES.map(k => ({ value: k, label: VISIT_OUTCOME_LABEL[k] }))} />
                )}
                {(isLead || category) && (
                  <CustomSelect value={reason} onChange={setReason}
                    placeholder="Select the reason — required"
                    options={(isLead ? LEAD_NOT_INTERESTED_REASONS : category ? reasons : [])
                      .map(r => ({ value: r, label: r }))} />
                )}
              </div>
            )}
          </>
        )}

        {/* Orders, on the same terms the shop floor gets. Only once it is a shop. */}
        {party && (outcome === 'ordered' || placed.length > 0) && (
          <div>
            <div style={{ marginBottom: 10 }}><Eyebrow>The order</Eyebrow></div>
            {placed.length > 0 && (
              <div style={{ marginBottom: 14, borderBottom: `0.5px solid ${t.border}` }}>
                {placed.map(a => (
                  <div key={a.id} data-testid={`placed-${a.productId}`} style={{ display: 'flex', alignItems: 'baseline', gap: 12,
                                           borderTop: `0.5px solid ${t.border}`, padding: '11px 0' }}>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 14, color: t.text }}>
                      {a.packets} {a.productName}
                      <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                        from {a.fromName}
                        {a.fromType === 'company'
                          ? ` · ₹${a.totalAmount.toLocaleString('en-IN')} on ${a.paymentType}`
                          : ' · they supply it'}
                      </span>
                    </span>
                    <button className="oc-action" onClick={() => removeOrder(a)} disabled={busy}
                      style={{ background: 'none', border: 'none', padding: 0, fontSize: 13,
                               color: t.text2, cursor: 'pointer', flexShrink: 0 }}>
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}

            <GhostButton onClick={() => {
              setOrderOpen(!orderOpen)
              if (!orderOpen && !orderSourceId) setOrderSourceId(defaultSupplierId(party, allocations))
            }}>
              {orderOpen ? 'Close the order form' : placed.length ? 'Add another order' : 'Book the order'}
            </GhostButton>

            {orderOpen && (
              <OrderForm
                products={products}
                supplyChoices={supplyChoices}
                supplierId={orderSourceId}
                onSupplierChange={setOrderSourceId}
                supplier={orderSource}
                book={bookLine}
                onBooked={ids => setPlacedIds(prev => [...prev, ...ids])}
                onError={setError} />
            )}
          </div>
        )}

        {reach && (
          <textarea rows={3} value={remarks} onChange={e => setRemarks(e.target.value)}
            placeholder="Anything worth remembering? (optional)"
            style={{ ...inputStyle(t), resize: 'none', lineHeight: 1.6 }} />
        )}

        <div>
          <PrimaryButton onClick={save} disabled={!!blocker || busy} style={{ width: '100%' }}>
            {busy ? 'Saving…' : 'Log this call'}
          </PrimaryButton>
          {blocker && !busy && (
            <div style={{ fontSize: 13, color: t.warn, marginTop: 10, lineHeight: 1.6 }}>{blocker}</div>
          )}
          {error && <div style={{ fontSize: 13, color: t.warn, marginTop: 10 }}>{error}</div>}
        </div>
      </div>
    </div>
  )
}
