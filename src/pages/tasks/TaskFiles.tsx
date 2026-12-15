import { useRef, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole } from '../../auth/permissions'
import {
  attachFiles, removeFile, useTaskFiles, checkFiles, isImageFile, sizeLabel, FILE_ACCEPT, MAX_FILES,
} from '../../data/tasks'
import type { Task } from '../../types'
import { Eyebrow, GhostButton, Note, PrimaryButton } from '../../components/ui'

const when = (at: number) => new Date(at).toLocaleString('en-IN',
  { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/**
 * The files on a task: listed, opened, added and removed.
 *
 * Anyone who can see the task may add one, closed tasks included (as with
 * links and comments). Removing is for whoever added it, whoever set the
 * task, or an admin, which is what storage.rules and firestore.rules allow.
 */
export default function TaskFiles({ task }: { task: Task }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const files = useTaskFiles(task.id!)
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [problems, setProblems] = useState<string[]>([])
  // Picked files wait here until Update; Cancel drops them.
  const [staged, setStaged] = useState<File[]>([])
  if (!appUser) return null

  const room = MAX_FILES - files.length - staged.length
  const mayRemove = (byUid: string) =>
    byUid === appUser.uid || task.reporterUid === appUser.uid || isAdminRole(appUser)

  const pick = async (list: FileList | null) => {
    if (!list?.length) return
    const { ok, problems } = checkFiles(Array.from(list), room)
    setProblems(problems)
    if (input.current) input.current.value = ''
    if (ok.length) setStaged(s => [...s, ...ok])
  }

  const upload = async () => {
    if (!staged.length) return
    setBusy(true); setProblems([])
    try {
      const { failed } = await attachFiles(appUser, task, staged)
      setStaged([])
      if (failed.length) setProblems(p => [...p, ...failed.map(n => `${n} did not upload. Try again.`)])
    } catch {
      setProblems(p => [...p, 'Could not save the files. Try again.'])
    } finally { setBusy(false) }
  }

  const remove = async (f: (typeof files)[number]) => {
    setBusy(true); setProblems([])
    try { await removeFile(appUser, task, f) } catch (e: any) {
      setProblems([e?.code?.includes('unauthorized') || e?.code === 'permission-denied'
        ? 'That file was not yours to remove.' : 'Could not remove it. Try again.'])
    } finally { setBusy(false) }
  }

  return (
    <div data-testid="task-files">
      <div style={{ marginBottom: 10 }}><Eyebrow>Files · {files.length}</Eyebrow></div>
      {files.map(f => (
        <div key={f.id} data-testid="task-file" style={{ display: 'flex', alignItems: 'center', gap: 12,
          borderTop: `0.5px solid ${t.border}`, padding: '9px 0' }}>
          {isImageFile(f) && (
            f.url
              ? <a href={f.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${f.name}`} style={{ flexShrink: 0 }}>
                  <img src={f.url} alt="" loading="lazy"
                    style={{ width: 44, height: 44, objectFit: 'cover', borderRadius: 12, display: 'block', background: t.bg2 }} />
                </a>
              : <span style={{ width: 44, height: 44, borderRadius: 12, background: t.bg2, flexShrink: 0 }} />
          )}
          <span style={{ minWidth: 0, flex: 1 }}>
            {f.url
              ? <a href={f.url} target="_blank" rel="noopener noreferrer"
                  style={{ display: 'block', fontSize: 14, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {f.name}
                </a>
              : <span style={{ display: 'block', fontSize: 14, color: t.text2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {f.name}
                </span>}
            <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
              {sizeLabel(f.size)} · {f.byName} · {when(f.at)}
            </span>
          </span>
          {mayRemove(f.byUid) && (
            <GhostButton ariaLabel={`Remove file ${f.name}`} disabled={busy} onClick={() => remove(f)}>Remove</GhostButton>
          )}
        </div>
      ))}
      <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <input ref={input} type="file" multiple accept={FILE_ACCEPT} aria-label="Attach files"
          data-testid="task-file-input" style={{ display: 'none' }}
          onChange={e => pick(e.target.files)} />
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <GhostButton disabled={busy || room <= 0} onClick={() => input.current?.click()}>
            Attach files
          </GhostButton>
          <span style={{ fontSize: 12, color: t.text3 }}>
            {room <= 0 ? `${MAX_FILES} files is the most a task takes.` : 'Pictures, PDF, Excel, Word, PowerPoint. Up to 15 MB each.'}
          </span>
        </div>
        {staged.length > 0 && (
          <div data-testid="task-files-staged" style={{ display: 'flex', flexDirection: 'column', gap: 8,
            border: `0.5px solid ${t.border2}`, borderRadius: 14, padding: '10px 12px' }}>
            <span style={{ fontSize: 12, color: t.text3 }}>Ready to add · {staged.length}</span>
            {staged.map((f, i) => (
              <div key={`${f.name}-${i}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 14, color: t.text, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {f.name} <span style={{ fontSize: 12, color: t.text3 }}>· {sizeLabel(f.size)}</span>
                </span>
                <GhostButton ariaLabel={`Drop ${f.name}`} disabled={busy}
                  onClick={() => setStaged(s => s.filter((_, j) => j !== i))}>✕</GhostButton>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 8 }}>
              <PrimaryButton disabled={busy} onClick={upload}>{busy ? 'Uploading' : 'Update'}</PrimaryButton>
              <GhostButton disabled={busy} onClick={() => setStaged([])}>Cancel</GhostButton>
            </div>
          </div>
        )}
        {problems.length > 0 && <Note tone="warn">{problems.join(' · ')}</Note>}
      </div>
    </div>
  )
}
