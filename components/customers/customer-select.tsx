"use client"

import { useEffect, useMemo, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { UserPlus } from "lucide-react"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Input } from "@/components/ui/input"
import { SelectSearchInput } from "@/components/ui/select-search-input"

/**
 * Sentinel for the "Create new customer" row. A real SelectItem rather than
 * a plain <button> inside SelectContent: Radix owns pointer handling there
 * and can swallow a bare button's click, and a button is not reachable by
 * arrow keys in the item list. Cannot collide with a customer id — cuids.
 */
const ADD_NEW_VALUE = "__add_new_customer__"

export type CustomerOption = {
  id: string
  name: string
  phone?: string | null
  customerCode?: string | null
}

const TERM_LABELS = {
  party: { singular: "party", plural: "parties" },
  supplier: { singular: "supplier", plural: "suppliers" },
} as const

type CustomerSelectProps = {
  customers: CustomerOption[]
  name?: string
  defaultValue?: string
  placeholder?: string
  onChange?: (customerId: string, customer: CustomerOption | undefined) => void
  /** Fires right before navigating to "Add New" — e.g. to stash an
   * in-progress draft, same purpose as the old VendorSelect's own prop. */
  onBeforeAddNew?: () => void
  /** Replaces the navigation to /customers/new — the offline counter adds a
   * walk-in on the PC instead (offline phase 3). */
  onAddNew?: () => void
  /** Purely a copy choice ("Select a party" vs "Select a supplier" etc.) —
   * every context reads from the same underlying Customer/Party table
   * either way. Defaults to "party" (Sales/Billing/Draft Orders/
   * Quotations); Purchases/Payment Out pass "supplier". */
  termLabel?: keyof typeof TERM_LABELS
}

/**
 * Client-side searchable customer picker, mirrors VendorSelect and
 * ProductSelect. Renders a hidden <input name="..."> so it drops straight
 * into a server-action form.
 *
 * "Create new customer" navigates to /customers/new rather than opening a
 * dialog. A modal launched from inside a dropdown is fragile on touch — the
 * dropdown's own overlay and the dialog's fight over focus and pointer
 * events — and it was the reason adding a customer mid-sale did not work on
 * a phone. The page returns here with `newCustomerId` set, which is picked
 * up below, so the flow is unbroken.
 */
export function CustomerSelect({
  customers,
  name = "customerId",
  defaultValue,
  placeholder,
  onChange,
  onBeforeAddNew,
  onAddNew,
  termLabel = "party",
}: CustomerSelectProps) {
  const { singular: termSingular, plural: termPlural } = TERM_LABELS[termLabel]
  const resolvedPlaceholder = placeholder ?? `Select a ${termSingular}`
  const [search, setSearch] = useState("")
  const [selected, setSelected] = useState(defaultValue ?? "")
  const [selectOpen, setSelectOpen] = useState(false)
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()

  // Come back to exactly where we were — including the query, which on the
  // quick-sale screen carries the scan token the page cannot work without.
  const addNewHref = useMemo(() => {
    const query = searchParams.toString()
    const here = query ? `${pathname}?${query}` : pathname
    return `/customers/new?returnTo=${encodeURIComponent(here)}`
  }, [pathname, searchParams])

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return customers

    return customers.filter(
      (customer) =>
        customer.name.toLowerCase().includes(query) ||
        (customer.phone ?? "").toLowerCase().includes(query) ||
        (customer.customerCode ?? "").toLowerCase().includes(query),
    )
  }, [customers, search])

  function selectCustomer(customer: CustomerOption) {
    setSelected(customer.id)
    onChange?.(customer.id, customer)
  }

  // Returning from /customers/new: pick up the customer that was just
  // created. The list has already been refetched by then, so it is present.
  const newCustomerId = searchParams.get("newCustomerId")

  useEffect(() => {
    if (!newCustomerId) return

    const created = customers.find((customer) => customer.id === newCustomerId)
    if (!created) return

    setSelected(created.id)
    onChange?.(created.id, created)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newCustomerId, customers])

  return (
    <div className="space-y-2">
      <input type="hidden" name={name} value={selected} />

      <Select
        value={selected}
        open={selectOpen}
        onOpenChange={setSelectOpen}
        onValueChange={(value) => {
          if (value === ADD_NEW_VALUE) {
            // Not a selection — leave `selected` alone so coming back without
            // creating anything keeps whatever was already chosen.
            setSelectOpen(false)
            if (onAddNew) {
              onAddNew()
              return
            }
            onBeforeAddNew?.()
            router.push(addNewHref)
            return
          }

          setSelected(value)
          onChange?.(value, customers.find((customer) => customer.id === value))
        }}
      >
        <SelectTrigger className="h-11 w-full">
          <SelectValue placeholder={resolvedPlaceholder} />
        </SelectTrigger>

        {/* popper — see ProductSelect: item-aligned lost its anchor when the
            search filtered out the selected row. */}
        <SelectContent position="popper" className="min-w-(--radix-select-trigger-width)">
          <div className="p-2">
            <SelectSearchInput
              placeholder="Search by name or phone..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}            />
          </div>

          {filtered.length === 0 ? (
            <div className="px-3 py-2 text-sm text-muted-foreground">
              No {termPlural} found{search ? ` for "${search}"` : ""}
            </div>
          ) : (
            filtered.map((customer) => (
              <SelectItem key={customer.id} value={customer.id}>
                {customer.name}{" "}
                {customer.phone ? (
                  <span className="text-muted-foreground">({customer.phone})</span>
                ) : null}
              </SelectItem>
            ))
          )}

          {/* Outside the empty/non-empty branch above, so it is offered even
              when the store has no customers at all. */}
          <div className="my-1 border-t" />
          <SelectItem value={ADD_NEW_VALUE} className="font-medium text-primary">
            <UserPlus className="mr-1 h-4 w-4" />
            Create new {termSingular}
          </SelectItem>
        </SelectContent>
      </Select>

      {/*
        A store with no customers at all can't discover the "Create new
        customer" item above: it only exists once the dropdown is open, at
        the bottom of an otherwise empty list. On a brand new store — which
        is exactly when you must create a customer before you can bill
        anyone — the way forward has to be visible without opening
        anything. Keyed off the full list, not `filtered`, so it appears
        only for a genuinely empty store rather than every no-match search.
      */}
      {customers.length === 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-dashed px-3 py-2">
          <span className="text-sm text-muted-foreground">
            No {termPlural} yet.
          </span>
          <button
            type="button"
            onClick={() => {
              if (onAddNew) {
                onAddNew()
                return
              }
              onBeforeAddNew?.()
              router.push(addNewHref)
            }}
            className="inline-flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            <UserPlus className="h-3.5 w-3.5" />
            Add your first {termSingular}
          </button>
        </div>
      )}

    </div>
  )
}
