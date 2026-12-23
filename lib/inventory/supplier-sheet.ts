// Supplier-sheet stock import — the pure part (no DB, client-safe).
//
// Every supplier sends their own layout: a title block on top, their own
// column names ("Gr.Wt", "G Wt", "Gross"), a totals row at the bottom. We
// don't ask them to use our template. Instead:
//   1. findHeaderRow() picks the row that reads most like column names;
//   2. guessMapping() matches each of our fields to one of their columns by
//      common names — the user confirms or changes it, and the result is
//      remembered per supplier (SupplierSheetMapping);
//   3. readSupplierRows() turns the sheet into plain rows of our fields,
//      skipping blank and "Total" rows. Values stay text; the server
//      (lib/actions/inventory/supplier-sheet-actions.ts) checks them.

export type SupplierFieldKey =
  | "name"
  | "designCode"
  | "productCode"
  | "category"
  | "metal"
  | "purity"
  | "quantity"
  | "grossWeight"
  | "lessWeight"
  | "stoneWeight"
  | "netWeight"
  | "caratWeight"
  | "rate"
  | "makingPerGram"
  | "makingCharge"
  | "stoneCharge"
  | "amount"
  | "hsnCode"
  | "tagNumber"
  | "remarks"

export type SupplierField = {
  key: SupplierFieldKey
  label: string
  help: string
  /** Header names this field is guessed from, already normalised
   *  (normaliseHeader). */
  names: string[]
}

export const SUPPLIER_FIELDS: SupplierField[] = [
  {
    key: "name",
    label: "Item name",
    help: "What the piece is. New designs are named after it.",
    names: ["item", "itemname", "items", "description", "itemdescription", "particulars", "particular", "product", "productname", "article", "ornament", "name", "goods", "designname"],
  },
  {
    key: "designCode",
    label: "Supplier design no.",
    help: "The supplier's own design / style number. Kept on new designs and used to find them next time.",
    names: ["designno", "designnumber", "designcode", "design", "styleno", "stylecode", "style", "modelno", "model", "itemcode", "suppliercode", "dno"],
  },
  {
    key: "productCode",
    label: "Our product code",
    help: "Only if the sheet carries our own product code (SKU).",
    names: ["productcode", "sku", "ourcode", "skucode"],
  },
  {
    key: "category",
    label: "Category",
    help: "Ring, Chain, Bangle… matched to Settings › Categories.",
    names: ["category", "itemtype", "type", "group", "itemgroup", "productcategory", "categoryname"],
  },
  {
    key: "metal",
    label: "Metal",
    help: "Gold, Silver… Blank uses the metal picked above.",
    names: ["metal", "metaltype", "metalname"],
  },
  {
    key: "purity",
    label: "Purity",
    help: "22K, 916, 91.6, 18 kt… Blank uses the purity picked above.",
    names: ["purity", "karat", "kt", "touch", "tunch", "fineness", "quality", "purityk", "kart"],
  },
  {
    key: "quantity",
    label: "Pieces",
    help: "Number of pieces on the row. Blank = 1.",
    names: ["qty", "quantity", "pcs", "pc", "pieces", "piece", "nos", "noofpcs", "noofpieces", "count"],
  },
  {
    key: "grossWeight",
    label: "Gross weight (g)",
    help: "Weight with stones.",
    names: ["grosswt", "grossweight", "grwt", "gwt", "gross", "grswt", "grosswtgm", "grosswtg", "grosswtgms", "grossweightg", "grossweightgms", "gwtgm", "grwtgm"],
  },
  {
    key: "lessWeight",
    label: "Less weight (g)",
    help: "Weight taken off for stones, threads…",
    names: ["lesswt", "lessweight", "less", "lwt", "lesswtgm"],
  },
  {
    key: "stoneWeight",
    label: "Stone weight (g)",
    help: "Stones in grams.",
    names: ["stonewt", "stoneweight", "stwt", "stnwt", "stonewtgm", "stonewtg", "stoneweightg"],
  },
  {
    key: "netWeight",
    label: "Net weight (g)",
    help: "Metal weight. Blank = gross − less − stone.",
    names: ["netwt", "netweight", "ntwt", "nwt", "net", "netwtgm", "netwtg", "netwtgms", "netweightg", "netweightgms", "nwtgm", "metalwt", "metalweight"],
  },
  {
    key: "caratWeight",
    label: "Diamond / stone carats",
    help: "Stone weight in carats.",
    names: ["diact", "diamondct", "diawt", "diamondwt", "diamondweight", "ct", "cts", "ctwt", "carat", "carats", "caratweight", "stonect", "stonects"],
  },
  {
    key: "rate",
    label: "Metal rate (₹/g)",
    help: "Price per gram of metal.",
    names: ["rate", "rategm", "rateg", "ratepergram", "ratepergm", "goldrate", "silverrate", "metalrate", "rateperg"],
  },
  {
    key: "makingPerGram",
    label: "Making per gram (₹/g)",
    help: "Making / labour charged per gram of net weight.",
    names: ["mcg", "mcpergram", "mcgm", "makingpergram", "makingpergm", "labourpergram", "laborpergram", "labourrate", "labourgm", "mkgg", "makingrate", "labour/g", "lbrrate"],
  },
  {
    key: "makingCharge",
    label: "Making charge (₹)",
    help: "Making / labour amount for the row.",
    names: ["making", "makingcharge", "makingcharges", "mc", "labour", "labor", "labourcharge", "labourcharges", "labouramt", "labouramount", "makingamt", "makingamount", "mkg", "lbr", "lbramt", "wages"],
  },
  {
    key: "stoneCharge",
    label: "Stone charge (₹)",
    help: "Value of stones / diamonds on the row.",
    names: ["stonecharge", "stonecharges", "stoneamt", "stoneamount", "stonevalue", "stonerate", "diaamt", "diamondamt", "diamondamount", "diamondvalue", "diavalue", "stnamt", "stone"],
  },
  {
    key: "amount",
    label: "Row amount (₹, before GST)",
    help: "The supplier's total for the row. Used to check the rate, or to work it out when there is no rate.",
    names: ["amount", "amt", "total", "value", "totalamount", "totalamt", "linetotal", "netamount", "netamt", "taxablevalue", "taxableamount", "rowtotal"],
  },
  {
    key: "hsnCode",
    label: "HSN code",
    help: "Kept on each piece.",
    names: ["hsn", "hsncode", "hsnsac", "hsnno"],
  },
  {
    key: "tagNumber",
    label: "Tag / barcode",
    help: "The supplier's tag on the piece, if any.",
    names: ["tag", "tagno", "tagnumber", "barcode", "label", "labelno"],
  },
  {
    key: "remarks",
    label: "Remarks",
    help: "Notes kept on each piece.",
    names: ["remarks", "remark", "notes", "note", "comments"],
  },
]

