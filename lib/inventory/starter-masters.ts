import type { Prisma } from "@prisma/client"

import { classifyPurityFamily } from "@/lib/business-units"
import { buildSkuPrefix } from "@/lib/inventory/product-sku"
import { GRAMS_PER_CARAT, matchLegacyPurityType } from "@/lib/purity"

// Pre-filled for every new store at creation (seedStarterMasters, both the
// self-registration and the Super Admin "Add Store" paths). Styles and
// clarities also reached existing stores once via migration
// 20261007130000_seed_styles_clarities (keep its lists in step); the metals,
// purities, stone types, GST rates and starter products are new-store only by
// decision — existing stores keep the taxonomy and catalogue they already
// configured.

export const STARTER_STYLES = ["Ladies", "Gents", "Kids", "Unisex"]

// Common diamond colour/clarity grades as tagged in the trade.
export const STARTER_CLARITIES = [
  "EF/VVS",
  "EF/VVS-VS",
  "FG/VVS-VS",
  "GH/VS",
  "GH/VS-SI",
  "HI/SI",
  "IJ/SI",
]

type StarterPurity = {
  label: string
  skuCode: string
  finenessPercent: number
  isHallmarkable: boolean
}

type StarterMetal = {
  name: string
  hasPurity: boolean
  isGemstone: boolean
  purities?: StarterPurity[]
  /** Stone Types (StoreMetalOrigin) — gemstones only. */
  stoneTypes?: string[]
}

// Fineness: standard trade values (22K = 91.6, 925 = 92.5 ...). Hallmarkable
// follows isHallmarkablePurity() in lib/purity.ts: gold and silver, not
// platinum.
export const STARTER_METALS: StarterMetal[] = [
  {
    name: "Gold",
    hasPurity: true,
    isGemstone: false,
    purities: [
      { label: "24K", skuCode: "24", finenessPercent: 100, isHallmarkable: true },
      { label: "22K", skuCode: "22", finenessPercent: 91.6, isHallmarkable: true },
      { label: "20K", skuCode: "20", finenessPercent: 83.3, isHallmarkable: true },
      { label: "18K", skuCode: "18", finenessPercent: 75, isHallmarkable: true },
      { label: "14K", skuCode: "14", finenessPercent: 58.5, isHallmarkable: true },
    ],
  },
  {
    name: "Silver",
    hasPurity: true,
    isGemstone: false,
    purities: [
      { label: "999", skuCode: "999", finenessPercent: 99.9, isHallmarkable: true },
      { label: "925", skuCode: "925", finenessPercent: 92.5, isHallmarkable: true },
    ],
  },
  {
    name: "Platinum",
    hasPurity: true,
    isGemstone: false,
    purities: [
      { label: "950", skuCode: "950", finenessPercent: 95, isHallmarkable: false },
      { label: "900", skuCode: "900", finenessPercent: 90, isHallmarkable: false },
    ],
  },
  { name: "Diamond", hasPurity: false, isGemstone: true, stoneTypes: ["Natural", "Lab-Grown"] },
  { name: "Ruby", hasPurity: false, isGemstone: true, stoneTypes: ["Natural"] },
  { name: "Emerald", hasPurity: false, isGemstone: true, stoneTypes: ["Natural"] },
  { name: "Sapphire", hasPurity: false, isGemstone: true, stoneTypes: ["Natural"] },
  { name: "Other", hasPurity: false, isGemstone: false },
]

export const STARTER_CATEGORIES: { name: string; types: string[] }[] = [
  {
    name: "Ornament",
    types: ["Ring", "Chain", "Necklace", "Bangle", "Earring", "Bracelet", "Pendant"],
  },
  { name: "Coin", types: ["Gold Coin", "Silver Coin"] },
  { name: "Bar", types: ["Bar"] },
  { name: "Loose Stone", types: ["Loose Stone"] },
  { name: "Diamond", types: ["Loose Diamond", "Diamond Jewellery"] },
  // Loose metal bought and sold by weight — the starter products below.
  { name: "Bullion", types: ["Bullion"] },
]

type StarterProduct = {
  name: string
  metal: string
  /** A purity label of that metal in STARTER_METALS (metals only). */
  purity?: string
  /** A stone type of that gemstone in STARTER_METALS (gemstones only). */
  stoneType?: string
  category: string
  categoryType: string
  /** Template weight: grams for a metal, carats for a gemstone. Only a
   *  pre-fill — each purchase / stock entry carries its own weight. */
  weight: number
  hsnCode: string
  /** Name of a STARTER_GST_RATES row; none = picked on each bill. */
  gstRate?: string
}

