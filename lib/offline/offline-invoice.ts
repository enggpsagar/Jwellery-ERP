"use client"

/**
 * Offline phase 3: a bill the main billing PC makes with no connection.
 *
 * The normal invoice form (components/billing/invoice-form.tsx, `offline`
 * prop) hands its fields and what it showed on screen to saveOfflineBill,
 * which gives the bill the next number in the store's single series and
 * queues it on the PC (lib/offline/offline-store.ts). buildPrintableInvoice
 * turns a queued bill into the same `Invoice` shape the print templates
 * take, so the customer gets the store's usual invoice. lib/offline/
 * offline-sync.ts later sends the queue, oldest first, through createInvoice.
 */
import type { Invoice, InvoiceFormState, InvoiceItemView } from "@/lib/actions/invoice-actions"
import {
  datePartFromInput,
  formatInvoiceNumber,
  invoiceDatePart,
  nextSeq,
} from "@/lib/billing/invoice-number"
import { mayBillOffline, OFFLINE_BILL_LIMIT } from "@/lib/offline/hold"
import {
  getCheckIn,
  getQueue,
  saveQueue,
  withQueueLock,
  type OfflineBill,
  type OfflineInvoiceSummary,
  type OfflineSnapshot,
  type OfflineWalkIn,
} from "@/lib/offline/offline-store"

export type { OfflineInvoiceSummary } from "@/lib/offline/offline-store"

export type OfflineInvoiceMode = {
  save: (formData: FormData, summary: OfflineInvoiceSummary) => Promise<InvoiceFormState>
  /** "Create new party" on the offline form: a walk-in kept on the PC. */
  addWalkIn: () => void
  /** A walk-in just added — the form selects it. */
  pickedCustomerId?: string
}

export const WALK_IN_PREFIX = "offline-walkin-"

export function newClientId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/** Why the PC can't make a bill offline right now, or null. */
export async function offlineBillingBlock(storeId: string): Promise<string | null> {
  const checkIn = await getCheckIn(storeId)
  const gate = mayBillOffline(checkIn?.at ?? null)
  if (!gate.ok) {
    if (gate.reason === "WAIT") {
      return `Waiting ${Math.ceil(gate.waitMs / 1000)} s more before the first offline bill, so no other device can be using the next invoice number.`
    }
    if (gate.reason === "TOO_LONG") {
      return "This PC has been offline for more than a day. Connect to the internet to send the bills and refresh the local copy before billing again."
    }
    return "This PC hasn't checked in with the server yet. Connect once, then it can bill offline."
  }
  const queue = await getQueue(storeId)
  if (queue.length >= OFFLINE_BILL_LIMIT) {
    return `This PC already has ${queue.length} bills waiting to be sent. Connect to send them before making more.`
  }
  if (queue.some((bill) => bill.status === "REFUSED")) {
    return "A bill made offline was refused by the server. Fix or discard it under “Bills made offline” first."
  }
  return null
}

/** The next number in the store's series, after everything already queued. */
function numberFor(
  numbering: NonNullable<OfflineSnapshot["numbering"]>,
  queued: number,
  invoiceDateInput: string,
) {
  const datePart = datePartFromInput(invoiceDateInput) ?? invoiceDatePart(new Date())
  return formatInvoiceNumber(numbering.prefix, datePart, nextSeq(numbering) + queued)
}

function fieldsOf(formData: FormData) {
  const fields: Record<string, string> = {}
  formData.forEach((value, key) => {
    if (typeof value === "string") fields[key] = value
  })
  return fields
}

/**
 * Queues one bill and gives it its number. Re-checks every limit under the
 * queue lock (another tab may have just billed).
 */
