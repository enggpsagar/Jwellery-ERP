"use client"

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"

import {
  deviceHeader,
  forgetDevice,
  getDeviceKey,
  getSnapshot,
  OFFLINE_DEVICE_HEADER,
  saveLastStoreId,
  saveSnapshot,
  type OfflineSnapshot,
} from "@/lib/offline/offline-store"
import { useMainPcHeartbeat, type MainPcHeartbeat } from "@/components/offline/use-main-pc-heartbeat"

/** How often the main billing PC refreshes its local copy while online. */
const REFRESH_EVERY_MS = 5 * 60 * 1000

export type OfflineDeviceState = {
  /** This browser is the active store's main billing PC. */
  registered: boolean
  /** When the local copy on this PC was made (server time), if any. */
  snapshotAt: string | null
  /** Last refresh failed with this message (shown in Settings). */
  error: string | null
  refreshing: boolean
  /** Re-reads the device key (after registering) and refreshes now. */
  refresh: () => Promise<void>
  /** Phase 3: check-ins and bills made offline waiting to be sent. */
  heartbeat: MainPcHeartbeat | null
}

const OfflineDeviceContext = createContext<OfflineDeviceState>({
  registered: false,
  snapshotAt: null,
  error: null,
  refreshing: false,
  refresh: async () => {},
  heartbeat: null,
})

export function useOfflineDevice() {
  return useContext(OfflineDeviceContext)
}

/** Ask the service worker to keep the offline counter page and its files. */
function warmOfflinePage() {
  navigator.serviceWorker?.controller?.postMessage({ type: "warm-offline" })
  // The camera scanner loads its QR decoder on first use — load it now, so
  // the service worker has it for the offline counter.
  void import("jsqr").catch(() => {})
}

/**
 * Keeps the main billing PC's local copy fresh (offline phase 2): on load,
 * every 5 minutes while the tab is visible, and when the connection returns.
 * Does nothing at all on any browser that isn't the registered PC. Rendered
 * once, in app/(dashboard)/layout.tsx.
 */
export function OfflineDeviceProvider({
  storeId,
  children,
}: {
  storeId: string | null
  children: React.ReactNode
}) {
  const [registered, setRegistered] = useState(false)
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const busy = useRef(false)
  const heartbeat = useMainPcHeartbeat(storeId, registered)

  const refresh = useCallback(async () => {
    if (!storeId || busy.current) return
    const key = await getDeviceKey(storeId)
    setRegistered(Boolean(key))
    if (!key) return

    await saveLastStoreId(storeId)
    const existing = await getSnapshot(storeId)
    if (existing) setSnapshotAt(existing.generatedAt)
    if (typeof navigator !== "undefined" && navigator.onLine === false) return

    busy.current = true
    setRefreshing(true)
    try {
      const response = await fetch("/api/offline/snapshot", {
        cache: "no-store",
        headers: { [OFFLINE_DEVICE_HEADER]: deviceHeader(key) },
      })
      const body = await response.json().catch(() => null)
      if (response.status === 403 && body?.code === "DEVICE_NOT_REGISTERED") {
        // Removed in Settings, or another PC took over: drop everything.
        await forgetDevice(storeId)
        setRegistered(false)
        setSnapshotAt(null)
        setError(null)
        return
      }
      if (!response.ok || !body) {
        setError(body?.message ?? "Couldn't update the local copy.")
        return
      }
      await saveSnapshot(body as OfflineSnapshot)
      setSnapshotAt((body as OfflineSnapshot).generatedAt)
      setError(null)
      warmOfflinePage()
    } catch {
      // Offline or the server is unreachable — the last copy stays.
      setError("Couldn't reach the server to update the local copy.")
    } finally {
      busy.current = false
      setRefreshing(false)
    }
  }, [storeId])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh()
    }, REFRESH_EVERY_MS)
    const onOnline = () => void refresh()
    window.addEventListener("online", onOnline)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("online", onOnline)
    }
  }, [refresh])

  return (
    <OfflineDeviceContext.Provider
      value={{ registered, snapshotAt, error, refreshing, refresh, heartbeat: registered ? heartbeat : null }}
    >
      {children}
    </OfflineDeviceContext.Provider>
  )
}
