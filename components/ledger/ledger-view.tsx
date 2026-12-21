"use client"

import { useWeightFormat } from "@/components/providers/weight-settings-provider"
import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import {
  ArrowRightLeft,
  ArrowDownCircle,
  ArrowUpCircle,
  Search,
  X,
  ArrowDownLeft,
  ArrowUpRight,
  Receipt,
} from "lucide-react"

import type { LedgerEntryRow, LedgerTotals } from "@/lib/actions/ledger-actions"
import { classifyMetalName, formatUnitValue } from "@/lib/business-units"
import type { WeightFormat } from "@/lib/weight-calc"
import { cn } from "@/lib/utils"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DateRangePicker, type DateRangeValue } from "@/components/ui/date-range-picker"
import { LedgerDetailDrawer } from "@/components/ledger/ledger-detail-drawer"
import { ExportMenu } from "@/components/shared/export-menu"
import { ledgerEntryMatches, ledgerExportHref } from "@/lib/ledger-filters"

function formatCurrency(value: number, withSign = false) {
  const abs = Math.abs(value)
  const formatted = `₹${abs.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
  if (withSign) return `${value >= 0 ? "+" : "-"}${formatted}`
  return formatted
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: "Cash",
  UPI: "UPI",
  NET_BANKING: "Net Banking",
  CHEQUE: "Cheque",
  CARD: "Card",
  OTHER: "Other",
}

/** Gold/silver entries are settled by weight and Diamond by carats, not
 * rupees — show the weight/carat quantity instead of ₹ for those rows.
 * metalWeight is already the fine (pure 24K/999) figure — see
 * getLedgerEntries. */
function formatEntryValue(entry: LedgerEntryRow, wf: WeightFormat) {
  const family = classifyMetalName(entry.metalType)

  if ((family === "GOLD" || family === "SILVER") && entry.metalWeight != null) {
    return `${wf.gramsLocale(Math.abs(entry.metalWeight))} g fine`
  }

  if (family === "DIAMOND" && entry.caratWeight != null) {
    return `${wf.caratsLocale(Math.abs(entry.caratWeight))} ct`
  }

  return formatCurrency(entry.amount)
}

/** A stock adjustment of metal only (Add Stock / stock import: no money,
 * a weight) — "Debit" there just means metal came into the store, which
 * read like a loss in red, so it says "Metal in" / "Metal out". Only
 * ADJUSTMENT: on a karigar issue Debit means the karigar now holds the
 * metal (it went out), so a general Debit = in rule would be wrong. */
function isMetalOnly(entry: LedgerEntryRow) {
  return (
    entry.sourceType === "ADJUSTMENT" &&
    !entry.amount &&
    (entry.metalWeight != null || entry.caratWeight != null)
  )
}

const pageSizeOptions = [10, 20, 50, 100]

type LedgerViewProps = {
  entries: LedgerEntryRow[]
  totals: LedgerTotals
}

/**
 * Debit and credit are a polarity, not a status, so they get opposing poles
 * rather than good/bad colours. Gold-unit tiles keep the same poles: the unit
 * is carried by its own chip, so colour never has to encode both at once.
 */
const POLARITY_RAIL: Record<"debit" | "credit" | "net", string> = {
  debit: "border-l-destructive/70",
  credit: "border-l-emerald-500/70",
  net: "border-l-primary/60",
}

const POLARITY_TEXT: Record<"debit" | "credit" | "net", string> = {
  debit: "text-destructive",
  credit: "text-emerald-700 dark:text-emerald-400",
  net: "text-foreground",
}

export function LedgerView({ entries, totals }: LedgerViewProps) {
  const wf = useWeightFormat()
  const [search, setSearch] = useState("")
  const [dateRange, setDateRange] = useState<DateRangeValue>({ from: "", to: "" })
  const [account, setAccount] = useState("all")
  const [txnType, setTxnType] = useState("all")
  const [selected, setSelected] = useState<LedgerEntryRow | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  const accounts = useMemo(
    () => Array.from(new Set(entries.map((e) => e.account).filter((a) => a !== "—"))).sort(),
    [entries],
  )

  const types = useMemo(
    () => Array.from(new Set(entries.map((e) => e.sourceLabel))).sort(),
    [entries],
  )

  // One set of filters for the table and the export link, applied by the
  // same ledgerEntryMatches the export route uses — so the file holds every
  // matching entry, not just the page's latest-500 window.
  const filters = useMemo(
    () => ({
      account: account !== "all" ? account : undefined,
      type: txnType !== "all" ? txnType : undefined,
      dateFrom: dateRange.from || undefined,
      dateTo: dateRange.to || undefined,
      search: search || undefined,
    }),
    [account, txnType, dateRange, search],
  )

  const filtered = useMemo(
    () => entries.filter((entry) => ledgerEntryMatches(entry, filters)),
    [entries, filters],
  )

  const hasFilters =
    account !== "all" || txnType !== "all" || search.length > 0 || Boolean(dateRange.from || dateRange.to)

  useEffect(() => {
    setPage(1)
  }, [account, txnType, dateRange, search, pageSize])

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const paginated = filtered.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  )
  const rangeStart = filtered.length === 0 ? 0 : (currentPage - 1) * pageSize + 1
  const rangeEnd = Math.min(currentPage * pageSize, filtered.length)

  function clearFilters() {
    setAccount("all")
    setTxnType("all")
    setSearch("")
    setDateRange({ from: "", to: "" })
  }

  function openEntry(entry: LedgerEntryRow) {
    setSelected(entry)
    setDrawerOpen(true)
  }

  // Delegates to the shared formatUnitValue (grams for a plain metal, carats
  // for a gemstone unit — driven by the unit's own isGemstone flag) rather
  // than reimplementing the carat special-case locally.
  const formatUnitTotal = (unit: LedgerTotals["unitTotals"][number], value: number) =>
    formatUnitValue({ value: unit.unit, isGemstone: unit.isGemstone }, value, wf)

  const summaryCards = [
    ...(totals.moneyActive
      ? [
          // Sub-labels were "Amount owed by parties"/"Payments received" —
          // read naturally as a net customer-receivables figure, but
          // totals.totalDebit/totalCredit (getLedgerTotals) sum DEBIT/CREDIT
          // across every account type (customer, vendor, AND karigar), each
          // with its own opposite sign convention. A vendor Payment Out is a
          // DEBIT here (money paid OUT), not an "amount owed by a party" —
          // so the old sub-label overclaimed a meaning the number doesn't
          // actually have. See Customer/Vendor Outstanding for the real
          // per-account receivable/payable figures.
          {
            label: "Total Debit",
            value: formatCurrency(totals.totalDebit),
            rawValue: totals.totalDebit,
            sub: "Debit entries — all accounts",
            icon: ArrowUpCircle,
            accent: "text-destructive bg-destructive/10",
            polarity: "debit" as const,
          },
          {
            label: "Total Credit",
            value: formatCurrency(totals.totalCredit),
            rawValue: totals.totalCredit,
            sub: "Credit entries — all accounts",
            icon: ArrowDownCircle,
            accent: "text-emerald-600 bg-emerald-50",
            polarity: "credit" as const,
          },
        ]
      : []),
    ...totals.unitTotals.flatMap((unit) => [
      {
        label: `${unit.label} Debit`,
        value: formatUnitTotal(unit, unit.debit),
        rawValue: unit.debit,
        sub: `Owed in ${unit.label.toLowerCase()}`,
        icon: ArrowUpCircle,
        accent: "text-destructive bg-destructive/10",
        polarity: "debit" as const,
        unit: unit.label,
      },
      {
        label: `${unit.label} Credit`,
        value: formatUnitTotal(unit, unit.credit),
        rawValue: unit.credit,
        sub: `Received in ${unit.label.toLowerCase()}`,
        icon: ArrowDownCircle,
        accent: "text-emerald-600 bg-emerald-50",
        polarity: "credit" as const,
        unit: unit.label,
      },
    ]),
    {
      label: "Today's Transactions",
      value: String(totals.todayCount),
      rawValue: totals.todayCount,
      sub: "Recorded today",
      icon: ArrowRightLeft,
      accent: "text-primary bg-primary/10",
      polarity: "net" as const,
    },
    // Every card above with nothing to show (a metal never traded in, no
    // activity of a given kind at all) is dropped rather than cluttering the
    // row with a wall of "0 g"/"₹0" cards — a store only dealing in cash
    // (no configured metal units ever moved) no longer shows four empty
    // Gold/Silver/Platinum/Diamond cards side by side.
  ].filter((card) => card.rawValue !== 0)

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {summaryCards.map((card) => (
          <Card
            key={card.label}
            className={cn(
              // Polarity as a rail, so Debit and Credit are separable at a
              // glance rather than only by reading the label or the small
              // icon. Two encodings carry it — rail plus tinted numeral —
              // and the label still names it, so neither rests on colour.
              "relative overflow-hidden border-l-[3px]",
              POLARITY_RAIL[card.polarity],
            )}
          >
            <CardHeader className="flex flex-row items-start justify-between gap-2">
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex items-center gap-2">
                  <CardDescription className="truncate">
                    {card.label}
                  </CardDescription>
                  {/* Which metal, independent of polarity — "Gold Debit" and
                      "Silver Debit" share a rail colour, so the unit needs
                      its own mark. */}
                  {"unit" in card && card.unit ? (
                    <span className="shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                      {card.unit}
                    </span>
                  ) : null}
                </div>
                <CardTitle
                  className={cn(
                    // font-sans overrides CardTitle's own font-heading
                    // (a serif display face, right for an actual heading but
                    // hard to read as digits) — these numbers are data, not
                    // a heading, and need to read plainly at a glance.
                    "font-sans text-2xl tabular-nums",
                    POLARITY_TEXT[card.polarity],
                  )}
                >
                  {card.value}
                </CardTitle>
              </div>
              <div
                className={cn(
                  "flex size-10 items-center justify-center rounded-lg",
                  card.accent,
                )}
              >
                <card.icon className="size-5" />
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground">{card.sub}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="gap-4 border-b">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex flex-col gap-1">
              <CardTitle>Ledger Entries</CardTitle>
              <CardDescription>
                Money movement across all party and artisan accounts.
              </CardDescription>
            </div>
            <ExportMenu href={ledgerExportHref(filters)} label="Export" iconOnly />
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative flex-1 lg:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search accounts, invoices, notes..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-9 pl-9"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <DateRangePicker
                value={dateRange}
                onChange={setDateRange}
                placeholder="Date range"
                className="w-[220px]"
              />

              <Select value={account} onValueChange={setAccount}>
                <SelectTrigger className="h-9 w-[170px]">
                  <SelectValue placeholder="Account" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">All accounts</SelectItem>
                    {accounts.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>

              <Select value={txnType} onValueChange={setTxnType}>
                <SelectTrigger className="h-9 w-[150px]">
                  <SelectValue placeholder="Type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">All types</SelectItem>
                    {types.map((t) => (
                      <SelectItem key={t} value={t}>
                        {t}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>

              {hasFilters ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={clearFilters}
                  className="text-muted-foreground"
                >
                  <X data-icon="inline-start" />
                  Clear
                </Button>
              ) : null}
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-6">Date</TableHead>
                <TableHead>Account</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Debit</TableHead>
                <TableHead className="text-right">Credit</TableHead>
                <TableHead>Invoice</TableHead>
                <TableHead className="hidden md:table-cell">Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginated.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="h-32 text-center text-muted-foreground"
                  >
                    No ledger entries match your filters.
                  </TableCell>
                </TableRow>
              ) : (
                paginated.map((entry) => (
                  <TableRow
                    key={entry.id}
                    onClick={() => openEntry(entry)}
                    className="cursor-pointer"
                  >
                    <TableCell className="pl-6 whitespace-nowrap text-sm text-muted-foreground">
                      {entry.date}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2.5">
                        <Avatar className="size-7">
                          <AvatarFallback className="bg-accent text-accent-foreground text-xs">
                            {entry.accountInitials || "—"}
                          </AvatarFallback>
                        </Avatar>
                        <div className="flex flex-col">
                          <span className="flex items-center gap-1.5 text-sm font-medium leading-tight">
                            {entry.account}
                            {/* Party vs Supplier vs Artisan — see
                                accountType's own doc comment in
                                ledger-actions.ts. Same underlying Party
                                record can be both a Party and a Supplier,
                                so this says which side of it this specific
                                entry belongs to. */}
                            {entry.accountType ? (
                              <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">
                                {entry.accountType}
                              </Badge>
                            ) : null}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {entry.sourceLabel}
                          </span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-0.5">
                        <Badge
                          variant="outline"
                          className={cn(
                            "w-fit font-normal",
                            isMetalOnly(entry)
                              ? "border-amber-300 bg-amber-50 text-amber-800"
                              : entry.type === "CREDIT"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : "border-destructive/30 bg-destructive/10 text-destructive",
                          )}
                          title={entry.type === "CREDIT" ? "Credit" : "Debit"}
                        >
                          {isMetalOnly(entry)
                            ? entry.type === "CREDIT"
                              ? "Metal out"
                              : "Metal in"
                            : entry.type === "CREDIT"
                              ? "Credit"
                              : "Debit"}
                        </Badge>
                        {entry.paymentMethod ? (
                          <span className="text-xs text-muted-foreground">
                            {PAYMENT_METHOD_LABELS[entry.paymentMethod] ?? entry.paymentMethod}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {entry.type === "DEBIT" ? (
                        <span className="inline-flex items-center gap-1 text-destructive">
                          <ArrowUpRight className="size-3.5" />
                          {formatEntryValue(entry, wf)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {entry.type === "CREDIT" ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600">
                          <ArrowDownLeft className="size-3.5" />
                          {formatEntryValue(entry, wf)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      {entry.invoiceId && entry.invoiceNumber ? (
                        <Link
                          href={`/billing/${entry.invoiceId}`}
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
                        >
                          <Receipt className="size-3.5" />
                          {entry.invoiceNumber}
                        </Link>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="hidden max-w-[260px] md:table-cell">
                      <span className="block truncate text-sm text-muted-foreground">
                        {entry.description}
                      </span>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>

        {filtered.length > 0 && (
          <div className="flex flex-col gap-3 border-t px-4 py-3 text-sm md:flex-row md:items-center md:justify-between">
            <p className="text-muted-foreground">
              Showing <span className="font-medium text-foreground">{rangeStart}</span> to{" "}
              <span className="font-medium text-foreground">{rangeEnd}</span> of{" "}
              <span className="font-medium text-foreground">{filtered.length}</span> entries
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Show per page</span>
                <Select
                  value={String(pageSize)}
                  onValueChange={(v) => setPageSize(Number(v))}
                >
                  <SelectTrigger className="h-8 w-[80px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {pageSizeOptions.map((size) => (
                        <SelectItem key={size} value={String(size)}>
                          {size}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>

              <Button
                variant="outline"
                size="sm"
                disabled={currentPage <= 1}
                onClick={() => setPage(currentPage - 1)}
              >
                Previous
              </Button>

              <span className="px-2 text-muted-foreground">
                Page {currentPage} of {totalPages}
              </span>

              <Button
                variant="outline"
                size="sm"
                disabled={currentPage >= totalPages}
                onClick={() => setPage(currentPage + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      <LedgerDetailDrawer
        entry={selected}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
      />
    </>
  )
}
