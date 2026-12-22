"use client"

/**
 * Offline phase 3 — the main billing PC talking to the server: the check-in
 * that keeps the hold honest (lib/offline/hold.ts), the sign-off that ends
 * it, and the send that turns queued bills into real invoices, one at a
 * time and in the order they were made.
 */
import { formatInvoiceNumber, parseInvoiceNumber } from "@/lib/billing/invoice-number"
import {
  OFFLINE_DEVICE_HEADER,
  deviceHeader,
  clearOfflineSnapshots,
  getCheckIn,
  getDeviceKey,
  getLastStoreId,
  getQueue,
  getSent,
  saveCheckIn,
  saveQueue,
  saveSent,
  withQueueLock,
  type OfflineBill,
} from "@/lib/offline/offline-store"

export type CheckInResult =
  | { ok: true; released: boolean }
  | { ok: false; reason: "NOT_REGISTERED" | "SIGNED_OUT" | "UNREACHABLE" | "ERROR" }

export async function checkIn(storeId: string): Promise<CheckInResult> {
  const key = await getDeviceKey(storeId)
  if (!key) return { ok: false, reason: "NOT_REGISTERED" }
  const pending = (await getQueue(storeId)).length
  let response: Response
  try {
    response = await fetch("/api/offline/check-in", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", [OFFLINE_DEVICE_HEADER]: deviceHeader(key) },
      body: JSON.stringify({ pending }),
    })
  } catch {
    return { ok: false, reason: "UNREACHABLE" }
  }
  if (response.status === 401) return { ok: false, reason: "SIGNED_OUT" }
  if (response.status === 403) return { ok: false, reason: "NOT_REGISTERED" }
  if (!response.ok) return { ok: false, reason: "ERROR" }
  const body = (await response.json()) as { numbering: NonNullable<Awaited<ReturnType<typeof getCheckIn>>>["numbering"]; released: boolean }
  await saveCheckIn(storeId, { at: Date.now(), numbering: body.numbering, released: body.released })
  return { ok: true, released: body.released }
}

/**
 * Ends the hold now (sign-out, or the window closing while online): other
 * devices can bill straight away. With bills still waiting the server keeps
 * the hold anyway — their numbers are spoken for.
 */
export async function signOffMainPc(storeId: string, { beacon = false } = {}) {
  const key = await getDeviceKey(storeId)
  if (!key) return
  const pending = (await getQueue(storeId)).length
  const body = JSON.stringify({ pending, signOff: true })
  if (beacon && typeof navigator !== "undefined" && navigator.sendBeacon) {
    // No custom headers on a beacon: the device key travels as the httpOnly
    // cookie the check-in set.
    navigator.sendBeacon("/api/offline/check-in", new Blob([body], { type: "application/json" }))
    return
  }
  try {
    await fetch("/api/offline/check-in", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", [OFFLINE_DEVICE_HEADER]: deviceHeader(key) },
      body,
    })
  } catch {
    // Offline: the hold stays until the PC is back, which is what we want.
  }
}

/** Gives `queue[from…]` consecutive numbers from `seq`, each keeping its own date. */
function renumber(queue: OfflineBill[], from: number, seq: number, prefix: string) {
  return queue.map((bill, index) => {
    if (index < from) return bill
    const parsed = parseInvoiceNumber(prefix, bill.invoiceNumber)
    const datePart = parsed?.datePart ?? bill.invoiceNumber.slice(prefix.length + 1, prefix.length + 9)
    const number = formatInvoiceNumber(prefix, datePart, seq + (index - from))
    if (number === bill.invoiceNumber) return bill
    return {
      ...bill,
      invoiceNumber: number,
      previousNumbers: [...bill.previousNumbers, bill.invoiceNumber],
      needsReprint: true,
    }
  })
}

export type SyncResult = {
  sent: number
  renumbered: boolean
  stopped: null | { reason: "OFFLINE" | "REFUSED" | "SIGNED_OUT" | "NOT_MAIN_PC" | "FAILED"; message: string }
}

let running: Promise<SyncResult> | null = null

/**
 * Sends the queue oldest first; the next bill only after this one is saved.
 * Stops at the first bill the server refuses — later bills keep waiting
 * behind it (their numbers follow it).
 */
export function syncQueue(storeId: string): Promise<SyncResult> {
  if (running) return running
  running = withQueueLock(storeId, () => sendAll(storeId)).finally(() => {
    running = null
  })
  return running
}

