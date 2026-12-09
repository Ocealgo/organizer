import type { Scope } from '../data/team'
import { SCOPE_LABEL } from '../data/team'
import { ChipGroup } from './ui'

/** Mine / My team / Everyone, as the viewer is allowed. Renders nothing with one choice. */
export default function ScopePicker({ scopes, value, onChange, testId = 'scope' }: {
  scopes: Scope[]
  value: Scope
  onChange: (s: Scope) => void
  testId?: string
}) {
  if (scopes.length < 2) return null
  return (
    <div data-testid={testId}>
      <ChipGroup value={value} onChange={onChange}
        options={scopes.map(s => ({ id: s, label: SCOPE_LABEL[s] }))} />
    </div>
  )
}
