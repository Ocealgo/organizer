import { useEffect, useState } from 'react'
import { doc, setDoc, writeBatch, collection } from 'firebase/firestore'
import { db } from '../firebase'
import { onSnapshot } from './live'
import type { AppUser, Task, TaskLabel } from '../types'

/**
 * Task labels: one list for everybody, kept by a super admin on Settings →
 * Task labels (config/settings.taskLabels). A task carries up to three, by
 * id, so renaming or recolouring a label changes it everywhere, and deleting
 * one takes it off every task (an id no longer in the list is not shown).
 */

export const MAX_LABELS = 3
export const MAX_LABEL_LIST = 30
export const LABEL_NAME_MAX = 24

/** The colours a label may have: chosen to read on the light and dark themes alike. */
export const LABEL_COLORS: Record<string, { name: string; hex: string }> = {
  blue: { name: 'Blue', hex: '#3b6fe0' },
  green: { name: 'Green', hex: '#1f9d55' },
  amber: { name: 'Amber', hex: '#c27c0e' },
  red: { name: 'Red', hex: '#d64545' },
  purple: { name: 'Purple', hex: '#8a4fd8' },
  pink: { name: 'Pink', hex: '#d0477f' },
  teal: { name: 'Teal', hex: '#13939e' },
  slate: { name: 'Slate', hex: '#6b7689' },
}
export const labelHex = (color: string) => (LABEL_COLORS[color] ?? LABEL_COLORS.slate).hex

/** The list, live. Empty until a super admin makes some. */
export function useTaskLabels(): { labels: TaskLabel[]; byId: Map<string, TaskLabel> } {
  const [labels, setLabels] = useState<TaskLabel[]>([])
  useEffect(() => onSnapshot(doc(db, 'config', 'settings'), snap => {
    const raw = snap.data()?.taskLabels
    setLabels(Array.isArray(raw) ? raw.filter((l: any) => l && typeof l.id === 'string' && typeof l.name === 'string') : [])
  }, () => setLabels([])), [])
  return { labels, byId: new Map(labels.map(l => [l.id, l])) }
}

/** A task's labels that still exist, in the list's order. */
export function labelsOf(t: Pick<Task, 'labels'>, all: TaskLabel[]): TaskLabel[] {
  const mine = new Set(t.labels ?? [])
  return all.filter(l => mine.has(l.id))
}

export const newLabelId = () => Math.random().toString(36).slice(2, 10)

/** Super admin only (the rules say so): the whole list, saved at once. */
export async function saveTaskLabels(list: TaskLabel[]) {
  const clean = list
    .map(l => ({ id: l.id, name: l.name.trim().slice(0, LABEL_NAME_MAX), color: LABEL_COLORS[l.color] ? l.color : 'slate' }))
    .filter(l => l.name)
    .slice(0, MAX_LABEL_LIST)
  await setDoc(doc(db, 'config', 'settings'), { taskLabels: clean }, { merge: true })
}

/** Set a task's labels (up to three), with a line on its history naming them. */
export async function setTaskLabels(by: AppUser, t: Task, ids: string[], all: TaskLabel[]) {
  const known = new Set(all.map(l => l.id))
  const next = [...new Set(ids)].filter(id => known.has(id)).slice(0, MAX_LABELS)
  const now = Date.now()
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), { labels: next, updatedAt: now })
  const names = all.filter(l => next.includes(l.id)).map(l => l.name).join(', ')
  batch.set(doc(collection(db, 'tasks', t.id!, 'history')),
    { action: 'labels', ...(names ? { to: names } : {}), by: by.uid, byName: by.name, at: now })
  await batch.commit()
}
