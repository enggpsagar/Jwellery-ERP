import type { Metadata } from "next"
import { UserRole } from "@prisma/client"
import { redirect } from "next/navigation"

import { getEffectiveAccess, requireStoreScope } from "@/lib/store-context"
import { getOfflineBillingDevice } from "@/lib/actions/offline-device-actions"

import { SettingsTabs } from "@/components/settings/settings-tabs"
import { OfflineBillingSettings } from "@/components/settings/offline-billing-settings"
import { PageBackHeader } from "@/components/shared/page-back-header"

export const metadata: Metadata = {
  title: "Offline billing",
}

export default async function OfflineBillingSettingsPage() {
  // Store Owner, or a Super Admin setting up the store's counter PC.
  const access = await getEffectiveAccess()
  if (!access || (access.role !== UserRole.ADMIN && access.role !== UserRole.SUPER_ADMIN)) redirect("/dashboard")

  const [storeId, device] = await Promise.all([requireStoreScope(), getOfflineBillingDevice()])

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-6">
      <PageBackHeader
        title="Offline billing"
        description="Choose the PC that keeps working at the counter when the internet is down."
        backHref="/dashboard"
        backLabel="Back to Dashboard"
      />

      <SettingsTabs active="offline" role={access.role} />

      <OfflineBillingSettings storeId={storeId} device={device} />
    </div>
  )
}
