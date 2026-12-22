"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import { CHECK_IN_EVERY_MS } from "@/lib/offline/hold"
import { getCheckIn, getQueue } from "@/lib/offline/offline-store"
import { checkIn, signOffMainPc, syncQueue, type SyncResult } from "@/lib/offline/offline-sync"

export type MainPcHeartbeat = {
  /** Bills made offline still on this PC. */
  pending: number
  refused: number
  /** This PC's clock at the last successful check-in. */
  lastCheckInAt: number | null
  sending: boolean
  lastSync: SyncResult | null
  /** The Store Owner released the hold while this PC was away. */
  released: boolean
  /** Check in now (and send what's waiting). */
  pulse: () => Promise<void>
}

/**
 * The main billing PC's side of the hold (offline phase 3): checks in every
 * CHECK_IN_EVERY_MS, sends any bills made offline as soon as the server
 * answers, and signs off when the window closes while online. Used by the
 * dashboard (OfflineDeviceProvider) and the offline counter; does nothing
 * unless `enabled` (this PC is registered for the store).
 */
export function useMainPcHeartbeat(storeId: string | null, enabled: boolean): MainPcHeartbeat {
  const [pending, setPending] = useState(0)
  const [refused, setRefused] = useState(0)
  const [lastCheckInAt, setLastCheckInAt] = useState<number | null>(null)
  const [sending, setSending] = useState(false)
  const [lastSync, setLastSync] = useState<SyncResult | null>(null)
  const [released, setReleased] = useState(false)
  const busy = useRef(false)

  const readLocal = useCallback(async () => {
    if (!storeId) return
    const [queue, record] = await Promise.all([getQueue(storeId), getCheckIn(storeId)])
    setPending(queue.length)
    setRefused(queue.filter((bill) => bill.status === "REFUSED").length)
    setLastCheckInAt(record?.at ?? null)
  }, [storeId])

  const pulse = useCallback(async () => {
    if (!storeId || !enabled || busy.current) return
    busy.current = true
    try {
      const first = await checkIn(storeId)
      if (first.ok) {
        setReleased(first.released)
        if ((await getQueue(storeId)).length) {
          setSending(true)
          const result = await syncQueue(storeId)
          setLastSync(result)
          setSending(false)
          await checkIn(storeId)
        }
      }
    } finally {
      busy.current = false
      setSending(false)
      await readLocal()
    }
  }, [storeId, enabled, readLocal])

  useEffect(() => {
    void readLocal()
    if (!enabled || !storeId) return
    void pulse()
    const timer = window.setInterval(() => void pulse(), CHECK_IN_EVERY_MS)
    const onOnline = () => void pulse()
    const onPageHide = () => {
      if (navigator.onLine) void signOffMainPc(storeId, { beacon: true })
    }
    window.addEventListener("online", onOnline)
    window.addEventListener("pagehide", onPageHide)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("online", onOnline)
      window.removeEventListener("pagehide", onPageHide)
    }
  }, [enabled, storeId, pulse, readLocal])

  return { pending, refused, lastCheckInAt, sending, lastSync, released, pulse }
}
