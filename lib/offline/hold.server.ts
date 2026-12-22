import "server-only"

import { cookies, headers } from "next/headers"
import type { NextResponse } from "next/server"

import { prisma } from "@/lib/prisma"
import { holdState, type HoldState } from "@/lib/offline/hold"
import { OFFLINE_DEVICE_HEADER, verifyOfflineDevice } from "@/lib/offline/device-key.server"
import type { InvoiceNumbering } from "@/lib/billing/invoice-number"

/**
 * The main billing PC's credential as an httpOnly cookie too, set whenever
 * it fetches its copy or checks in. Server actions can't carry the
 * X-Offline-Device header, so this is how createInvoice & co. tell the main
 * PC (exempt from its own hold) from every other device.
 */
export const OFFLINE_DEVICE_COOKIE = "rl_offline_device"

export function setOfflineDeviceCookie(response: NextResponse, request: Request, value: string) {
  response.cookies.set(OFFLINE_DEVICE_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: new URL(request.url).protocol === "https:",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  })
}

/** The device this request comes from, if it is the store's main PC. */
export async function currentOfflineDevice(storeId: string) {
  const headerValue = (await headers()).get(OFFLINE_DEVICE_HEADER)
  const value = headerValue || (await cookies()).get(OFFLINE_DEVICE_COOKIE)?.value || null
  return verifyOfflineDevice(storeId, value)
}

export type StoreHold = {
  deviceId: string
  deviceName: string
  pendingCount: number
  lastCheckInAt: Date | null
  state: HoldState
}

export async function loadStoreHold(storeId: string): Promise<StoreHold | null> {
  const device = await prisma.offlineBillingDevice.findFirst({
    where: { storeId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      lastCheckInAt: true,
      signedOffAt: true,
      pendingCount: true,
      holdReleasedAt: true,
    },
  })
  if (!device) return null
  return {
    deviceId: device.id,
    deviceName: device.name,
    pendingCount: device.pendingCount,
    lastCheckInAt: device.lastCheckInAt,
    state: holdState(device),
  }
}

/**
 * Why a new invoice / estimate / quotation can't be created from this
 * request right now, or null. Other devices wait while the main PC may be
 * billing offline; the main PC itself must first send the bills it made
 * offline (their numbers come before anything new).
 */
export async function offlineHoldMessage(storeId: string, documentLabel: string): Promise<string | null> {
  const hold = await loadStoreHold(storeId)
  if (!hold) return null
  const device = hold.state.held || hold.pendingCount > 0 ? await currentOfflineDevice(storeId) : null
  if (device?.id === hold.deviceId) {
    if (hold.pendingCount > 0) {
      return `This PC still has ${hold.pendingCount} bill${hold.pendingCount === 1 ? "" : "s"} made offline to send. Open the offline counter and send them first.`
    }
    return null
  }
  if (!hold.state.held) return null
  return hold.state.reason === "PENDING"
    ? `The main billing PC (“${hold.deviceName}”) has bills made offline that it hasn't sent yet. New ${documentLabel}s wait until it sends them, so the invoice numbers stay in order. The Store Owner can release this in Settings → Offline billing.`
    : `The main billing PC (“${hold.deviceName}”) is offline and may be billing. New ${documentLabel}s wait until it's back online, so the invoice numbers stay in order. The Store Owner can release this in Settings → Offline billing.`
}

/** Prefix, starting number and current count of the store's invoice series. */
export async function loadInvoiceNumbering(storeId: string): Promise<InvoiceNumbering> {
  const settings = await prisma.businessSettings.findUnique({
    where: { storeId },
    select: { invoicePrefix: true, invoiceStartingNo: true },
  })
  const prefix = settings?.invoicePrefix?.trim() || "INV"
  const count = await prisma.invoice.count({ where: { storeId, invoiceNumber: { startsWith: `${prefix}-` } } })
  return { prefix, startingNo: settings?.invoiceStartingNo ?? 1, count }
}
