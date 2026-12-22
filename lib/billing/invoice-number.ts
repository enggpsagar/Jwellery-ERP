/**
 * The store's invoice number: `{prefix}-{YYYYMMDD}-{seq}`, seq = every
 * invoice the store has raised under that prefix + its starting number
 * (lib/actions/invoice-actions.ts generateInvoiceNumber). Pure, so the main
 * billing PC can continue the series offline (phase 3) exactly as the
 * server would.
 */
export type InvoiceNumbering = {
  prefix: string
  startingNo: number
  /** Invoices the store already has under `${prefix}-`. */
  count: number
}

export function invoiceDatePart(date: Date) {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`
}

/** "2026-12-22" (a date input's value) → "20261222". */
export function datePartFromInput(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  return match ? `${match[1]}${match[2]}${match[3]}` : null
}

export function formatInvoiceNumber(prefix: string, datePart: string, seq: number) {
  return `${prefix}-${datePart}-${String(seq).padStart(4, "0")}`
}

export function nextSeq(numbering: InvoiceNumbering) {
  return numbering.count + numbering.startingNo
}

export function parseInvoiceNumber(prefix: string, invoiceNumber: string) {
  if (!invoiceNumber.startsWith(`${prefix}-`)) return null
  const match = /^(\d{8})-(\d+)$/.exec(invoiceNumber.slice(prefix.length + 1))
  if (!match) return null
  return { datePart: match[1], seq: Number(match[2]) }
}
