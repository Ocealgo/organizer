import { useEffect, useState } from 'react'
import { collection, deleteDoc, doc, query, where, addDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { onSnapshot } from './live'
import type { AppUser, TaskPriority, TaskTemplate } from '../types'
import { MAX_CHECKLIST, CHECKLIST_TEXT_MAX } from './tasks'

/**
 * Templates: a task saved to start new ones from ("Product launch post", with
 * its checklist). Personal: only whoever saved one sees it. Mirrored in
 * firestore.rules (task_templates).
 */
export const MAX_TEMPLATES = 50

export function useTemplates(viewer: AppUser | null | undefined) {
  const [list, setList] = useState<TaskTemplate[]>([])
  useEffect(() => {
    if (!viewer) return
    return onSnapshot(query(collection(db, 'task_templates'), where('ownerUid', '==', viewer.uid)), snap =>
      setList(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskTemplate)).sort((a, b) => a.name.localeCompare(b.name))))
  }, [viewer?.uid])
  return list
}

export async function saveTemplate(by: AppUser, f: {
  name: string; title: string; notes?: string; priority: TaskPriority; checklist?: string[]; estimateMins?: number
}) {
  const lines = (f.checklist ?? []).map(l => l.trim().slice(0, CHECKLIST_TEXT_MAX)).filter(Boolean).slice(0, MAX_CHECKLIST)
  const t: Omit<TaskTemplate, 'id'> = {
    ownerUid: by.uid, name: f.name.trim().slice(0, 100), title: f.title.trim().slice(0, 300), priority: f.priority,
    ...(f.notes?.trim() ? { notes: f.notes.trim().slice(0, 5000) } : {}),
    ...(lines.length ? { checklist: lines } : {}),
    ...(f.estimateMins && f.estimateMins > 0 ? { estimateMins: Math.round(f.estimateMins) } : {}),
    createdAt: Date.now(),
  }
  return (await addDoc(collection(db, 'task_templates'), t)).id
}

export const deleteTemplate = (id: string) => deleteDoc(doc(db, 'task_templates', id))
