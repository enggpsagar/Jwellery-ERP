/**
 * Offline phase 3 — the main billing PC's hold. Pure: shared by the server
 * (who may create invoices right now) and the PC (when it may start
 * numbering offline).
 *
 * The main PC checks in every CHECK_IN_EVERY_MS while online. When it goes
 * silent without signing off, other devices stop creating invoices,
 * estimates and quotations after HOLD_AFTER_SILENCE_MS, so the PC can carry
 * on the store's single invoice series by itself. The PC waits
 * FIRST_OFFLINE_NUMBER_AFTER_MS since its last check-in before its first
 * offline number — by then nobody else can be numbering. A bill another
 * device saved in between is caught at sync (the number is taken) and the
 * PC's waiting bills are renumbered and flagged for a reprint.
 *
 * The hold ends with a clean sign-off (and no bills waiting), the Store
 * Owner's release, or OFFLINE_LIMIT_MS of silence — the PC stops billing
 * offline at that point too. While the PC has bills waiting to be sent, the
 * hold stays on whatever the silence: those bills' numbers are spoken for.
 */
export const CHECK_IN_EVERY_MS = 20_000
// Generous on purpose: a browser runs timers in a background or minimised
// tab only about once a minute, so a main PC that is merely out of sight
// can go ~60 s between check-ins without being offline at all.
export const HOLD_AFTER_SILENCE_MS = 90_000
export const FIRST_OFFLINE_NUMBER_AFTER_MS = 120_000
export const OFFLINE_LIMIT_MS = 24 * 60 * 60 * 1000
/** Bills one offline spell may make before the PC must connect. */
export const OFFLINE_BILL_LIMIT = 200

export type HoldFacts = {
  lastCheckInAt: Date | null
  signedOffAt: Date | null
  pendingCount: number
  holdReleasedAt: Date | null
}

export type HoldState =
  | { held: false }
  | { held: true; reason: "SILENT" | "PENDING"; since: Date }

export function holdState(facts: HoldFacts, now: Date = new Date()): HoldState {
  const last = facts.lastCheckInAt
  if (!last) return { held: false }
  if (facts.holdReleasedAt && facts.holdReleasedAt.getTime() >= last.getTime()) return { held: false }
  if (facts.pendingCount > 0) return { held: true, reason: "PENDING", since: last }
  if (facts.signedOffAt && facts.signedOffAt.getTime() >= last.getTime()) return { held: false }
  const silent = now.getTime() - last.getTime()
  if (silent > HOLD_AFTER_SILENCE_MS && silent < OFFLINE_LIMIT_MS) {
    return { held: true, reason: "SILENT", since: last }
  }
  return { held: false }
}

/** May the PC number a bill offline now, given when it last checked in? */
export function mayBillOffline(lastCheckInAt: number | null, now: number = Date.now()) {
  if (!lastCheckInAt) return { ok: false as const, reason: "NEVER_CHECKED_IN" as const }
  const silent = now - lastCheckInAt
  if (silent >= OFFLINE_LIMIT_MS) return { ok: false as const, reason: "TOO_LONG" as const }
  if (silent < FIRST_OFFLINE_NUMBER_AFTER_MS) {
    return { ok: false as const, reason: "WAIT" as const, waitMs: FIRST_OFFLINE_NUMBER_AFTER_MS - silent }
  }
  return { ok: true as const }
}
