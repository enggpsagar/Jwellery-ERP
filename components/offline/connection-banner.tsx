"use client"

import { useEffect, useRef, useState } from "react"
import { CheckCircle2, WifiOff } from "lucide-react"

import {
  clearConnectionTrouble,
  probeConnection,
  useConnectionStatus,
} from "@/lib/offline/connection"
import { useOfflineDevice } from "@/components/offline/offline-device-provider"

const PROBE_EVERY_MS = 10_000
const BACK_ONLINE_SHOWN_MS = 4_000

/**
 * The bar under the top bar while the shop has no working connection, and a
 * short "back online" note after it returns. Every dashboard page renders it
 * (app/(dashboard)/layout.tsx).
 *
 * While the browser reports a network but a save failed on it ("trouble"),
 * it re-checks with a tiny static request every 10 s (only while the tab is
 * visible) and clears itself once one gets through.
 */
export function ConnectionBanner() {
  const status = useConnectionStatus()
  const device = useOfflineDevice()
  const [showBackOnline, setShowBackOnline] = useState(false)
  const wasDown = useRef(false)

  useEffect(() => {
    if (status !== "online") {
      wasDown.current = true
      setShowBackOnline(false)
      return
    }
    if (!wasDown.current) return
    wasDown.current = false
    setShowBackOnline(true)
    const timer = window.setTimeout(() => setShowBackOnline(false), BACK_ONLINE_SHOWN_MS)
    return () => window.clearTimeout(timer)
  }, [status])

  useEffect(() => {
    if (status !== "trouble") return
    let cancelled = false
    const check = async () => {
      if (document.visibilityState !== "visible") return
      if (await probeConnection()) {
        if (!cancelled) clearConnectionTrouble()
      }
    }
    const timer = window.setInterval(check, PROBE_EVERY_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [status])

  if (status === "online" && !showBackOnline) return null

  if (status === "online") {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="connection-banner"
        data-state="back-online"
        className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-6 py-2 text-sm text-emerald-900"
      >
        <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
        <span>Back online. You can save again.</span>
      </div>
    )
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="connection-banner"
      data-state={status}
      className="flex items-start gap-2 border-b border-amber-300 bg-amber-50 px-6 py-2 text-sm text-amber-950"
    >
      <WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        <strong className="font-semibold">
          {status === "offline" ? "No internet connection." : "Can't reach the server."}
        </strong>{" "}
        You can keep filling in an invoice, estimate or quotation. It is kept on this
        device, but nothing is saved to your books until the connection is back.
        {device.registered && device.snapshotAt ? (
          <>
            {" "}
            {/* A full page load on purpose: with no connection the service
                worker answers it with the saved offline counter. */}
            <a href="/offline" className="font-semibold underline underline-offset-2">
              Open the offline counter
            </a>{" "}
            to look up stock, parties and rates.
          </>
        ) : null}
      </span>
    </div>
  )
}
