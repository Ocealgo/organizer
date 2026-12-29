import type { LopLine } from '../../types'
import { daysWord } from '../../attendance/leaveBalance'
import { datesText } from '../../data/leave'
import { useTheme } from '../../context/ThemeContext'

/** The days that cost pay, and why. Tappable where there is somewhere to go. */
export function LopDays({ lines, onOpen }: { lines: LopLine[]; onOpen?: (leaveId: string) => void }) {
  const { t } = useTheme()
  if (!lines.length) return <div style={{ fontSize: 13, color: t.text3 }}>No Loss of Pay this month.</div>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {lines.map((l, i) => {
        const text = `${datesText(l.date, l.date)} · ${daysWord(l.days)} · ${l.why}`
        return onOpen && l.leaveId ? (
          <button key={i} className="oc-action" onClick={() => onOpen(l.leaveId!)}
            style={{ alignSelf: 'flex-start', background: 'none', border: 'none', padding: '4px 0', textAlign: 'left', fontSize: 13, color: t.text2,
                     cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>{text}</button>
        ) : <div key={i} style={{ fontSize: 13, color: t.text2 }}>{text}</div>
      })}
    </div>
  )
}
