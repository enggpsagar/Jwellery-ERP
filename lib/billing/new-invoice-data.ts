import "server-only"

import {
  getInvoiceFormCustomers,
  getInvoiceFormStockItems,
} from "@/lib/actions/invoice-actions"
import { getBusinessSettings } from "@/lib/actions/settings-actions"
import { getSupplierOptions } from "@/lib/actions/customer-actions"
import { getLatestMetalRates } from "@/lib/actions/metal-rate-actions"
import { getFinenessMap } from "@/lib/purity-db"
import { requireStoreScope } from "@/lib/store-context"
import { getStates } from "@/lib/actions/location-actions"
import { filterDeliveryStates } from "@/lib/delivery-location"
import { getStoreLocations, getDefaultLocationId } from "@/lib/actions/store-location-actions"
import {
  getStoreMetals,
  getAllStoreMetalOrigins,
  getStoreCategories,
  getStoreStyles,
  getStoreStoneClarities,
} from "@/lib/actions/taxonomy-actions"
import { getCaratConversionRateMap } from "@/lib/actions/purity-actions"
import { getGstRates } from "@/lib/actions/gst-rate-actions"

/**
 * Everything New Invoice needs, in the shape InvoiceForm takes as props.
 * One loader for two callers that must never drift apart:
 * app/(dashboard)/billing/new/page.tsx, and the main billing PC's local copy
 * (app/api/offline/snapshot) that the offline counter will bill from.
 */
export async function loadNewInvoiceData() {
  const [customers, stockItems, suppliers, enumFineness, metalRates, businessSettings, locations, metals, origins, categories, styles, clarityRows, caratConversionRates, defaultLocationId, gstRates, states] =
    await Promise.all([
      getInvoiceFormCustomers(),
      getInvoiceFormStockItems(),
      getSupplierOptions(),
      requireStoreScope().then(getFinenessMap),
      getLatestMetalRates(),
      getBusinessSettings(),
      getStoreLocations(),
      getStoreMetals(),
      getAllStoreMetalOrigins(),
      getStoreCategories(),
      getStoreStyles(),
      getStoreStoneClarities(),
      getCaratConversionRateMap(),
      getDefaultLocationId(),
      getGstRates(),
      getStates(),
    ])

  return {
    customers,
    stockItems,
    suppliers,
    enumFineness,
    fineRates: {
      gold: metalRates.latest ? Number(metalRates.latest.gold24k) : null,
      silver: metalRates.latest?.silver != null ? Number(metalRates.latest.silver) : null,
    },
    locations,
    metals,
    origins,
    categories,
    styles,
    clarities: clarityRows.filter((row) => row.isActive).map((row) => row.name),
    styleFieldEnabled: businessSettings.styleFieldEnabled,
    caratConversionRates,
    initialLocationId: defaultLocationId ?? undefined,
    gstRates,
    defaultGstRate: businessSettings.defaultGstRate,
    hallmarkChargePerPiece: businessSettings.hallmarkChargePerPiece,
    gstScheme: businessSettings.gstScheme,
    storeState: businessSettings.state,
    storeStateCode: businessSettings.stateCode,
    showDueDate: businessSettings.showDueDate,
    states: filterDeliveryStates(states, businessSettings.allowedDeliveryStateIds),
    defaultNotes: businessSettings.invoiceNotes || undefined,
  }
}

export type NewInvoiceData = Awaited<ReturnType<typeof loadNewInvoiceData>>
