"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Camera, FileSpreadsheet, Plus } from "lucide-react"

import { Button } from "@/components/ui/button"
import { PageBackHeader } from "@/components/shared/page-back-header"
import { StockTable } from "@/components/inventory/stock/stock-table"
import { StockToolbar } from "@/components/inventory/stock/stock-toolbar"
import { StockDetailPanel } from "@/components/inventory/stock/stock-detail-panel"
import { WebcamQrScanner } from "@/components/shared/webcam-qr-scanner"
import { BulkDeleteButton } from "@/components/shared/bulk-delete-button"
import { StockImportDialog } from "@/components/inventory/stock/stock-import-dialog"
import { bulkDeleteInventoryStock } from "@/lib/actions/inventory/stock-actions"
import type { CategoryFilterOptions, StoreMetalRow } from "@/lib/actions/taxonomy-actions"
import { RecordDetailDialog, useRecordDialog } from "@/components/shared/record-detail-dialog"

type Pagination = {
  page: number
  pageSize: number
  totalCount: number
  totalPages: number
  hasNextPage: boolean
  hasPrevPage: boolean
}

type StockClientProps = {
  stockItems: React.ComponentProps<typeof StockTable>["stockItems"]
  pagination: Pagination
  totals?: React.ComponentProps<typeof StockTable>["totals"]
  metals: StoreMetalRow[]
  showUnassignedMetal?: boolean
  /** Category → Type filter options (getCategoryFilterOptions). */
  categoryFilter?: CategoryFilterOptions
  /** False for a single-location (or zero-location) store — there's
   * nothing to distinguish, so the Location field/column has no reason to
   * show anywhere in this table or its detail panel. */
  showLocation: boolean
}

export function StockClient({ stockItems, pagination, totals, metals, categoryFilter, showLocation, showUnassignedMetal = false }: StockClientProps) {
  const [selectedIds, setSelectedIds] = React.useState<string[]>([])
  // Which row's full detail shows in the right-hand panel — defaults to
  // the first row on this page/search result so the panel is never empty
  // on load, matching the Customers master-detail layout this mirrors.
  const [activeStockId, setActiveStockId] = React.useState<string | null>(
    stockItems[0]?.id ?? null,
  )

  // The record in the full pop-up (first-column click); null = closed.
  const recordDialog = useRecordDialog(stockItems)

  React.useEffect(() => {
    setSelectedIds([])
    setActiveStockId((current) => {
      if (current && stockItems.some((item) => item.id === current)) return current
      return stockItems[0]?.id ?? null
    })
  }, [stockItems])

  const router = useRouter()
  const [scanning, setScanning] = React.useState(false)

  // Add Stock is a purchase: New Purchase, carrying the selected row's
  // Product so another unit of the same design needn't be re-picked.
  const activeProductId = stockItems.find((item) => item.id === activeStockId)?.product?.id
  const addStockHref = activeProductId ? `/purchases/new?productId=${activeProductId}` : "/purchases/new"

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <PageBackHeader
          title="Inventory Stock"
          description="Manage physical stock entries for jewellery inventory."
          backHref="/inventory"
          backLabel="Back to Inventory"
        />

        <div className="flex flex-wrap gap-2">
          {/* Scanning a tag is how you find a piece you are holding — far
              quicker than reading its code off the label and searching. */}
          <Button
            type="button"
            variant="outline"
            onClick={() => setScanning((open) => !open)}
          >
            <Camera className="mr-2 h-4 w-4" />
            {scanning ? "Close scanner" : "Scan tag"}
          </Button>

          <StockImportDialog />

          {/* Any supplier's own Excel layout — columns matched, not our template. */}
          <Link href="/inventory/stock/supplier-sheet">
            <Button type="button" variant="outline">
              <FileSpreadsheet className="mr-2 h-4 w-4" />
              Supplier sheet
            </Button>
          </Link>

          <Link href={addStockHref}>
            <Button>
              <Plus className="mr-2 h-4 w-4" />
              Add Stock
            </Button>
          </Link>
        </div>
      </div>

      {scanning ? (
        <WebcamQrScanner
          onScanned={(stockId) => {
            // Straight to the scan entry point, the same place a phone
            // camera lands: it resolves the store and hands over to the
            // sale, so a tag behaves identically however it was read.
            setScanning(false)
            router.push(`/s/${stockId}`)
          }}
          onClose={() => setScanning(false)}
        />
      ) : null}

      {/* List + detail side by side, matching the Customers master-detail
          layout — stacks on narrow viewports since there's no room for
          both. The toolbar lives inside the table's own column (not
          spanning the detail panel too) — it filters/sorts/exports the
          table, so it belongs with the table, not the whole page. */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:items-start">
        <div className="space-y-4">
          <StockToolbar
            selectedIds={selectedIds}
            metals={metals}
            showUnassignedMetal={showUnassignedMetal}
            categoryFilter={categoryFilter}
            bulkActions={
              <BulkDeleteButton
                selectedIds={selectedIds}
                itemLabelSingular="stock item"
                itemLabelPlural="stock items"
                getDisplayName={(id) =>
                  stockItems.find((item) => item.id === id)?.stockCode ?? id
                }
                onDelete={bulkDeleteInventoryStock}
                onDone={() => setSelectedIds([])}
              />
            }
          />

          <StockTable
            stockItems={stockItems}
            pagination={pagination}
            totals={totals}
            selectedIds={selectedIds}
            onSelectionChange={setSelectedIds}
            activeStockId={activeStockId}
            onActivate={setActiveStockId}
            onOpen={recordDialog.open}
          />
        </div>

        <StockDetailPanel stockId={activeStockId} showLocation={showLocation} />

        <RecordDetailDialog
          {...recordDialog.dialogProps}
          title="Stock item details"
          fullPageHref={recordDialog.openId ? `/inventory/stock/${recordDialog.openId}` : undefined}
        >
          <StockDetailPanel stockId={recordDialog.openId} showLocation={showLocation} />
        </RecordDetailDialog>
      </div>
    </div>
  )
}
