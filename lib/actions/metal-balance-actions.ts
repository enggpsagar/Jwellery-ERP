"use server"

import { revalidatePath } from "next/cache"
import { InvoiceStatus, LedgerEntryType, LedgerSourceType } from "@prisma/client"

import { prisma } from "@/lib/prisma"
import { requirePermission } from "@/lib/auth/auth"
import { PERMISSIONS } from "@/lib/permissions"
import { requireStoreScope, getStoreIdForRead } from "@/lib/store-context"
import { actionErrorMessage } from "@/lib/action-error"
import { logger } from "@/lib/logger"
import { revalidateStockViews } from "@/lib/inventory/revalidate-stock-views"
import { classifyPurityFamily } from "@/lib/business-units"

/**
 * A party's metal / stone balance — e.g. gold credited on a return
 * (createCreditNote's METAL refund) — and the two ways to use it:
 *
 *  - Set off against their bills: the metal comes off at a rate and the
 *    value is credited to them in money, settling their oldest open bills
 *    first (left over = store credit). Posted as METAL_SETTLEMENT, not
 *    PAYMENT_IN, so it never counts as cash collected.
 *  - Hand over: the store gives them the metal itself. Only the balance
 *    moves; the metal isn't taken out of a stock lot here.
 *
 * Balance = CREDIT − DEBIT of the party's metal entries (a CREDIT means the
 * store owes them that metal), fine grams for metals, carats for stones.
 */

export type MetalBalance = {
  metalTypeId: string
  name: string
  unit: "g" | "ct"
  /** What the store owes the party (> 0) or the party owes the store (< 0). */
  balance: number
  /** Today's 24K / 999 rate per gram, when there is one — the set-off default. */
  defaultRate: number | null
}

export type MetalBalanceFormState = { success: boolean; message: string }

const round2 = (value: number) => Math.round(value * 100) / 100

async function balancesFor(storeId: string, customerId: string) {
  const entries = await prisma.ledgerEntry.findMany({
    where: { storeId, customerId, metalTypeId: { not: null } },
    select: {
      type: true,
      metalTypeId: true,
      metalWeight: true,
      metalWeightFine: true,
      caratWeight: true,
      metalType: { select: { name: true, isGemstone: true } },
    },
  })
  const byMetal = new Map<string, { name: string; unit: "g" | "ct"; balance: number }>()
  for (const entry of entries) {
    if (!entry.metalTypeId || !entry.metalType) continue
    const isStone = entry.metalType.isGemstone
    const weight = Number(isStone ? (entry.caratWeight ?? 0) : (entry.metalWeightFine ?? entry.metalWeight ?? 0))
    const row = byMetal.get(entry.metalTypeId) ?? { name: entry.metalType.name, unit: isStone ? "ct" : "g", balance: 0 }
    row.balance += entry.type === LedgerEntryType.CREDIT ? weight : -weight
    byMetal.set(entry.metalTypeId, row)
  }
  return byMetal
}

/** The party's metal / stone balances that aren't zero. */
export async function getPartyMetalBalances(customerId: string): Promise<MetalBalance[]> {
  const storeId = await getStoreIdForRead()
  const [byMetal, rate] = await Promise.all([
    balancesFor(storeId, customerId),
    prisma.metalRate.findFirst({
      where: { storeId },
      orderBy: { createdAt: "desc" },
      select: { gold24k: true, silver: true },
    }),
  ])
  return [...byMetal.entries()]
    .map(([metalTypeId, row]) => {
      const family = classifyPurityFamily({ name: row.name })
      const defaultRate =
        row.unit === "g" && family === "GOLD" && rate?.gold24k != null
          ? Number(rate.gold24k)
          : row.unit === "g" && family === "SILVER" && rate?.silver != null
            ? Number(rate.silver)
            : null
      const decimals = row.unit === "ct" ? 1000 : 100000
      return {
        metalTypeId,
        name: row.name,
        unit: row.unit,
        balance: Math.round(row.balance * decimals) / decimals,
        defaultRate,
      }
    })
    .filter((row) => Math.abs(row.balance) > 0.0005)
    .sort((a, b) => a.name.localeCompare(b.name))
}

