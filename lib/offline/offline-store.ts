"use client"

/**
 * What the main billing PC keeps in the browser (offline phase 2), in
 * IndexedDB because the local copy is far too big for localStorage.
 *
 * - `device:<storeId>` — this PC's device key for that store
 *   ({ id, secret, name }). Survives sign-out: it identifies the PC, and is
 *   useless without a signed-in user (the server needs both).
 * - `snapshot:<storeId>` — the local copy from /api/offline/snapshot.
 *   Deleted at sign-out, when the key is refused, and when the PC is removed.
 * - `last-store` — which store the offline counter opens.
 * - `queue:<storeId>` — bills made offline, not yet saved on the server
 *   (phase 3), oldest first. NEVER deleted at sign-out or when the PC is
 *   removed: each is a bill a customer was handed. Only sending (or the
 *   user discarding one) removes a bill.
 * - `sent:<storeId>` — bills sent in the last 7 days, for the "made offline"
 *   list (number changes and printed-vs-saved differences to look at).
 * - `checkin:<storeId>` — the last successful check-in: when, and where the
 *   invoice series stood (lib/offline/offline-sync.ts).
 *
 * Nothing here is ever sent anywhere except the device key, back to our own
 * server, as the X-Offline-Device header.
 */

import type { InvoiceNumbering } from "@/lib/billing/invoice-number"

const DB_NAME = "rl-offline"
const DB_VERSION = 1
const STORE = "kv"

export const OFFLINE_DEVICE_HEADER = "X-Offline-Device"

export type OfflineDeviceKey = { id: string; secret: string; name: string }

export type OfflineSnapshot = {
  v: 1
  storeId: string
  storeName: string
  deviceId: string
  deviceName: string
  userId: string
  generatedAt: string
  // Shapes are the server's (lib/billing/new-invoice-data.ts,
  // lib/selling-rates.ts); typed loosely here so this client module never
  // imports server code.
  sellingRates: Array<{
    metalId: string
    metalName: string
    unit: string
    isGemstone: boolean
    rows: Array<Record<string, unknown>>
  }>
  invoice: Record<string, unknown> & {
    customers: Array<{ id: string; name: string; phone: string | null; customerCode: string | null; state: string | null }>
    stockItems: Array<Record<string, unknown> & { id: string; stockCode: string; productName: string; quantity: number }>
  }
  // Phase 3 (absent in a copy saved before it).
  printSettings?: Record<string, unknown> & { invoiceTemplate?: string; printLayout?: string }
  weightSettings?: Record<string, unknown>
  numbering?: InvoiceNumbering
  metalPurities?: Record<string, Array<Record<string, unknown>>>
  printCustomers?: Array<{
    id: string
    name: string
    phone: string | null
    gstin: string | null
    panNumber: string | null
    registrationId: string | null
    addressLine1: string | null
    addressLine2: string | null
    city: string | null
    state: string | null
    pincode: string | null
  }>
}

export type OfflineWalkIn = { id: string; name: string; phone: string | null }

/** What the form showed when the bill was saved — what was printed. */
export type OfflineInvoiceSummary = {
  subtotal: number
  makingCharges: number
  stoneCharges: number
  discount: number
  taxAmount: number
  roundOffAmount: number
  totalAmount: number
  paidAmount: number
  balanceAmount: number
  lineTotals: number[]
}

export type OfflineBill = {
  clientId: string
  invoiceNumber: string
  /** Numbers it had before a renumbering (oldest first). */
  previousNumbers: string[]
  needsReprint: boolean
  createdAt: string
  userId: string
  customerName: string
  /** The form's fields, sent to createInvoice as they are. */
  fields: Record<string, string>
  walkIn: OfflineWalkIn | null
  summary: OfflineInvoiceSummary
  /** REFUSED: the server's checks said no (`problem`) — edit or discard it. */
  status: "WAITING" | "REFUSED"
  problem: string | null
}

export type SentBill = {
  clientId: string
  invoiceId: string
  invoiceNumber: string
  previousNumbers: string[]
  needsReprint: boolean
  customerName: string
  printedTotal: number
  savedTotal: number | null
  createdAt: string
  sentAt: string
}

