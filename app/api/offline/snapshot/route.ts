import { NextResponse } from "next/server"

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { PERMISSIONS } from "@/lib/permissions"
import { getCurrentUser, requirePermissionInStore } from "@/lib/auth/auth"
import { getEffectiveStoreId } from "@/lib/store-context"
import { resolveStoreName } from "@/lib/invite-email"
import { getSellingRateGroups } from "@/lib/selling-rates"
import { loadNewInvoiceData } from "@/lib/billing/new-invoice-data"
import { OFFLINE_DEVICE_HEADER, verifyOfflineDevice } from "@/lib/offline/device-key.server"
import { loadInvoiceNumbering, setOfflineDeviceCookie } from "@/lib/offline/hold.server"
import { getBusinessSettings } from "@/lib/actions/settings-actions"
import { loadWeightSettings } from "@/lib/weight-settings.server"
import { getStoreMetalPurities } from "@/lib/actions/taxonomy-actions"

export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store, private" }

function refuse(status: number, code: string, message: string) {
  return NextResponse.json({ code, message }, { status, headers: NO_STORE })
}

/**
 * The main billing PC's local copy (offline phase 2): exactly what New
 * Invoice loads (lib/billing/new-invoice-data.ts) plus today's selling
 * rates. Needs BOTH a signed-in user who may bill in the active store AND
 * that store's registered device key — a session alone (any other PC) or a
 * key alone (a copied key without a login) gets nothing.
 *
 * Kept on the device in IndexedDB (lib/offline/offline-store.ts), refreshed
 * every few minutes while online, deleted at sign-out.
 */
export async function GET(request: Request) {
  const user = await getCurrentUser()
  if (!user) return refuse(401, "SIGNED_OUT", "Sign in again.")

  const storeId = await getEffectiveStoreId()
  if (!storeId) return refuse(400, "NO_STORE", "Choose a store first.")

  try {
    await requirePermissionInStore(PERMISSIONS.BILLING_CREATE, storeId)
  } catch {
    return refuse(403, "NO_BILLING_ACCESS", "Your account can't create invoices in this store.")
  }

  const deviceHeader = request.headers.get(OFFLINE_DEVICE_HEADER)
  const device = await verifyOfflineDevice(storeId, deviceHeader)
  if (!device) {
    return refuse(403, "DEVICE_NOT_REGISTERED", "This PC is not the store's main billing PC.")
  }

  try {
    const [invoice, sellingRates, storeName, printSettings, weightSettings, numbering, printCustomers] = await Promise.all([
      loadNewInvoiceData(),
      getSellingRateGroups(storeId),
      resolveStoreName(storeId),
      getBusinessSettings(),
      loadWeightSettings(storeId),
      loadInvoiceNumbering(storeId),
      // What a bill printed offline shows for the party (the form's own list
      // carries only name / phone / state).
      prisma.customer.findMany({
        where: { storeId, isActive: true, isArchived: false },
        select: {
          id: true,
          name: true,
          phone: true,
          gstin: true,
          panNumber: true,
          registrationId: true,
          addressLine1: true,
          addressLine2: true,
          city: true,
          state: true,
          pincode: true,
        },
      }),
    ])

    // Every metal's purities: the form loads them one metal at a time on
    // demand, which can't happen offline.
    const metalPurities = Object.fromEntries(
      await Promise.all(
        invoice.metals.map(async (metal) => [metal.id, await getStoreMetalPurities(metal.id)] as const),
      ),
    )

    await prisma.offlineBillingDevice.updateMany({
      where: { id: device.id, storeId },
      data: { lastSeenAt: new Date() },
    })

    const response = NextResponse.json(
      {
        v: 1,
        storeId,
        storeName,
        deviceId: device.id,
        deviceName: device.name,
        userId: user.id,
        generatedAt: new Date().toISOString(),
        sellingRates,
        invoice,
        // Offline phase 3: what an offline bill is printed with, the weight
        // format the form needs, and where the invoice series stands.
        printSettings,
        weightSettings,
        numbering,
        printCustomers,
        metalPurities,
      },
      { headers: NO_STORE },
    )
    setOfflineDeviceCookie(response, request, deviceHeader!)
    return response
  } catch (error) {
    logger.error("GET /api/offline/snapshot failed", error, { storeId })
    return refuse(500, "SNAPSHOT_FAILED", "Couldn't prepare the local copy.")
  }
}
