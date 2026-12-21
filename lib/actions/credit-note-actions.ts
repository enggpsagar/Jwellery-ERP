// lib/actions/credit-note-actions.ts
"use server";

import { revalidatePath } from "next/cache";
import {
  InvoiceStatus,
  InventoryStockStatus,
  InventoryTransactionType,
  LedgerEntryType,
  LedgerSourceType,
  Prisma,
} from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { getCurrentUser, requirePermission } from "@/lib/auth/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { requireStoreScope, getStoreIdForRead, assertPlanActiveForExport } from "@/lib/store-context";
import { getLocationScope, locationWhere, type LocationScope } from "@/lib/location-scope";
import { actionErrorMessage } from "@/lib/action-error";
import { getBusinessSettings } from "@/lib/actions/settings-actions";
import { getReturnEligibility, type ReturnEligibility } from "@/lib/return-window";
import { formatShortDate } from "@/lib/utils";
import { logger } from "@/lib/logger";
import { parseDateRangeBoundary } from "@/lib/date-range";
import {
  buildExcelExport,
  buildCsvExportBase64,
  buildPdfExportBase64,
} from "@/lib/excel-export";
import { omitHiddenKeys } from "@/lib/sheet-features";
import { getSheetFeatures } from "@/lib/sheet-features.server";
import { parseLotDraw } from "@/lib/inventory/weight-lot";
import { restoreToLot } from "@/lib/inventory/weight-lot.server";
import { revalidateStockViews } from "@/lib/inventory/revalidate-stock-views";
import { metalBreakdown, stoneBreakdown } from "@/lib/piece-components";
import {
  computeLineRefund,
  summariseRefund,
  type ExtraDeduction,
  type MetalCredit,
  type RefundMode,
  type ReturnLineSource,
} from "@/lib/billing/return-refund";
import { UserRole } from "@prisma/client";
import { ensureBusinessUnits } from "@/lib/business-units-ensure";

export type CreditNoteFormState = {
  success: boolean;
  message: string;
  creditNoteId?: string;
};

const initialState: CreditNoteFormState = { success: false, message: "" };

export type ReturnableInvoiceItem = {
  id: string;
  itemName: string;
  quantity: number;
  /** Original quantity minus whatever prior credit notes already covered. */
  returnableQuantity: number;
  rate: number | null;
  lineTotal: number;
  inventoryStockId: string | null;
  /** Money and weight parts, for the gold / money refund preview. */
  refundSource: ReturnLineSource;
};

/** Everything the return dialog needs, in one call. */
export type ReturnContext = {
  items: ReturnableInvoiceItem[];
  invoiceBalance: number;
  /** Inside the window (and returns on). */
  withinWindow: boolean;
  windowMessage: string | null;
  /** Owner / Super Admin: may accept a return outside the window. */
  canAcceptLate: boolean;
  defaultWeightDeductionPercent: number;
};

export type CreditNoteItemView = {
  id: string;
  invoiceItemId: string;
  itemName: string;
  quantity: number;
  rate: number | null;
  lineTotal: number;
};

export type CreditNoteRefundView = {
  mode: RefundMode;
  money: number;
  credits: MetalCredit[];
  deductionAmount: number;
  deductMaking: boolean;
  deductGst: boolean;
  weightDeductionPercent: number | null;
  extraDeduction: ExtraDeduction;
  acceptedLate: boolean;
  lateReason: string | null;
};

export type CreditNoteView = {
  id: string;
  creditNoteNumber: string;
  creditNoteDate: string;
  reason: string | null;
  notes: string | null;
  totalAmount: number;
  createdByName: string | null;
  locationName: string | null;
  invoice: { id: string; invoiceNumber: string; invoiceDate: string };
  customer: {
    id: string;
    name: string;
    phone: string | null;
    gstin: string | null;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    state: string | null;
    pincode: string | null;
  } | null;
  items: CreditNoteItemView[];
  refund: CreditNoteRefundView;
};

/**
 * `{prefix}-{YYYYMMDD}-{padded sequence}`, e.g. `CN-20260904-0001` — same
 * shape/reasoning as generateInvoiceNumber in invoice-actions.ts. A fixed
 * "CN" prefix, not a store-configurable one: unlike invoices, credit notes
 * don't need their own prefix/starting-number setting, one flat scheme is
 * enough.
 */