export const SUPPLIER_FIELD_KEYS = SUPPLIER_FIELDS.map((field) => field.key)

/** field → the sheet's header text (as it appears) */
export type SupplierMapping = Partial<Record<SupplierFieldKey, string>>

export type WeightsPer = "ROW" | "PIECE"

/** "Gr. Wt (gm)" → "grwtgm"; "Net Weight" → "netweight". */
export function normaliseHeader(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "")
}

/** How strongly a header reads as one field: 3 exact, 2 starts with a name,
 *  0 none. Short names (≤ 2 letters) only count when exact. */
function headerScore(header: string, field: SupplierField): number {
  const normal = normaliseHeader(header)
  if (!normal) return 0
  let best = 0
  for (const name of field.names) {
    const key = name.replace(/[^a-z0-9]/g, "")
    if (normal === key) return 3
    if (key.length >= 3 && normal.startsWith(key)) best = Math.max(best, 2)
  }
  return best
}

export type SheetGrid = string[][]

/** The row (0-based) in the first 30 that reads most like column names. */
export function findHeaderRow(grid: SheetGrid): number {
  let bestRow = -1
  let bestHits = 0
  const limit = Math.min(grid.length, 30)
  for (let index = 0; index < limit; index++) {
    const cells = grid[index].map((cell) => cell.trim()).filter(Boolean)
    if (cells.length < 2) continue
    const hits = cells.filter((cell) => SUPPLIER_FIELDS.some((field) => headerScore(cell, field) > 0)).length
    if (hits > bestHits) {
      bestHits = hits
      bestRow = index
    }
  }
  if (bestRow >= 0 && bestHits >= 2) return bestRow
  const firstFilled = grid.findIndex((row) => row.some((cell) => cell.trim()))
  return firstFilled < 0 ? 0 : firstFilled
}

/** The header texts of a row, blanks dropped, duplicates made unique
 *  ("Amount", "Amount (2)"). Index i of the result = its column. */
export function sheetHeaders(grid: SheetGrid, headerRow: number): { text: string; column: number }[] {
  const seen = new Map<string, number>()
  const headers: { text: string; column: number }[] = []
  ;(grid[headerRow] ?? []).forEach((cell, column) => {
    const raw = cell.trim()
    if (!raw) return
    const count = (seen.get(raw.toLowerCase()) ?? 0) + 1
    seen.set(raw.toLowerCase(), count)
    headers.push({ text: count > 1 ? `${raw} (${count})` : raw, column })
  })
  return headers
}

/** Each field's best column, one column per field and one field per column,
 *  strongest matches first. */
export function guessMapping(headers: string[]): SupplierMapping {
  const pairs: { field: SupplierFieldKey; header: string; score: number; order: number }[] = []
  SUPPLIER_FIELDS.forEach((field, order) => {
    for (const header of headers) {
      const score = headerScore(header, field)
      if (score > 0) pairs.push({ field: field.key, header, score, order })
    }
  })
  pairs.sort((a, b) => b.score - a.score || a.order - b.order)
  const mapping: SupplierMapping = {}
  const usedHeaders = new Set<string>()
  for (const pair of pairs) {
    if (mapping[pair.field] || usedHeaders.has(pair.header)) continue
    mapping[pair.field] = pair.header
    usedHeaders.add(pair.header)
  }
  return mapping
}