// Ready-made products so a new store can buy and sell loose metal and
// diamonds without creating products first (user request, 2026-12-21). All
// are Sold by weight: one stock lot per purchase, sold part by part.
// HSN: 7108 gold, 7106 silver, 7110 platinum, 7102 diamonds, 7104 synthetic
// (lab-grown) stones — same "verify locally" convention as the GST rates.
// Metals take the settled 3% rate; diamonds get none by default because the
// cut & polished rate is disputed (see STARTER_GST_RATES), so it's chosen on
// the bill.
const METAL_GST = "3% - Gold, Silver, Platinum & Jewellery"
export const STARTER_PRODUCTS: StarterProduct[] = [
  { name: "24 Carat Gold", metal: "Gold", purity: "24K", category: "Bullion", categoryType: "Bullion", weight: 1, hsnCode: "7108", gstRate: METAL_GST },
  { name: "22 Carat Gold", metal: "Gold", purity: "22K", category: "Bullion", categoryType: "Bullion", weight: 1, hsnCode: "7108", gstRate: METAL_GST },
  { name: "20 Carat Gold", metal: "Gold", purity: "20K", category: "Bullion", categoryType: "Bullion", weight: 1, hsnCode: "7108", gstRate: METAL_GST },
  { name: "18 Carat Gold", metal: "Gold", purity: "18K", category: "Bullion", categoryType: "Bullion", weight: 1, hsnCode: "7108", gstRate: METAL_GST },
  { name: "14 Carat Gold", metal: "Gold", purity: "14K", category: "Bullion", categoryType: "Bullion", weight: 1, hsnCode: "7108", gstRate: METAL_GST },
  { name: "Fine Silver 999", metal: "Silver", purity: "999", category: "Bullion", categoryType: "Bullion", weight: 1, hsnCode: "7106", gstRate: METAL_GST },
  { name: "Sterling Silver 925", metal: "Silver", purity: "925", category: "Bullion", categoryType: "Bullion", weight: 1, hsnCode: "7106", gstRate: METAL_GST },
  { name: "Platinum 950", metal: "Platinum", purity: "950", category: "Bullion", categoryType: "Bullion", weight: 1, hsnCode: "7110", gstRate: METAL_GST },
  { name: "Platinum 900", metal: "Platinum", purity: "900", category: "Bullion", categoryType: "Bullion", weight: 1, hsnCode: "7110", gstRate: METAL_GST },
  { name: "Natural Diamond (Loose)", metal: "Diamond", stoneType: "Natural", category: "Diamond", categoryType: "Loose Diamond", weight: 1, hsnCode: "7102" },
  { name: "Lab-Grown Diamond (Loose)", metal: "Diamond", stoneType: "Lab-Grown", category: "Diamond", categoryType: "Loose Diamond", weight: 1, hsnCode: "7104" },
]

/** Style given to the starter products (Style is required on a product
 *  while the store has the Style field on, which is the default). */
const STARTER_PRODUCT_STYLE = "Unisex"

// Starting rates, not tax advice — same "verify locally" convention as
// BusinessSettings.hallmarkChargePerPiece. 3% (gold/silver/platinum and
// jewellery, HSN 71xx) is settled. 0.25% for unworked diamonds/stones is
// settled, but published sources disagree on cut & polished diamonds
// (0.25% / 1.5% / 3%), so the store's CA should confirm before relying on
// it. 5% is job work by an artisan (SAC 9988), not the making charge on a
// jewellery sale — that is part of the jewellery's own 3% supply.
export const STARTER_GST_RATES: { name: string; ratePercent: number; isDefault: boolean }[] = [
  { name: "3% - Gold, Silver, Platinum & Jewellery", ratePercent: 3, isDefault: true },
  { name: "0.25% - Rough / Loose Diamonds & Stones", ratePercent: 0.25, isDefault: false },
  { name: "5% - Job Work (Artisan Labour)", ratePercent: 5, isDefault: false },
  { name: "0% - Nil / Exempt", ratePercent: 0, isDefault: false },
]

/**
 * Everything a brand-new store needs to start entering stock on day one:
 * metals with their purities, gemstones with their stone types, categories,
 * styles, stone clarities, GST rates and the starter products. Call inside the store-creation
 * transaction, right after the Store row is created.
 */
export async function seedStarterMasters(tx: Prisma.TransactionClient, storeId: string) {
  const metals = await tx.storeMetal.createManyAndReturn({
    data: STARTER_METALS.map((metal) => ({
      storeId,
      name: metal.name,
      hasPurity: metal.hasPurity,
      isGemstone: metal.isGemstone,
      primaryUnit: metal.isGemstone ? "CARAT" : "GRAM",
    })),
    select: { id: true, name: true },
  })
  const metalIdByName = new Map(metals.map((metal) => [metal.name, metal.id]))

  const purities = await tx.storeMetalPurity.createManyAndReturn({
    select: { id: true, label: true, storeMetalId: true },
    data: STARTER_METALS.flatMap((metal) =>
      (metal.purities ?? []).map((purity, index) => ({
        storeId,
        storeMetalId: metalIdByName.get(metal.name)!,
        label: purity.label,
        skuCode: purity.skuCode,
        finenessPercent: purity.finenessPercent,
        isHallmarkable: purity.isHallmarkable,
        sortOrder: index,
      })),
    ),
  })

  const origins = await tx.storeMetalOrigin.createManyAndReturn({
    select: { id: true, name: true, storeMetalId: true },
    data: STARTER_METALS.flatMap((metal) =>
      (metal.stoneTypes ?? []).map((name) => ({
        storeId,
        storeMetalId: metalIdByName.get(metal.name)!,
        name,
      })),
    ),
  })

  const categoryIds = new Map<string, { id: string; types: Map<string, string> }>()
  for (const category of STARTER_CATEGORIES) {
    const createdCategory = await tx.storeCategory.create({
      data: { storeId, name: category.name },
    })
    const types = await tx.storeCategoryType.createManyAndReturn({
      select: { id: true, name: true },
      data: category.types.map((name) => ({ storeId, categoryId: createdCategory.id, name })),
    })
    categoryIds.set(category.name, { id: createdCategory.id, types: new Map(types.map((type) => [type.name, type.id])) })
  }

  await tx.storeStyle.createMany({
    data: STARTER_STYLES.map((name) => ({ storeId, name })),
    skipDuplicates: true,
  })
  await tx.storeStoneClarity.createMany({
    data: STARTER_CLARITIES.map((name) => ({ storeId, name })),
    skipDuplicates: true,
  })

  await tx.gstRate.createMany({
    data: STARTER_GST_RATES.map((rate) => ({ storeId, ...rate })),
    skipDuplicates: true,
  })

  await seedStarterProducts(tx, storeId, { metals, purities, origins, categoryIds })
}

