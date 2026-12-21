// lib/actions/inventory-stock-actions.ts
"use server";

import { revalidatePath } from "next/cache";
import {
  InventoryStockStatus,
  InventoryTransactionType,
  InventoryFinish,
  LedgerEntryType,
  LedgerSourceType,
  PaymentMethod,
  PurityType,
  ChargeType,
} from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { requireStoreScope } from "@/lib/store-context";
import { getWeightFormat } from "@/lib/weight-settings.server";
import { actionErrorMessage } from "@/lib/action-error";
import { getLocationScope, isLocationAllowed } from "@/lib/location-scope";
import { toFineWeight, matchLegacyPurityType } from "@/lib/purity";
import { getFinenessMap } from "@/lib/purity-db";
import { classifyPurityFamily } from "@/lib/business-units";
import { getCurrentUser } from "@/lib/auth/auth";
import { logger } from "@/lib/logger";
import { allocateStockCode } from "@/lib/inventory/stock-code";

/**
 * This file covers STOCK MOVEMENTS (reserve, damage, karigar issue/receipt,
 * transaction history) — status/lifecycle actions on top of an existing
 * InventoryStock row.
 *
 * It is deliberately separate from lib/actions/inventory/stock-actions.ts,
 * which owns the CRUD (create / edit / delete) of InventoryStock records.
 */

export type StockActionState = {
  success: boolean;
  message: string;
};

const initialState: StockActionState = { success: false, message: "" };

export type PaymentEntryInput = {
  method: string;
  amount: number;
  reference?: string | null;
  bankName?: string | null;
  attachmentUrl?: string | null;
};

function parsePayments(raw: string): PaymentEntryInput[] | null {
  let payments: PaymentEntryInput[];
  try {
    payments = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!Array.isArray(payments) || payments.length < 1 || payments.length > 2) {
    return null;
  }

  for (const payment of payments) {
    if (!Object.values(PaymentMethod).includes(payment.method as PaymentMethod)) {
      return null;
    }
    if (!(Number(payment.amount) > 0)) {
      return null;
    }
  }

  return payments;
}

// Client-supplied JSON, not FormData — validate against the enum rather
// than trusting the toggle state; anything else falls back to FIXED, same
// default as the schema column.
function parseChargeType(value: unknown): ChargeType {
  return value === ChargeType.PERCENTAGE ? ChargeType.PERCENTAGE : ChargeType.FIXED;
}

function toDecimalOrNull(value: FormDataEntryValue | null) {
  const parsed = String(value ?? "").trim();
  if (!parsed) return null;
  const num = Number(parsed);
  return Number.isNaN(num) ? null : num;
}

/**
 * Full movement history for a single stock item, most recent first.
 */
export async function getStockTransactions(inventoryStockId: string) {
  const storeId = await requireStoreScope();

  const transactions = await prisma.inventoryTransaction.findMany({
    where: { inventoryStockId, inventoryStock: { storeId } },
    orderBy: { createdAt: "desc" },
  });

  return transactions;
}

async function recordTransaction(
  inventoryStockId: string,
  transactionType: InventoryTransactionType,
  data: {
    quantity?: number;
    grossWeight?: number | null;
    netWeight?: number | null;
    referenceType?: string | null;
    referenceId?: string | null;
    notes?: string | null;
  } = {},
) {
  await prisma.inventoryTransaction.create({
    data: {
      inventoryStockId,
      transactionType,
      quantity: data.quantity ?? 1,
      grossWeight: data.grossWeight ?? undefined,
      netWeight: data.netWeight ?? undefined,
      referenceType: data.referenceType ?? null,
      referenceId: data.referenceId ?? null,
      notes: data.notes ?? null,
    },
  });
}

/**
 * Mark a stock item RESERVED (e.g. held for a customer) and log the move.
 */
export async function reserveStock(
  inventoryStockId: string,
  notes?: string,
): Promise<StockActionState> {
  try {
    const storeId = await requireStoreScope();

    const stock = await prisma.inventoryStock.findFirst({
      where: { id: inventoryStockId, storeId },
    });

    if (!stock) return { success: false, message: "Stock item not found" };

    if (stock.status !== InventoryStockStatus.IN_STOCK) {
      return {
        success: false,
        message: `Cannot reserve stock with status ${stock.status}`,
      };
    }

    await prisma.$transaction([
      prisma.inventoryStock.update({
        where: { id: inventoryStockId },
        data: { status: InventoryStockStatus.RESERVED },
      }),
      prisma.inventoryTransaction.create({
        data: {
          inventoryStockId,
          transactionType: InventoryTransactionType.RESERVE,
          notes: notes ?? null,
        },
      }),
    ]);

    revalidatePath("/inventory/stock");
    revalidatePath(`/inventory/stock/${inventoryStockId}`);

    return { success: true, message: "Stock reserved" };
  } catch (error) {
    logger.error("reserveStock error", error);
    return { success: false, message: actionErrorMessage(error, "Failed to reserve stock") };
  }
}

/**
 * Release a RESERVED stock item back to IN_STOCK.
 */