async function generateCreditNoteNumber(storeId: string) {
  const now = new Date();
  const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  const prefixPart = `CN-${datePart}-`;
  const count = await prisma.creditNote.count({
    where: { storeId, creditNoteNumber: { startsWith: prefixPart } },
  });

  return `${prefixPart}${String(count + 1).padStart(4, "0")}`;
}

/**
 * Original quantity minus whatever prior credit notes already covered, per
 * InvoiceItem — computed live from CreditNoteItem rows rather than a
 * denormalized counter on InvoiceItem, so it can never drift out of sync
 * with the credit notes that are the actual source of truth.
 */
async function getReturnableQuantities(invoiceId: string): Promise<Map<string, number>> {
  const items = await prisma.invoiceItem.findMany({
    where: { invoiceId },
    select: { id: true, quantity: true },
  });

  const returned = await prisma.creditNoteItem.groupBy({
    by: ["invoiceItemId"],
    where: { invoiceItemId: { in: items.map((item) => item.id) } },
    _sum: { quantity: true },
  });
  const returnedMap = new Map(returned.map((row) => [row.invoiceItemId, row._sum.quantity ?? 0]));

  return new Map(items.map((item) => [item.id, item.quantity - (returnedMap.get(item.id) ?? 0)]));
}

/** This invoice's return-window status, from the store's current returnWindowDays setting. */
export async function getInvoiceReturnEligibility(invoiceDate: Date | string): Promise<ReturnEligibility> {
  const settings = await getBusinessSettings();
  const date = typeof invoiceDate === "string" ? new Date(invoiceDate) : invoiceDate;
  const eligibility = getReturnEligibility(date, settings.returnWindowDays);
  // Forced ineligible (not just 0 days) when the policy is switched off —
  // passing 0 straight into getReturnEligibility would still read eligible
  // on the invoice's own creation day (daysElapsed 0 <= 0 days).
  return settings.returnWindowEnabled ? eligibility : { ...eligibility, eligible: false };
}

/** Line items on this invoice that still have something left to return — feeds the Return Items dialog. */
const RETURN_ITEM_INCLUDE = {
  metalType: { select: { name: true } },
  components: { include: { metalType: { select: { name: true } } } },
} as const;

type ReturnInvoiceItem = Prisma.InvoiceItemGetPayload<{ include: typeof RETURN_ITEM_INCLUDE }>;

/** The store's gemstones by lower-cased name (a stone credited in carats). */
async function gemstoneIdsByName(storeId: string): Promise<Map<string, string>> {
  const gems = await prisma.storeMetal.findMany({
    where: { storeId, isGemstone: true },
    select: { id: true, name: true },
  });
  return new Map(gems.map((gem) => [gem.name.trim().toLowerCase(), gem.id]));
}

function refundSourceOf(item: ReturnInvoiceItem, gemstones: Map<string, string>): ReturnLineSource {
  const metalNames = new Map<string, string>();
  if (item.metalTypeId && item.metalType) metalNames.set(item.metalTypeId, item.metalType.name);
  for (const component of item.components) {
    if (component.metalTypeId && component.metalType) metalNames.set(component.metalTypeId, component.metalType.name);
  }
  // A loose stone's line has no metal of its own; its weight is the stone.
  const metals = metalBreakdown(item)
    .filter((metal) => metal.metalTypeId && !gemstoneIdsHas(gemstones, metalNames.get(metal.metalTypeId)))
    .map((metal) => ({
      metalTypeId: metal.metalTypeId,
      name: metalNames.get(metal.metalTypeId ?? "") ?? "Metal",
      fineWeight: metal.fineWeight,
    }));
  const stones = stoneBreakdown(item).map((stone) => ({
    name: stone.name,
    carats: stone.carats,
    gemstoneId: gemstones.get(stone.name.toLowerCase()) ?? null,
  }));
  return {
    quantity: item.quantity,
    lineTotal: Number(item.lineTotal),
    makingCharge: Number(item.makingCharge),
    hmCharge: Number(item.hmCharge),
    stoneCharge: Number(item.stoneCharge),
    schemeDiscount: Number(item.schemeDiscount),
    gstAmount: Number(item.cgstAmount) + Number(item.sgstAmount) + Number(item.igstAmount),
    metals,
    stones,
  };
}

function gemstoneIdsHas(gemstones: Map<string, string>, name: string | undefined) {
  return !!name && gemstones.has(name.trim().toLowerCase());
}

