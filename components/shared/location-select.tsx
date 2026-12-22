"use client"

import { useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { Plus } from "lucide-react"
import { UserRole } from "@prisma/client"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Input } from "@/components/ui/input"
import { SelectSearchInput } from "@/components/ui/select-search-input"
import { getCurrentUserRole } from "@/lib/actions/store-location-actions"

const UNRESTRICTED_ROLES: readonly UserRole[] = [UserRole.ADMIN, UserRole.SUPER_ADMIN]

/**
 * Sentinel value for the "Add New Location" row — mirrors ProductSelect's
 * ADD_NEW_VALUE convention. Cannot collide with a real StoreLocation id
 * (those are cuids) or with the "clear selection" sentinel below.
 */
const ADD_NEW_VALUE = "__add_new_location__"
const NONE_VALUE = "__none__"

export type LocationOption = {
  id: string
  name: string
}

/**
 * Mirrors LocationSelect's own collapse condition (see below) so a caller's
 * own <Label>Location</Label> — rendered *outside* this component, next to
 * it — can hide in sync instead of being left floating over an invisible
 * hidden input. Pass the same `locations.length` each caller already checks.
 */
export function useShowLocationField(locationCount: number): boolean {
  const [role, setRole] = useState<UserRole | null>(null)

  useEffect(() => {
    let cancelled = false
    // No connection (the offline counter) or a dropped request: the role
    // stays unknown, same as before the reply arrives.
    getCurrentUserRole()
      .then((value) => {
        if (!cancelled) setRole(value)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  return locationCount > 1 && !(role && UNRESTRICTED_ROLES.includes(role))
}

type LocationSelectProps = {
  locations: LocationOption[]
  /** Omit when the caller manages the selected value itself (e.g. one row
   * of a larger array-of-objects form state) and doesn't want a duplicate
   * hidden input competing with its own submission wiring. */
  name?: string
  defaultValue?: string
  placeholder?: string
  onChange?: (locationId: string) => void
  /** Overrides the trigger's own default sizing (h-11 w-full) — most
   * callers sit in a form of similarly-tall fields and want the default,
   * but one placed alongside plain Inputs (h-8) needs to match them. */
  triggerClassName?: string
}

/**
 * Location picker used everywhere a form records where a stock/transaction
 * happened. Always offers "+ Add Location" at the bottom (same as
 * ProductSelect's "Add New Product") — most useful exactly when the list is
 * empty for the current store, but kept unconditional so it's consistently
 * available rather than only appearing on the empty state.
 */
export function LocationSelect({
  locations,
  name,
  defaultValue,
  placeholder = "Select location",
  onChange,
  triggerClassName = "h-11 w-full",
}: LocationSelectProps) {
  const router = useRouter()
  const [selected, setSelected] = useState(defaultValue ?? "")
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [role, setRole] = useState<UserRole | null>(null)

  useEffect(() => {
    let cancelled = false
    // No connection (the offline counter) or a dropped request: the role
    // stays unknown, same as before the reply arrives.
    getCurrentUserRole()
      .then((value) => {
        if (!cancelled) setRole(value)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const filteredLocations = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return locations
    return locations.filter((location) => location.name.toLowerCase().includes(query))
  }, [locations, search])

  // A store with 0 or 1 locations has nothing meaningful to pick — every
  // caller's own Label/helper text around this component is expected to
  // hide itself too (see each usage's own `locations.length > 1` guard),
  // but this still has to render *something* so the sole location's id
  // (there's always exactly one from registration onward, per
  // store-registration-actions.ts) keeps submitting via `name` exactly as
  // it did when a human picked it from the dropdown. After the hooks above,
  // not before — an early return can't skip a hook call on some renders
  // and not others.
  //
  // Store Owner (ADMIN) / Super Admin collapse the same way: they have
  // unrestricted access to every location already (see
  // lib/location-scope.ts), so picking one restricts nothing for them —
  // it's just an extra click. Files under the store's default location
  // instead (getDefaultLocationId, passed in as `defaultValue` by every
  // caller that has one) rather than an arbitrary first location.
  if (locations.length <= 1 || (role && UNRESTRICTED_ROLES.includes(role))) {
    const soleLocationId = defaultValue || locations[0]?.id || ""
    return name ? <input type="hidden" name={name} value={soleLocationId} /> : null
  }

  return (
    <div className="space-y-2">
      {name && <input type="hidden" name={name} value={selected} />}

      <Select
        value={selected || NONE_VALUE}
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setSearch("")
        }}
        onValueChange={(value) => {
          if (value === ADD_NEW_VALUE) {
            setOpen(false)
            router.push("/settings/locations")
            return
          }

          const next = value === NONE_VALUE ? "" : value
          setSelected(next)
          onChange?.(next)
        }}
      >
        <SelectTrigger className={triggerClassName}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>

        <SelectContent>
          {locations.length > 3 && (
            <div className="p-2">
              <SelectSearchInput
                placeholder="Search locations..."
                value={search}
                onChange={(event) => setSearch(event.target.value)}              />
            </div>
          )}

          <SelectItem value={NONE_VALUE}>None</SelectItem>

          {filteredLocations.length === 0 ? (
            <div className="px-3 py-2 text-sm text-muted-foreground">
              No locations found{search ? ` for "${search}"` : ""}
            </div>
          ) : (
            filteredLocations.map((location) => (
              <SelectItem key={location.id} value={location.id}>
                {location.name}
              </SelectItem>
            ))
          )}

          <div className="my-1 border-t" />
          <SelectItem value={ADD_NEW_VALUE} className="font-medium text-primary">
            <Plus className="mr-1 h-4 w-4" />
            Add Location
          </SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}