export async function unreserveStock(
  inventoryStockId: string,
  notes?: string,
): Promise<StockActionState> {
  try {
    const storeId = await requireStoreScope();

    const stock = await prisma.inventoryStock.findFirst({
      where: { id: inventoryStockId, storeId },
    });

    if (!stock) return { success: false, message: "Stock item not found" };

    if (stock.status !== InventoryStockStatus.RESERVED) {
      return {
        success: false,
        message: `Stock is not currently reserved (status: ${stock.status})`,
      };
    }

    await prisma.$transaction([
      prisma.inventoryStock.update({
        where: { id: inventoryStockId },
        data: { status: InventoryStockStatus.IN_STOCK },
      }),
      prisma.inventoryTransaction.create({
        data: {
          inventoryStockId,
          transactionType: InventoryTransactionType.UNRESERVE,
          notes: notes ?? null,
        },
      }),
    ]);

    revalidatePath("/inventory/stock");
    revalidatePath(`/inventory/stock/${inventoryStockId}`);

    return { success: true, message: "Stock unreserved" };
  } catch (error) {
    logger.error("unreserveStock error", error);
    return { success: false, message: actionErrorMessage(error, "Failed to unreserve stock") };
  }
}

/**
 * Mark a stock item DAMAGED. Terminal-ish state; kept separate from delete
 * so damaged pieces stay auditable instead of disappearing.
 */
export async function markStockDamaged(
  inventoryStockId: string,
  notes?: string,
): Promise<StockActionState> {
  try {
    const storeId = await requireStoreScope();

    const { count } = await prisma.inventoryStock.updateMany({
      where: { id: inventoryStockId, storeId },
      data: { status: InventoryStockStatus.DAMAGED },
    });

    if (count === 0) return { success: false, message: "Stock item not found" };

    await prisma.inventoryTransaction.create({
      data: {
        inventoryStockId,
        transactionType: InventoryTransactionType.DAMAGE,
        notes: notes ?? null,
      },
    });

    revalidatePath("/inventory/stock");
    revalidatePath(`/inventory/stock/${inventoryStockId}`);

    return { success: true, message: "Stock marked as damaged" };
  } catch (error) {
    logger.error("markStockDamaged error", error);
    return { success: false, message: actionErrorMessage(error, "Failed to update stock") };
  }
}

export type KarigarReceiptItemInput = {
  itemName: string;
  productId?: string | null;
  metalTypeId: string;
  purity: PurityType;
  purityLabel?: string | null;
  quantity: number;
  grossWeight?: number | null;
  lessWeight?: number | null;
  netWeight?: number | null;
  stoneWeight?: number | null;
  dmoWeight?: number | null;
  wastagePercent?: number | null;
  tagNumber?: string | null;
  purchaseRate?: number | null;
  saleRate?: number | null;
  makingCharge?: number | null;
  makingChargeType?: ChargeType | string | null;
  stoneCharge?: number | null;
  otherCharge?: number | null;
  purchaseAmount?: number | null;
  saleAmount?: number | null;
  vendorName?: string | null;
  purchaseDate?: string | null;
  manufactureDate?: string | null;
  locationId?: string | null;
  remarks?: string | null;
  /** Set when this receipt row fulfils a specific item on a Draft Order
   * (Settings-free — see lib/actions/draft-order-actions.ts) — stamps that
   * DraftOrderItem's karigarReceiptItemId once this row's KarigarReceiptItem
   * is created, so the order can tell which of its items have actually been
   * returned. */
  draftOrderItemId?: string | null;
};

/**
 * A karigar can only be issued/receive material in a metal they're actually
 * assigned to (KarigarMetal — see Karigar Metal & Stone Assignment). A
 * karigar with zero assignments at all is rejected outright rather than
 * treated as "no restriction", so a freshly-created-but-never-assigned
 * karigar can't silently slip through.
 */
export async function assertKarigarAssignedMetal(karigarId: string, metalTypeId: string): Promise<string | null> {
  const assignments = await prisma.karigarMetal.findMany({
    where: { karigarId },
    select: { metalTypeId: true },
  });

  if (assignments.length === 0) {
    return "This artisan has no metals/stones assigned — edit their profile to assign at least one before issuing or receiving material.";
  }

  if (!assignments.some((assignment) => assignment.metalTypeId === metalTypeId)) {
    return "This artisan is not assigned to work with the selected metal/stone.";
  }

  return null;
}

/** JOB-${year}-0001, incrementing per store per year — matches the numbering
 * convention already used elsewhere in this codebase (e.g. invoice numbers). */
export async function generateJobNumber(storeId: string) {
  const year = new Date().getFullYear();
  const count = await prisma.karigarJob.count({
    where: { storeId, jobNumber: { startsWith: `JOB-${year}-` } },
  });

  return `JOB-${year}-${String(count + 1).padStart(4, "0")}`;
}

/**
 * Issue raw material (bullion or otherwise, not an existing stock item) out
 * to a karigar: creates a new KarigarJob tracking the issued weight, and
 * logs a DEBIT ledger entry (material currently out with the karigar).
 *
 * Metals with hasPurity=true (the seeded Gold/Silver rows, or any custom
 * metal an admin explicitly marks as having purity): fine-metal-equivalent
 * is computed via toFineWeight and requires a valid issuePurity, exactly as
 * before this function was generalized from a hardcoded GOLD/SILVER check
 * to a real per-store StoreMetal lookup. hasPurity=false metals (Diamond,
 * loose stones, misc non-metal materials): purity/fineness has no meaning —
 * a carat is a unit of mass, not a fineness percentage — so issueFineWeight
 * is left null (never defaulted to 100% via a fineness value, which would
 * silently be wrong) and the raw weight is recorded on the ledger entry's
 * metalWeight field instead of metalWeightFine, so it never pollutes the
 * karigar ledger's fine-gold running balance.
 */
