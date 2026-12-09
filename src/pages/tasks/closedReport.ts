import type { Task } from '../../types'
import { SOURCE_LABEL, doneDay, onTime, sourceOf } from '../../data/tasks'
import { localDateStr } from '../../utils/date'

/**
 * Closed work, read by the day it was closed: the rows, the totals, and the
 * same thing as a spreadsheet or a PDF.
 *
 * Exports are loaded on demand (xlsx, jsPDF), like the rep report: nobody who
 * never presses the button pays for them on every load.
 */

export interface ClosedRow {
  id: string
  person: string
  title: string
  planned: string
  done: string
  onTime: boolean
  closed: string
  closedBy: string
  source: string
  reopens: number
}

export interface ClosedTotals {
  closed: number
  onTime: number
  late: number
  /** Done and waiting on a closer now. */
  waiting: number
  /** Closed tasks that were sent back at least once on the way. */
  reopened: number
}

const day = (s: string | null) => s
  ? new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  : '-'

export function closedRows(tasks: Task[]): ClosedRow[] {
  return tasks
    .slice()
    .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
    .map(x => ({
      id: x.id!,
      person: x.assigneeName,
      title: x.title,
      planned: day(x.date),
      done: day(doneDay(x)),
      onTime: onTime(x),
      closed: day(x.closedAt ? localDateStr(new Date(x.closedAt)) : null),
      closedBy: x.closedByName ?? '-',
      source: SOURCE_LABEL[sourceOf(x)],
      reopens: x.reopenCount ?? 0,
    }))
}

export function closedTotals(closed: Task[], waiting: Task[]): ClosedTotals {
  const ok = closed.filter(onTime).length
  return {
    closed: closed.length,
    onTime: ok,
    late: closed.length - ok,
    waiting: waiting.length,
    reopened: closed.filter(x => (x.reopenCount ?? 0) > 0).length,
  }
}

const HEAD = ['Person', 'Task', 'Planned', 'Done', 'On time', 'Closed', 'Closed by', 'Source', 'Reopened']
const cells = (r: ClosedRow) => [r.person, r.title, r.planned, r.done, r.onTime ? 'On time' : 'Late',
  r.closed, r.closedBy, r.source, r.reopens]

export async function downloadClosedXlsx(rows: ClosedRow[], totals: ClosedTotals, period: string, file: string) {
  const XLSX = await import('xlsx')
  const sheet = XLSX.utils.aoa_to_sheet([
    [`Closed work · ${period}`],
    [`Closed ${totals.closed} · on time ${totals.onTime} · late ${totals.late} · waiting to close ${totals.waiting} · reopened ${totals.reopened}`],
    [],
    HEAD,
    ...rows.map(cells),
  ])
  sheet['!cols'] = [18, 40, 13, 13, 9, 13, 18, 14, 10].map(wch => ({ wch }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, 'Closed')
  XLSX.writeFile(wb, `${file}.xlsx`)
}

export async function downloadClosedPdf(rows: ClosedRow[], totals: ClosedTotals, period: string, file: string) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
  const M = 40
  const INK = [17, 24, 39] as const
  const MUTED = [100, 116, 139] as const
  let y = M
  doc.setFont('helvetica', 'bold').setFontSize(16).setTextColor(...INK)
  doc.text('Ocealgo - Closed work', M, y + 4)
  y += 22
  doc.setFont('helvetica', 'normal').setFontSize(10).setTextColor(...MUTED)
  doc.text(period.replace(/–/g, '-'), M, y)
  y += 14
  doc.text(`Closed ${totals.closed}   ·   On time ${totals.onTime}   ·   Late ${totals.late}   ·   `
    + `Waiting to close ${totals.waiting}   ·   Reopened ${totals.reopened}`, M, y)
  y += 14
  doc.text(`Generated ${new Date().toLocaleString('en-IN')}`, M, y)
  y += 18
  autoTable(doc, {
    startY: y,
    margin: { left: M, right: M },
    head: [HEAD],
    body: rows.length ? rows.map(cells) : [['Nothing closed in this period', '', '', '', '', '', '', '', '']],
    styles: { font: 'helvetica', fontSize: 9, textColor: [...INK], cellPadding: 5 },
    headStyles: { fillColor: [241, 245, 249], textColor: [...MUTED], fontStyle: 'bold', fontSize: 8 },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 90 }, 1: { cellWidth: 190 }, 8: { halign: 'right' } },
  })
  doc.save(`${file}.pdf`)
}