function isOwnerRole(role: unknown) {
  return role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;
}

export async function getReturnableInvoiceItems(invoiceId: string): Promise<ReturnableInvoiceItem[] | null> {
  const context = await getReturnContext(invoiceId);
  return context?.items ?? null;
}

/** Items still returnable plus what decides how this return may be refunded. */
export async function getReturnContext(invoiceId: string): Promise<ReturnContext | null> {
  const storeId = await getStoreIdForRead();
  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, storeId },
    include: { items: { include: RETURN_ITEM_INCLUDE } },
  });
  if (!invoice) return null;

  const [returnable, gemstones, settings, user] = await Promise.all([
    getReturnableQuantities(invoiceId),
    gemstoneIdsByName(storeId),
    getBusinessSettings(),
    getCurrentUser(),
  ]);

  const window = returnWindowStatus(invoice.invoiceDate, settings);

  return {
    items: invoice.items
      .map((item) => ({
        id: item.id,
        itemName: item.itemName,
        quantity: item.quantity,
        returnableQuantity: returnable.get(item.id) ?? 0,
        rate: item.rate ? Number(item.rate) : null,
        lineTotal: Number(item.lineTotal),
        inventoryStockId: item.inventoryStockId,
        refundSource: refundSourceOf(item, gemstones),
      }))
      .filter((item) => item.returnableQuantity > 0),
    invoiceBalance: Number(invoice.balanceAmount),
    withinWindow: window.ok,
    windowMessage: window.message,
    canAcceptLate: isOwnerRole(user?.role),
    defaultWeightDeductionPercent: Number(settings.returnWeightDeductionPercent ?? 0),
  };
}

/** Whether a return on this invoice date is inside the store's policy. */
function returnWindowStatus(
  invoiceDate: Date,
  settings: { returnWindowEnabled: boolean; returnWindowDays: number },
): { ok: boolean; message: string | null } {
  if (!settings.returnWindowEnabled) return { ok: false, message: "Returns are currently disabled for this store." };
  const eligibility = getReturnEligibility(invoiceDate, settings.returnWindowDays);
  if (eligibility.eligible) return { ok: true, message: null };
  return {
    ok: false,
    message: `The ${settings.returnWindowDays}-day return window for this invoice expired on ${formatShortDate(eligibility.windowExpiresAt)}.`,
  };
}

function mapCreditNote(creditNote: any): CreditNoteView {
  return {
    id: creditNote.id,
    creditNoteNumber: creditNote.creditNoteNumber,
    creditNoteDate: creditNote.creditNoteDate.toISOString(),
    reason: creditNote.reason ?? null,
    notes: creditNote.notes ?? null,
    totalAmount: Number(creditNote.totalAmount),
    createdByName: creditNote.createdByName ?? creditNote.createdBy?.name ?? null,
    locationName: creditNote.location?.name ?? null,
    invoice: {
      id: creditNote.invoice.id,
      invoiceNumber: creditNote.invoice.invoiceNumber,
      invoiceDate: creditNote.invoice.invoiceDate.toISOString(),
    },
    customer: creditNote.customer
      ? {
          id: creditNote.customer.id,
          name: creditNote.customer.name,
          phone: creditNote.customer.phone,
          gstin: creditNote.customer.gstin ?? null,
          addressLine1: creditNote.customer.addressLine1 ?? null,
          addressLine2: creditNote.customer.addressLine2 ?? null,
          city: creditNote.customer.city ?? null,
          state: creditNote.customer.state ?? null,
          pincode: creditNote.customer.pincode ?? null,
        }
      : null,
    items: ((creditNote.items ?? []) as any[]).map((item) => ({
      id: item.id,
      invoiceItemId: item.invoiceItemId,
      itemName: item.itemName,
      quantity: item.quantity,
      rate: item.rate ? Number(item.rate) : null,
      lineTotal: Number(item.lineTotal),
    })),
    refund: {
      mode: (creditNote.refundMode ?? "MONEY") as RefundMode,
      money: creditNote.moneyRefund != null ? Number(creditNote.moneyRefund) : Number(creditNote.totalAmount),
      credits: Array.isArray(creditNote.metalCredits) ? (creditNote.metalCredits as MetalCredit[]) : [],
      deductionAmount: Number(creditNote.deductionAmount ?? 0),
      deductMaking: !!creditNote.deductMaking,
      deductGst: !!creditNote.deductGst,
      weightDeductionPercent:
        creditNote.weightDeductionPercent != null ? Number(creditNote.weightDeductionPercent) : null,
      extraDeduction: (creditNote.extraDeduction ?? null) as ExtraDeduction,
      acceptedLate: !!creditNote.acceptedLate,
      lateReason: creditNote.lateReason ?? null,
    },
  };
}