export async function issueMaterialToKarigar(
  karigarId: string,
  prevState: StockActionState = initialState,
  formData: FormData,
): Promise<StockActionState> {
  try {
    const storeId = await requireStoreScope();
    const currentUser = await getCurrentUser();

    const karigar = await prisma.karigar.findFirst({
      where: { id: karigarId, storeId },
      select: { id: true },
    });

    if (!karigar) return { success: false, message: "Artisan not found" };

    const metalTypeId = String(formData.get("metalTypeId") || "").trim();
    const issuePurityRaw = String(formData.get("issuePurity") || "");
    const issueStoreMetalPurityId = String(formData.get("issueStoreMetalPurityId") || "").trim();
    const issueWeight = toDecimalOrNull(formData.get("issueWeight"));
    const expectedDateRaw = String(formData.get("expectedDate") || "");
    const notes = String(formData.get("notes") || "").trim() || null;
    const locationId = String(formData.get("locationId") || "").trim() || null;

    if (!metalTypeId) {
      return { success: false, message: "Select a valid metal type" };
    }

    if (locationId) {
      const location = await prisma.storeLocation.findFirst({
        where: { id: locationId, storeId },
        select: { id: true },
      });
      if (!location) {
        return { success: false, message: "Selected location is invalid" };
      }

      const scope = await getLocationScope();
      if (!isLocationAllowed(scope, locationId)) {
        return { success: false, message: "You don't have access to issue material against this location" };
      }
    }

    const storeMetal = await prisma.storeMetal.findFirst({
      where: { id: metalTypeId, storeId },
    });

    if (!storeMetal) {
      return { success: false, message: "Select a valid metal type" };
    }

    const assignmentError = await assertKarigarAssignedMetal(karigarId, storeMetal.id);
    if (assignmentError) {
      return { success: false, message: assignmentError };
    }

    const isPreciousMetal = storeMetal.hasPurity;

    if (!issueWeight || issueWeight <= 0) {
      return { success: false, message: "Enter a valid issue weight" };
    }

    let issuePurity: PurityType | null = null;
    let issuePurityLabel: string | null = null;
    let issueFineWeight: number | null = null;

    if (isPreciousMetal) {
      const storeMetalPurity = issueStoreMetalPurityId
        ? await prisma.storeMetalPurity.findFirst({
            where: { id: issueStoreMetalPurityId, storeId, storeMetalId: storeMetal.id },
            select: { label: true, finenessPercent: true },
          })
        : null;

      if (storeMetalPurity) {
        issuePurityLabel = storeMetalPurity.label;
        issuePurity = matchLegacyPurityType(classifyPurityFamily(storeMetal), storeMetalPurity.label);
        issueFineWeight = (issueWeight * Number(storeMetalPurity.finenessPercent)) / 100;
      } else {
        // Fallback for a metal with no per-Metal Purity configured yet
        // (Settings > Taxonomy > Purities) — same legacy path as before.
        issuePurity = issuePurityRaw as PurityType;
        if (!Object.values(PurityType).includes(issuePurity)) {
          return { success: false, message: "Select a valid purity" };
        }

        const fineness = await getFinenessMap(storeId);
        issueFineWeight = toFineWeight(issueWeight, issuePurity, fineness);
      }
    }

    const jobNumber = await generateJobNumber(storeId);

    await prisma.$transaction(async (tx) => {
      await tx.karigarJob.create({
        data: {
          storeId,
          karigarId,
          jobNumber,
          metalTypeId: storeMetal.id,
          issuePurity: issuePurity ?? undefined,
          issuePurityLabel: issuePurityLabel ?? undefined,
          issueWeight,
          issueFineWeight: issueFineWeight ?? undefined,
          expectedDate: expectedDateRaw ? new Date(expectedDateRaw) : undefined,
          status: "issued",
          notes,
          locationId: locationId ?? undefined,
        },
      });

      await tx.ledgerEntry.create({
        data: {
          storeId,
          type: LedgerEntryType.DEBIT,
          sourceType: LedgerSourceType.KARIGAR_ISSUE,
          karigarId,
          metalTypeId: storeMetal.id,
          metalWeight: isPreciousMetal ? undefined : issueWeight,
          metalWeightFine: isPreciousMetal ? (issueFineWeight ?? undefined) : undefined,
          amount: 0,
          description: isPreciousMetal
            ? `${issueWeight}g ${issuePurity} issued (${(issueFineWeight ?? 0).toFixed(3)}g fine) — Job ${jobNumber}`
            : `${issueWeight}g ${notes ? notes : storeMetal.name} issued — Job ${jobNumber}`,
          createdByUserId: currentUser?.id,
          locationId: locationId ?? undefined,
        },
      });
    });

    revalidatePath("/karigars");
    revalidatePath(`/karigars/${karigarId}`);

    return { success: true, message: `Material issued — Job ${jobNumber}` };
  } catch (error) {
    logger.error("issueMaterialToKarigar error", error);
    return { success: false, message: actionErrorMessage(error, "Failed to issue material to artisan") };
  }
}

