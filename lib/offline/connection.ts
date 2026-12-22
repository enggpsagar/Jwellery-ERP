"use client"

import { useSyncExternalStore } from "react"

/**
 * Connection state for the offline banner and the save guard (phase 1 of the
 * offline plan: nothing is lost when the shop's internet drops).
 *
 * Two signals, because `navigator.onLine` alone is not enough: it only says
 * whether the device has a network, not whether that network reaches the
 * internet (a shop router with its line down still reports "online"). So a
 * save that fails on the network also marks the connection as "trouble",
 * and the banner then checks every few seconds until a request gets through.
 */

export type ConnectionStatus = "online" | "offline" | "trouble"

let trouble = false
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener("online", listener)
  window.addEventListener("offline", listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("online", listener)
    window.removeEventListener("offline", listener)
  }
}

function getSnapshot(): ConnectionStatus {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline"
  return trouble ? "trouble" : "online"
}

function getServerSnapshot(): ConnectionStatus {
  return "online"
}

export function useConnectionStatus(): ConnectionStatus {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

/** A request failed on the network although the device reports a network. */
export function reportConnectionTrouble() {
  if (trouble) return
  trouble = true
  emit()
}

export function clearConnectionTrouble() {
  if (!trouble) return
  trouble = false
  emit()
}

/**
 * One tiny request to our own origin that never touches the database: a
 * static file with caching off. Used only while the banner is up.
 */
export async function probeConnection(): Promise<boolean> {
  try {
    const response = await fetch(`/icon.svg?probe=${Date.now()}`, {
      method: "HEAD",
      cache: "no-store",
    })
    return response.ok || response.status === 304
  } catch {
    return false
  }
}

/**
 * Whether an error is the browser failing to reach the server (as opposed to
 * the server answering with an error). Chrome says "Failed to fetch", Firefox
 * "NetworkError when attempting to fetch resource", Safari "Load failed";
 * Next wraps some as "fetch failed" / "Connection closed".
 */
export function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true
  if (!(error instanceof Error)) return false
  const message = error.message.toLowerCase()
  return (
    message.includes("failed to fetch") ||
    message.includes("networkerror") ||
    message.includes("network error") ||
    message.includes("load failed") ||
    message.includes("fetch failed") ||
    message.includes("connection closed") ||
    message.includes("network request failed")
  )
}

type GuardMessages = {
  /** The device was offline before sending — certainly not saved. */
  offline: string
  /** The request left but no answer came back — it may or may not be saved. */
  dropped: string
}

/** What a form shows for a save that never reached the server (or never came back). */
export function connectionMessages(documentLabel: string, listHint: string): GuardMessages {
  return {
    offline: `You're offline, so the ${documentLabel} was not saved. Everything you entered is still here — save again once the connection is back.`,
    dropped: `The connection dropped while saving, so we can't tell whether the ${documentLabel} was saved. Check ${listHint} before saving again, so it isn't saved twice.`,
  }
}

/**
 * Wraps a form's server action (the `useActionState` kind) so a lost
 * connection comes back as an ordinary failed state with a clear message,
 * instead of an exception. Without this, a server action whose request
 * fails rejects, React hands that to the route's error boundary, and the
 * whole form — every line item typed in — is replaced by "Something went
 * wrong".
 *
 * Never retries by itself: a save whose answer was lost may already have
 * gone through, and saving an invoice twice is worse than asking.
 */
export function withConnectionGuard<S, P>(
  action: (state: S, payload: P) => Promise<S>,
  toFailedState: (message: string, state: S) => S,
  messages: GuardMessages,
): (state: S, payload: P) => Promise<S> {
  return async (state, payload) => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return toFailedState(messages.offline, state)
    }
    try {
      const next = await action(state, payload)
      clearConnectionTrouble()
      return next
    } catch (error) {
      if (!isNetworkError(error)) throw error
      reportConnectionTrouble()
      // The request was already on its way, so even if the device now
      // reports offline we can't know whether the server got it.
      return toFailedState(messages.dropped, state)
    }
  }
}