export type CheckInRecord = {
  /** This PC's clock at the last successful check-in. */
  at: number
  numbering: InvoiceNumbering
  /** The Store Owner released the hold while the PC was away. */
  released: boolean
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available"))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb()
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const request = run(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(request ? request.result : undefined)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

async function get<T>(key: string): Promise<T | null> {
  try {
    return ((await withStore<T>("readonly", (store) => store.get(key) as IDBRequest<T>)) ?? null) as T | null
  } catch {
    return null
  }
}

async function put(key: string, value: unknown) {
  await withStore("readwrite", (store) => {
    store.put(value, key)
  })
}

async function del(key: string) {
  try {
    await withStore("readwrite", (store) => {
      store.delete(key)
    })
  } catch {
    // ignore
  }
}

export const getDeviceKey = (storeId: string) => get<OfflineDeviceKey>(`device:${storeId}`)
export const saveDeviceKey = (storeId: string, key: OfflineDeviceKey) => put(`device:${storeId}`, key)

export const getSnapshot = (storeId: string) => get<OfflineSnapshot>(`snapshot:${storeId}`)
export const saveSnapshot = (snapshot: OfflineSnapshot) => put(`snapshot:${snapshot.storeId}`, snapshot)

export const getLastStoreId = () => get<string>("last-store")
export const saveLastStoreId = (storeId: string) => put("last-store", storeId)

export const getQueue = async (storeId: string) => (await get<OfflineBill[]>(`queue:${storeId}`)) ?? []
export const saveQueue = (storeId: string, bills: OfflineBill[]) => put(`queue:${storeId}`, bills)
export const getSent = async (storeId: string) => (await get<SentBill[]>(`sent:${storeId}`)) ?? []
export const saveSent = (storeId: string, bills: SentBill[]) =>
  put(
    `sent:${storeId}`,
    bills.filter((bill) => Date.now() - new Date(bill.sentAt).getTime() < 7 * 24 * 60 * 60 * 1000).slice(-500),
  )
export const getCheckIn = (storeId: string) => get<CheckInRecord>(`checkin:${storeId}`)
export const saveCheckIn = (storeId: string, record: CheckInRecord) => put(`checkin:${storeId}`, record)

/** Stores that still have bills made offline waiting on this PC. */
export async function storesWithQueuedBills(): Promise<string[]> {
  try {
    const keys = (await withStore<IDBValidKey[]>("readonly", (store) => store.getAllKeys())) ?? []
    const stores: string[] = []
    for (const key of keys) {
      if (typeof key !== "string" || !key.startsWith("queue:")) continue
      const storeId = key.slice("queue:".length)
      if ((await getQueue(storeId)).length) stores.push(storeId)
    }
    return stores
  } catch {
    return []
  }
}

/**
 * One writer at a time for a store's queue — every tab of the app, and the
 * sync, go through this (Web Locks where the browser has them).
 */
export async function withQueueLock<T>(storeId: string, run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined
  if (!locks) return run()
  return locks.request(`rl-offline-queue:${storeId}`, run) as Promise<T>
}

/** This PC stops being the main billing PC for the store (removed, or refused). */
export async function forgetDevice(storeId: string) {
  await del(`device:${storeId}`)
  await del(`snapshot:${storeId}`)
}

/**
 * Sign-out: every local copy goes (device keys stay — see the file comment).
 * Bounded wait so a slow disk never holds up signing out.
 */
export async function clearOfflineSnapshots() {
  const work = (async () => {
    try {
      const keys = (await withStore<IDBValidKey[]>("readonly", (store) => store.getAllKeys())) ?? []
      await withStore("readwrite", (store) => {
        for (const key of keys) {
          if (typeof key === "string" && (key.startsWith("snapshot:") || key === "last-store")) store.delete(key)
        }
      })
    } catch {
      // ignore
    }
  })()
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 1500))])
}

export function deviceHeader(key: OfflineDeviceKey) {
  return `${key.id}.${key.secret}`
}