/**
 * Record material received back from a karigar with no specific open
 * KarigarJob to receive it against — covers a balance the karigar already
 * owed from a previous/historical transaction (or an opening balance set
 * when they were first added), where there's nothing currently "issued and
 * outstanding" to reconcile the receipt against. Just a single CREDIT
 * ledger entry adjusting their outstanding metal balance directly, same
 * shape as recordKarigarPayment does for cash.
 *
 * Weighed the same way receiveItemsFromKarigar weighs a job's pieces: Net
 * Weight = Gross − Less (stone/impurity), converted to fine weight for a
 * purity metal, plus Wastage % on top — that wastage-inclusive figure is
 * what gets credited, same trade convention and same reasoning as the job
 * path. A Making Charge (₹, flat or per gram of net weight) is owed to the
 * karigar as its own DEBIT cash entry, mirroring the job path's Labour
 * Charge, so the metal and cash balances stay single-purpose. Deliberately
 * does not touch InventoryStock — unlike receiveItemsFromKarigar (which turns a job's
 * finished pieces into new sellable stock), there's no job/item here to
 * attach a stock row to, just raw metal being settled against what's owed.
 */
export async function recordMaterialReceiptFromKarigar(
  karigarId: string,
  prevState: StockActionState = initialState,
  formData: FormData,
): Promise<StockActionState> {
  try {
    const storeId = await requireStoreScope();
    const currentUser = await getCurrentUser();

    const karigar = await prisma.karigar.findFirst({
      where: { id: karigarId, storeId },
      select: { id: true, name: true },
    });

    if (!karigar) return { success: false, message: "Artisan not found" };

    const metalTypeId = String(formData.get("metalTypeId") || "").trim();
    const receivePurityRaw = String(formData.get("receivePurity") || "");
    const receiveStoreMetalPurityId = String(formData.get("receiveStoreMetalPurityId") || "").trim();
    // grossWeight/lessWeight are what the dialog sends now; a bare
    // receiveWeight (older callers) is treated as gross with no less weight.
    const grossWeight =
      toDecimalOrNull(formData.get("grossWeight")) ?? toDecimalOrNull(formData.get("receiveWeight"));
    const lessWeight = toDecimalOrNull(formData.get("lessWeight")) ?? 0;
    const wastagePercent = toDecimalOrNull(formData.get("wastagePercent")) ?? 0;
    const makingChargeRate = toDecimalOrNull(formData.get("makingCharge")) ?? 0;
    const makingChargePerGram = String(formData.get("makingChargeMode") || "") === "PER_GRAM";
    const notes = String(formData.get("notes") || "").trim() || null;
    const locationId = String(formData.get("locationId") || "").trim() || null;

    if (!metalTypeId) {
      return { success: false, message: "Select a valid metal type" };
    }

    if (locationId) {
      const location = await prisma.storeLocation.findFirst({
        where: { id: locationId, storeId },
        select: { id: true },
      });
      if (!location) {
        return { success: false, message: "Selected location is invalid" };
      }

      const scope = await getLocationScope();
      if (!isLocationAllowed(scope, locationId)) {
        return {
          success: false,
          message: "You don't have access to file this receipt against this location",
        };
      }
    }

    const storeMetal = await prisma.storeMetal.findFirst({
      where: { id: metalTypeId, storeId },
    });

    if (!storeMetal) {
      return { success: false, message: "Select a valid metal type" };
    }

    const assignmentError = await assertKarigarAssignedMetal(karigarId, storeMetal.id);
    if (assignmentError) {
      return { success: false, message: assignmentError };
    }

    const isPreciousMetal = storeMetal.hasPurity;

    if (!grossWeight || grossWeight <= 0) {
      return { success: false, message: "Enter a valid gross weight" };
    }
    if (lessWeight < 0 || lessWeight >= grossWeight) {
      return { success: false, message: "Less weight must be below the gross weight" };
    }
    if (wastagePercent < 0 || wastagePercent > 100) {
      return { success: false, message: "Wastage must be between 0% and 100%" };
    }
    if (makingChargeRate < 0) {
      return { success: false, message: "Making charge can't be negative" };
    }

    // Recomputed here rather than trusted from the dialog's live preview.
    const receiveWeight = Number((grossWeight - lessWeight).toFixed(5));
    const makingCharge = Number(
      (makingChargePerGram ? makingChargeRate * receiveWeight : makingChargeRate).toFixed(2),
    );

    let receivePurity: PurityType | null = null;
    let receivePurityLabel: string | null = null;
    let receiveFineWeight: number | null = null;

    if (isPreciousMetal) {
      const storeMetalPurity = receiveStoreMetalPurityId
        ? await prisma.storeMetalPurity.findFirst({
            where: { id: receiveStoreMetalPurityId, storeId, storeMetalId: storeMetal.id },
            select: { label: true, finenessPercent: true },
          })
        : null;

      if (storeMetalPurity) {
        receivePurityLabel = storeMetalPurity.label;
        receivePurity = matchLegacyPurityType(classifyPurityFamily(storeMetal), storeMetalPurity.label);
        receiveFineWeight = (receiveWeight * Number(storeMetalPurity.finenessPercent)) / 100;
      } else {
        receivePurity = receivePurityRaw as PurityType;
        if (!Object.values(PurityType).includes(receivePurity)) {
          return { success: false, message: "Select a valid purity" };
        }

        const fineness = await getFinenessMap(storeId);
        receiveFineWeight = toFineWeight(receiveWeight, receivePurity, fineness);
      }
    }

    // Wastage on top of the metal's own weight (fine weight for a purity
    // metal) — the credited figure, same as receiveItemsFromKarigar's
    // accountedFineWeight.
    const baseWeight = isPreciousMetal ? (receiveFineWeight ?? 0) : receiveWeight;
    const wastageWeight = (baseWeight * wastagePercent) / 100;
    const creditedWeight = baseWeight + wastageWeight;

    const weighing =
      lessWeight > 0
        ? `${grossWeight}g gross − ${lessWeight}g less = ${receiveWeight}g net`
        : `${receiveWeight}g`;
    const wastageNote =
      wastagePercent > 0 ? `, incl. ${wastageWeight.toFixed(3)}g wastage @ ${wastagePercent}%` : "";

    await prisma.$transaction([
      prisma.ledgerEntry.create({
        data: {
          storeId,
          type: LedgerEntryType.CREDIT,
          sourceType: LedgerSourceType.KARIGAR_RECEIPT,
          karigarId,
          metalTypeId: storeMetal.id,
          metalWeight: isPreciousMetal ? undefined : creditedWeight,
          metalWeightFine: isPreciousMetal ? creditedWeight : undefined,
          amount: 0,
          description: isPreciousMetal
            ? `${weighing} ${receivePurityLabel ?? receivePurity} received against outstanding balance (${creditedWeight.toFixed(3)}g fine${wastageNote})${notes ? ` — ${notes}` : ""}`
            : `${weighing} ${notes ? notes : storeMetal.name} received against outstanding balance${wastagePercent > 0 ? ` (${creditedWeight.toFixed(3)}g${wastageNote})` : ""}`,
          createdByUserId: currentUser?.id,
          locationId: locationId ?? undefined,
        },
      }),
      ...(makingCharge > 0
        ? [
            prisma.ledgerEntry.create({
              data: {
                storeId,
                type: LedgerEntryType.DEBIT,
                sourceType: LedgerSourceType.KARIGAR_RECEIPT,
                karigarId,
                amount: makingCharge,
                description: makingChargePerGram
                  ? `Making charge — ₹${makingChargeRate}/g × ${receiveWeight}g ${storeMetal.name} received`
                  : `Making charge — ${receiveWeight}g ${storeMetal.name} received`,
                createdByUserId: currentUser?.id,
                locationId: locationId ?? undefined,
              },
            }),
          ]
        : []),
    ]);

    revalidatePath("/karigars");
    revalidatePath(`/karigars/${karigarId}`);

    return { success: true, message: "Material received — outstanding balance adjusted" };
  } catch (error) {
    logger.error("recordMaterialReceiptFromKarigar error", error);
    return { success: false, message: actionErrorMessage(error, "Failed to record material receipt") };
  }
}

