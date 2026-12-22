"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Camera, Plus, ScanLine, Square, Wifi } from "lucide-react"

import {
  pollScanSession,
  startScanSession,
  stopScanSession,
} from "@/lib/actions/scan-session-actions"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Loader } from "@/components/ui/loader"
import { WebcamQrScanner } from "@/components/shared/webcam-qr-scanner"

/**
 * "Add item by scanning" for a billing screen, by either route.
 *
 * A camera on this device is the direct one: it decodes in the page and
 * hands the id straight to the form. A phone is the other, for counters with
 * no webcam or where the tags are easier to reach than the screen — it
 * cannot hold the invoice, so it scans into a session and this listens.
 *
 * The phone route polls rather than holding a socket. Scans are seconds
 * apart and arrive in ones, so a two-second poll is indistinguishable from a
 * push at the counter — and it keeps working on serverless hosting, where a
 * long-lived connection is the thing that does not.
 */

const POLL_MS = 2000

export function ScanToAddPanel({
  onScanned,
  onAddManualItem,
  cameraOnly = false,
  className,
}: {
  /** Offline counter: no phone route (it needs the server). */
  cameraOnly?: boolean
  /** Extra classes for the outer card — e.g. h-full when it sits beside
   * the Customer Exchange card on New Invoice. */
  className?: string
  /** Called once per scan, in the order the tags were scanned. */
  onScanned: (stockId: string) => void
  /** Adds a blank, hand-typed line — offered alongside the two scan routes
   * since this is where a line item actually gets created, rather than as a
   * separate control elsewhere on the page. Omit to hide the button. */
  onAddManualItem?: () => void
}) {
  const [sessionId, setSessionId] = useState<string | null>(null)

  // The two routes are independent: the camera on this device needs no
  // session, because there is no second device to coordinate with.
  const [webcamOpen, setWebcamOpen] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [count, setCount] = useState(0)
  const [lastAt, setLastAt] = useState<string | null>(null)

  // Held in a ref as well as state: the poll loop closes over these, and
  // reading them from state would poll with whatever values existed when the
  // interval was created.
  const sinceRef = useRef<string | undefined>(undefined)
  const onScannedRef = useRef(onScanned)
  onScannedRef.current = onScanned

  const start = useCallback(async () => {
    setStarting(true)
    setError(null)
    try {
      const session = await startScanSession()
      sinceRef.current = undefined
      setCount(0)
      setSessionId(session.sessionId)
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Could not start scanning. Check you can create invoices here."
      )
    } finally {
      setStarting(false)
    }
  }, [])

  const stop = useCallback(async () => {
    const id = sessionId
    setSessionId(null)
    setLastAt(null)
    if (id) {
      try {
        await stopScanSession(id)
      } catch {
        // A session left open expires on its own; failing to close it is not
        // worth an error in front of someone mid-sale.
      }
    }
  }, [sessionId])

  useEffect(() => {
    if (!sessionId) return

    let cancelled = false

    const tick = async () => {
      try {
        const result = await pollScanSession(sessionId, sinceRef.current)
        if (cancelled) return

        if (!result.active) {
          setSessionId(null)
          return
        }

        for (const item of result.items) {
          onScannedRef.current(item.stockId)
          // Advanced per item so a failure part-way through does not replay
          // the ones already added.
          sinceRef.current = new Date(item.scannedAt).toISOString()
        }

        if (result.items.length > 0) {
          setCount((previous) => previous + result.items.length)
          setLastAt(new Date().toLocaleTimeString("en-IN"))
        }
      } catch {
        // A dropped poll is not worth reporting — the next one recovers, and
        // `since` means nothing is lost in between.
      }
    }

    // Hidden tabs don't poll (each poll is a server invocation, and a
    // forgotten session would otherwise run for its full hour). Nothing is
    // lost: `since` picks up every scan made meanwhile once the tab is shown.
    const visibleTick = () => {
      if (document.visibilityState === "visible") tick()
    }

    const interval = setInterval(visibleTick, POLL_MS)
    document.addEventListener("visibilitychange", visibleTick)
    tick()

    return () => {
      cancelled = true
      clearInterval(interval)
      document.removeEventListener("visibilitychange", visibleTick)
    }
  }, [sessionId])

  // Close the session when the page goes away, so an abandoned tab does not
  // keep claiming scans until it expires.
  useEffect(() => {
    if (!sessionId) return

    const close = () => {
      navigator.sendBeacon?.("/api/scan-session/close", sessionId)
    }

    window.addEventListener("pagehide", close)
    return () => window.removeEventListener("pagehide", close)
  }, [sessionId])

  if (!sessionId) {
    return (
      <div className={cn("rounded-lg border border-dashed border-yellow-400 bg-yellow-50 p-4", className)}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium">Add items by scanning</p>
            <p className="text-xs text-muted-foreground">
              Use a camera on this computer, or scan with your phone — either
              way the tags become line items here.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {/* Each of the three ways onto this line gets its own one of
                this app's chart hues (same solid-fill convention as the
                header's Sale/Purchase buttons) so they read as three
                distinct, equally prominent entry points rather than one
                primary action with two grey afterthoughts. */}
            {onAddManualItem ? (
              <Button
                type="button"
                onClick={onAddManualItem}
                className="bg-[var(--chart-4)] text-white shadow-sm hover:bg-[color-mix(in_oklab,var(--chart-4)_88%,black)]"
              >
                <Plus className="mr-1.5 size-4" />
                Add Item
              </Button>
            ) : null}

            <Button
              type="button"
              onClick={() => setWebcamOpen(true)}
              className="bg-[var(--chart-1)] text-white shadow-sm hover:bg-[color-mix(in_oklab,var(--chart-1)_88%,black)]"
            >
              <Camera className="mr-1.5 size-4" />
              Use this camera
            </Button>

            {cameraOnly ? null : <Button
              type="button"
              onClick={start}
              disabled={starting}
              className="bg-[var(--chart-3)] text-white shadow-sm hover:bg-[color-mix(in_oklab,var(--chart-3)_88%,black)]"
            >
              {starting ? (
                <Loader className="mr-1.5 size-4" />
              ) : (
                <ScanLine className="mr-1.5 size-4" />
              )}
              {starting ? "Starting..." : "Scan with phone"}
            </Button>}
          </div>
        </div>

        {error ? (
          <p className="mt-2 text-xs text-destructive">{error}</p>
        ) : null}

        {webcamOpen ? (
          <div className="mt-3">
            <WebcamQrScanner
              onScanned={onScanned}
              onClose={() => setWebcamOpen(false)}
            />
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div
      className={cn(
        "rounded-lg border border-[color-mix(in_oklab,var(--chart-3)_45%,transparent)] bg-[color-mix(in_oklab,var(--chart-3)_7%,transparent)] p-4",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="relative mt-1 flex size-2.5">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-[var(--chart-3)] opacity-60" />
            <span className="relative inline-flex size-2.5 rounded-full bg-[var(--chart-3)]" />
          </span>

          <div>
            <p className="text-sm font-medium">Listening for scans</p>
            <p className="text-xs text-muted-foreground">
              Open the camera on your phone and scan a tag. Keep scanning —
              each one is added as a new line.
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {count} scanned
              {lastAt ? ` · last at ${lastAt}` : ""}
            </p>
          </div>
        </div>

        <Button type="button" variant="outline" onClick={stop}>
          <Square className="mr-1.5 size-3.5" />
          Stop
        </Button>
      </div>

      <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Wifi className="size-3.5" />
        Your phone must be signed in to the same account.
      </p>
    </div>
  )
}
