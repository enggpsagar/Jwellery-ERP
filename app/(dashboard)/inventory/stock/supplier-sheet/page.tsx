import type { Metadata } from "next"

import { getSupplierSheetSetup } from "@/lib/actions/inventory/supplier-sheet-actions"
import { getStoreLocations } from "@/lib/actions/store-location-actions"
import { SupplierSheetImport } from "@/components/inventory/stock/supplier-sheet-import"
import { PageBackHeader } from "@/components/shared/page-back-header"

export const metadata: Metadata = {
  title: "Import a supplier's sheet",
}

export const dynamic = "force-dynamic"

export default async function SupplierSheetPage() {
  const setup = await getSupplierSheetSetup().catch(() => null)
  const locations = setup ? (await getStoreLocations()).filter((location) => location.isActive) : []

  return (
    <div className="space-y-6 p-6">
      <PageBackHeader
        title="Import a supplier's sheet"
        description="Any supplier's Excel or CSV list — match its columns once, check every row, then add it as opening stock or as a purchase bill."
        backHref="/inventory/stock"
        backLabel="Back to Stock"
      />
      {setup ? (
        <SupplierSheetImport setup={setup} locations={locations.map(({ id, name, isDefault }) => ({ id, name, isDefault }))} />
      ) : (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">You do not have permission to add stock.</p>
      )}
    </div>
  )
}
