/**
 * Unsaved sale forms kept on this device (phase 1 of the offline plan), so a
 * dropped connection, a closed tab or a browser crash doesn't throw away an
 * invoice / estimate / quotation being typed at the counter.
 *
 * Kept small on purpose: one entry per form per user per store, in
 * localStorage, deleted once the document is saved, when the form is reset,
 * at sign-out, and after DRAFT_MAX_AGE_MS. Only what the user typed into the
 * form is stored (party id, lines, payment rows) — never ledger figures or
 * anything else the server holds.
 *
 * Client-safe; no DB imports.
 */

export const DRAFT_STORAGE_PREFIX = "rl-form-draft:"

/** A draft older than this is dropped rather than offered back. */
export const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** Fired by ResetFormWrapper just before it clears a form. */
export const FORM_RESET_EVENT = "rl-form-reset"

export type StoredFormDraft<T> = {
  v: 1
  savedAt: number
  data: T
}

export function draftStorageKey(scope: string, formName: string) {
  return `${DRAFT_STORAGE_PREFIX}${scope}:${formName}`
}

export function readFormDraft<T>(key: string, now = Date.now()): StoredFormDraft<T> | null {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredFormDraft<T>
    if (parsed?.v !== 1 || typeof parsed.savedAt !== "number" || !parsed.data) {
      window.localStorage.removeItem(key)
      return null
    }
    if (now - parsed.savedAt > DRAFT_MAX_AGE_MS) {
      window.localStorage.removeItem(key)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function writeFormDraft<T>(key: string, data: T) {
  try {
    const entry: StoredFormDraft<T> = { v: 1, savedAt: Date.now(), data }
    window.localStorage.setItem(key, JSON.stringify(entry))
  } catch {
    // Full or blocked storage: the form still works, it just isn't kept.
  }
}

export function removeFormDraft(key: string) {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

/** Every kept draft on this device — called at sign-out. */
export function clearAllFormDrafts() {
  try {
    const keys: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)
      if (key?.startsWith(DRAFT_STORAGE_PREFIX)) keys.push(key)
    }
    for (const key of keys) window.localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

/** Drafts past their age, for any user — run once per page load. */
export function pruneExpiredFormDrafts(now = Date.now()) {
  try {
    const keys: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)
      if (key?.startsWith(DRAFT_STORAGE_PREFIX)) keys.push(key)
    }
    for (const key of keys) readFormDraft(key, now)
  } catch {
    // ignore
  }
}
