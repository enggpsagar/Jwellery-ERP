import "server-only"

import { createHash, randomBytes, timingSafeEqual } from "node:crypto"

import { prisma } from "@/lib/prisma"

/**
 * The main billing PC's credential (offline phase 2). The browser keeps
 * `<deviceId>.<secret>`; the database keeps only sha256(secret). It is
 * sent as the `X-Offline-Device` header, always alongside the user's normal
 * session — the key alone never grants anything.
 */
export const OFFLINE_DEVICE_HEADER = "x-offline-device"

export function newDeviceSecret() {
  return randomBytes(32).toString("base64url")
}

export function hashDeviceSecret(secret: string) {
  return createHash("sha256").update(secret).digest("hex")
}

function sameHash(a: string, b: string) {
  const left = Buffer.from(a, "hex")
  const right = Buffer.from(b, "hex")
  return left.length === right.length && timingSafeEqual(left, right)
}

/** The live device row this header belongs to in this store, or null. */
export async function verifyOfflineDevice(storeId: string, header: string | null) {
  if (!header) return null
  const dot = header.indexOf(".")
  if (dot <= 0) return null
  const id = header.slice(0, dot)
  const secret = header.slice(dot + 1)
  if (!secret) return null

  const device = await prisma.offlineBillingDevice.findFirst({
    where: { id, storeId, revokedAt: null },
    select: { id: true, name: true, keyHash: true },
  })
  if (!device || !sameHash(device.keyHash, hashDeviceSecret(secret))) return null
  return { id: device.id, name: device.name }
}
