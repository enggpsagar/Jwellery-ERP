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
 *
 * Nothing here is ever sent anywhere except the device key, back to our own
 * server, as the X-Offline-Device header.
 */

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