/**
 * Receive one or more finished items back from a karigar against an open
 * job. Each item is a brand-new fresh product, so it becomes new sellable
 * IN_STOCK inventory carrying the same field set as the Add Stock form
 * (tag number, weights, pricing, purchase details) — not just the weight
 * fields the karigar fine-gold ledger calc needs. Sums the items' weight
 * (raw and fine-gold-equivalent) onto the job, closes it, and logs a
 * CREDIT ledger entry for the gold returned plus a separate DEBIT entry
 * for any labour charge owed.
 */
export async function receiveItemsFromKarigar(
  jobId: string,
  prevState: StockActionState = initialState,
  formData: FormData,
): Promise<StockActionState> {
  try {
    const storeId = await requireStoreScope();
    const wf = await getWeightFormat(storeId);
    const currentUser = await getCurrentUser();

    const job = await prisma.karigarJob.findFirst({
      where: { id: jobId, storeId },
    });

    if (!job) return { success: false, message: "Artisan job not found" };
    if (job.status === "received") {
      return { success: false, message: "This job has already been received" };
    }

    const itemsRaw = String(formData.get("itemsJson") || "[]");
    let items: KarigarReceiptItemInput[] = [];
    try {
      items = JSON.parse(itemsRaw);
    } catch {
      return { success: false, message: "Invalid line items" };
    }

    if (!items.length) {
      return { success: false, message: "Add at least one returned item" };
    }

    const storeMetals = await prisma.storeMetal.findMany({ where: { storeId } });
    const metalById = new Map(storeMetals.map((metal) => [metal.id, metal]));

    const productIds = [...new Set(items.map((item) => item.productId).filter(Boolean))];
    const products = productIds.length
      ? await prisma.product.findMany({
          where: { id: { in: productIds as string[] }, storeId },
          select: { id: true },
        })
      : [];
    const productIdSet = new Set(products.map((p) => p.id));

    const locationIds = [...new Set(items.map((item) => item.locationId).filter(Boolean))];
    const locationRows = locationIds.length
      ? await prisma.storeLocation.findMany({
          where: { id: { in: locationIds as string[] }, storeId },
          select: { id: true },
        })
      : [];
    const locationIdSet = new Set(locationRows.map((l) => l.id));
    const scope = await getLocationScope();

    for (const item of items) {
      // Product is optional here — an item with no productId gets a brand-new
      // Product auto-created for it below (name from itemName). A productId
      // that *was* supplied still has to resolve to a real, same-store row.
      if (item.productId && !productIdSet.has(item.productId)) {
        return { success: false, message: "Selected product not found" };
      }
      if (!item.metalTypeId || !metalById.has(item.metalTypeId)) {
        return { success: false, message: "Each returned item needs a valid metal type" };
      }
      // A karigar job's issued metal is fixed at issue time — returned items
      // can't come back in a different metal than what was actually handed
      // out. Only enforced when the job has one recorded (older jobs, or
      // ones issued before this field existed, have none — nothing to check
      // against). Mirrors the lock in receive-items-form.tsx; this is the
      // server-side backstop for it.
      if (job.metalTypeId && item.metalTypeId !== job.metalTypeId) {
        return {
          success: false,
          message: "Returned items must use the same metal type that was issued for this job",
        };
      }
      if (!Object.values(PurityType).includes(item.purity)) {
        return { success: false, message: "Each returned item needs a valid purity" };
      }
      if (item.locationId && !locationIdSet.has(item.locationId)) {
        return { success: false, message: "Selected location not found" };
      }
      if (item.locationId && !isLocationAllowed(scope, item.locationId)) {
        return { success: false, message: "You don't have access to file stock against this location" };
      }
    }

    // A karigar can't physically return more raw metal than was issued to
    // them — nothing previously checked this, so a mis-typed net weight
    // (e.g. an extra digit) was accepted silently, closed the job as fully
    // received, and drove the karigar's fine-metal ledger balance negative
    // (getKarigarLedger's finalFineBalance), flipping the UI to "you owe
    // the artisan" for a physically impossible state.
    if (job.issueWeight) {
      const issueWeightNum = Number(job.issueWeight);
      const alreadyReceivedWeight = job.receiveWeight ? Number(job.receiveWeight) : 0;
      const thisReceiptWeight = items.reduce((sum, item) => sum + (item.netWeight ?? 0), 0);
      const WEIGHT_TOLERANCE = 0.001; // absorbs float noise only, see below
      if (alreadyReceivedWeight + thisReceiptWeight > issueWeightNum + WEIGHT_TOLERANCE) {
        const remaining = Math.max(0, issueWeightNum - alreadyReceivedWeight);
        return {
          success: false,
          message: `This receipt totals ${wf.g(thisReceiptWeight)}g, but only ${wf.g(remaining)}g is still outstanding on this job (${wf.g(issueWeightNum)}g issued, ${wf.g(alreadyReceivedWeight)}g already received). Check the weight entered.`,
        };
      }
    }

    const labourCharge = toDecimalOrNull(formData.get("labourCharge")) ?? 0;

    const fineness = await getFinenessMap(storeId);
    // Real per-Metal Purity fineness (Settings > Taxonomy > Purities) —
    // preferred over the legacy per-enum map above when an item's purity
    // went through the new picker (see purityLabel), which is more accurate
    // for a store that's since customized a purity's fineness at the
    // per-metal level.
    const storeMetalPurityRows = await prisma.storeMetalPurity.findMany({
      where: { storeId, storeMetalId: { in: [...new Set(items.map((item) => item.metalTypeId))] } },
      select: { storeMetalId: true, label: true, finenessPercent: true },
    });
    const finenessByMetalAndLabel = new Map(
      storeMetalPurityRows.map((row) => [`${row.storeMetalId}:${row.label}`, Number(row.finenessPercent)]),
    );
    const year = new Date().getFullYear();
    const baseProductCount = await prisma.product.count({
      where: { storeId, productCode: { startsWith: `KRG-${year}-` } },
    });

    let receiveWeight = 0;
    let receiveFineWeight = 0;
    let plainFineWeightTotal = 0;
    let autoCreatedProducts = 0;
    let isFullyReceived = false;
    let cumulativeReceiveWeight = 0;
    let issueWeightNum = 0;

    // Default interactive-transaction timeout is 5s — this per-item loop
    // (possible Product create, InventoryStock create, InventoryTransaction
    // create, KarigarReceiptItem create) can exceed that on a multi-item
    // receipt over a real (non-local) DB connection and throw P2028
    // ("Transaction not found"). Same fix as the sale-document transactions.
    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];

        // No product picked from the existing catalog — auto-create one from
        // this item so the karigar's delivered piece becomes sellable stock
        // without forcing a separate "add product first" step.
        let productId = item.productId;
        if (!productId) {
          const productCode = `KRG-${year}-${String(baseProductCount + autoCreatedProducts + 1).padStart(4, "0")}`;
          autoCreatedProducts++;
          const metal = metalById.get(item.metalTypeId);
          const newProduct = await tx.product.create({
            data: {
              storeId,
              productCode,
              name: item.itemName || "Item",
              metalTypeId: item.metalTypeId,
              defaultPurity: metal?.hasPurity ? item.purity : undefined,
            },
            select: { id: true },
          });
          productId = newProduct.id;
        }
        const netWeight = item.netWeight ?? 0;
        // Pure embedded-metal calc — stored as-is on KarigarReceiptItem.fineWeight,
        // unaffected by wastage%.
        const finenessPercent =
          finenessByMetalAndLabel.get(`${item.metalTypeId}:${item.purityLabel}`) ??
          fineness[item.purity] ??
          100;
        const fineWeight = (netWeight * finenessPercent) / 100;
        // Wastage is a % on top of the item's own embedded fine weight (standard
        // jewellery-trade convention: e.g. 10g fine metal with 8% wastage means
        // 10.8g of fine metal was actually consumed/lost in making it). This
        // "accounted" figure — not the plain fineWeight — is what gets summed
        // into the job's receiveFineWeight and the CREDIT ledger entry, so the
        // job's closing balance reconciles against issueFineWeight.
        const accountedFineWeight =
          fineWeight + (fineWeight * (item.wastagePercent ?? 0)) / 100;

        receiveWeight += netWeight;
        receiveFineWeight += accountedFineWeight;
        plainFineWeightTotal += fineWeight;

        // From the store's counter — the old count-based number collided as
        // soon as any piece of the year had been deleted.
        const stockCode = await allocateStockCode(tx, storeId);

        const stock = await tx.inventoryStock.create({
          data: {
            storeId,
            productId,
            stockCode,
            tagNumber: item.tagNumber || undefined,
            metalTypeId: item.metalTypeId,
            purity: item.purity,
            purityLabel: item.purityLabel ?? undefined,
            quantity: item.quantity || 1,
            status: InventoryStockStatus.IN_STOCK,
            finish: InventoryFinish.PAKKA,
            grossWeight: item.grossWeight ?? undefined,
            lessWeight: item.lessWeight ?? undefined,
            netWeight: item.netWeight ?? undefined,
            fineWeight,
            stoneWeight: item.stoneWeight ?? undefined,
            dmoWeight: item.dmoWeight ?? undefined,
            wastagePercent: item.wastagePercent ?? undefined,
            purchaseRate: item.purchaseRate ?? undefined,
            saleRate: item.saleRate ?? undefined,
            makingCharge: item.makingCharge ?? undefined,
            makingChargeType: parseChargeType(item.makingChargeType),
            stoneCharge: item.stoneCharge ?? undefined,
            otherCharge: item.otherCharge ?? undefined,
            purchaseAmount: item.purchaseAmount ?? undefined,
            saleAmount: item.saleAmount ?? undefined,
            vendorName: item.vendorName || undefined,
            purchaseDate: item.purchaseDate ? new Date(item.purchaseDate) : undefined,
            manufactureDate: item.manufactureDate ? new Date(item.manufactureDate) : undefined,
            locationId: item.locationId || undefined,
            remarks: item.remarks || undefined,
          },
        });

        await tx.inventoryTransaction.create({
          data: {
            inventoryStockId: stock.id,
            transactionType: InventoryTransactionType.KARIGAR_RECEIPT,
            quantity: item.quantity || 1,
            netWeight: item.netWeight ?? undefined,
            referenceType: "KarigarJob",
            referenceId: jobId,
          },
        });

        const receiptItem = await tx.karigarReceiptItem.create({
          data: {
            karigarJobId: jobId,
            itemName: item.itemName || "Item",
            productId,
            metalTypeId: item.metalTypeId,
            purity: item.purity,
            purityLabel: item.purityLabel ?? undefined,
            quantity: item.quantity || 1,
            grossWeight: item.grossWeight ?? undefined,
            netWeight: item.netWeight ?? undefined,
            stoneWeight: item.stoneWeight ?? undefined,
            dmoWeight: item.dmoWeight ?? undefined,
            wastagePercent: item.wastagePercent ?? undefined,
            fineWeight,
            inventoryStockId: stock.id,
          },
        });

        // Stamps the matching Draft Order item as fulfilled — see
        // KarigarReceiptItemInput.draftOrderItemId's own doc comment.
        if (item.draftOrderItemId) {
          await tx.draftOrderItem.update({
            where: { id: item.draftOrderItemId },
            data: { karigarReceiptItemId: receiptItem.id },
          });
        }
      }

      // Partial receiving: a karigar can return an issued job's material across
      // several visits (e.g. 500g issued, 200g back today, the rest next week).
      // receiveWeight/receiveFineWeight/labourCharge on the job are running
      // totals across every receipt against it, not just this one — so they
      // accumulate onto whatever was already there instead of overwriting it.
      // The job only closes (status -> "received") once the cumulative
      // received weight has caught up to what was issued; until then it stays
      // "issued" so it keeps showing under Open Jobs and this same action can
      // be called again against it. A job with no declared issueWeight has
      // nothing to reconcile against, so any receipt closes it immediately.
      cumulativeReceiveWeight = (job.receiveWeight ? Number(job.receiveWeight) : 0) + receiveWeight;
      const cumulativeReceiveFineWeight =
        (job.receiveFineWeight ? Number(job.receiveFineWeight) : 0) + receiveFineWeight;
      issueWeightNum = job.issueWeight ? Number(job.issueWeight) : 0;
      // A strict >= against summed floating-point weights can miss an exact
      // match by a fraction of a milligram (e.g. two 50g receipts landing on
      // 99.99999999999999 instead of 100) and leave a fully-received job
      // stuck open forever. 0.001g is well below any real gold-weighing
      // precision this app cares about, so it only absorbs float noise -
      // it can't mask a genuine, meaningful under-receipt.
      const WEIGHT_TOLERANCE = 0.001;
      isFullyReceived = issueWeightNum > 0 ? cumulativeReceiveWeight >= issueWeightNum - WEIGHT_TOLERANCE : true;

      await tx.karigarJob.update({
        where: { id: jobId },
        data: {
          receiveWeight: cumulativeReceiveWeight,
          receiveFineWeight: cumulativeReceiveFineWeight,
          receivedDate: isFullyReceived ? new Date() : job.receivedDate,
          status: isFullyReceived ? "received" : "issued",
          labourCharge: Number(job.labourCharge) + labourCharge,
        },
      });

      // If this job is fulfilling a Draft Order, the order only flips to
      // RECEIVED once every one of its items — not just this receipt's —
      // has been matched to a KarigarReceiptItem (a customer's order may
      // span several visits just like the job's own weight can).
      const draftOrder = await tx.draftOrder.findFirst({
        where: { karigarJobId: jobId },
        include: { items: true },
      });
      if (draftOrder && draftOrder.status !== "RECEIVED") {
        const allItemsFulfilled = draftOrder.items.every(
          (orderItem) => orderItem.karigarReceiptItemId != null,
        );
        if (allItemsFulfilled) {
          await tx.draftOrder.update({
            where: { id: draftOrder.id },
            data: { status: "RECEIVED" },
          });
        }
      }

      const wastageFineWeight = receiveFineWeight - plainFineWeightTotal;

      await tx.ledgerEntry.create({
        data: {
          storeId,
          type: LedgerEntryType.CREDIT,
          sourceType: LedgerSourceType.KARIGAR_RECEIPT,
          karigarId: job.karigarId,
          metalTypeId: job.metalTypeId,
          metalWeightFine: receiveFineWeight,
          amount: 0,
          description: `Received ${items.length} item(s) — ${receiveFineWeight.toFixed(3)}g fine (incl. ${wastageFineWeight.toFixed(3)}g wastage) — Job ${job.jobNumber ?? jobId}`,
          createdByUserId: currentUser?.id,
          locationId: job.locationId ?? undefined,
        },
      });

      // Kept as its own row (not merged into the gold-movement entry above)
      // so the ledger's fine-gold balance and cash balance columns are each
      // driven by clean, single-purpose entries.
      if (labourCharge > 0) {
        await tx.ledgerEntry.create({
          data: {
            storeId,
            type: LedgerEntryType.DEBIT,
            sourceType: LedgerSourceType.KARIGAR_RECEIPT,
            karigarId: job.karigarId,
            amount: labourCharge,
            description: `Labour charge for Job ${job.jobNumber ?? jobId}`,
            createdByUserId: currentUser?.id,
            locationId: job.locationId ?? undefined,
          },
        });
      }
    }, { timeout: 15000 });

    revalidatePath("/karigars");
    revalidatePath(`/karigars/${job.karigarId}`);
    revalidatePath("/inventory/stock");

    const remaining = Math.max(0, issueWeightNum - cumulativeReceiveWeight);
    const message = isFullyReceived
      ? "Items received — job fully closed"
      : `Items received — ${wf.g(cumulativeReceiveWeight)}g of ${wf.g(issueWeightNum)}g received so far, ${wf.g(remaining)}g remaining. Job stays open for further receipts.`;

    return { success: true, message };
  } catch (error) {
    logger.error("receiveItemsFromKarigar error", error);
    return { success: false, message: actionErrorMessage(error, "Failed to receive items from artisan") };
  }
}

