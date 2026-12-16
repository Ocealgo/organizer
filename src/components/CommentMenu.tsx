import ActionMenu, { type MenuItem } from './ActionMenu'

/**
 * A comment's ⋯ menu: Edit, Share link, Delete, whichever this person may use.
 * Share stays open before Start day; Edit and Delete show greyed out there.
 */
export default function CommentMenu({ locked, onEdit, onShare, onDelete }: {
  locked: boolean
  onEdit?: () => void; onShare?: () => void; onDelete?: () => void
}) {
  const why = 'Start your day first'
  const items: MenuItem[] = []
  if (onEdit) items.push({ label: 'Edit', aria: 'Edit comment', go: onEdit, off: locked, offWhy: why })
  if (onShare) items.push({ label: 'Share link', aria: 'Share a link to this comment', go: onShare })
  if (onDelete) items.push({ label: 'Delete', aria: 'Delete comment', go: onDelete, off: locked, offWhy: why, danger: true })
  return <ActionMenu items={items} label="Comment actions" />
}