async function sendAll(storeId: string): Promise<SyncResult> {
  const result: SyncResult = { sent: 0, renumbered: false, stopped: null }
  const key = await getDeviceKey(storeId)
  if (!key) {
    result.stopped = { reason: "NOT_MAIN_PC", message: "This PC is no longer the store's main billing PC." }
    return result
  }
  let renumberTries = 0

  for (;;) {
    const queue = await getQueue(storeId)
    const bill = queue[0]
    if (!bill) return result
    if (bill.status === "REFUSED") {
      result.stopped = { reason: "REFUSED", message: bill.problem ?? "A bill was refused." }
      return result
    }

    let response: Response
    try {
      response = await fetch("/api/offline/sync", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json", [OFFLINE_DEVICE_HEADER]: deviceHeader(key) },
        body: JSON.stringify({
          clientId: bill.clientId,
          invoiceNumber: bill.invoiceNumber,
          fields: bill.fields,
          walkIn: bill.walkIn,
        }),
      })
    } catch {
      result.stopped = { reason: "OFFLINE", message: "No connection — the bills will be sent when it's back." }
      return result
    }
    let body: {
      status?: string
      message?: string
      invoiceId?: string
      invoiceNumber?: string
      totalAmount?: number
      expectedNumber?: string
      customerId?: string | null
    } = {}
    try {
      body = await response.json()
    } catch {
      body = { status: "FAILED" }
    }

    if (body.status === "SAVED") {
      renumberTries = 0
      const rest = (await getQueue(storeId)).filter((b) => b.clientId !== bill.clientId)
      await saveQueue(storeId, rest)
      const sent = await getSent(storeId)
      await saveSent(storeId, [
        ...sent,
        {
          clientId: bill.clientId,
          invoiceId: body.invoiceId ?? "",
          invoiceNumber: body.invoiceNumber ?? bill.invoiceNumber,
          previousNumbers: bill.previousNumbers,
          needsReprint: bill.needsReprint,
          customerName: bill.customerName,
          printedTotal: bill.summary.totalAmount,
          savedTotal: typeof body.totalAmount === "number" ? body.totalAmount : null,
          createdAt: bill.createdAt,
          sentAt: new Date().toISOString(),
        },
      ])
      // Bills made from here on continue after this one.
      const checkInRecord = await getCheckIn(storeId)
      if (checkInRecord) {
        await saveCheckIn(storeId, {
          ...checkInRecord,
          numbering: { ...checkInRecord.numbering, count: checkInRecord.numbering.count + 1 },
        })
      }
      result.sent += 1
      continue
    }

    if (body.status === "NUMBER_TAKEN" && body.expectedNumber && body.expectedNumber !== bill.invoiceNumber && renumberTries < 3) {
      renumberTries += 1
      const prefix = (await getCheckIn(storeId))?.numbering.prefix ?? bill.invoiceNumber.split("-").slice(0, -2).join("-")
      const expected = parseInvoiceNumber(prefix, body.expectedNumber)
      if (expected) {
        await saveQueue(storeId, renumber(await getQueue(storeId), 0, expected.seq, prefix))
        result.renumbered = true
        continue
      }
    }

    if (body.status === "REFUSED" || body.status === "NUMBER_TAKEN") {
      const message = body.message ?? "The server refused this bill."
      const current = await getQueue(storeId)
      await saveQueue(
        storeId,
        current.map((b) =>
          b.clientId === bill.clientId
            ? {
                ...b,
                status: "REFUSED" as const,
                problem: message,
                fields: body.customerId ? { ...b.fields, customerId: body.customerId } : b.fields,
              }
            : b,
        ),
      )
      result.stopped = { reason: "REFUSED", message }
      return result
    }
    if (response.status === 401 || body.status === "SIGNED_OUT") {
      result.stopped = { reason: "SIGNED_OUT", message: "Sign in again to send the bills made offline." }
      return result
    }
    if (body.status === "NOT_MAIN_PC") {
      result.stopped = { reason: "NOT_MAIN_PC", message: "This PC is no longer the store's main billing PC." }
      return result
    }
    result.stopped = { reason: "FAILED", message: body.message ?? "Couldn't send a bill — it will be tried again." }
    return result
  }
}

/** Puts a refused bill back in line to be sent again (after fixing the cause). */
export async function retryRefusedBill(storeId: string, clientId: string) {
  await withQueueLock(storeId, async () => {
    const queue = await getQueue(storeId)
    await saveQueue(
      storeId,
      queue.map((b) => (b.clientId === clientId ? { ...b, status: "WAITING" as const, problem: null } : b)),
    )
  })
}

/**
 * Drops a bill that will never be saved (e.g. the piece had already been
 * sold). The bills after it move up one number each and are flagged for a
 * reprint — the series must stay unbroken.
 */
export async function discardOfflineBill(storeId: string, clientId: string) {
  await withQueueLock(storeId, async () => {
    const queue = await getQueue(storeId)
    const index = queue.findIndex((b) => b.clientId === clientId)
    if (index < 0) return
    const prefix = (await getCheckIn(storeId))?.numbering.prefix
    const dropped = queue[index]
    const rest = queue.filter((b) => b.clientId !== clientId)
    const parsed = prefix ? parseInvoiceNumber(prefix, dropped.invoiceNumber) : null
    await saveQueue(storeId, parsed && prefix ? renumber(rest, index, parsed.seq, prefix) : rest)
  })
}

/**
 * Sign-out on this PC: end the hold first (while the session still works),
 * then delete the local copy. Bills made offline stay queued — the next
 * person to sign in on this PC sends them.
 */
export async function prepareOfflineForSignOut() {
  const storeId = await getLastStoreId()
  if (storeId) {
    await Promise.race([signOffMainPc(storeId), new Promise((resolve) => setTimeout(resolve, 1500))])
  }
  await clearOfflineSnapshots()
}