/**
 * STARTER_PRODUCTS, shaped the way Add Product / the product import save a
 * single-metal or loose-stone product: Product + its one metal row (purity
 * and GST rate on the row, as a picked sale line reads them). Two writes,
 * so the store-creation transaction stays short.
 */
async function seedStarterProducts(
  tx: Prisma.TransactionClient,
  storeId: string,
  masters: {
    metals: { id: string; name: string }[]
    purities: { id: string; label: string; storeMetalId: string }[]
    origins: { id: string; name: string; storeMetalId: string }[]
    categoryIds: Map<string, { id: string; types: Map<string, string> }>
  },
) {
  const [style, gstRates] = await Promise.all([
    tx.storeStyle.findFirst({ where: { storeId, name: STARTER_PRODUCT_STYLE }, select: { id: true, name: true } }),
    tx.gstRate.findMany({ where: { storeId }, select: { id: true, name: true } }),
  ])
  const gstRateIdByName = new Map(gstRates.map((rate) => [rate.name, rate.id]))
  const sequenceByPrefix = new Map<string, number>()

  const rows = STARTER_PRODUCTS.map((product) => {
    const starterMetal = STARTER_METALS.find((metal) => metal.name === product.metal)!
    const metal = masters.metals.find((row) => row.name === product.metal)!
    const purity = product.purity
      ? masters.purities.find((row) => row.storeMetalId === metal.id && row.label === product.purity)!
      : null
    const purityCode = starterMetal.purities?.find((row) => row.label === product.purity)?.skuCode ?? null
    const origin = product.stoneType
      ? masters.origins.find((row) => row.storeMetalId === metal.id && row.name === product.stoneType)!
      : null
    const category = masters.categoryIds.get(product.category)!
    const categoryTypeId = category.types.get(product.categoryType)!
    const legacyPurity = matchLegacyPurityType(
      classifyPurityFamily({ name: metal.name, isGemstone: starterMetal.isGemstone }),
      product.purity,
    )

    const prefix = buildSkuPrefix({
      metalName: metal.name,
      purity: legacyPurity,
      purityCode,
      targetStyleName: style?.name ?? null,
      categoryTypeName: product.categoryType,
      categoryName: product.category,
    })
    const sequence = (sequenceByPrefix.get(prefix) ?? 0) + 1
    sequenceByPrefix.set(prefix, sequence)

    // A gemstone's weights are stored in grams with carats alongside, as
    // the product form saves a loose stone.
    const grams = starterMetal.isGemstone ? product.weight * GRAMS_PER_CARAT : product.weight
    return {
      product: {
        storeId,
        productCode: `${prefix}-${String(sequence).padStart(3, "0")}`,
        name: product.name,
        categoryId: category.id,
        categoryTypeId,
        metalTypeId: metal.id,
        targetStyleId: style?.id ?? null,
        stoneOriginOptionId: origin?.id ?? null,
        defaultPurity: legacyPurity,
        storeMetalPurityId: purity?.id ?? null,
        defaultGrossWeight: grams,
        defaultNetWeight: grams,
        defaultCaratWeight: starterMetal.isGemstone ? product.weight : null,
        soldByWeight: true,
        hsnCode: product.hsnCode,
      },
      metalRow: {
        metalTypeId: metal.id,
        storeMetalPurityId: purity?.id ?? null,
        grossWeight: grams,
        netWeight: grams,
        gstRateId: product.gstRate ? (gstRateIdByName.get(product.gstRate) ?? null) : null,
        sortOrder: 0,
      },
    }
  })

  const created = await tx.product.createManyAndReturn({
    select: { id: true, productCode: true },
    data: rows.map((row) => row.product),
  })
  const productIdByCode = new Map(created.map((row) => [row.productCode, row.id]))
  await tx.productMetalComponent.createMany({
    data: rows.map((row) => ({ ...row.metalRow, productId: productIdByCode.get(row.product.productCode)! })),
  })
}
