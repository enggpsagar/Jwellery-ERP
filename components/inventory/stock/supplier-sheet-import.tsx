"use client"

import { useMemo, useState, useTransition } from "react"
import Link from "next/link"
import { CheckCircle2, FileSpreadsheet, TriangleAlert } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Loader } from "@/components/ui/loader"
import { useToast } from "@/components/providers/toast-provider"
import { useWeightFormat } from "@/components/providers/weight-settings-provider"
import { ImportErrorList } from "@/components/shared/import-error-list"
import {
  getSavedSupplierMapping,
  importSupplierSheet,
  previewSupplierSheet,
  type SupplierImportInput,
  type SupplierImportMode,
  type SupplierPreview,
  type SupplierSheetSetup,
} from "@/lib/actions/inventory/supplier-sheet-actions"
import {
  findHeaderRow,
  mergeSavedMapping,
  readSupplierRows,
  sheetHeaders,
  SUPPLIER_FIELDS,
  type SheetGrid,
  type SupplierFieldKey,
  type SupplierMapping,
  type WeightsPer,
} from "@/lib/inventory/supplier-sheet"

const FIELD = "h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
const NO_SUPPLIER = "__none__"
const inr = (value: number) => `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

type Sheets = { names: string[]; grids: SheetGrid[] }

async function readWorkbook(file: File): Promise<Sheets> {
  const XLSX = await import("xlsx")
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true })
  const grids = workbook.SheetNames.map((name) =>
    (XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: "", raw: false }) as unknown[][]).map((row) =>
      row.map((cell) => String(cell ?? "")),
    ),
  )
  return { names: workbook.SheetNames, grids }
}

export function SupplierSheetImport({
  setup,
  locations,
}: {
  setup: SupplierSheetSetup
  locations: { id: string; name: string; isDefault: boolean }[]
}) {
  const toast = useToast()
  const wf = useWeightFormat()
  const [supplierId, setSupplierId] = useState("")
  const [fileName, setFileName] = useState("")
  const [sheets, setSheets] = useState<Sheets | null>(null)
  const [sheetIndex, setSheetIndex] = useState(0)
  const [headerRow, setHeaderRow] = useState(0)
  const [mapping, setMapping] = useState<SupplierMapping>({})
  const [rememberedFields, setRememberedFields] = useState<SupplierFieldKey[]>([])
  const [weightsPer, setWeightsPer] = useState<WeightsPer>("ROW")
  const [mode, setMode] = useState<SupplierImportMode>("OPENING")
  const [metalId, setMetalId] = useState(setup.metals[0]?.id ?? "")
  const [purityId, setPurityId] = useState("")
  const [categoryId, setCategoryId] = useState("")
  const [gstRateId, setGstRateId] = useState(
    (setup.gstRates.find((rate) => rate.isDefault) ?? setup.gstRates.find((rate) => rate.ratePercent === 3))?.id ?? "",
  )
  const [locationId, setLocationId] = useState("")
  const [billNumber, setBillNumber] = useState("")
  const [billDate, setBillDate] = useState(() => {
    const today = new Date()
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`
  })
  const [preview, setPreview] = useState<SupplierPreview | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [done, setDone] = useState<{ message: string; purchaseId?: string } | null>(null)
  const [reading, startReading] = useTransition()
  const [checking, startChecking] = useTransition()
  const [importing, startImporting] = useTransition()

  const partyId = supplierId && supplierId !== NO_SUPPLIER ? supplierId : null
  const supplier = setup.suppliers.find((s) => s.id === partyId) ?? null
  const grid = sheets?.grids[sheetIndex] ?? null
  const headers = useMemo(() => (grid ? sheetHeaders(grid, headerRow).map((h) => h.text) : []), [grid, headerRow])
  const rows = useMemo(() => (grid ? readSupplierRows(grid, headerRow, mapping) : []), [grid, headerRow, mapping])
  const sampleOf = (header: string | undefined) => {
    if (!grid || !header) return ""
    const column = sheetHeaders(grid, headerRow).find((h) => h.text === header)?.column
    if (column === undefined) return ""
    for (let index = headerRow + 1; index < Math.min(grid.length, headerRow + 8); index++) {
      const value = (grid[index]?.[column] ?? "").trim()
      if (value) return value
    }
    return ""
  }
  const metal = setup.metals.find((m) => m.id === metalId)
  const purchaseAllowed = Boolean(partyId) && setup.canCreatePurchase

  const reset = () => {
    setPreview(null)
    setErrors([])
    setDone(null)
  }

  const applyMatches = (nextGrid: SheetGrid, nextHeaderRow: number, nextPartyId: string | null) => {
    const nextHeaders = sheetHeaders(nextGrid, nextHeaderRow).map((h) => h.text)
    startReading(async () => {
      const saved = await getSavedSupplierMapping(nextPartyId).catch(() => null)
      const merged = mergeSavedMapping(saved?.mapping, nextHeaders)
      setMapping(merged.mapping)
      setRememberedFields(merged.fromSaved)
      if (saved) setWeightsPer(saved.weightsPer)
    })
  }

  const onFile = (file: File | undefined) => {
    reset()
    if (!file) return
    setFileName(file.name)
    startReading(async () => {
      try {
        const read = await readWorkbook(file)
        const first = read.grids.findIndex((g) => g.some((row) => row.some((cell) => cell.trim())))
        const index = first < 0 ? 0 : first
        const row = findHeaderRow(read.grids[index])
        setSheets(read)
        setSheetIndex(index)
        setHeaderRow(row)
        applyMatches(read.grids[index], row, partyId)
      } catch {
        setSheets(null)
        toast.error("Could not read that file. Save it as .xlsx or .csv and try again.")
      }
    })
  }

  const input = (): SupplierImportInput => ({
    mode,
    partyId,
    headers,
    mapping,
    weightsPer,
    rows,
    defaults: {
      metalId: metalId || null,
      purityId: purityId || null,
      categoryId: categoryId || null,
      gstRateId: gstRateId || null,
      locationId: locationId || null,
    },
    vendorInvoiceNumber: billNumber.trim() || null,
    purchaseDate: billDate || null,
  })

  const check = () => {
    setErrors([])
    setDone(null)
    startChecking(async () => {
      const result = await previewSupplierSheet(input())
      if (result.success) setPreview(result)
      else {
        setPreview(null)
        toast.error(result.message)
      }
    })
  }

  const save = () => {
    startImporting(async () => {
      const result = await importSupplierSheet(input())
      if (result.success) {
        toast.success(result.message)
        setDone({ message: result.message, purchaseId: result.purchaseId })
        setPreview(null)
        setErrors([])
      } else {
        toast.error(result.message)
        setErrors(result.errors ?? [])
      }
    })
  }

  const changed = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value)
    setPreview(null)
    setDone(null)
  }

  return (
    <div className="space-y-6">
      {/* 1. Supplier and file */}
      <section className="space-y-4 rounded-xl border p-4">
        <h2 className="text-base font-semibold">1. Supplier and sheet</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <label className="space-y-1 text-sm font-medium">
            <span>Supplier</span>
            <select
              className={FIELD}
              aria-label="Supplier"
              value={supplierId}
              onChange={(event) => {
                const value = event.target.value
                setSupplierId(value)
                const nextParty = value && value !== NO_SUPPLIER ? value : null
                if (!nextParty) setMode("OPENING")
                reset()
                if (grid) applyMatches(grid, headerRow, nextParty)
              }}
            >
              <option value="">Select supplier</option>
              <option value={NO_SUPPLIER}>No supplier — stock we already own</option>
              {setup.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <span className="block text-xs font-normal text-muted-foreground">
              Each supplier&apos;s column matches are remembered for their next sheet.
            </span>
          </label>
          <label className="space-y-1 text-sm font-medium">
            <span>Excel or CSV file</span>
            <Input
              type="file"
              aria-label="Supplier sheet file"
              accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
              onChange={(event) => onFile(event.target.files?.[0])}
            />
            <span className="block text-xs font-normal text-muted-foreground">
              {fileName ? `${fileName}${sheets ? ` — ${rows.length} row${rows.length === 1 ? "" : "s"} found` : ""}` : "Any layout: title rows and a totals row are fine."}
            </span>
          </label>
        </div>
        {reading ? <Loader /> : null}
        {sheets && sheets.names.length > 1 ? (
          <label className="block max-w-sm space-y-1 text-sm font-medium">
            <span>Sheet</span>
            <select
              className={FIELD}
              aria-label="Sheet"
              value={sheetIndex}
              onChange={(event) => {
                const index = Number(event.target.value)
                const row = findHeaderRow(sheets.grids[index])
                setSheetIndex(index)
                setHeaderRow(row)
                reset()
                applyMatches(sheets.grids[index], row, partyId)
              }}
            >
              {sheets.names.map((name, index) => (
                <option key={name} value={index}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </section>

      {grid ? (
        <>
          {/* 2. Columns */}
          <section className="space-y-4 rounded-xl border p-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">2. Match the columns</h2>
                <p className="text-sm text-muted-foreground">
                  We guessed from the column names{rememberedFields.length ? " and this supplier's last sheet" : ""}. Change any that are wrong.
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm">
                Column names are on row
                <Input
                  type="number"
                  min={1}
                  max={grid.length}
                  aria-label="Header row"
                  className="h-9 w-20"
                  value={headerRow + 1}
                  onChange={(event) => {
                    const next = Math.min(Math.max(Number(event.target.value) - 1, 0), grid.length - 1)
                    if (!Number.isFinite(next)) return
                    setHeaderRow(next)
                    reset()
                    applyMatches(grid, next, partyId)
                  }}
                />
              </label>
            </div>
            {/* A row per field; on a phone each stacks (label, picker, first value). */}
            <div className="divide-y text-sm">
              <div className="hidden grid-cols-[minmax(0,1fr)_minmax(0,240px)_minmax(0,180px)] gap-3 pb-2 text-xs uppercase text-muted-foreground md:grid">
                <span>Our field</span>
                <span>Column in the sheet</span>
                <span>First value</span>
              </div>
              {SUPPLIER_FIELDS.map((field) => (
                <div key={field.key} className="grid grid-cols-1 gap-1.5 py-2 md:grid-cols-[minmax(0,1fr)_minmax(0,240px)_minmax(0,180px)] md:gap-3">
                  <div>
                    <div className="font-medium">{field.label}</div>
                    <div className="text-xs text-muted-foreground">{field.help}</div>
                  </div>
                  <select
                    className={FIELD}
                    aria-label={`Column for ${field.label}`}
                    value={mapping[field.key] ?? ""}
                    onChange={(event) => {
                      const value = event.target.value
                      setMapping((current) => {
                        const next: SupplierMapping = { ...current }
                        // One column feeds one field.
                        for (const key of Object.keys(next) as SupplierFieldKey[]) {
                          if (value && next[key] === value) next[key] = ""
                        }
                        next[field.key] = value
                        return next
                      })
                      setPreview(null)
                      setDone(null)
                    }}
                  >
                    <option value="">— Not in this sheet —</option>
                    {headers.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                  <div className="truncate text-muted-foreground md:pt-2">
                    <span className="md:hidden">First value: </span>
                    {sampleOf(mapping[field.key]) || "—"}
                  </div>
                </div>
              ))}
            </div>
            <fieldset className="space-y-1 text-sm">
              <legend className="font-medium">When a row has several pieces, its weights are</legend>
              <label className="mr-4 inline-flex items-center gap-2">
                <input type="radio" name="weightsPer" checked={weightsPer === "ROW"} onChange={() => changed(setWeightsPer)("ROW")} />
                the total for the row
              </label>
              <label className="inline-flex items-center gap-2">
                <input type="radio" name="weightsPer" checked={weightsPer === "PIECE"} onChange={() => changed(setWeightsPer)("PIECE")} />
                for each piece
              </label>
            </fieldset>
          </section>

          {/* 3. How to add */}
          <section className="space-y-4 rounded-xl border p-4">
            <h2 className="text-base font-semibold">3. How to add it</h2>
            <fieldset className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className={`flex cursor-pointer gap-3 rounded-lg border p-3 ${mode === "OPENING" ? "border-primary bg-primary/5" : ""}`}>
                <input type="radio" name="mode" checked={mode === "OPENING"} onChange={() => changed(setMode)("OPENING")} />
                <span>
                  <span className="block font-medium">Opening stock — already owned</span>
                  <span className="block text-xs text-muted-foreground">
                    Pieces only. Nothing is owed to the supplier and no purchase bill is made.
                  </span>
                </span>
              </label>
              <label
                className={`flex gap-3 rounded-lg border p-3 ${purchaseAllowed ? "cursor-pointer" : "cursor-not-allowed opacity-60"} ${mode === "PURCHASE" ? "border-primary bg-primary/5" : ""}`}
              >
                <input
                  type="radio"
                  name="mode"
                  disabled={!purchaseAllowed}
                  checked={mode === "PURCHASE"}
                  onChange={() => changed(setMode)("PURCHASE")}
                />
                <span>
                  <span className="block font-medium">Purchase from this supplier</span>
                  <span className="block text-xs text-muted-foreground">
                    {!partyId
                      ? "Pick a supplier first."
                      : !setup.canCreatePurchase
                        ? "You do not have permission to create purchases."
                        : "One purchase bill, with GST and the amount owed to them (on credit — pay it from the bill)."}
                  </span>
                </span>
              </label>
            </fieldset>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <label className="space-y-1 text-sm font-medium">
                <span>Metal (when the row has none)</span>
                <select className={FIELD} aria-label="Default metal" value={metalId} onChange={(event) => { changed(setMetalId)(event.target.value); setPurityId("") }}>
                  <option value="">None</option>
                  {setup.metals.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm font-medium">
                <span>Purity (when the row has none)</span>
                <select className={FIELD} aria-label="Default purity" value={purityId} onChange={(event) => changed(setPurityId)(event.target.value)}>
                  <option value="">None</option>
                  {(metal?.purities ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm font-medium">
                <span>Category for new designs (when the row has none)</span>
                <select className={FIELD} aria-label="Default category" value={categoryId} onChange={(event) => changed(setCategoryId)(event.target.value)}>
                  <option value="">None</option>
                  {setup.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              {locations.length > 1 ? (
                <label className="space-y-1 text-sm font-medium">
                  <span>Location</span>
                  <select className={FIELD} aria-label="Location" value={locationId} onChange={(event) => changed(setLocationId)(event.target.value)}>
                    <option value="">Default location</option>
                    {locations.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className="space-y-1 text-sm font-medium">
                <span>Supplier&apos;s bill no.</span>
                <Input aria-label="Supplier's bill number" value={billNumber} onChange={(event) => changed(setBillNumber)(event.target.value)} />
              </label>
              <label className="space-y-1 text-sm font-medium">
                <span>{mode === "PURCHASE" ? "Bill date" : "Purchase date"}</span>
                <Input type="date" aria-label="Bill date" value={billDate} onChange={(event) => changed(setBillDate)(event.target.value)} />
              </label>
              {mode === "PURCHASE" && supplier?.gstApplies ? (
                <label className="space-y-1 text-sm font-medium">
                  <span>GST rate on the bill</span>
                  <select className={FIELD} aria-label="GST rate" value={gstRateId} onChange={(event) => changed(setGstRateId)(event.target.value)}>
                    <option value="">Select GST rate</option>
                    {setup.gstRates.map((rate) => (
                      <option key={rate.id} value={rate.id}>
                        {rate.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={check} disabled={checking || reading || !supplierId || !rows.length}>
                {checking ? <Loader /> : <FileSpreadsheet className="mr-2 h-4 w-4" />}
                Check the sheet
              </Button>
              {!supplierId ? <span className="self-center text-sm text-muted-foreground">Pick the supplier (or &ldquo;No supplier&rdquo;) first.</span> : null}
            </div>
          </section>
        </>
      ) : null}

      {done ? (
        <section className="flex flex-wrap items-center gap-3 rounded-xl border border-green-600/40 bg-green-50 p-4 text-sm dark:bg-green-950/20">
          <CheckCircle2 className="h-5 w-5 text-green-700" />
          <span className="font-medium">{done.message}</span>
          {done.purchaseId ? (
            <Link className="underline" href={`/purchases/${done.purchaseId}`}>
              Open the purchase bill
            </Link>
          ) : null}
          <Link className="underline" href="/inventory/stock">
            Go to Stock
          </Link>
        </section>
      ) : null}

      <ImportErrorList errors={errors} />

      {/* 4. Preview */}
      {preview ? (
        <section className="space-y-4 rounded-xl border p-4">
          <h2 className="text-base font-semibold">4. Check and import</h2>
          <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-5">
            <Stat label="Rows" value={String(preview.rows.length)} />
            <Stat label="Pieces" value={String(preview.totals.pieces)} />
            <Stat label="Net weight" value={wf.grams(preview.totals.netWeight)} />
            <Stat label="Value (before GST)" value={inr(preview.totals.value)} />
            {mode === "PURCHASE" ? <Stat label="Bill total with GST" value={inr(preview.totals.total)} /> : null}
          </div>

          {preview.errorCount ? (
            <p className="flex items-center gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/30 dark:text-red-200">
              <TriangleAlert className="h-4 w-4" />
              {preview.errorCount} row{preview.errorCount === 1 ? " has a problem" : "s have problems"} — fix the sheet or the column matches, then check again. Nothing is saved until every row is clean.
            </p>
          ) : null}

          {preview.newDesigns.length ? (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">
                {preview.newDesigns.length} new design{preview.newDesigns.length === 1 ? "" : "s"} will be created
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-sm" aria-label="New designs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-1.5 pr-3 font-medium">Name</th>
                      <th className="py-1.5 pr-3 font-medium">Metal</th>
                      <th className="py-1.5 pr-3 font-medium">Purity</th>
                      <th className="py-1.5 pr-3 font-medium">Category</th>
                      <th className="py-1.5 pr-3 font-medium">Supplier design no.</th>
                      <th className="py-1.5 font-medium">Rows</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.newDesigns.map((design) => (
                      <tr key={`${design.name}|${design.metal}|${design.purity}`} className="border-b last:border-0">
                        <td className="py-1.5 pr-3">{design.name}</td>
                        <td className="py-1.5 pr-3">{design.metal}</td>
                        <td className="py-1.5 pr-3">{design.purity || "—"}</td>
                        <td className="py-1.5 pr-3">{design.category ?? "—"}</td>
                        <td className="py-1.5 pr-3">{design.designCode ?? "—"}</td>
                        <td className="py-1.5">{design.rows}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm" aria-label="Rows to import">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-1.5 pr-3 font-medium">Row</th>
                  <th className="py-1.5 pr-3 font-medium">Item</th>
                  <th className="py-1.5 pr-3 font-medium">Design</th>
                  <th className="py-1.5 pr-3 font-medium">Metal</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Pcs</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Gross / pc</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Net / pc</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Rate</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Value</th>
                  {mode === "PURCHASE" ? <th className="py-1.5 pr-3 text-right font-medium">GST</th> : null}
                  <th className="py-1.5 font-medium">Check</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.line} className={`border-b align-top last:border-0 ${row.errors.length ? "bg-red-50/60 dark:bg-red-950/20" : ""}`}>
                    <td className="py-1.5 pr-3">{row.line}</td>
                    <td className="py-1.5 pr-3">{row.name || "—"}</td>
                    <td className="py-1.5 pr-3">{row.isNewDesign ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">New design</span> : row.design}</td>
                    <td className="py-1.5 pr-3">{[row.metal, row.purity].filter(Boolean).join(" ") || "—"}</td>
                    <td className="py-1.5 pr-3 text-right">{row.quantity}</td>
                    <td className="py-1.5 pr-3 text-right">{row.grossWeight === null ? "—" : wf.g(row.grossWeight)}</td>
                    <td className="py-1.5 pr-3 text-right">{row.netWeight === null ? "—" : wf.g(row.netWeight)}</td>
                    <td className="py-1.5 pr-3 text-right">{row.rate === null ? "—" : inr(row.rate)}</td>
                    <td className="py-1.5 pr-3 text-right">{inr(row.value)}</td>
                    {mode === "PURCHASE" ? <td className="py-1.5 pr-3 text-right">{inr(row.gst)}</td> : null}
                    <td className="py-1.5">
                      {row.errors.map((error) => (
                        <div key={error} className="text-red-700 dark:text-red-300">{error}</div>
                      ))}
                      {row.warnings.map((warning) => (
                        <div key={warning} className="text-amber-700 dark:text-amber-300">{warning}</div>
                      ))}
                      {!row.errors.length && !row.warnings.length ? <span className="text-green-700">OK</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Button type="button" onClick={save} disabled={importing || preview.errorCount > 0}>
            {importing ? <Loader /> : null}
            {mode === "PURCHASE"
              ? `Make the purchase bill (${preview.rows.length} row${preview.rows.length === 1 ? "" : "s"})`
              : `Add ${preview.rows.length} stock entr${preview.rows.length === 1 ? "y" : "ies"}`}
          </Button>
        </section>
      ) : null}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-semibold">{value}</div>
    </div>
  )
}
