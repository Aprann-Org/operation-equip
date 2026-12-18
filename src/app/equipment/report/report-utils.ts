/** Helpers shared by the report pages (test report, sponsor report). */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Accepts `?ids=a,b` and/or repeated `?ids=a&ids=b`; drops anything that isn't a UUID. */
export function parseIds(raw: string | string[] | undefined): string[] {
  const values = Array.isArray(raw) ? raw : raw ? [raw] : []
  const ids = values.flatMap((v) => v.split(',')).map((v) => v.trim()).filter((v) => UUID_RE.test(v))
  return Array.from(new Set(ids))
}

/** Quote for CSV, and neutralise free text that a spreadsheet would run as a formula. */
export function csvCell(value: string | number | null | undefined): string {
  let s = value == null ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
}