type Parsed = { customerId: string; metalTypeId: string; weight: number; name: string; unit: "g" | "ct" }

async function parseUse(
  storeId: string,
  formData: FormData,
): Promise<{ ok: true; value: Parsed } | { ok: false; message: string }> {
  const customerId = String(formData.get("customerId") || "")
  const metalTypeId = String(formData.get("metalTypeId") || "")
  const weight = Number(formData.get("weight") || 0)
  if (!customerId || !metalTypeId) return { ok: false, message: "Pick the metal to use." }
  if (!Number.isFinite(weight) || weight <= 0) return { ok: false, message: "Enter a weight more than 0." }

  const customer = await prisma.customer.findFirst({ where: { id: customerId, storeId }, select: { id: true } })
  if (!customer) return { ok: false, message: "Party not found." }

  const row = (await balancesFor(storeId, customerId)).get(metalTypeId)
  if (!row || row.balance <= 0) return { ok: false, message: "This party has no balance in that metal." }
  const rounded = row.unit === "ct" ? Math.round(weight * 1000) / 1000 : Math.round(weight * 100000) / 100000
  if (rounded > row.balance + 1e-6) {
    return { ok: false, message: `Only ${row.balance.toFixed(3)} ${row.unit} of ${row.name} is on this party's balance.` }
  }
  return { ok: true, value: { customerId, metalTypeId, weight: rounded, name: row.name, unit: row.unit } }
}

function metalFields(value: Parsed) {
  return value.unit === "ct"
    ? { metalTypeId: value.metalTypeId, caratWeight: value.weight }
    : { metalTypeId: value.metalTypeId, metalWeight: value.weight, metalWeightFine: value.weight }
}

function revalidateParty(customerId: string) {
  revalidatePath("/ledger")
  revalidatePath(`/customers/${customerId}`)
  revalidatePath("/billing")
  revalidatePath("/billing/kacha")
  revalidatePath("/dashboard")
  revalidateStockViews({ stock: false })
}

/**
 * Uses metal from the party's balance as money against their bills, at a
 * rate per gram / carat. Settles their oldest open invoices and kacha bills
 * first; anything left over stays as store credit.
 */
