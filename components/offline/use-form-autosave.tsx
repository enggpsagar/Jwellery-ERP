"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { format, isToday, isYesterday } from "date-fns"
import { History } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useFormDraftScope } from "@/components/offline/form-draft-scope"
import {
  FORM_RESET_EVENT,
  draftStorageKey,
  readFormDraft,
  removeFormDraft,
  writeFormDraft,
  type StoredFormDraft,
} from "@/lib/offline/form-drafts"

const SAVE_DELAY_MS = 500

type Options<T> = {
  /** Stable per form: "invoice", "estimate", "quotation". */
  formName: string
  /** Create flows only — editing an existing document isn't kept. */
  enabled: boolean
  formRef: React.RefObject<HTMLFormElement | null>
  /** The form's current content (the same shape as its "park the draft"
   * snapshot, so one restore function serves both). */
  build: () => T
  /** False for a form nobody has typed into yet: nothing is written. */
  hasContent: (draft: T) => boolean
  /** State the draft is built from; a change schedules a save. Uncontrolled
   * inputs (dates, notes) are caught by listening to the form's own
   * input/change events. */
  watch: unknown[]
}

/**
 * Keeps an unsaved create form on this device as it's typed (see
 * lib/offline/form-drafts.ts), and on the next visit offers it back.
 *
 * The form decides what restoring means (`offer` → its own apply function);
 * the hook only stores, offers and clears. Call `clear()` once the document
 * is saved, and `suppressOffer()` when the form already restored a draft
 * parked for the "create a new party" round trip.
 */
export function useFormAutosave<T>({ formName, enabled, formRef, build, hasContent, watch }: Options<T>) {
  const scope = useFormDraftScope()
  const key = enabled && scope ? draftStorageKey(scope, formName) : null

  const [offer, setOffer] = useState<StoredFormDraft<T> | null>(null)
  const suppressedRef = useRef(false)
  const clearedRef = useRef(false)
  const timerRef = useRef<number | null>(null)

  const buildRef = useRef(build)
  const hasContentRef = useRef(hasContent)
  buildRef.current = build
  hasContentRef.current = hasContent

  const saveNow = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (!key || clearedRef.current) return
    const draft = buildRef.current()
    if (!hasContentRef.current(draft)) return
    writeFormDraft(key, draft)
  }, [key])

  const scheduleSave = useCallback(() => {
    if (!key) return
    clearedRef.current = false
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(saveNow, SAVE_DELAY_MS)
  }, [key, saveNow])

  // Offer what was kept last time (read once, after mount — localStorage
  // doesn't exist during the server render).
  useEffect(() => {
    if (!key || suppressedRef.current) return
    const stored = readFormDraft<T>(key)
    if (stored && hasContentRef.current(stored.data)) setOffer(stored)
  }, [key])

  // State changes. The first run is the initial render — nothing typed yet.
  const firstRunRef = useRef(true)
  useEffect(() => {
    if (firstRunRef.current) {
      firstRunRef.current = false
      return
    }
    scheduleSave()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, watch)

  // Uncontrolled fields, reset, leaving the page.
  useEffect(() => {
    if (!key) return
    const form = formRef.current
    const onInput = () => scheduleSave()
    const onReset = () => {
      clearedRef.current = true
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      removeFormDraft(key)
    }
    const onHide = () => {
      if (document.visibilityState === "hidden") saveNow()
    }
    form?.addEventListener("input", onInput)
    form?.addEventListener("change", onInput)
    window.addEventListener(FORM_RESET_EVENT, onReset)
    window.addEventListener("pagehide", saveNow)
    document.addEventListener("visibilitychange", onHide)
    return () => {
      form?.removeEventListener("input", onInput)
      form?.removeEventListener("change", onInput)
      window.removeEventListener(FORM_RESET_EVENT, onReset)
      window.removeEventListener("pagehide", saveNow)
      document.removeEventListener("visibilitychange", onHide)
      // Leaving the page inside the app: keep the last few keystrokes too.
      if (timerRef.current !== null) saveNow()
    }
  }, [key, formRef, scheduleSave, saveNow])

  /** Hands the offered draft to the form and stops offering it. */
  const takeOffer = useCallback((): T | null => {
    const data = offer?.data ?? null
    setOffer(null)
    return data
  }, [offer])

  /** "Discard": forget the kept draft. */
  const discardOffer = useCallback(() => {
    setOffer(null)
    if (key) removeFormDraft(key)
  }, [key])

  const suppressOffer = useCallback(() => {
    suppressedRef.current = true
    setOffer(null)
  }, [])

  /** The document was saved: nothing to keep any more. */
  const clear = useCallback(() => {
    clearedRef.current = true
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setOffer(null)
    if (key) removeFormDraft(key)
  }, [key])

  return { offer, takeOffer, discardOffer, suppressOffer, clear }
}

function describeSavedAt(savedAt: number) {
  const date = new Date(savedAt)
  const time = format(date, "h:mm a")
  if (isToday(date)) return `today at ${time}`
  if (isYesterday(date)) return `yesterday at ${time}`
  return `${format(date, "d MMM")} at ${time}`
}

/** The "pick up where you left off" bar at the top of a create form. */
export function FormDraftNotice({
  savedAt,
  documentLabel,
  details,
  onRestore,
  onDiscard,
}: {
  savedAt: number
  /** "invoice", "estimate", "quotation" */
  documentLabel: string
  /** e.g. "Rohit Sharma · 3 items" */
  details?: string
  onRestore: () => void
  onDiscard: () => void
}) {
  return (
    <div
      role="region"
      aria-label={`Unsaved ${documentLabel}`}
      data-testid="form-draft-notice"
      className="flex flex-col gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-2">
        <History className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <p>
          <strong className="font-semibold">You have an unsaved {documentLabel}</strong> from{" "}
          {describeSavedAt(savedAt)}
          {details ? ` (${details})` : ""}. It was kept on this device.
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button type="button" size="sm" onClick={onRestore}>
          Restore it
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onDiscard}>
          Discard
        </Button>
      </div>
    </div>
  )
}
