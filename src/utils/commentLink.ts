// A comment's link is its task's link plus `&comment=<id>`. The admin and
// manager homes clear the address bar as soon as they load, before the task
// and its comments arrive, so the comment asked for is read here, once, when
// the app starts (main.tsx imports this first) and handed to the task screen.

let pending: { task: string; comment: string } | null = (() => {
  try {
    const p = new URLSearchParams(window.location.search)
    const task = p.get('task'), comment = p.get('comment')
    if (!task || !comment) return null
    // Off the address straight away, so a reload or coming back later
    // does not jump to it again.
    p.delete('comment')
    const q = p.toString()
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${q ? `?${q}` : ''}${window.location.hash}`)
    return { task, comment }
  } catch { return null }
})()

/** The comment a link asked for on this task, once; null after that or for any other task. */
export function takeLinkedComment(taskId: string): string | null {
  if (!pending || pending.task !== taskId) return null
  const c = pending.comment
  pending = null
  return c
}