export async function saveOfflineBill(args: {
  snapshot: OfflineSnapshot
  formData: FormData
  summary: OfflineInvoiceSummary
  walkIns: OfflineWalkIn[]
}): Promise<{ ok: true; bill: OfflineBill } | { ok: false; message: string }> {
  const { snapshot, formData, summary, walkIns } = args
  const storeId = snapshot.storeId
  return withQueueLock(storeId, async () => {
    const blocked = await offlineBillingBlock(storeId)
    if (blocked) return { ok: false as const, message: blocked }
    const checkIn = await getCheckIn(storeId)
    if (!checkIn) return { ok: false as const, message: "This PC hasn't checked in with the server yet." }

    const fields = fieldsOf(formData)
    const customerId = fields.customerId ?? ""
    if (!customerId) return { ok: false as const, message: "Please select a party" }
    const walkIn = customerId.startsWith(WALK_IN_PREFIX) ? walkIns.find((w) => w.id === customerId) ?? null : null
    if (customerId.startsWith(WALK_IN_PREFIX) && !walkIn) {
      return { ok: false as const, message: "Pick the walk-in party again." }
    }
    const known = snapshot.invoice.customers.find((c) => c.id === customerId)
    if (!walkIn && !known) return { ok: false as const, message: "Please select a party" }

    let items: Array<{ inventoryStockId?: string | null }> = []
    try {
      items = JSON.parse(fields.itemsJson || "[]")
    } catch {
      return { ok: false as const, message: "Invalid line items" }
    }
    if (!items.length) return { ok: false as const, message: "Add at least one line item" }
    if (items.some((item) => !item.inventoryStockId)) {
      return { ok: false as const, message: "Offline, a bill can only sell pieces from stock." }
    }

    // Never sent: the server would refuse them (createInvoice's offline rules).
    delete fields.promotionCode
    delete fields.creditApplied
    delete fields.replacesId
    fields.oldGoldJson = "[]"

    const queue = await getQueue(storeId)
    const numbering = checkIn.numbering
    const bill: OfflineBill = {
      clientId: newClientId(),
      invoiceNumber: numberFor(numbering, queue.length, fields.invoiceDate ?? ""),
      previousNumbers: [],
      needsReprint: false,
      createdAt: new Date().toISOString(),
      userId: snapshot.userId,
      customerName: walkIn?.name ?? known?.name ?? "Party",
      fields,
      walkIn,
      summary,
      status: "WAITING",
      problem: null,
    }
    await saveQueue(storeId, [...queue, bill])
    return { ok: true as const, bill }
  })
}

type PaymentInput = { method: string; amount: number; reference?: string | null; bankName?: string | null }

