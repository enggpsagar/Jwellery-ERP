"use client"

import * as React from "react"
import Link from "next/link"

import { Button } from "@/components/ui/button"
import { PurchaseTable } from "@/components/purchases/purchase-table"
import {
  PurchaseSupplierGroups,
  SupplierPurchasePanel,
  type SupplierGroup,
} from "@/components/purchases/purchase-supplier-groups"
import { usePathname, useSearchParams } from "next/navigation"
import { cn } from "@/lib/utils"
import { PurchasesToolbar } from "@/components/purchases/purchases-toolbar"
import { PurchaseDetailPanel } from "@/components/purchases/purchase-detail-panel"
import { DataTablePagination } from "@/components/shared/data-table-pagination"
import type { LocationOption } from "@/components/shared/location-select"
import { RecordDetailDialog, useRecordDialog } from "@/components/shared/record-detail-dialog"

type PurchaseRow = {
  id: string
  purchaseNumber: string
  purchaseDate: string
  status: string
  totalAmount: number
  balanceAmount: number
  vendor: { id: string; name: string; phone: string | null } | null
}

type PurchasesClientProps = {
  purchases: PurchaseRow[]
  /** Grouped by supplier (the default view); null in the flat "bills" view. */
  groups: SupplierGroup[] | null
  view: "supplier" | "bills"
  locations: LocationOption[]
  pagination: {
    page: number
    pageSize: number
    totalCount: number
    totalPages: number
  }
}

/**
 * Master-detail layout, same pattern as CustomersClient — the list on the
 * left stays a plain table/toolbar/pagination stack, and clicking a row
 * shows its full detail (with Edit/Delete/Record Payment) in the panel on
 * the right, instead of every action requiring a full navigation.
 */
export function PurchasesClient({ purchases, groups, view, locations, pagination }: PurchasesClientProps) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const viewHref = (next: "supplier" | "bills") => {
    const query = new URLSearchParams(searchParams.toString())
    if (next === "bills") query.set("view", "bills")
    else query.delete("view")
    query.delete("page")
    return `${pathname}?${query.toString()}`
  }
  // Defaults to the first row on this page/search result so the panel is
  // never empty on load, matching CustomersClient.
  const [activePurchaseId, setActivePurchaseId] = React.useState<string | null>(
    purchases[0]?.id ?? null,
  )

  // By-supplier view: which supplier's ledger the panel shows.
  const [activeVendorId, setActiveVendorId] = React.useState<string | null>(groups?.[0]?.vendor.id ?? null)
  React.useEffect(() => {
    setActiveVendorId((current) =>
      current && groups?.some((group) => group.vendor.id === current) ? current : (groups?.[0]?.vendor.id ?? null),
    )
  }, [groups])

  // The bill / party in the full pop-up (first-column click); null = closed.
  const billDialog = useRecordDialog(groups ? undefined : purchases)
  const groupRows = React.useMemo(() => groups?.map((group) => ({ id: group.vendor.id })), [groups])
  const partyDialog = useRecordDialog(groupRows)

  React.useEffect(() => {
    setActivePurchaseId((current) => {
      if (current && purchases.some((purchase) => purchase.id === current)) return current
      return purchases[0]?.id ?? null
    })
  }, [purchases])

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Purchases</h1>
          <p className="text-sm text-muted-foreground">
            {view === "supplier"
              ? `${pagination.totalCount} part${pagination.totalCount === 1 ? "y" : "ies"} · ${purchases.length} bills`
              : `Showing ${purchases.length} of ${pagination.totalCount} purchases`}
          </p>
          <div className="mt-2 inline-flex rounded-md border p-0.5 text-sm" role="tablist" aria-label="Purchases view">
            {(["supplier", "bills"] as const).map((option) => (
              <Link
                key={option}
                href={viewHref(option)}
                role="tab"
                aria-selected={view === option}
                className={cn(
                  "rounded px-3 py-1",
                  view === option ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option === "supplier" ? "By party" : "All bills"}
              </Link>
            ))}
          </div>
        </div>

        {/* All stock comes in on a purchase bill (New Purchase: existing
            product or "+ New product"), so there's no separate Add Stock. */}
        <div className="flex flex-wrap items-center gap-2">
          {/* A supplier's whole list at once (any layout) as one bill. */}
          <Button asChild variant="outline">
            <Link href="/inventory/stock/supplier-sheet">Import supplier sheet</Link>
          </Button>
          <Button asChild>
            <Link href="/purchases/new">New Purchase</Link>
          </Button>
        </div>
      </div>

      {/* List + detail side by side, matching the Customers page's own
          layout — stacks on narrow viewports since there's no room for
          both. */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
        <div className="space-y-4">
          <PurchasesToolbar />

          {groups ? (
            <PurchaseSupplierGroups
              groups={groups}
              activeVendorId={activeVendorId}
              onActivate={setActiveVendorId}
              onOpen={partyDialog.open}
            />
          ) : (
            <PurchaseTable
              purchases={purchases}
              activePurchaseId={activePurchaseId}
              onActivate={setActivePurchaseId}
              onOpen={billDialog.open}
            />
          )}

          <DataTablePagination
            page={pagination.page}
            totalPages={pagination.totalPages}
            totalCount={pagination.totalCount}
            pageSize={pagination.pageSize}
            itemLabel={view === "supplier" ? "parties" : "purchases"}
            showPageSizeSelector
          />
        </div>

        {groups ? (
          <SupplierPurchasePanel group={groups.find((group) => group.vendor.id === activeVendorId) ?? null} />
        ) : (
          <PurchaseDetailPanel
            purchaseId={activePurchaseId}
            locations={locations}
          />
        )}

        <RecordDetailDialog
          {...billDialog.dialogProps}
          title="Purchase details"
          fullPageHref={billDialog.openId ? `/purchases/${billDialog.openId}` : undefined}
        >
          <PurchaseDetailPanel purchaseId={billDialog.openId} locations={locations} />
        </RecordDetailDialog>

        <RecordDetailDialog
          {...partyDialog.dialogProps}
          title="Party purchase ledger"
          fullPageHref={partyDialog.openId ? `/customers/${partyDialog.openId}` : undefined}
        >
          <SupplierPurchasePanel group={groups?.find((group) => group.vendor.id === partyDialog.openId) ?? null} />
        </RecordDetailDialog>
      </div>
    </div>
  )
}