const CREDIT_NOTE_INCLUDE = {
  customer: {
    select: {
      id: true,
      name: true,
      phone: true,
      gstin: true,
      addressLine1: true,
      addressLine2: true,
      city: true,
      state: true,
      pincode: true,
    },
  },
  invoice: { select: { id: true, invoiceNumber: true, invoiceDate: true } },
  createdBy: { select: { name: true, email: true } },
  location: { select: { name: true } },
  items: true,
} as const;

export async function getCreditNoteById(id: string): Promise<CreditNoteView | null> {
  const storeId = await getStoreIdForRead();
  const scope = await getLocationScope();
  const creditNote = await prisma.creditNote.findFirst({
    where: { id, storeId, ...locationWhere(scope) },
    include: CREDIT_NOTE_INCLUDE,
  });
  if (!creditNote) return null;
  return mapCreditNote(creditNote);
}

/** Every credit note raised against one invoice — shown on the invoice detail page. */
export async function getCreditNotesForInvoice(invoiceId: string): Promise<CreditNoteView[]> {
  const storeId = await getStoreIdForRead();
  const scope = await getLocationScope();
  const creditNotes = await prisma.creditNote.findMany({
    where: { invoiceId, storeId, ...locationWhere(scope) },
    orderBy: { creditNoteDate: "desc" },
    include: CREDIT_NOTE_INCLUDE,
  });
  return creditNotes.map(mapCreditNote);
}

export type CreditNoteSortBy = "creditNoteDate" | "totalAmount" | "creditNoteNumber";
export type SortOrder = "asc" | "desc";

export type GetCreditNotesParams = {
  page?: number;
  pageSize?: number;
  search?: string;
  sortBy?: CreditNoteSortBy;
  sortOrder?: SortOrder;
  dateFrom?: string;
  dateTo?: string;
};

export type CreditNotesListResponse = {
  creditNotes: CreditNoteView[];
  pagination: {
    page: number;
    pageSize: number;
    totalCount: number;
    totalPages: number;
  };
};

type ExportCreditNotesParams = {
  selectedIds?: string[];
  search?: string;
  sortBy?: string;
  sortOrder?: SortOrder;
  dateFrom?: string;
  dateTo?: string;
  format?: "csv" | "xlsx" | "pdf";
};

/**
 * Store + location scoped, like buildInvoiceQuery — a location-restricted
 * Staff user only sees credit notes filed against their own locations.
 */
function getCreditNoteWhere(
  storeId: string,
  scope: LocationScope,
  search?: string,
  dateFrom?: string,
  dateTo?: string,
) {
  const query = String(search || "").trim();
  const from = parseDateRangeBoundary(dateFrom, false);
  const to = parseDateRangeBoundary(dateTo, true);

  return {
    storeId,
    ...locationWhere(scope),
    ...(from || to
      ? { creditNoteDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
      : {}),
    ...(query
      ? {
          OR: [
            { creditNoteNumber: { contains: query, mode: "insensitive" as const } },
            { customer: { name: { contains: query, mode: "insensitive" as const } } },
            { invoice: { invoiceNumber: { contains: query, mode: "insensitive" as const } } },
          ],
        }
      : {}),
  };
}

function getCreditNoteOrderBy(sortBy: CreditNoteSortBy = "creditNoteDate", sortOrder: SortOrder = "desc") {
  if (sortBy === "totalAmount") return { totalAmount: sortOrder };
  if (sortBy === "creditNoteNumber") return { creditNoteNumber: sortOrder };
  return { creditNoteDate: sortOrder };
}

/** Paginated, filterable store-wide list — backs /billing/credit-notes. */
export async function getCreditNotes(params: GetCreditNotesParams = {}): Promise<CreditNotesListResponse> {
  const page = Math.max(1, Number(params.page || 1));
  const pageSize = Math.max(1, Number(params.pageSize || 10));
  const sortBy = params.sortBy || "creditNoteDate";
  const sortOrder = params.sortOrder || "desc";

  const storeId = await requireStoreScope();
  const scope = await getLocationScope();
  const where = getCreditNoteWhere(storeId, scope, params.search, params.dateFrom, params.dateTo);
  const orderBy = getCreditNoteOrderBy(sortBy, sortOrder);

  const [totalCount, creditNotes] = await Promise.all([
    prisma.creditNote.count({ where }),
    prisma.creditNote.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: CREDIT_NOTE_INCLUDE,
    }),
  ]);

  return {
    creditNotes: creditNotes.map(mapCreditNote),
    pagination: {
      page,
      pageSize,
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
    },
  };
}

