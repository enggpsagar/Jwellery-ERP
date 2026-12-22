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

async function requireStoreOwner() {
  const access = await getEffectiveAccess()
  // ADMIN only: the main billing PC is the shop owner's decision. A Super
  // Admin working in a store under a support grant can see it, not change it.
  if (!access || access.role !== UserRole.ADMIN) {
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
}

export async function getOfflineBillingDevice(): Promise<OfflineDeviceRow | null> {
  const storeId = await requireStoreScope()
  const device = await prisma.offlineBillingDevice.findFirst({
    where: { storeId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, registeredByName: true, createdAt: true, lastSeenAt: true },
  })
  if (!device) return null
  return {
    ...device,
    createdAt: device.createdAt.toISOString(),
    lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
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
