"use server"

// Settings › Offline billing: register / replace / remove the store's main
// billing PC (offline phase 2). Store Owner only — the role in the ACTIVE
// store — and scoped to that one store. At most one live device per store:
// registering a new one retires the old one in the same transaction, under a
// per-store advisory lock so two simultaneous registrations can't both win.

import { revalidatePath } from "next/cache"
import { UserRole } from "@prisma/client"

import { prisma } from "@/lib/prisma"
import { getCurrentUser } from "@/lib/auth/auth"
import { getEffectiveAccess, requireStoreScope } from "@/lib/store-context"
import { actionErrorMessage } from "@/lib/action-error"
import { logger } from "@/lib/logger"
import { hashDeviceSecret, newDeviceSecret } from "@/lib/offline/device-key.server"
import { holdState } from "@/lib/offline/hold"

async function requireStoreOwner() {
  const access = await getEffectiveAccess()
  // The Store Owner, or a Super Admin in the store (only reachable through
  // that store's Collaboration Code) setting up the counter PC for them.
  if (!access || (access.role !== UserRole.ADMIN && access.role !== UserRole.SUPER_ADMIN)) {
    throw new Error("Only the Store Owner can set up the main billing PC.")
  }
  return requireStoreScope()
}

export type OfflineDeviceRow = {
  id: string
  name: string
  registeredByName: string | null
  createdAt: string
  lastSeenAt: string | null
  /** Offline phase 3: last check-in, bills it said were waiting, the hold. */
  lastCheckInAt: string | null
  pendingCount: number
  hold: { held: false } | { held: true; reason: "SILENT" | "PENDING"; since: string }
}

export async function getOfflineBillingDevice(): Promise<OfflineDeviceRow | null> {
  const storeId = await requireStoreScope()
  const device = await prisma.offlineBillingDevice.findFirst({
    where: { storeId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      registeredByName: true,
      createdAt: true,
      lastSeenAt: true,
      lastCheckInAt: true,
      signedOffAt: true,
      pendingCount: true,
      holdReleasedAt: true,
    },
  })
  if (!device) return null
  const state = holdState(device)
  return {
    id: device.id,
    name: device.name,
    registeredByName: device.registeredByName,
    createdAt: device.createdAt.toISOString(),
    lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
    lastCheckInAt: device.lastCheckInAt?.toISOString() ?? null,
    pendingCount: device.pendingCount,
    hold: state.held ? { held: true, reason: state.reason, since: state.since.toISOString() } : { held: false },
  }
}

export type RegisterDeviceResult =
  | { success: true; storeId: string; deviceId: string; secret: string; name: string }
  | { success: false; message: string }

/**
 * Makes the browser calling this the main billing PC. The secret is returned
 * exactly once — the caller stores it on the device; only its hash is kept.
 */
export async function registerMainBillingDevice(rawName: string): Promise<RegisterDeviceResult> {
  try {
    const storeId = await requireStoreOwner()
    const user = await getCurrentUser()
    const name = rawName.trim().slice(0, 60)
    if (!name) return { success: false, message: "Give this PC a name, e.g. \"Counter 1\"." }

    const secret = newDeviceSecret()
    const device = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"offline-device:" + storeId}))`
      await tx.offlineBillingDevice.updateMany({
        where: { storeId, revokedAt: null },
        data: { revokedAt: new Date(), revokedById: user?.id ?? null },
      })
      return tx.offlineBillingDevice.create({
        data: {
          storeId,
          name,
          keyHash: hashDeviceSecret(secret),
          registeredById: user?.id ?? null,
          registeredByName: user?.name ?? user?.email ?? null,
        },
        select: { id: true, name: true },
      })
    })

    logger.info("Main billing PC registered", { storeId, deviceId: device.id })
    revalidatePath("/settings/offline")
    return { success: true, storeId, deviceId: device.id, secret, name: device.name }
  } catch (error) {
    logger.error("registerMainBillingDevice failed", error)
    return {
      success: false,
      message: actionErrorMessage(
        error,
        error instanceof Error && error.message.startsWith("Only the Store Owner")
          ? error.message
          : "Couldn't set up this PC. Please try again.",
      ),
    }
  }
}

export async function revokeMainBillingDevice(deviceId: string): Promise<{ success: boolean; message: string }> {
  try {
    const storeId = await requireStoreOwner()
    const user = await getCurrentUser()
    const result = await prisma.offlineBillingDevice.updateMany({
      where: { id: deviceId, storeId, revokedAt: null },
      data: { revokedAt: new Date(), revokedById: user?.id ?? null },
    })
    if (result.count === 0) return { success: false, message: "That PC is no longer set up." }
    logger.info("Main billing PC removed", { storeId, deviceId })
    revalidatePath("/settings/offline")
    return { success: true, message: "Removed. Its local copy is deleted the next time it connects." }
  } catch (error) {
    logger.error("revokeMainBillingDevice failed", error)
    return {
      success: false,
      message:
        error instanceof Error && error.message.startsWith("Only the Store Owner")
          ? error.message
          : "Couldn't remove the PC. Please try again.",
    }
  }
}

/**
 * The Store Owner lets the other devices bill again while the main PC is
 * offline or still has bills to send (offline phase 3). Any bills the PC
 * made offline keep waiting on it; when it sends them, a number another
 * device took in the meantime makes it renumber them and flag them for a
 * reprint.
 */
export async function releaseOfflineHold(): Promise<{ success: boolean; message: string }> {
  try {
    const storeId = await requireStoreOwner()
    const user = await getCurrentUser()
    const result = await prisma.offlineBillingDevice.updateMany({
      where: { storeId, revokedAt: null },
      data: { holdReleasedAt: new Date(), holdReleasedById: user?.id ?? null },
    })
    if (result.count === 0) return { success: false, message: "There is no main billing PC set up." }
    logger.info("Offline hold released", { storeId })
    revalidatePath("/settings/offline")
    return { success: true, message: "Released. Other devices can create invoices again." }
  } catch (error) {
    logger.error("releaseOfflineHold failed", error)
    return {
      success: false,
      message:
        error instanceof Error && error.message.startsWith("Only the Store Owner")
          ? error.message
          : "Couldn't release the hold. Please try again.",
    }
  }
}