/** A queued bill in the print templates' `Invoice` shape. */
export function buildPrintableInvoice(bill: OfflineBill, snapshot: OfflineSnapshot): Invoice {
  const f = bill.fields
  const data = snapshot.invoice as Record<string, unknown>
  const gstRates = (data.gstRates as Array<{ id: string; name: string; ratePercent: number }> | undefined) ?? []
  const locations = (data.locations as Array<{ id: string; name: string }> | undefined) ?? []
  const rate = gstRates.find((r) => r.id === f.gstRateId)
  const s = bill.summary

  let lines: Array<Record<string, unknown>> = []
  try {
    lines = JSON.parse(f.itemsJson || "[]")
  } catch {
    lines = []
  }
  const num = (value: unknown) => (value === null || value === undefined || value === "" ? null : Number(value))
  const items: InvoiceItemView[] = lines.map((line, index) => {
    const lineRate = gstRates.find((r) => r.id === line.gstRateId) ?? rate
    return {
      id: `${bill.clientId}-${index}`,
      itemName: String(line.itemName ?? "Item"),
      metalTypeId: (line.metalTypeId as string) ?? null,
      purity: (line.purity as InvoiceItemView["purity"]) ?? null,
      purityLabel: (line.purityLabel as string) ?? null,
      quantity: Number(line.quantity ?? 1) || 1,
      grossWeight: num(line.grossWeight) || null,
      netWeight: num(line.netWeight) || null,
      caratWeight: num(line.caratWeight) || null,
      rate: num(line.rate) || null,
      makingCharge: Number(line.makingCharge ?? 0),
      makingChargeType: (line.makingChargeType as InvoiceItemView["makingChargeType"]) ?? "FIXED",
      stoneCharge: Number(line.stoneCharge ?? 0),
      stoneRate: num(line.stoneRate),
      stoneMetalTypeName: (line.stoneMetalTypeName as string) ?? null,
      stoneTypeNames: (line.stoneTypeNames as string) ?? null,
      stonePieces: num(line.stonePieces),
      stoneClarity: (line.stoneClarity as string) ?? null,
      stoneCertificateNumber: (line.stoneCertificateNumber as string) ?? null,
      dmoWeight: num(line.dmoWeight),
      wastagePercent: num(line.wastagePercent),
      stoneWeight: num(line.stoneWeight),
      hmCharge: Number(line.hmCharge ?? 0),
      schemeDiscount: Number(line.schemeDiscount ?? 0),
      sgstAmount: Number(line.sgstAmount ?? 0),
      cgstAmount: Number(line.cgstAmount ?? 0),
      igstAmount: Number(line.igstAmount ?? 0),
      gstRateId: lineRate?.id ?? null,
      gstRateName: lineRate?.name ?? null,
      gstRatePercent: lineRate ? Number(lineRate.ratePercent) : null,
      hsnCode: (line.hsnCode as string) ?? null,
      lineTotal: s.lineTotals[index] ?? 0,
      inventoryStockId: (line.inventoryStockId as string) ?? null,
      components: [],
    }
  })

  let payments: PaymentInput[] = []
  try {
    payments = JSON.parse(f.paymentsJson || "[]")
  } catch {
    payments = []
  }
  const party = snapshot.printCustomers?.find((c) => c.id === f.customerId)
  const customer = bill.walkIn
    ? {
        id: bill.walkIn.id,
        name: bill.walkIn.name,
        phone: bill.walkIn.phone,
        gstin: null,
        panNumber: null,
        registrationId: null,
        addressLine1: null,
        addressLine2: null,
        city: null,
        state: null,
        pincode: null,
      }
    : party ?? {
        id: f.customerId,
        name: bill.customerName,
        phone: null,
        gstin: null,
        panNumber: null,
        registrationId: null,
        addressLine1: null,
        addressLine2: null,
        city: null,
        state: null,
        pincode: null,
      }
  const paid = s.paidAmount
  const status = s.balanceAmount > 0 ? (paid > 0 ? "PARTIAL" : "DRAFT") : "PAID"
  const invoiceDate = f.invoiceDate ? new Date(f.invoiceDate) : new Date(bill.createdAt)

  return {
    id: bill.clientId,
    invoiceNumber: bill.invoiceNumber,
    invoiceDate: invoiceDate.toISOString(),
    dueDate: f.dueDate ? new Date(f.dueDate).toISOString() : null,
    status: status as Invoice["status"],
    subtotal: s.subtotal,
    makingCharges: s.makingCharges,
    stoneCharges: s.stoneCharges,
    discount: s.discount,
    promotionCode: null,
    promotionDiscount: 0,
    taxAmount: s.taxAmount,
    totalAmount: s.totalAmount,
    roundOffAmount: s.roundOffAmount,
    paidAmount: paid,
    balanceAmount: s.balanceAmount,
    notes: f.notes?.trim() || null,
    locationId: f.locationId || null,
    locationName: locations.find((l) => l.id === f.locationId)?.name ?? null,
    gstRateId: rate?.id ?? null,
    gstRateName: rate?.name ?? null,
    gstRatePercent: rate ? Number(rate.ratePercent) : null,
    ewayBillNumber: null,
    ewayBillDate: null,
    transporterName: null,
    vehicleNumber: null,
    transportMode: null,
    distanceKm: null,
    irnNumber: null,
    ackNumber: null,
    ackDate: null,
    deliveryState: f.deliveryState || null,
    deliveryStateCode: f.deliveryStateCode || null,
    createdByName: null,
    cancelledAt: null,
    cancelledByName: null,
    cancellationReason: null,
    replaces: null,
    replacedBy: null,
    customer,
    items,
    convertedFromKacha: null,
    payments: payments.map((payment, index) => ({
      id: `${bill.clientId}-pay-${index}`,
      entryDate: bill.createdAt,
      amount: Number(payment.amount),
      paymentMethod: payment.method as Invoice["payments"][number]["paymentMethod"],
      paymentReference: payment.reference ?? null,
      bankName: payment.bankName ?? null,
      isCreditApplied: false,
    })),
    qrDataUrl: "",
  }
}
