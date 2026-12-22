import { NextResponse } from "next/server"

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { getCurrentUser } from "@/lib/auth/auth"
import { getEffectiveStoreId } from "@/lib/store-context"
import { OFFLINE_DEVICE_HEADER, verifyOfflineDevice } from "@/lib/offline/device-key.server"
import { OFFLINE_DEVICE_COOKIE, loadInvoiceNumbering, setOfflineDeviceCookie } from "@/lib/offline/hold.server"

export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store, private" }

function refuse(status: number, code: string, message: string) {
  return NextResponse.json({ code, message }, { status, headers: NO_STORE })
}

/**
 * The main billing PC's check-in (offline phase 3, lib/offline/hold.ts):
 * every ~20 s while online, with how many bills it made offline are still
 * waiting to be sent. `signOff: true` (sign-out, or the window closing while
 * online — sent with navigator.sendBeacon, hence the cookie fallback for the
 * device key) ends the hold at once.
 *
 * Answers with where the invoice series stands — the PC continues it if it
 * then loses the connection — and whether the Store Owner released the hold
 * while the PC was away (its waiting bills' numbers may then be taken).
 */
export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user) return refuse(401, "SIGNED_OUT", "Sign in again.")
  const storeId = await getEffectiveStoreId()
  if (!storeId) return refuse(400, "NO_STORE", "Choose a store first.")

  const cookieHeader = request.headers.get("cookie") ?? ""
  const cookieValue = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${OFFLINE_DEVICE_COOKIE}=`))
    ?.slice(OFFLINE_DEVICE_COOKIE.length + 1)
  const credential = request.headers.get(OFFLINE_DEVICE_HEADER) || (cookieValue ? decodeURIComponent(cookieValue) : null)
  const device = await verifyOfflineDevice(storeId, credential)
  if (!device) return refuse(403, "DEVICE_NOT_REGISTERED", "This PC is not the store's main billing PC.")

  let body: { pending?: unknown; signOff?: unknown } = {}
  try {
    body = await request.json()
  } catch {
    // A beacon with no body still signs off below only if asked; treat as a plain check-in.
  }
  const pending = Math.max(0, Math.min(10_000, Math.floor(Number(body.pending) || 0)))
  const signOff = body.signOff === true

  try {
    const now = new Date()
    const before = await prisma.offlineBillingDevice.findFirst({
      where: { id: device.id, storeId },
      select: { lastCheckInAt: true, holdReleasedAt: true },
    })
    await prisma.offlineBillingDevice.updateMany({
      where: { id: device.id, storeId, revokedAt: null },
      data: signOff
        ? { signedOffAt: now, pendingCount: pending, lastCheckInAt: now }
        : { lastCheckInAt: now, pendingCount: pending },
    })
    const released = Boolean(
      before?.holdReleasedAt && (!before.lastCheckInAt || before.holdReleasedAt >= before.lastCheckInAt),
    )
    const numbering = await loadInvoiceNumbering(storeId)
    const response = NextResponse.json(
      { ok: true, serverNow: now.toISOString(), numbering, released },
      { headers: NO_STORE },
    )
    if (credential) setOfflineDeviceCookie(response, request, credential)
    return response
  } catch (error) {
    logger.error("POST /api/offline/check-in failed", error, { storeId })
    return refuse(500, "CHECK_IN_FAILED", "Check-in failed.")
  }
}
