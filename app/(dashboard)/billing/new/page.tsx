import type { Metadata } from "next"

import { loadNewInvoiceData } from "@/lib/billing/new-invoice-data"
import { resolveBackLink } from "@/lib/safe-return-to"

import { InvoiceForm } from "@/components/billing/invoice-form"
import { ResetFormWrapper } from "@/components/shared/reset-form-wrapper"

export const metadata: Metadata = {
  title: "New Invoice",
}

type Props = {
  searchParams?: Promise<{ customerId?: string; from?: string }>
}

export default async function NewInvoicePage({ searchParams }: Props) {
  const params = await searchParams
  const data = await loadNewInvoiceData()
  const customers = data.customers

  // Arriving from a customer's own Sale action (see CustomerRowActions) —
  // that customer is already selected, so there's no reason to make the
  // user pick them again here. Only line items are still needed.
  const initialCustomerId = params?.customerId
    ? customers.find((c) => c.id === params.customerId)?.id
    : undefined

  const backTo = resolveBackLink(params?.from, {
    href: "/billing",
    label: "Back to Billing",
  })

  return (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6 p-6">
      <ResetFormWrapper
        requireConfirm
        header={{
          title: "New Invoice",
          description: "Bill a party for jewellery items.",
          backHref: backTo.href,
          backLabel: backTo.label,
        }}
      >
        <InvoiceForm
          {...data}
          initialCustomerId={initialCustomerId}
        />
      </ResetFormWrapper>
    </div>
  )
}
