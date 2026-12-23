"use server"

// Supplier-sheet stock import (Stock › Supplier sheet). The browser reads the
// file and matches its columns (lib/inventory/supplier-sheet.ts); these
// actions check every row, show what will happen (preview, nothing saved),
// and then save it one of two ways, picked by the user each time:
//
//   OPENING  — stock the shop already owns: pieces only, the same "stock
//              added" metal entry Add Stock / Stock import post, no supplier
//              balance and no purchase bill.
//   PURCHASE — a bought lot: one purchase bill from the supplier, through
//              createPurchase (GST, amount owed, the bill's own pieces).
//
// Designs the sheet names that don't exist yet are created (listed in the
// preview first). The column matches are remembered per supplier.

import { randomUUID } from "node:crypto"
import {
  ChargeType,
  InventoryStockStatus,
  LedgerEntryType,
  LedgerSourceType,
  PartyGstType,
  Prisma,
  PurityType,
} from "@prisma/client"

import { prisma } from "@/lib/prisma"
import { getCurrentUser, requirePermission } from "@/lib/auth/auth"
import { PERMISSIONS } from "@/lib/permissions"
import { requireStoreScope } from "@/lib/store-context"
import { actionErrorMessage } from "@/lib/action-error"
import { logger } from "@/lib/logger"
import { getLocationScope, resolveWritableLocationId } from "@/lib/location-scope"
import { getFineWeightResolver } from "@/lib/fine-weight"
import { allocateStockCodes } from "@/lib/inventory/stock-code"
import { revalidateStockViews } from "@/lib/inventory/revalidate-stock-views"
import { buildSkuPrefix } from "@/lib/inventory/product-sku"
import { classifyPurityFamily } from "@/lib/business-units"
import { matchLegacyPurityType } from "@/lib/purity"
import { purityLabelKey } from "@/lib/purity-label"
import { computePurchaseGst, isVendorGstApplicable } from "@/lib/gst"
import { createPurchase } from "@/lib/actions/purchase-actions"
import {
  cleanMapping,
  parseSheetNumber,
  purityFineness,
  SUPPLIER_FIELD_KEYS,
  type SupplierFieldKey,
  type SupplierMapping,
  type SupplierRow,
  type WeightsPer,
} from "@/lib/inventory/supplier-sheet"

export type SupplierImportMode = "OPENING" | "PURCHASE"

export type SupplierImportInput = {
  mode: SupplierImportMode
  /** The supplier (a Party). Required for a purchase; optional for opening stock. */
  partyId: string | null
  headers: string[]
  mapping: SupplierMapping
  weightsPer: WeightsPer
  rows: SupplierRow[]
  /** Used where a row leaves the column blank (or there is no such column). */
  defaults: {
    metalId: string | null
    purityId: string | null
    categoryId: string | null
    gstRateId: string | null
    locationId: string | null
  }
  vendorInvoiceNumber?: string | null
  /** YYYY-MM-DD */
  purchaseDate?: string | null
}

export type SupplierPreviewRow = {
  line: number
  name: string
  design: string
  isNewDesign: boolean
  metal: string
  purity: string
  quantity: number
  grossWeight: number | null
  netWeight: number | null
  rate: number | null
  makingCharge: number
  stoneCharge: number
  value: number
  gst: number
  errors: string[]
  warnings: string[]
}

export type SupplierNewDesign = {
  name: string
  metal: string
  purity: string
  category: string | null
  designCode: string | null
  rows: number
}

export type SupplierPreview = {
  success: true
  rows: SupplierPreviewRow[]
  newDesigns: SupplierNewDesign[]
  errorCount: number
  warningCount: number
  totals: { pieces: number; grossWeight: number; netWeight: number; value: number; gst: number; total: number }
  supplier: { name: string; gstApplies: boolean } | null
}

type Failure = { success: false; message: string }

const MAX_ROWS = 2000
// One purchase bill is written in one transaction (createPurchase, 15 s).
const MAX_PURCHASE_ROWS = 200
const round2 = (value: number) => Math.round(value * 100) / 100
// Weight columns keep 5 decimals (Decimal(12, 5)).
const round5 = (value: number) => Math.round(value * 100000) / 100000

export type SupplierSheetSetup = {
  suppliers: { id: string; name: string; gstApplies: boolean }[]
  metals: { id: string; name: string; hasPurity: boolean; purities: { id: string; label: string }[] }[]
  categories: { id: string; name: string }[]
  gstRates: { id: string; name: string; ratePercent: number; isDefault: boolean }[]
  canCreatePurchase: boolean
}