async function getAllCreditNotesForExport(params: ExportCreditNotesParams = {}): Promise<CreditNoteView[]> {
  const sortBy = (params.sortBy || "creditNoteDate") as CreditNoteSortBy;
  const sortOrder = params.sortOrder || "desc";

  const storeId = await requireStoreScope();
  const scope = await getLocationScope();
  const where = params.selectedIds?.length
    ? { id: { in: params.selectedIds }, storeId, ...locationWhere(scope) }
    : getCreditNoteWhere(storeId, scope, params.search, params.dateFrom, params.dateTo);
  const orderBy = getCreditNoteOrderBy(sortBy, sortOrder);

  const creditNotes = await prisma.creditNote.findMany({ where, orderBy, include: CREDIT_NOTE_INCLUDE });
  return creditNotes.map(mapCreditNote);
}

export async function exportCreditNotesToExcel(params: ExportCreditNotesParams = {}): Promise<{
  success: boolean;
  message: string;
  fileName?: string;
  fileBase64?: string;
}> {
  try {
    const storeId = await requireStoreScope();
    await assertPlanActiveForExport(storeId);
    const creditNotes = await getAllCreditNotesForExport(params);

    if (!creditNotes.length) {
      return { success: false, message: "No credit notes found to export." };
    }

    // No Location column for a store without locations (lib/sheet-features.ts).
    const rows = omitHiddenKeys(creditNotes.map((creditNote, index) => ({
      "Sr. No.": index + 1,
      "Credit Note #": creditNote.creditNoteNumber,
      Date: formatShortDate(creditNote.creditNoteDate),
      Party: creditNote.customer?.name || "",
      "Against Invoice": creditNote.invoice.invoiceNumber,
      "Items Returned": creditNote.items.reduce((sum, item) => sum + item.quantity, 0),
      // What came back, line by line: "Ring × 1 (₹45,000)".
      "Returned Lines": creditNote.items
        .map((item) => `${item.itemName} × ${item.quantity} (₹${item.lineTotal.toLocaleString("en-IN", { maximumFractionDigits: 2 })})`)
        .join(" | "),
      "Amount Refunded": creditNote.totalAmount,
      Reason: creditNote.reason || "",
      "Created By": creditNote.createdByName || "",
      Location: creditNote.locationName || "",
    })), { Location: "locations" }, await getSheetFeatures(storeId));

    const { fileName, fileBase64 } =
      params.format === "csv"
        ? buildCsvExportBase64(rows, "credit-notes")
        : params.format === "pdf"
          ? buildPdfExportBase64(rows, "Credit Notes", "credit-notes")
          : buildExcelExport(rows, "Credit Notes", "credit-notes");

    return { success: true, message: "Credit notes exported successfully.", fileName, fileBase64 };
  } catch (error) {
    logger.error("exportCreditNotesToExcel error", error);
    return { success: false, message: actionErrorMessage(error, "Failed to export credit notes.") };
  }
}

export type CreditNoteLineInput = {
  invoiceItemId: string;
  quantity: number;
};

/**
 * Raises a Credit Note against a PAID/PARTIAL invoice, still within the
 * store's return window. Mirrors cancelInvoice's stock-restore/ledger
 * shape (lib/actions/invoice-actions.ts) but is deliberately its own
 * action, not a branch of it: cancelInvoice is whole-invoice and explicitly
 * excludes PAID invoices, whereas a return's entire point is the item was
 * already fully paid for and delivered.
 */
