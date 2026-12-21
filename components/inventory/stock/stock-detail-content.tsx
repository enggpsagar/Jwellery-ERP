import Link from "next/link"
import { Boxes, IndianRupee, Scale, Truck } from "lucide-react"

import type { getInventoryStockById } from "@/lib/actions/inventory/stock-actions"
import { StockStatusBadge } from "@/components/inventory/shared/stock-status-badge"
import { FinishBadge } from "@/components/inventory/shared/finish-badge"
import { DetailField, DetailGrid, DetailSection } from "@/components/shared/detail-section"
import { WeightText } from "@/components/shared/weight-text"
import { formatShortDate } from "@/lib/utils"

type Stock = NonNullable<Awaited<ReturnType<typeof getInventoryStockById>>>

function formatDate(value: Date | string | null | undefined) {
  return formatShortDate(value)
}

function formatNumber(value: unknown) {
  if (value === null || value === undefined || value === "") return "-"
  return String(value)
}

/** Grams with the store's decimals (Settings > Weights). */
function formatGrams(value: unknown) {
  if (value === null || value === undefined || value === "") return "-"
  return <WeightText value={Number(value)} />
}

/**
 * The body of a stock item's detail view — Basic Information / QR code /
 * Weight Details / Pricing Details / Source & Extra Details. Shared between
 * the standalone /inventory/stock/[id] page and the inline detail pane on
 * the Stock list itself (StockDetailPanel), so the two can never drift
 * apart.
 *
 * Built on the shared DetailSection/DetailGrid/DetailField (same as
 * Customer/Vendor/User) rather than hand-rolled label/value divs — that
 * gets every blank field (Tag Number, an unset Metal Type, ...) hidden
 * entirely for free instead of showing a bare "-". Stock Code itself isn't
 * repeated here — it's already the QR card's own identifier alongside it.
 * No Active/Inactive field — that status belongs to the Product, not this
 * Stock row; availability here is read entirely off Quantity.
 *
 * The QR card is a caller-supplied slot rather than rendered inline: the
 * standalone page's QR data URL is generated server-side (via the `qrcode`
 * package against NEXTAUTH_URL), the inline panel's is a client-generated
 * twin (against window.location.origin, since a client component can't
 * read a server-only env var) — and this shared body has no reason to know
 * which.
 */
export function StockDetailContent({
  stock,
  qrCard,
  showLocation = true,
}: {
  stock: Stock
  qrCard: React.ReactNode
  /** False for a single-location (or zero-location) store — nothing to
   * distinguish, so this field has no reason to show. Defaults true so a
   * caller that hasn't been updated still shows it, matching today's
   * behavior. */
  showLocation?: boolean
}) {
  const purchase = stock.purchaseItems?.[0]?.purchase ?? null
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      <DetailSection title="Basic Information" icon={Boxes} tint="var(--chart-1)" compact>
        <DetailGrid dense>
          <DetailField label="Tag Number" value={stock.tagNumber} />
          <DetailField label="HSN Code" value={stock.hsnCode ?? stock.product?.hsnCode} />
          <DetailField
            label="Product"
            span
            value={
              stock.product ? (
                <Link href={`/inventory/products/${stock.product.id}`} className="text-primary underline-offset-4 hover:underline">
                  {stock.product.productCode} — {stock.product.name}
                </Link>
              ) : null
            }
          />
          <DetailField label="Status" value={<StockStatusBadge status={stock.status} />} />
          <DetailField label="Finish" value={<FinishBadge finish={stock.finish} />} />
          <DetailField label="Metal Type" value={stock.metalType?.name} />
          <DetailField label="Purity" value={stock.purity} />
          <DetailField label="Quantity" value={stock.quantity} />
        </DetailGrid>
      </DetailSection>

      {qrCard}

      <DetailSection title="Weight Details" icon={Scale} tint="var(--chart-3)" compact>
        <DetailGrid dense>
          <DetailField label="Gross Weight" value={formatGrams(stock.grossWeight)} />
          <DetailField label="Less Weight" value={formatGrams(stock.lessWeight)} />
          <DetailField label="Net Weight" value={formatGrams(stock.netWeight)} />
          <DetailField label="Stone Weight" value={formatGrams(stock.stoneWeight)} />
          <DetailField label="Wastage %" value={formatNumber(stock.wastagePercent)} />
        </DetailGrid>
      </DetailSection>

      {/* Same rule as the card below: no prices entered, no empty card. */}
      {[stock.purchaseRate, stock.saleRate, stock.makingCharge, stock.stoneCharge, stock.otherCharge, stock.purchaseAmount, stock.saleAmount].some(
        (value) => formatNumber(value) !== "-",
      ) && (
        <DetailSection title="Pricing Details" icon={IndianRupee} tint="var(--chart-2)" compact>
          <DetailGrid dense>
            <DetailField label="Purchase Rate" value={formatNumber(stock.purchaseRate)} />
            <DetailField label="Sale Rate" value={formatNumber(stock.saleRate)} />
            <DetailField label="Making Charge" value={formatNumber(stock.makingCharge)} />
            <DetailField label="Stone Charge" value={formatNumber(stock.stoneCharge)} />
            <DetailField label="Other Charge" value={formatNumber(stock.otherCharge)} />
            <DetailField label="Purchase Amount" value={formatNumber(stock.purchaseAmount)} />
            <DetailField label="Sale Amount" value={formatNumber(stock.saleAmount)} />
          </DetailGrid>
        </DetailSection>
      )}

      {/* Every field here is optional — hide the card when none is set. */}
      {(stock.vendorName || stock.vendorInvoiceNumber || purchase || stock.purchaseDate || (showLocation && stock.location?.name) || stock.remarks) && (
        <DetailSection title="Source / Extra Details" icon={Truck} tint="var(--chart-4)" compact>
          <DetailGrid dense>
            <DetailField label="Supplier" value={stock.vendorName} />
            <DetailField label="Supplier Invoice No." value={stock.vendorInvoiceNumber} />
            <DetailField
              label="Purchase Bill"
              value={
                purchase ? (
                  <Link href={`/purchases/${purchase.id}`} className="text-primary underline-offset-4 hover:underline">
                    {purchase.purchaseNumber}
                  </Link>
                ) : stock.status === "IN_STOCK" && stock.vendorName ? (
                  // Added via Add Stock from a supplier: turn it into a bill
                  // (owed + GST) without adding a second piece of stock.
                  <Link
                    href={`/purchases/new?fromStockId=${stock.id}`}
                    className="font-medium text-primary underline-offset-4 hover:underline"
                  >
                    Convert to purchase →
                  </Link>
                ) : null
              }
            />
            <DetailField label="Purchase Date" value={formatDate(stock.purchaseDate)} />
            {showLocation && <DetailField label="Location" value={stock.location?.name} />}
            <DetailField
              label="Remarks"
              span
              value={
                stock.remarks ? (
                  <span className="whitespace-pre-wrap">{stock.remarks}</span>
                ) : null
              }
            />
          </DetailGrid>
        </DetailSection>
      )}
    </div>
  )
}