export async function setOffMetalBalance(
  _prev: MetalBalanceFormState,
  formData: FormData,
): Promise<MetalBalanceFormState> {
  try {
    try {
      await requirePermission(PERMISSIONS.BILLING_UPDATE)
    } catch {
      return { success: false, message: "You do not have permission to record payments." }
    }
    const storeId = await requireStoreScope()
    const parsed = await parseUse(storeId, formData)
    if (!parsed.ok) return { success: false, message: parsed.message }
    const value = parsed.value

    const rate = Number(formData.get("rate") || 0)
    if (!Number.isFinite(rate) || rate <= 0) return { success: false, message: "Enter the rate per gram / carat." }
    const amount = round2(value.weight * rate)
    if (amount <= 0) return { success: false, message: "That works out to ₹0." }
    const unitLabel = value.unit === "ct" ? "ct" : "g fine"
    const label = `${value.weight} ${unitLabel} ${value.name} @ ₹${rate.toFixed(2)}/${value.unit}`

    await prisma.$transaction(async (tx) => {
      // Lock the party's rows so two set-offs can't both use the same metal.
      await tx.$executeRaw`SELECT id FROM "Customer" WHERE id = ${value.customerId} FOR UPDATE`
      const recheck = (await balancesFor(storeId, value.customerId)).get(value.metalTypeId)
      if (!recheck || recheck.balance + 1e-6 < value.weight) {
        throw new Error(`Only ${(recheck?.balance ?? 0).toFixed(3)} ${value.unit} of ${value.name} is left on this party's balance.`)
      }

      const [invoices, kacha] = await Promise.all([
        tx.invoice.findMany({
          where: { storeId, customerId: value.customerId, balanceAmount: { gt: 0 }, status: { not: InvoiceStatus.CANCELLED } },
          select: { id: true, invoiceDate: true, paidAmount: true, balanceAmount: true, totalAmount: true },
        }),
        tx.kachaInvoice.findMany({
          where: { storeId, customerId: value.customerId, balanceAmount: { gt: 0 } },
          select: { id: true, invoiceDate: true, paidAmount: true, balanceAmount: true, totalAmount: true },
        }),
      ])
      const docs = [
        ...invoices.map((doc) => ({ kind: "invoice" as const, ...doc })),
        ...kacha.map((doc) => ({ kind: "kacha" as const, ...doc })),
      ].sort((a, b) => a.invoiceDate.getTime() - b.invoiceDate.getTime())

      let remaining = amount
      for (const doc of docs) {
        if (remaining <= 0) break
        const applied = Math.min(remaining, Number(doc.balanceAmount))
        if (applied <= 0) continue
        const paidAmount = round2(Number(doc.paidAmount) + applied)
        const balanceAmount = Math.max(0, round2(Number(doc.totalAmount) - paidAmount))
        const data = { paidAmount, balanceAmount, status: balanceAmount === 0 ? InvoiceStatus.PAID : InvoiceStatus.PARTIAL }
        if (doc.kind === "invoice") await tx.invoice.update({ where: { id: doc.id }, data })
        else await tx.kachaInvoice.update({ where: { id: doc.id }, data })
        remaining = round2(remaining - applied)
      }

      await tx.ledgerEntry.create({
        data: {
          storeId,
          type: LedgerEntryType.DEBIT,
          sourceType: LedgerSourceType.METAL_SETTLEMENT,
          customerId: value.customerId,
          ...metalFields(value),
          amount: 0,
          description: `Set off from metal balance — ${label}`,
        },
      })
      await tx.ledgerEntry.create({
        data: {
          storeId,
          type: LedgerEntryType.CREDIT,
          sourceType: LedgerSourceType.METAL_SETTLEMENT,
          customerId: value.customerId,
          amount,
          paymentReference: label,
          description: `Metal balance used — ${label}`,
        },
      })
    })

    revalidateParty(value.customerId)
    return { success: true, message: `₹${amount.toFixed(2)} set off from ${value.name}` }
  } catch (error) {
    logger.error("setOffMetalBalance error", error)
    return { success: false, message: actionErrorMessage(error, "Failed to use the metal balance") }
  }
}

/** Records the store handing the party metal from their balance. */
export async function handOverMetalBalance(
  _prev: MetalBalanceFormState,
  formData: FormData,
): Promise<MetalBalanceFormState> {
  try {
    try {
      await requirePermission(PERMISSIONS.BILLING_UPDATE)
    } catch {
      return { success: false, message: "You do not have permission to record this." }
    }
    const storeId = await requireStoreScope()
    const parsed = await parseUse(storeId, formData)
    if (!parsed.ok) return { success: false, message: parsed.message }
    const value = parsed.value
    const note = String(formData.get("note") || "").trim()

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "Customer" WHERE id = ${value.customerId} FOR UPDATE`
      const recheck = (await balancesFor(storeId, value.customerId)).get(value.metalTypeId)
      if (!recheck || recheck.balance + 1e-6 < value.weight) {
        throw new Error(`Only ${(recheck?.balance ?? 0).toFixed(3)} ${value.unit} of ${value.name} is left on this party's balance.`)
      }
      await tx.ledgerEntry.create({
        data: {
          storeId,
          type: LedgerEntryType.DEBIT,
          sourceType: LedgerSourceType.METAL_SETTLEMENT,
          customerId: value.customerId,
          ...metalFields(value),
          amount: 0,
          description: `Handed over ${value.weight} ${value.unit === "ct" ? "ct" : "g fine"} ${value.name}${note ? ` — ${note}` : ""}`,
        },
      })
    })

    revalidateParty(value.customerId)
    return { success: true, message: `Handed over ${value.weight} ${value.unit} ${value.name}` }
  } catch (error) {
    logger.error("handOverMetalBalance error", error)
    return { success: false, message: actionErrorMessage(error, "Failed to record the hand-over") }
  }
}