export async function createCreditNote(
  invoiceId: string,
  prevState: CreditNoteFormState = initialState,
  formData: FormData,
): Promise<CreditNoteFormState> {
  try {
    let actor;
    try {
      actor = await requirePermission(PERMISSIONS.BILLING_UPDATE);
    } catch {
      return { success: false, message: "You do not have permission to process returns." };
    }

    const storeId = await requireStoreScope();
    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, storeId },
      include: { items: { include: RETURN_ITEM_INCLUDE } },
    });
    if (!invoice) return { success: false, message: "Invoice not found" };

    if (invoice.status !== InvoiceStatus.PAID && invoice.status !== InvoiceStatus.PARTIAL) {
      return {
        success: false,
        message: "Only paid or partially-paid invoices can have items returned.",
      };
    }

    const settings = await getBusinessSettings();
    // Outside the window (or with returns off) only the store owner may
    // accept a return, and must say why — printed on the credit note.
    const window = returnWindowStatus(invoice.invoiceDate, settings);
    const acceptLate = formData.get("acceptLate") === "1";
    const lateReason = String(formData.get("lateReason") || "").trim();
    if (!window.ok) {
      if (!acceptLate || !isOwnerRole(actor.role)) {
        return {
          success: false,
          message: isOwnerRole(actor.role)
            ? `${window.message} Tick "Accept outside the return window" and give a reason to accept it anyway.`
            : `${window.message} Only the store owner can accept it now.`,
        };
      }
      if (lateReason.length < 3) {
        return { success: false, message: "Give a reason for accepting this return outside the window." };
      }
    }

    let lines: CreditNoteLineInput[];
    try {
      lines = JSON.parse(String(formData.get("itemsJson") || "[]"));
    } catch {
      return { success: false, message: "Invalid return items" };
    }
    if (!Array.isArray(lines) || lines.length === 0) {
      return { success: false, message: "Select at least one item to return" };
    }

    const reason = String(formData.get("reason") || "").trim() || null;

    // How it's refunded: money (store credit) or metal (fine grams / carats).
    const refundMode: RefundMode = formData.get("refundMode") === "METAL" ? "METAL" : "MONEY";
    const deductMaking = formData.get("deductMaking") === "1";
    const deductGst = formData.get("deductGst") === "1";
    const weightDeductionPercent = refundMode === "METAL" ? Number(formData.get("weightDeductionPercent") || 0) : 0;
    if (!Number.isFinite(weightDeductionPercent) || weightDeductionPercent < 0 || weightDeductionPercent >= 100) {
      return { success: false, message: "Weight deduction must be between 0 and 100%." };
    }
    const extraRupees = Number(formData.get("extraRupees") || 0);
    const extraGrams = refundMode === "METAL" ? Number(formData.get("extraGrams") || 0) : 0;
    const extraMetalTypeId = String(formData.get("extraMetalTypeId") || "");
    if (!Number.isFinite(extraRupees) || extraRupees < 0 || !Number.isFinite(extraGrams) || extraGrams < 0) {
      return { success: false, message: "Enter a valid extra deduction." };
    }
    if (extraRupees > 0 && extraGrams > 0) {
      return { success: false, message: "Use either a ₹ or a gram extra deduction, not both." };
    }
    const extraDeduction: ExtraDeduction =
      extraRupees > 0
        ? { rupees: Number(extraRupees.toFixed(2)) }
        : extraGrams > 0
          ? { grams: Number(extraGrams.toFixed(5)), metalTypeId: extraMetalTypeId }
          : null;

    // A gold refund gives back the full weight sold, so the bill must be
    // fully paid first — otherwise the party gets metal they never paid for.
    if (refundMode === "METAL" && Number(invoice.balanceAmount) > 0.005) {
      return {
        success: false,
        message: `This invoice still has ₹${Number(invoice.balanceAmount).toFixed(2)} to pay. Collect it first, or refund as store credit.`,
      };
    }

    const gemstones = await gemstoneIdsByName(storeId);
    const options = { mode: refundMode, deductMaking, deductGst, weightDeductionPercent };

    const returnable = await getReturnableQuantities(invoiceId);
    const itemsById = new Map(invoice.items.map((item) => [item.id, item]));

    let totalAmount = 0;
    const resolvedLines: {
      item: (typeof invoice.items)[number];
      quantity: number;
      lineTotal: number;
      refund: ReturnType<typeof computeLineRefund>;
    }[] = [];

    for (const line of lines) {
      const item = itemsById.get(line.invoiceItemId);
      if (!item) {
        return { success: false, message: "One of the selected items no longer exists on this invoice." };
      }

      const quantity = Math.floor(Number(line.quantity));
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return { success: false, message: `Enter a valid return quantity for ${item.itemName}.` };
      }

      const maxReturnable = returnable.get(item.id) ?? 0;
      if (quantity > maxReturnable) {
        return {
          success: false,
          message: `Cannot return ${quantity} of "${item.itemName}" — only ${maxReturnable} left to return.`,
        };
      }

      // Refund the same per-unit value the customer actually paid for this
      // line, not the rate alone — lineTotal already folds in making
      // charge/stone charge/GST/scheme discount per unit.
      const refund = computeLineRefund(refundSourceOf(item, gemstones), quantity, options);
      const lineTotal = refund.lineValue;
      totalAmount += lineTotal;

      resolvedLines.push({ item, quantity, lineTotal, refund });
    }

    totalAmount = Number(totalAmount.toFixed(2));
    const summary = summariseRefund(
      resolvedLines.map((line) => line.refund),
      extraDeduction,
    );
    if (summary.error) return { success: false, message: summary.error };
    if (refundMode === "METAL" && summary.credits.length === 0) {
      return { success: false, message: "None of these items has a metal weight to credit. Refund as store credit instead." };
    }
    const moneyRefund = summary.money;
    const creditNoteNumber = await generateCreditNoteNumber(storeId);

    const created = await prisma.$transaction(async (tx) => {
      const creditNote = await tx.creditNote.create({
        data: {
          storeId,
          creditNoteNumber,
          invoiceId: invoice.id,
          customerId: invoice.customerId,
          reason,
          totalAmount,
          refundMode,
          moneyRefund,
          metalCredits: summary.credits.length ? (summary.credits as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          deductionAmount: summary.deductionAmount,
          deductMaking,
          deductGst,
          weightDeductionPercent: refundMode === "METAL" ? weightDeductionPercent : null,
          extraDeduction: extraDeduction ? (extraDeduction as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          acceptedLate: !window.ok,
          lateReason: !window.ok ? lateReason : null,
          locationId: invoice.locationId ?? undefined,
          createdById: actor.id ?? null,
          createdByName: actor.name ?? actor.email ?? null,
        },
      });

      for (const { item, quantity, lineTotal, refund } of resolvedLines) {
        await tx.creditNoteItem.create({
          data: {
            creditNoteId: creditNote.id,
            invoiceItemId: item.id,
            inventoryStockId: item.inventoryStockId ?? undefined,
            itemName: item.itemName,
            quantity,
            rate: item.rate ?? undefined,
            lineTotal,
            refundBreakdown: refund as unknown as Prisma.InputJsonValue,
          },
        });

        // A line sold by weight off a lot (quantity is always 1, so a
        // return is the whole line) gives back exactly the weight it drew.
        const lotDraw = parseLotDraw(item.lotDraw);
        if (item.inventoryStockId && lotDraw) {
          await restoreToLot(tx, {
            storeId,
            stockId: item.inventoryStockId,
            draw: lotDraw,
            referenceType: "CreditNote",
            referenceId: creditNote.id,
            notes: `Returned via credit note ${creditNoteNumber}`,
          });
        } else if (item.inventoryStockId) {
          await tx.inventoryStock.updateMany({
            where: { id: item.inventoryStockId, storeId },
            data: { quantity: { increment: quantity } },
          });

          // Same principle as cancelInvoice's stock restore: trust the
          // post-write read, never a pre-write snapshot, when deciding
          // whether to flip status back to IN_STOCK.
          const updatedStock = await tx.inventoryStock.findUnique({
            where: { id: item.inventoryStockId },
            select: { quantity: true, status: true },
          });
          if (
            updatedStock &&
            updatedStock.quantity > 0 &&
            updatedStock.status === InventoryStockStatus.SOLD
          ) {
            await tx.inventoryStock.update({
              where: { id: item.inventoryStockId },
              data: { status: InventoryStockStatus.IN_STOCK },
            });
          }

          await tx.inventoryTransaction.create({
            data: {
              inventoryStockId: item.inventoryStockId,
              transactionType: InventoryTransactionType.SALE_RETURN,
              quantity,
              netWeight: item.netWeight ?? undefined,
              referenceType: "CreditNote",
              referenceId: creditNote.id,
              notes: `Returned via credit note ${creditNoteNumber}`,
            },
          });
        }
      }

      // The refund itself — a CREDIT on the customer's ledger, same shape
      // as invoice-actions.ts's other SALE-sourced entries, tagged
      // SALE_RETURN and linked to this credit note so it reads distinctly
      // from a payment collected or a cancellation write-off.
      //
      // Money part: what's refunded in ₹ after deductions. In a gold refund
      // it's the charges given back (or, if negative, what the party owes —
      // a DEBIT). Nothing is posted when it's exactly zero.
      if (Math.abs(moneyRefund) >= 0.005) {
        await tx.ledgerEntry.create({
          data: {
            storeId,
            type: moneyRefund > 0 ? LedgerEntryType.CREDIT : LedgerEntryType.DEBIT,
            sourceType: LedgerSourceType.SALE_RETURN,
            customerId: invoice.customerId,
            invoiceId: invoice.id,
            creditNoteId: creditNote.id,
            amount: Math.abs(moneyRefund),
            description:
              moneyRefund > 0
                ? `Credit note ${creditNoteNumber} — return against invoice ${invoice.invoiceNumber}`
                : `Credit note ${creditNoteNumber} — owed back on return against invoice ${invoice.invoiceNumber} (discount on returned items)`,
            locationId: invoice.locationId ?? undefined,
          },
        });
      }

      // Metal part: fine grams / carats onto the party's metal balance
      // (a CREDIT = the store owes them that much metal). ₹0 — the money
      // balance doesn't move; it's used later from the party's ledger.
      for (const credit of summary.credits) {
        await tx.ledgerEntry.create({
          data: {
            storeId,
            type: LedgerEntryType.CREDIT,
            sourceType: LedgerSourceType.SALE_RETURN,
            customerId: invoice.customerId,
            invoiceId: invoice.id,
            creditNoteId: creditNote.id,
            metalTypeId: credit.metalTypeId,
            ...(credit.unit === "ct"
              ? { caratWeight: credit.weight }
              : { metalWeight: credit.weight, metalWeightFine: credit.weight }),
            amount: 0,
            description: `Credit note ${creditNoteNumber} — ${credit.weight} ${credit.unit === "ct" ? "ct" : "g fine"} ${credit.name} credited for return against invoice ${invoice.invoiceNumber}`,
            locationId: invoice.locationId ?? undefined,
          },
        });
      }
      await ensureBusinessUnits(
        tx,
        storeId,
        summary.credits.map((credit) => credit.metalTypeId),
      );

      // The invoice's own balanceAmount/status were previously left
      // completely untouched by a return — the ledger above correctly
      // reflected the customer owing less (or the store now owing them a
      // refund), but the invoice record itself (what Billing, Dashboard's
      // Outstanding Receivables, and the Payment In FIFO allocator all
      // actually read) kept showing the pre-return balance forever.
      // totalAmount itself is left alone — it's the original tax invoice's
      // legal billed amount, the CreditNote row is the audit trail for the
      // adjustment, same convention as every other document here. A
      // negative balanceAmount (returned value exceeds what was still
      // owed) means the store now owes the customer money back; every
      // "outstanding" aggregate in this app already only sums
      // balanceAmount > 0, so that correctly stops counting it as
      // receivable rather than needing a separate flag.
      // Only the money refunded moves the bill; metal credited sits on
      // the party's metal balance instead.
      const newBalance = Number(
        (Number(invoice.balanceAmount) - moneyRefund).toFixed(2),
      );
      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          balanceAmount: newBalance,
          status: newBalance <= 0 ? InvoiceStatus.PAID : InvoiceStatus.PARTIAL,
        },
      });

      return creditNote;
    });

    revalidatePath("/billing");
    revalidatePath(`/billing/${invoiceId}`);
    revalidatePath("/billing/credit-notes");
    revalidatePath(`/billing/credit-notes/${created.id}`);
    revalidatePath("/customers");
    revalidatePath(`/customers/${invoice.customerId}`);
    revalidatePath("/inventory/stock");
    // Returned stock (incl. sold-by-weight lots) + the party's net balance.
    revalidateStockViews();

    return {
      success: true,
      message: `Credit note ${creditNoteNumber} created`,
      creditNoteId: created.id,
    };
  } catch (error) {
    logger.error("createCreditNote error", error);
    return { success: false, message: actionErrorMessage(error, "Failed to create credit note") };
  }
}