/**
 * Record a cash payment made to a karigar (e.g. labour dues settled),
 * independent of any specific job receipt — logs a CREDIT ledger entry,
 * reducing what the shop owes them.
 */
export async function recordKarigarPayment(
  karigarId: string,
  prevState: StockActionState = initialState,
  formData: FormData,
): Promise<StockActionState> {
  try {
    const paymentsRaw = String(formData.get("paymentsJson") || "[]");
    const notes = String(formData.get("notes") || "").trim() || null;

    const payments = parsePayments(paymentsRaw);
    if (!payments) {
      return { success: false, message: "Add 1-2 valid payment methods with an amount" };
    }

    const storeId = await requireStoreScope();
    const currentUser = await getCurrentUser();

    const karigar = await prisma.karigar.findFirst({
      where: { id: karigarId, storeId },
      select: { id: true, name: true, locationId: true },
    });

    if (!karigar) return { success: false, message: "Artisan not found" };

    await prisma.$transaction(
      payments.map((payment, index) =>
        prisma.ledgerEntry.create({
          data: {
            storeId,
            type: LedgerEntryType.CREDIT,
            sourceType: LedgerSourceType.PAYMENT_OUT,
            karigarId,
            amount: payment.amount,
            paymentMethod: payment.method as PaymentMethod,
            paymentReference: payment.reference ?? undefined,
            bankName: payment.bankName ?? undefined,
            attachmentUrl: payment.attachmentUrl ?? undefined,
            createdByUserId: currentUser?.id,
            locationId: karigar.locationId ?? undefined,
            description: notes ?? (index === 0 ? `Payment made to ${karigar.name}` : undefined),
          },
        }),
      ),
    );

    revalidatePath(`/karigars/${karigarId}`);
    revalidatePath("/payments/out");

    return { success: true, message: "Payment recorded" };
  } catch (error) {
    logger.error("recordKarigarPayment error", error);
    return { success: false, message: actionErrorMessage(error, "Failed to record payment") };
  }
}