/** Pickers for the import page. */
export async function getSupplierSheetSetup(): Promise<SupplierSheetSetup> {
  await requirePermission(PERMISSIONS.INVENTORY_CREATE)
  const storeId = await requireStoreScope()
  const [suppliers, metals, categories, gstRates, canCreatePurchase] = await Promise.all([
    prisma.customer.findMany({
      where: { storeId, isSupplier: true },
      select: { id: true, name: true, gstType: true },
      orderBy: { name: "asc" },
    }),
    prisma.storeMetal.findMany({
      where: { storeId, isGemstone: false },
      select: {
        id: true,
        name: true,
        hasPurity: true,
        purities: { where: { isActive: true }, select: { id: true, label: true }, orderBy: { sortOrder: "asc" } },
      },
      orderBy: { name: "asc" },
    }),
    prisma.storeCategory.findMany({ where: { storeId, isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.gstRate.findMany({
      where: { storeId, isActive: true },
      select: { id: true, name: true, ratePercent: true, isDefault: true },
      orderBy: { ratePercent: "asc" },
    }),
    requirePermission(PERMISSIONS.PURCHASE_CREATE).then(
      () => true,
      () => false,
    ),
  ])
  return {
    suppliers: suppliers.map((s) => ({ id: s.id, name: s.name, gstApplies: isVendorGstApplicable(s.gstType) })),
    metals,
    categories,
    gstRates: gstRates.map((rate) => ({ ...rate, ratePercent: Number(rate.ratePercent) })),
    canCreatePurchase,
  }
}

/** The column matches saved for this supplier ("" = no supplier). */
export async function getSavedSupplierMapping(
  partyId: string | null,
): Promise<{ mapping: SupplierMapping; weightsPer: WeightsPer } | null> {
  await requirePermission(PERMISSIONS.INVENTORY_CREATE)
  const storeId = await requireStoreScope()
  const saved = await prisma.supplierSheetMapping.findUnique({
    where: { storeId_partyKey: { storeId, partyKey: partyId ?? "" } },
  })
  if (!saved) return null
  const mapping: SupplierMapping = {}
  const raw = (saved.mapping ?? {}) as Record<string, unknown>
  for (const key of SUPPLIER_FIELD_KEYS) {
    if (typeof raw[key] === "string") mapping[key] = raw[key] as string
    // "" = the user chose "not in this sheet" — remembered too.
    else if (raw[key] === "") mapping[key] = ""
  }
  const options = (saved.options ?? {}) as { weightsPer?: unknown }
  return { mapping, weightsPer: options.weightsPer === "PIECE" ? "PIECE" : "ROW" }
}

// ---------------------------------------------------------------------------
// Checking the rows (shared by preview and import)

type ResolvedLine = {
  line: number
  preview: SupplierPreviewRow
  productId: string | null
  newDesignKey: string | null
  metalTypeId: string
  hasPurity: boolean
  purityId: string | null
  purityLabel: string | null
  purityEnum: PurityType | null
  quantity: number
  /** Per piece. */
  grossWeight: number
  lessWeight: number | null
  stoneWeight: number | null
  netWeight: number
  caratWeight: number | null
  rate: number | null
  makingCharge: number
  stoneCharge: number
  value: number
  sgst: number
  cgst: number
  igst: number
  hsnCode: string | null
  tagNumber: string | null
  remarks: string | null
}

type NewDesignDraft = SupplierNewDesign & {
  key: string
  metalTypeId: string
  metalName: string
  purityId: string | null
  purityEnum: PurityType | null
  categoryId: string | null
  first: ResolvedLine | null
}

type Analysis = {
  storeId: string
  lines: ResolvedLine[]
  newDesigns: Map<string, NewDesignDraft>
  supplier: { id: string; name: string; gstApplies: boolean; gstType: PartyGstType; state: string | null } | null
  gstRate: { id: string; ratePercent: number } | null
  preview: SupplierPreview
}

async function analyse(input: SupplierImportInput): Promise<Analysis | Failure> {
  const storeId = await requireStoreScope()
  if (input.mode !== "OPENING" && input.mode !== "PURCHASE") return { success: false, message: "Pick how to add this stock." }
  if (!Array.isArray(input.rows) || !input.rows.length) return { success: false, message: "The sheet has no rows to import." }
  if (input.rows.length > MAX_ROWS) return { success: false, message: `Import up to ${MAX_ROWS} rows at a time — split the sheet.` }
  if (input.mode === "PURCHASE" && input.rows.length > MAX_PURCHASE_ROWS) {
    return {
      success: false,
      message: `One purchase bill can take up to ${MAX_PURCHASE_ROWS} rows. Split the sheet into bills of ${MAX_PURCHASE_ROWS} rows or fewer.`,
    }
  }
  const mapping = cleanMapping(input.mapping, Array.isArray(input.headers) ? input.headers : [])
  const has = (key: SupplierFieldKey) => Boolean(mapping[key])
  const weightsPer: WeightsPer = input.weightsPer === "PIECE" ? "PIECE" : "ROW"

  const [metals, purities, categories, products, settings, supplierRow, gstRateRow] = await Promise.all([
    prisma.storeMetal.findMany({ where: { storeId }, select: { id: true, name: true, hasPurity: true, isGemstone: true } }),
    prisma.storeMetalPurity.findMany({
      where: { storeId },
      select: { id: true, label: true, storeMetalId: true, finenessPercent: true, skuCode: true },
    }),
    prisma.storeCategory.findMany({ where: { storeId }, select: { id: true, name: true } }),
    prisma.product.findMany({
      where: { storeId },
      select: {
        id: true,
        productCode: true,
        name: true,
        designCode: true,
        metalTypeId: true,
        storeMetalPurityId: true,
        storeMetalPurity: { select: { label: true } },
        _count: { select: { metalComponents: true, stoneComponents: true } },
      },
    }),
    prisma.businessSettings.findUnique({ where: { storeId }, select: { state: true } }),
    input.partyId
      ? prisma.customer.findFirst({
          where: { id: input.partyId, storeId },
          select: { id: true, name: true, gstType: true, state: true },
        })
      : Promise.resolve(null),
    input.defaults?.gstRateId
      ? prisma.gstRate.findFirst({ where: { id: input.defaults.gstRateId, storeId }, select: { id: true, ratePercent: true } })
      : Promise.resolve(null),
  ])

  if (input.partyId && !supplierRow) return { success: false, message: "That supplier was not found." }
  if (input.mode === "PURCHASE" && !supplierRow) return { success: false, message: "Pick the supplier this purchase is from." }
  const supplier = supplierRow
    ? { ...supplierRow, gstApplies: isVendorGstApplicable(supplierRow.gstType) }
    : null
  const gstRate = gstRateRow ? { id: gstRateRow.id, ratePercent: Number(gstRateRow.ratePercent) } : null
  if (input.mode === "PURCHASE" && supplier?.gstApplies && !gstRate) {
    return { success: false, message: "Pick the GST rate on this supplier's bill." }
  }

  const fineOf = await getFineWeightResolver(storeId)
  const metalById = new Map(metals.map((metal) => [metal.id, metal]))
  const metalByName = new Map(metals.map((metal) => [metal.name.trim().toLowerCase(), metal]))
  const categoryByName = new Map(categories.map((category) => [category.name.trim().toLowerCase(), category]))
  const categoryById = new Map(categories.map((category) => [category.id, category]))
  const puritiesOf = (metalId: string) => purities.filter((purity) => purity.storeMetalId === metalId)
  const defaultMetal = input.defaults?.metalId ? metalById.get(input.defaults.metalId) : undefined
  const defaultPurity = input.defaults?.purityId ? purities.find((p) => p.id === input.defaults.purityId) : undefined
  const defaultCategory = input.defaults?.categoryId ? categoryById.get(input.defaults.categoryId) : undefined

  const productByCode = new Map(products.map((product) => [product.productCode.trim().toLowerCase(), product]))
  const identity = (name: string, metalId: string | null, purityId: string | null) =>
    `${name.trim().toLowerCase()}|${metalId ?? ""}|${purityId ?? ""}`
  const productByIdentity = new Map<string, (typeof products)[number]>()
  const productByDesign = new Map<string, (typeof products)[number]>()
  for (const product of products) {
    productByIdentity.set(identity(product.name, product.metalTypeId, product.storeMetalPurityId), product)
    if (product.designCode) {
      productByDesign.set(identity(product.designCode, product.metalTypeId, product.storeMetalPurityId), product)
    }
  }

  const findMetal = (raw: string) => {
    const text = raw.trim().toLowerCase()
    const exact = metalByName.get(text)
    if (exact) return exact
    const aliases: Record<string, string> = { g: "gold", au: "gold", s: "silver", ag: "silver", pt: "platinum" }
    const alias = aliases[text]
    return metals.find(
      (metal) =>
        !metal.isGemstone &&
        (metal.name.toLowerCase().startsWith(alias ?? text) || (text.length >= 3 && text.startsWith(metal.name.toLowerCase()))),
    )
  }
  const findPurity = (metalId: string, raw: string) => {
    const own = puritiesOf(metalId)
    const key = purityLabelKey(raw)
    const byLabel = own.find((purity) => purityLabelKey(purity.label) === key)
    if (byLabel) return byLabel
    const fineness = purityFineness(raw)
    if (fineness === null) return undefined
    let best: (typeof own)[number] | undefined
    let bestGap = 1.5
    for (const purity of own) {
      const gap = Math.abs(Number(purity.finenessPercent) - fineness)
      if (gap < bestGap) {
        best = purity
        bestGap = gap
      }
    }
    return best
  }

  const newDesigns = new Map<string, NewDesignDraft>()
  const lines: ResolvedLine[] = []
  const storeState = settings?.state ?? null

  for (const row of input.rows) {
    const values = row.values ?? {}
    const cell = (key: SupplierFieldKey) => (has(key) ? (values[key] ?? "").toString().trim() : "")
    const errors: string[] = []
    const warnings: string[] = []
    const number = (key: SupplierFieldKey, label: string) => {
      const raw = cell(key)
      if (!raw) return null
      const value = parseSheetNumber(raw)
      if (value === null) return null
      if (!Number.isFinite(value) || value < 0) {
        errors.push(`${label} "${raw}" is not a number`)
        return null
      }
      return value
    }

    // Metal and purity
    const metalRaw = cell("metal")
    const purityRaw = cell("purity")
    let metal = metalRaw ? findMetal(metalRaw) : defaultMetal
    // "Gold 22K" in the purity column names the metal too.
    if (!metal && !metalRaw && purityRaw) metal = metals.find((m) => !m.isGemstone && purityRaw.toLowerCase().includes(m.name.toLowerCase()))
    if (metalRaw && !metal) errors.push(`No metal called "${metalRaw}" in Settings`)
    else if (!metal) errors.push("No metal — add a Metal column or pick one above")
    else if (metal.isGemstone) errors.push(`${metal.name} is a stone — add loose stones through New Purchase`)

    let purity = metal && purityRaw ? findPurity(metal.id, purityRaw.replace(new RegExp(metal.name, "i"), "")) : undefined
    if (metal && !purityRaw && defaultPurity?.storeMetalId === metal.id) purity = defaultPurity
    if (metal?.hasPurity && !purity) {
      errors.push(
        purityRaw
          ? `"${purityRaw}" is not a purity of ${metal.name} (Settings › Purities: ${puritiesOf(metal.id).map((p) => p.label).join(", ") || "none"})`
          : `No purity — add a Purity column or pick one above`,
      )
    }

    // Pieces and weights
    const quantityRaw = cell("quantity")
    const quantity = quantityRaw ? (parseSheetNumber(quantityRaw) ?? 1) : 1
    if (!Number.isInteger(quantity) || quantity < 1) errors.push(`Pieces "${quantityRaw}" must be a whole number, 1 or more`)
    const perPiece = (value: number | null) =>
      value === null ? null : weightsPer === "ROW" && Number.isInteger(quantity) && quantity > 1 ? round5(value / quantity) : value
    const gross = perPiece(number("grossWeight", "Gross weight"))
    const less = perPiece(number("lessWeight", "Less weight"))
    const stone = perPiece(number("stoneWeight", "Stone weight"))
    const carat = perPiece(number("caratWeight", "Carats"))
    const netTyped = perPiece(number("netWeight", "Net weight"))
    const net =
      netTyped ??
      (gross !== null ? fineOf.deriveNet({ grossWeight: gross, lessWeight: less, stoneWeight: stone }) : null)
    const grossWeight = gross ?? net
    if (!net || net <= 0) errors.push("No weight — the row needs a gross or net weight")
    if (gross !== null && net !== null && net > gross + 0.0005) errors.push(`Net weight ${net} g is more than gross ${gross} g`)

    // Money
    const rateTyped = number("rate", "Rate")
    const makingTyped = number("makingCharge", "Making charge")
    const makingPerGram = number("makingPerGram", "Making per gram")
    const stoneCharge = number("stoneCharge", "Stone charge") ?? 0
    const amount = number("amount", "Amount")
    const pricedWeight = (net ?? 0) * (Number.isInteger(quantity) && quantity > 0 ? quantity : 1)
    const makingCharge = round2(makingTyped ?? (makingPerGram !== null ? makingPerGram * pricedWeight : 0))
    let rate = rateTyped
    if (rate === null && amount !== null && pricedWeight > 0) {
      const metalValue = amount - makingCharge - stoneCharge
      if (metalValue > 0) {
        rate = round2(metalValue / pricedWeight)
        warnings.push(`Rate worked out from the amount: ₹${rate}/g`)
      }
    }
    const value = round2((rate ?? 0) * pricedWeight + makingCharge + stoneCharge)
    if (amount !== null && rateTyped !== null && Math.abs(amount - value) > 1) {
      warnings.push(`Sheet amount ₹${amount} ≠ rate × net + making + stone = ₹${value}`)
    }
    if (input.mode === "PURCHASE" && rate === null && value === 0) {
      errors.push("No price — a purchase row needs a rate or an amount")
    }
    const gst =
      input.mode === "PURCHASE" && supplier && gstRate
        ? computePurchaseGst(value, gstRate.ratePercent, supplier.gstType, storeState, supplier.state)
        : { sgst: 0, cgst: 0, igst: 0 }
    const sgst = round2(gst.sgst)
    const cgst = round2(gst.cgst)
    const igst = round2(gst.igst)

    // Design: our code → supplier design no. → name (same metal + purity) → new
    const name = cell("name")
    const designCode = cell("designCode")
    const categoryRaw = cell("category")
    const category = categoryRaw ? categoryByName.get(categoryRaw.toLowerCase()) : defaultCategory
    if (categoryRaw && !category) warnings.push(`No category called "${categoryRaw}" — a new design is made without one`)
    const productCode = cell("productCode")
    let product: (typeof products)[number] | undefined
    if (productCode) {
      product = productByCode.get(productCode.toLowerCase())
      if (!product) errors.push(`No product with code "${productCode}"`)
      else if (product.metalTypeId !== metal?.id || (metal?.hasPurity && product.storeMetalPurityId !== purity?.id)) {
        errors.push(`Product ${product.productCode} is ${product.storeMetalPurity?.label ?? ""} of another metal or purity than this row`)
      }
    } else if (metal) {
      product =
        (designCode ? productByDesign.get(identity(designCode, metal.id, purity?.id ?? null)) : undefined) ??
        (name ? productByIdentity.get(identity(name, metal.id, purity?.id ?? null)) : undefined)
    }
    if (product && product._count.metalComponents + product._count.stoneComponents > 2) {
      errors.push(`${product.productCode} is a design of several metals / stones — add it through New Purchase`)
    }
    const displayName =
      name || designCode || [purity?.label, category?.name ?? metal?.name].filter(Boolean).join(" ") || ""
    if (!product && !displayName) errors.push("No item name — add an Item column")

    let newDesignKey: string | null = null
    if (!product && metal && displayName && !productCode) {
      newDesignKey = identity(displayName, metal.id, purity?.id ?? null)
      const draft = newDesigns.get(newDesignKey)
      if (draft) draft.rows += 1
      else {
        newDesigns.set(newDesignKey, {
          key: newDesignKey,
          name: displayName,
          metal: metal.name,
          metalName: metal.name,
          purity: purity?.label ?? "",
          category: category?.name ?? null,
          designCode: designCode || null,
          rows: 1,
          metalTypeId: metal.id,
          purityId: purity?.id ?? null,
          purityEnum: purity ? matchLegacyPurityType(classifyPurityFamily(metal), purity.label) : null,
          categoryId: category?.id ?? null,
          first: null,
        })
      }
    }

    const preview: SupplierPreviewRow = {
      line: row.line,
      name: displayName,
      design: product ? `${product.productCode} · ${product.name}` : "New design",
      isNewDesign: !product,
      metal: metal?.name ?? "",
      purity: purity?.label ?? "",
      quantity: Number.isInteger(quantity) ? quantity : 1,
      grossWeight,
      netWeight: net,
      rate,
      makingCharge,
      stoneCharge,
      value,
      gst: round2(sgst + cgst + igst),
      errors,
      warnings,
    }
    const resolved: ResolvedLine = {
      line: row.line,
      preview,
      productId: product?.id ?? null,
      newDesignKey,
      metalTypeId: metal?.id ?? "",
      hasPurity: Boolean(metal?.hasPurity),
      purityId: purity?.id ?? null,
      purityLabel: purity?.label ?? null,
      purityEnum: purity && metal ? matchLegacyPurityType(classifyPurityFamily(metal), purity.label) : null,
      quantity: preview.quantity,
      grossWeight: grossWeight ?? 0,
      lessWeight: less,
      stoneWeight: stone,
      netWeight: net ?? 0,
      caratWeight: carat,
      rate,
      makingCharge,
      stoneCharge,
      value,
      sgst,
      cgst,
      igst,
      hsnCode: cell("hsnCode") || null,
      tagNumber: cell("tagNumber") || null,
      remarks: cell("remarks") || null,
    }
    if (newDesignKey && !newDesigns.get(newDesignKey)!.first && !errors.length) newDesigns.get(newDesignKey)!.first = resolved
    lines.push(resolved)
  }

  // A design is only made if at least one of its rows is clean.
  for (const [key, draft] of newDesigns) if (!draft.first) newDesigns.delete(key)

  const clean = lines.filter((line) => !line.preview.errors.length)
  const totals = {
    pieces: clean.reduce((sum, line) => sum + line.quantity, 0),
    grossWeight: round5(clean.reduce((sum, line) => sum + line.grossWeight * line.quantity, 0)),
    netWeight: round5(clean.reduce((sum, line) => sum + line.netWeight * line.quantity, 0)),
    value: round2(clean.reduce((sum, line) => sum + line.value, 0)),
    gst: round2(clean.reduce((sum, line) => sum + line.sgst + line.cgst + line.igst, 0)),
    total: 0,
  }
  totals.total = round2(totals.value + totals.gst)

  return {
    storeId,
    lines,
    newDesigns,
    supplier,
    gstRate,
    preview: {
      success: true,
      rows: lines.map((line) => line.preview),
      newDesigns: [...newDesigns.values()].map(({ name, metal, purity, category, designCode, rows }) => ({
        name,
        metal,
        purity,
        category,
        designCode,
        rows,
      })),
      errorCount: lines.filter((line) => line.preview.errors.length).length,
      warningCount: lines.filter((line) => line.preview.warnings.length).length,
      totals,
      supplier: supplier ? { name: supplier.name, gstApplies: supplier.gstApplies } : null,
    },
  }
}

/** What the import will do. Nothing is saved. */
export async function previewSupplierSheet(input: SupplierImportInput): Promise<SupplierPreview | Failure> {
  try {
    await requirePermission(PERMISSIONS.INVENTORY_CREATE)
    const analysis = await analyse(input)
    if ("success" in analysis && analysis.success === false) return analysis
    return (analysis as Analysis).preview
  } catch (error) {
    logger.error("previewSupplierSheet error", error)
    return { success: false, message: actionErrorMessage(error, "Could not read the sheet.") }
  }
}

// ---------------------------------------------------------------------------
// Saving

/** New designs, numbered like Product import (metal + purity + category prefix). */
async function createDesigns(
  storeId: string,
  drafts: NewDesignDraft[],
): Promise<Map<string, string>> {
  const idByKey = new Map<string, string>()
  if (!drafts.length) return idByKey
  const [settings, purities, categories] = await Promise.all([
    prisma.businessSettings.findUnique({ where: { storeId }, select: { skuFormat: true } }),
    prisma.storeMetalPurity.findMany({ where: { storeId }, select: { id: true, skuCode: true } }),
    prisma.storeCategory.findMany({ where: { storeId }, select: { id: true, name: true } }),
  ])
  const skuCodeOf = new Map(purities.map((purity) => [purity.id, purity.skuCode]))
  const categoryName = new Map(categories.map((category) => [category.id, category.name]))
  const prefixOf = (draft: NewDesignDraft) =>
    buildSkuPrefix({
      metalName: draft.metalName,
      purity: draft.purityEnum,
      purityCode: draft.purityId ? skuCodeOf.get(draft.purityId) : null,
      targetStyleName: null,
      categoryTypeName: null,
      categoryName: draft.categoryId ? (categoryName.get(draft.categoryId) ?? null) : null,
      format: settings?.skuFormat,
    })
  const prefixes = [...new Set(drafts.map(prefixOf))]
  const existing = await prisma.product.findMany({
    where: { storeId, OR: prefixes.map((prefix) => ({ productCode: { startsWith: `${prefix}-` } })) },
    select: { productCode: true },
  })
  const highest = new Map<string, number>(prefixes.map((prefix) => [prefix, 0]))
  for (const { productCode } of existing) {
    for (const prefix of prefixes) {
      const match = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(\\d+)$`).exec(productCode)
      if (match) highest.set(prefix, Math.max(highest.get(prefix)!, Number(match[1])))
    }
  }

  for (const draft of drafts) {
    const first = draft.first!
    const prefix = prefixOf(draft)
    let created: { id: string } | null = null
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      const seq = highest.get(prefix)! + 1
      highest.set(prefix, seq)
      try {
        created = await prisma.product.create({
          select: { id: true },
          data: {
            storeId,
            productCode: `${prefix}-${String(seq).padStart(3, "0")}`,
            name: draft.name,
            designCode: draft.designCode,
            categoryId: draft.categoryId,
            metalTypeId: draft.metalTypeId,
            defaultPurity: draft.purityEnum,
            storeMetalPurityId: draft.purityId,
            defaultMakingCharge: first.quantity ? round2(first.makingCharge / first.quantity) : first.makingCharge,
            defaultMakingChargeType: ChargeType.FIXED,
            defaultStoneCharge: first.quantity ? round2(first.stoneCharge / first.quantity) : first.stoneCharge,
            defaultGrossWeight: first.grossWeight || null,
            defaultNetWeight: first.netWeight || null,
            defaultStoneWeight: first.stoneWeight,
            defaultCaratWeight: first.caratWeight,
            hasStoneComponent: Boolean(first.stoneCharge > 0 || first.caratWeight || first.stoneWeight),
            hsnCode: first.hsnCode,
            isActive: true,
            metalComponents: {
              create: [
                {
                  metalTypeId: draft.metalTypeId,
                  storeMetalPurityId: draft.purityId,
                  grossWeight: first.grossWeight || null,
                  netWeight: first.netWeight || null,
                  sortOrder: 0,
                },
              ],
            },
          },
        })
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error
      }
    }
    if (!created) throw new Error(`Could not number the new design "${draft.name}"`)
    idByKey.set(draft.key, created.id)
  }
  return idByKey
}

export type SupplierImportResult =
  | { success: true; message: string; createdCount: number; newDesignCount: number; purchaseId?: string }
  | { success: false; message: string; errors?: string[] }

export async function importSupplierSheet(input: SupplierImportInput): Promise<SupplierImportResult> {
  try {
    try {
      await requirePermission(PERMISSIONS.INVENTORY_CREATE)
    } catch {
      return { success: false, message: "You do not have permission to add stock." }
    }
    const analysed = await analyse(input)
    if ("success" in analysed && analysed.success === false) return analysed
    const analysis = analysed as Analysis
    const { storeId, lines } = analysis

    const bad = lines.filter((line) => line.preview.errors.length)
    if (bad.length) {
      return {
        success: false,
        message: "Nothing was imported. Fix these rows (or remove them from the sheet) and try again.",
        errors: bad.flatMap((line) => line.preview.errors.map((error) => `Row ${line.line}: ${error}`)),
      }
    }
    if (analysis.newDesigns.size) {
      try {
        await requirePermission(PERMISSIONS.PRODUCT_CREATE)
      } catch {
        return { success: false, message: "This sheet has new designs and you do not have permission to add products." }
      }
    }
    if (input.mode === "PURCHASE") {
      try {
        await requirePermission(PERMISSIONS.PURCHASE_CREATE)
      } catch {
        return { success: false, message: "You do not have permission to create purchases." }
      }
    }

    const locationScope = await getLocationScope()
    const location = await resolveWritableLocationId(storeId, input.defaults?.locationId || null, locationScope)
    if (!location.ok) return { success: false, message: location.message }

    // Remember this supplier's columns (also the ones left unmatched, as "").
    const headers = Array.isArray(input.headers) ? input.headers : []
    const cleaned = cleanMapping(input.mapping, headers)
    const remembered: Record<string, string> = {}
    for (const key of SUPPLIER_FIELD_KEYS) remembered[key] = cleaned[key] ?? ""
    const partyKey = input.partyId ?? ""
    await prisma.supplierSheetMapping.upsert({
      where: { storeId_partyKey: { storeId, partyKey } },
      create: { storeId, partyKey, mapping: remembered, options: { weightsPer: input.weightsPer === "PIECE" ? "PIECE" : "ROW" } },
      update: { mapping: remembered, options: { weightsPer: input.weightsPer === "PIECE" ? "PIECE" : "ROW" } },
    })

    const designIds = await createDesigns(storeId, [...analysis.newDesigns.values()])
    const productIdOf = (line: ResolvedLine) => line.productId ?? designIds.get(line.newDesignKey!)!
    const newDesignCount = designIds.size
    const designNote = newDesignCount ? ` and ${newDesignCount} new design${newDesignCount === 1 ? "" : "s"}` : ""

    if (input.mode === "PURCHASE") {
      const supplier = analysis.supplier!
      const items = lines.map((line) => ({
        productId: productIdOf(line),
        itemName: line.preview.name,
        metalTypeId: line.metalTypeId,
        purity: line.purityEnum,
        purityLabel: line.purityLabel,
        quantity: line.quantity,
        grossWeight: line.grossWeight,
        netWeight: line.netWeight,
        stoneWeight: line.stoneWeight,
        caratWeight: line.caratWeight,
        rate: line.rate ?? 0,
        makingCharge: line.makingCharge,
        makingChargeType: ChargeType.FIXED,
        stoneCharge: line.stoneCharge,
        hsnCode: line.hsnCode,
        sgstAmount: line.sgst,
        cgstAmount: line.cgst,
        igstAmount: line.igst,
        gstRateId: supplier.gstApplies ? (analysis.gstRate?.id ?? null) : null,
        multiPart: false,
      }))
      const formData = new FormData()
      formData.set("vendorId", supplier.id)
      if (location.locationId) formData.set("locationId", location.locationId)
      formData.set("itemsJson", JSON.stringify(items))
      formData.set("paymentsJson", "[]")
      if (input.purchaseDate) formData.set("purchaseDate", input.purchaseDate)
      if (input.vendorInvoiceNumber) formData.set("vendorInvoiceNumber", input.vendorInvoiceNumber)
      formData.set("notes", "Imported from the supplier's sheet")
      const result = await createPurchase(undefined, formData)
      if (!result.success) {
        return {
          success: false,
          message: newDesignCount
            ? `${result.message} (The ${newDesignCount} new design${newDesignCount === 1 ? " was" : "s were"} kept — they will be matched next time.)`
            : result.message,
        }
      }
      return {
        success: true,
        message: `Purchase bill made with ${lines.length} row${lines.length === 1 ? "" : "s"}${designNote}.`,
        createdCount: lines.length,
        newDesignCount,
        purchaseId: result.purchaseId,
      }
    }

    // OPENING — pieces only, the same entry Add Stock posts.
    const currentUser = await getCurrentUser()
    const fineOf = await getFineWeightResolver(storeId)
    const metalHasPurity = new Map(lines.map((line) => [line.metalTypeId, line.hasPurity]))
    const stockCodes = await allocateStockCodes(prisma, storeId, lines.length)
    const vendorName = analysis.supplier?.name ?? null
    const toCreate: Prisma.InventoryStockCreateManyInput[] = []
    const ledgerRows: Prisma.LedgerEntryCreateManyInput[] = []
    lines.forEach((line, index) => {
      const stockCode = stockCodes[index]
      const weights = fineOf.line({
        metalTypeId: line.metalTypeId,
        purity: line.purityEnum,
        purityLabel: line.purityLabel,
        netWeight: line.netWeight,
        grossWeight: line.grossWeight,
      })
      toCreate.push({
        id: randomUUID(),
        storeId,
        productId: productIdOf(line),
        stockCode,
        tagNumber: line.tagNumber,
        status: InventoryStockStatus.IN_STOCK,
        quantity: line.quantity,
        metalTypeId: line.metalTypeId,
        purity: line.purityEnum,
        purityLabel: line.purityLabel,
        grossWeight: line.grossWeight,
        lessWeight: line.lessWeight,
        netWeight: line.netWeight,
        fineWeight: weights.fineWeight,
        wastagePercent: weights.wastagePercent,
        stoneWeight: line.stoneWeight,
        caratWeight: line.caratWeight,
        purchaseRate: line.rate,
        makingCharge: line.makingCharge,
        makingChargeType: ChargeType.FIXED,
        stoneCharge: line.stoneCharge,
        purchaseAmount: line.value || null,
        hsnCode: line.hsnCode,
        vendorId: analysis.supplier?.id ?? null,
        vendorName,
        vendorInvoiceNumber: input.vendorInvoiceNumber || null,
        purchaseDate: input.purchaseDate ? new Date(`${input.purchaseDate}T12:00:00`) : null,
        locationId: location.locationId,
        remarks: line.remarks,
        createdById: currentUser?.id ?? undefined,
        createdByName: currentUser?.name ?? undefined,
        createdByRole: currentUser?.role ?? undefined,
      })
      const hasPurity = metalHasPurity.get(line.metalTypeId) ?? false
      ledgerRows.push({
        storeId,
        type: LedgerEntryType.DEBIT,
        sourceType: LedgerSourceType.ADJUSTMENT,
        metalTypeId: line.metalTypeId,
        // Same entry Add Stock posts (one per stock row, its own net / fine
        // weight), so "Convert to purchase" still finds it by the code.
        metalWeight: hasPurity ? undefined : line.netWeight,
        metalWeightFine: hasPurity && weights.fineWeight ? weights.fineWeight : undefined,
        amount: 0,
        vendorId: analysis.supplier?.id ?? undefined,
        description: [
          `Stock added — ${stockCode}`,
          line.tagNumber ? (/^tag\b/i.test(line.tagNumber) ? line.tagNumber : `Tag ${line.tagNumber}`) : null,
          vendorName ? `from ${vendorName}` : null,
          input.vendorInvoiceNumber ? `bill ${input.vendorInvoiceNumber}` : null,
          "supplier sheet",
        ]
          .filter(Boolean)
          .join(" · "),
        locationId: location.locationId ?? undefined,
      })
    })

    await prisma.$transaction([
      prisma.inventoryStock.createMany({ data: toCreate }),
      prisma.ledgerEntry.createMany({ data: ledgerRows }),
    ])
    revalidateStockViews()

    return {
      success: true,
      message: `Added ${toCreate.length} stock ${toCreate.length === 1 ? "entry" : "entries"}${designNote}.`,
      createdCount: toCreate.length,
      newDesignCount,
    }
  } catch (error) {
    logger.error("importSupplierSheet error", error)
    return { success: false, message: actionErrorMessage(error, "Failed to import the sheet.") }
  }
}
