import { NextResponse } from "next/server"

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { PERMISSIONS } from "@/lib/permissions"
import { getCurrentUser, requirePermissionInStore } from "@/lib/auth/auth"
import { getEffectiveStoreId } from "@/lib/store-context"
import { createInvoice } from "@/lib/actions/invoice-actions"
import { createCustomerCore } from "@/lib/core/customer"
import { OFFLINE_DEVICE_HEADER, verifyOfflineDevice } from "@/lib/offline/device-key.server"

export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store, private" }

function reply(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

type WalkIn = { id: string; name: string; phone?: string | null }

/** The party the bill's walk-in became — found again on a resend, never doubled. */
async function resolveWalkIn(storeId: string, walkIn: WalkIn, actor: { id: string; name: string | null }) {
  const phone = String(walkIn.phone ?? "").replace(/\s+/g, "").slice(0, 20)
  const name = String(walkIn.name ?? "").trim().slice(0, 120)
  const marker = `Added on the main billing PC while offline (ref ${walkIn.id}).`
  if (!name) return { error: "A walk-in party needs a name." }

  if (phone) {
    const byPhone = await prisma.customer.findFirst({ where: { storeId, phone }, select: { id: true } })
    if (byPhone) return { id: byPhone.id }
  }
  const byMarker = await prisma.customer.findFirst({
    where: { storeId, notes: { contains: marker } },
    select: { id: true },
  })
  if (byMarker) return { id: byMarker.id }

  const created = await createCustomerCore(
    { name, phone, gstType: "UNREGISTERED", notes: marker },
    { storeId, actorId: actor.id, actorName: actor.name },
  )
  if (!created.success || !created.customer) return { error: created.message || "Couldn't add the walk-in party." }
  return { id: created.customer.id }
}

/**
 * One bill the main billing PC made offline (phase 3), sent in the order it
 * was made. It goes through createInvoice exactly like a bill made online —
 * same stock, price and GST checks — keeping the number it was printed with
 * only if that is still the next in the series. The PC sends the next bill
 * only after this one is SAVED.
 *
 *   SAVED         saved (or already saved by an earlier send)
 *   NUMBER_TAKEN  the series moved on; `expectedNumber` is what it should be —
 *                 the PC renumbers what it holds and flags them for a reprint
 *   REFUSED       a check failed (`message`); the bill waits on the PC for
 *                 the user to edit it or discard it
 */
export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user) return reply({ status: "SIGNED_OUT", message: "Sign in again to send the bills." }, 401)
  const storeId = await getEffectiveStoreId()
  if (!storeId) return reply({ status: "REFUSED", message: "Choose a store first." }, 400)
  try {
    await requirePermissionInStore(PERMISSIONS.BILLING_CREATE, storeId)
  } catch {
    return reply({ status: "REFUSED", message: "Your account can't create invoices in this store." }, 403)
  }
  const device = await verifyOfflineDevice(storeId, request.headers.get(OFFLINE_DEVICE_HEADER))
  if (!device) return reply({ status: "NOT_MAIN_PC", message: "This PC is not the store's main billing PC." }, 403)

  let body: { clientId?: unknown; invoiceNumber?: unknown; fields?: unknown; walkIn?: unknown }
  try {
    body = await request.json()
  } catch {
    return reply({ status: "REFUSED", message: "Unreadable bill." }, 400)
  }
  const clientId = typeof body.clientId === "string" ? body.clientId.trim() : ""
  const invoiceNumber = typeof body.invoiceNumber === "string" ? body.invoiceNumber.trim() : ""
  if (!/^[A-Za-z0-9-]{8,64}$/.test(clientId) || !invoiceNumber || !body.fields || typeof body.fields !== "object") {
    return reply({ status: "REFUSED", message: "Unreadable bill." }, 400)
  }

  try {
    const formData = new FormData()
    for (const [key, value] of Object.entries(body.fields as Record<string, unknown>)) {
      if (typeof value === "string") formData.set(key, value)
    }
    let customerId: string | null = null
    if (body.walkIn && typeof body.walkIn === "object") {
      const already = await prisma.invoice.findFirst({ where: { storeId, offlineClientId: clientId }, select: { customerId: true } })
      if (already) {
        customerId = already.customerId
      } else {
        const resolved = await resolveWalkIn(storeId, body.walkIn as WalkIn, { id: user.id, name: user.name ?? user.email ?? null })
        if ("error" in resolved) return reply({ status: "REFUSED", message: resolved.error })
        customerId = resolved.id
      }
      formData.set("customerId", customerId!)
    }
    formData.set("storeId", storeId)
    formData.set("offlineClientId", clientId)
    formData.set("offlineInvoiceNumber", invoiceNumber)

    const result = await createInvoice({ success: false, message: "" }, formData)
    if (result.success) {
      return reply({
        status: "SAVED",
        invoiceId: result.invoiceId,
        invoiceNumber: result.invoiceNumber,
        totalAmount: result.totalAmount,
        customerId,
      })
    }
    if (result.code === "NUMBER_TAKEN") {
      return reply({ status: "NUMBER_TAKEN", expectedNumber: result.expectedNumber, message: result.message, customerId })
    }
    return reply({ status: "REFUSED", code: result.code ?? null, message: result.message, customerId })
  } catch (error) {
    logger.error("POST /api/offline/sync failed", error, { storeId })
    return reply({ status: "FAILED", message: "Couldn't send this bill — it will be tried again." }, 500)
  }
}