/** A saved mapping, kept only for the columns this sheet still has; fields
 *  it never matched are guessed. */
export function mergeSavedMapping(saved: SupplierMapping | null | undefined, headers: string[]): {
  mapping: SupplierMapping
  fromSaved: SupplierFieldKey[]
} {
  const available = new Set(headers)
  const mapping: SupplierMapping = {}
  const fromSaved: SupplierFieldKey[] = []
  for (const key of SUPPLIER_FIELD_KEYS) {
    const header = saved?.[key]
    if (header && available.has(header)) {
      mapping[key] = header
      fromSaved.push(key)
    }
  }
  const used = new Set(Object.values(mapping))
  const guessed = guessMapping(headers.filter((header) => !used.has(header)))
  for (const key of SUPPLIER_FIELD_KEYS) {
    if (!mapping[key] && guessed[key] && saved?.[key] === undefined) mapping[key] = guessed[key]
  }
  return { mapping, fromSaved }
}

/** Drops unknown keys and headers the sheet doesn't have; one field per column. */
export function cleanMapping(raw: unknown, headers: string[]): SupplierMapping {
  const available = new Set(headers)
  const mapping: SupplierMapping = {}
  const used = new Set<string>()
  if (!raw || typeof raw !== "object") return mapping
  for (const key of SUPPLIER_FIELD_KEYS) {
    const value = (raw as Record<string, unknown>)[key]
    if (typeof value !== "string" || !available.has(value) || used.has(value)) continue
    mapping[key] = value
    used.add(value)
  }
  return mapping
}

export type SupplierRow = {
  /** 1-based row number in the spreadsheet, for messages. */
  line: number
  values: Partial<Record<SupplierFieldKey, string>>
}

const TOTAL_ROW = /^(grand\s*|sub\s*-?\s*)?totals?\b/i

/** The sheet's data rows as our fields. Blank rows and "Total" rows go. */
export function readSupplierRows(grid: SheetGrid, headerRow: number, mapping: SupplierMapping): SupplierRow[] {
  const columnOf = new Map(sheetHeaders(grid, headerRow).map((header) => [header.text, header.column]))
  const fields = SUPPLIER_FIELD_KEYS.filter((key) => mapping[key] && columnOf.has(mapping[key]!))
  const rows: SupplierRow[] = []
  for (let index = headerRow + 1; index < grid.length; index++) {
    const cells = grid[index] ?? []
    const filled = cells.map((cell) => cell.trim()).filter(Boolean)
    if (!filled.length) continue
    // A totals line names itself in its first cells ("Total", "Grand Total").
    if (filled.slice(0, 3).some((cell) => TOTAL_ROW.test(cell))) continue
    const values: Partial<Record<SupplierFieldKey, string>> = {}
    for (const key of fields) {
      const value = (cells[columnOf.get(mapping[key]!)!] ?? "").trim()
      if (value) values[key] = value
    }
    if (!Object.keys(values).length) continue
    rows.push({ line: index + 1, values })
  }
  return rows
}

/** "1,234.50", "₹ 1234.5", "12.345 g", "12.345gms" → number; "" → null;
 *  anything else → NaN (the caller reports it). */
export function parseSheetNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null
  const text = raw
    .trim()
    .replace(/^(rs\.?|inr|₹)\s*/i, "")
    .replace(/\s*(g|gm|gms|gram|grams|gr|grm|ct|cts|carat|carats|pcs|pc|nos|%|\/-)\.?$/i, "")
    .replace(/,/g, "")
    .trim()
  if (!text || text === "-") return null
  return /^-?\d*\.?\d+$/.test(text) ? Number(text) : Number.NaN
}

/** The fineness % a purity cell means: "22K"/"22 kt"/"22" → 91.67,
 *  "916" → 91.6, "91.6" / "91.6%" → 91.6, "18K750" → 75. null if unreadable. */
export function purityFineness(raw: string): number | null {
  const text = raw.trim().toLowerCase().replace(/\s+/g, "")
  if (!text) return null
  const karat = /^(\d{1,2}(?:\.\d+)?)(k|kt|ct|kar|karat|carat)/.exec(text)
  if (karat) {
    const value = Number(karat[1])
    return value > 0 && value <= 24 ? (value / 24) * 100 : null
  }
  const number = /(\d+(?:\.\d+)?)/.exec(text)
  if (!number) return null
  const value = Number(number[1])
  if (value <= 0) return null
  if (value <= 24) return (value / 24) * 100
  if (value <= 100) return value
  if (value <= 1000) return value / 10
  return null
}
