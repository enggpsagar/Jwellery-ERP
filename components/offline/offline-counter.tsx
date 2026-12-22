"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Gem, Search, Users, WifiOff, Wifi, TrendingUp, AlertTriangle, Receipt, ListChecks } from "lucide-react"

import { useConnectionStatus } from "@/lib/offline/connection"
import {
  getDeviceKey,
  getLastStoreId,
  getQueue,
  getSent,
  getSnapshot,
  storesWithQueuedBills,
  type OfflineBill,
  type OfflineSnapshot,
  type SentBill,
} from "@/lib/offline/offline-store"
import { offlineBillingBlock } from "@/lib/offline/offline-invoice"
import { syncQueue } from "@/lib/offline/offline-sync"
import { useMainPcHeartbeat } from "@/components/offline/use-main-pc-heartbeat"
import {
  OfflineBillsList,
  OfflineNewBill,
  OfflinePrintView,
  clearReprintFlag,
} from "@/components/offline/offline-billing"
import { stockSaleRate } from "@/lib/inventory/stock-pick-rates"
import { stockIdFromScan } from "@/components/shared/webcam-qr-scanner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

/** A copy older than this gets a warning: rates and stock may have moved. */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000
const MAX_ROWS = 50

type Tab = "bill" | "bills" | "stock" | "parties" | "rates"

type StockRow = OfflineSnapshot["invoice"]["stockItems"][number] & {
  productCode?: string | null
  hsnCode?: string | null
  purityLabel?: string | null
  productPurityLabel?: string | null
  grossWeight?: number | null
  netWeight?: number | null
  stoneWeight?: number | null
  caratWeight?: number | null
  makingCharge?: number | null
  makingChargeType?: "FIXED" | "PERCENTAGE"
  defaultMakingCharge?: number | null
  defaultMakingChargeType?: "FIXED" | "PERCENTAGE"
  metalType?: { id: string; name: string } | null
}

type MetalRow = { id: string; name: string; sellingPrice?: number | null }

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 })
const grams = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 })

function formatWhen(iso: string) {
  const date = new Date(iso)
  return date.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
}

function weight(value: number | null | undefined) {
  return value != null && value > 0 ? `${grams.format(value)} g` : "—"
}

function making(row: StockRow) {
  const own = row.makingCharge != null && row.makingCharge > 0
  const value = own ? row.makingCharge : row.defaultMakingCharge
  const type = own ? row.makingChargeType : row.defaultMakingChargeType
  if (!value) return "—"
  return type === "PERCENTAGE" ? `${value}%` : inr.format(value)
}

/**
 * The main billing PC's offline counter: billing offline (phase 3) with the
 * normal invoice form, the bills made offline and their sending, and
 * look-ups — stock by scan or search, parties, today's rates — all from the
 * PC's local copy.
 */
export function OfflineCounter() {
  const status = useConnectionStatus()
  const [loading, setLoading] = useState(true)
  const [snapshot, setSnapshot] = useState<OfflineSnapshot | null>(null)
  const [storeId, setStoreId] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>("bill")
  const [queue, setQueue] = useState<OfflineBill[]>([])
  const [sent, setSent] = useState<SentBill[]>([])
  const [block, setBlock] = useState<string | null>("…")
  const [printing, setPrinting] = useState<OfflineBill | null>(null)
  const [syncMessage, setSyncMessage] = useState<string | null>(null)
  const [orphanQueues, setOrphanQueues] = useState(0)
  const heartbeat = useMainPcHeartbeat(storeId, Boolean(snapshot))

  const reloadBills = useCallback(async () => {
    if (!storeId) return
    const [nextQueue, nextSent, nextBlock] = await Promise.all([
      getQueue(storeId),
      getSent(storeId),
      offlineBillingBlock(storeId),
    ])
    setQueue(nextQueue)
    setSent(nextSent)
    setBlock(nextBlock)
  }, [storeId])

  // Re-read after every check-in / send, and every few seconds for the
  // "wait before the first offline bill" countdown.
  useEffect(() => {
    void reloadBills()
  }, [reloadBills, heartbeat.lastCheckInAt, heartbeat.pending, heartbeat.sending])
  useEffect(() => {
    const timer = window.setInterval(() => void reloadBills(), 5000)
    return () => window.clearInterval(timer)
  }, [reloadBills])
  useEffect(() => {
    const stopped = heartbeat.lastSync?.stopped
    if (heartbeat.lastSync) {
      setSyncMessage(
        stopped && stopped.reason !== "OFFLINE"
          ? stopped.message
          : heartbeat.lastSync.sent
            ? `${heartbeat.lastSync.sent} bill${heartbeat.lastSync.sent === 1 ? "" : "s"} sent.${heartbeat.lastSync.renumbered ? " Some numbers changed — reprint those bills." : ""}`
            : null,
      )
    }
  }, [heartbeat.lastSync])

  const sendNow = async () => {
    if (!storeId) return
    const result = await syncQueue(storeId)
    setSyncMessage(
      result.stopped
        ? result.stopped.message
        : `${result.sent} bill${result.sent === 1 ? "" : "s"} sent.${result.renumbered ? " Some numbers changed — reprint those bills." : ""}`,
    )
    await heartbeat.pulse()
    await reloadBills()
  }
  const [query, setQuery] = useState("")
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const lastStore = await getLastStoreId()
      const key = lastStore ? await getDeviceKey(lastStore) : null
      const copy = lastStore && key ? await getSnapshot(lastStore) : null
      const waitingStores = copy ? [] : await storesWithQueuedBills()
      let waiting = 0
      for (const id of waitingStores) waiting += (await getQueue(id)).length
      const asked = new URLSearchParams(window.location.search).get("tab")
      if (!cancelled) {
        setSnapshot(copy)
        setStoreId(copy ? lastStore : null)
        setOrphanQueues(waiting)
        if (asked === "bills" || asked === "stock" || asked === "parties" || asked === "rates") setTab(asked)
        setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!loading) searchRef.current?.focus()
  }, [loading, tab])

  const stock = (snapshot?.invoice.stockItems ?? []) as StockRow[]
  const metals = (snapshot?.invoice.metals ?? []) as MetalRow[]
  const fineRates = (snapshot?.invoice.fineRates ?? { gold: null, silver: null }) as { gold: number | null; silver: number | null }
  const parties = snapshot?.invoice.customers ?? []

  const rateFor = (row: StockRow) => {
    try {
      return stockSaleRate(
        row as unknown as Parameters<typeof stockSaleRate>[0],
        metals.find((metal) => metal.id === row.metalType?.id),
        fineRates,
      )
    } catch {
      return 0
    }
  }

  const q = query.trim().toLowerCase()
  const stockMatches = useMemo(() => {
    if (!q) return stock.slice(0, MAX_ROWS)
    return stock
      .filter((row) =>
        [row.stockCode, row.productName, row.productCode, row.hsnCode, row.purityLabel, row.metalType?.name]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(q)),
      )
      .slice(0, MAX_ROWS)
  }, [stock, q])

  const partyMatches = useMemo(() => {
    if (!q) return parties.slice(0, MAX_ROWS)
    const digits = q.replace(/\D/g, "")
    return parties
      .filter(
        (party) =>
          party.name.toLowerCase().includes(q) ||
          (party.customerCode ?? "").toLowerCase().includes(q) ||
          (digits.length >= 3 && (party.phone ?? "").replace(/\D/g, "").includes(digits)),
      )
      .slice(0, MAX_ROWS)
  }, [parties, q])

  /** A scanner types the tag's text and Enter — jump straight to that piece. */
  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || tab !== "stock") return
    event.preventDefault()
    const id = stockIdFromScan(query)
    const hit =
      (id && stock.find((row) => row.id === id)) ||
      stock.find((row) => row.stockCode.toLowerCase() === q)
    if (hit) {
      setSelectedId(hit.id)
      setQuery(hit.stockCode)
    } else if (stockMatches.length === 1) {
      setSelectedId(stockMatches[0].id)
    }
  }

  if (loading) {
    return <main className="p-6 text-sm text-muted-foreground">Opening the offline counter…</main>
  }

  if (!snapshot && orphanQueues > 0) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-amber-100">
          <AlertTriangle className="size-6 text-amber-700" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-semibold">{orphanQueues} bill{orphanQueues === 1 ? "" : "s"} made offline still on this PC</h1>
        <p className="text-sm text-muted-foreground">
          They are kept safely here. Sign in on this PC, with the internet on, and they are sent to your books
          automatically.
        </p>
        {status === "online" ? (
          <Button asChild>
            <a href="/login">Sign in</a>
          </Button>
        ) : null}
      </main>
    )
  }

  if (!snapshot) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-amber-100">
          <WifiOff className="size-6 text-amber-700" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-semibold">This PC isn&apos;t set up for offline use</h1>
        <p className="text-sm text-muted-foreground">
          Only the store&apos;s main billing PC keeps a copy of stock, parties and rates for when
          the internet is down. The Store Owner sets it up in Settings › Offline billing, on that PC,
          while signed in.
        </p>
        {status === "online" ? (
          <Button asChild>
            <a href="/dashboard">Go to the app</a>
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">Connect to the internet to use the app.</p>
        )}
      </main>
    )
  }

  const age = Date.now() - new Date(snapshot.generatedAt).getTime()
  const stale = age > STALE_AFTER_MS
  const selected = selectedId ? stock.find((row) => row.id === selectedId) ?? null : null

  return (
    <main className="mx-auto w-full max-w-6xl space-y-4 p-4 sm:p-6">
      <header className="flex flex-col gap-3 print:hidden sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">{snapshot.storeName} · Offline counter</h1>
          <p className="text-sm text-muted-foreground">
            Main billing PC “{snapshot.deviceName}” · local copy from {formatWhen(snapshot.generatedAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {status === "online" ? (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-sm text-emerald-900">
                <Wifi className="size-4" aria-hidden="true" /> Online
              </span>
              <Button asChild size="sm">
                <a href="/dashboard">Back to the app</a>
              </Button>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-sm text-amber-950">
              <WifiOff className="size-4" aria-hidden="true" /> Offline
            </span>
          )}
        </div>
      </header>

      {printing && storeId ? (
        <OfflinePrintView
          bill={printing}
          snapshot={snapshot}
          onPrinted={() => void clearReprintFlag(storeId, printing.clientId).then(reloadBills)}
          onDone={() => setPrinting(null)}
        />
      ) : null}

      <div className={printing ? "hidden" : "space-y-4"}>

      {stale ? (
        <p role="alert" className="flex items-start gap-2 rounded-md border print:hidden border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          This copy is more than a day old — rates and stock may have changed since.
        </p>
      ) : null}

      <div role="tablist" aria-label="Offline counter" className="flex flex-wrap gap-1 border-b">
        {(
          [
            ["bill", "New bill", Receipt, null],
            ["bills", "Bills made offline", ListChecks, queue.length],
            ["stock", "Stock", Gem, stock.length],
            ["parties", "Parties", Users, parties.length],
            ["rates", "Today's rates", TrendingUp, null],
          ] as const
        ).map(([id, label, Icon, count]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => {
              setTab(id)
              setQuery("")
              setSelectedId(null)
            }}
            className={
              tab === id
                ? "flex items-center gap-2 border-b-2 border-primary px-3 pb-2.5 pt-1 text-sm font-medium"
                : "flex items-center gap-2 border-b-2 border-transparent px-3 pb-2.5 pt-1 text-sm text-muted-foreground hover:text-foreground"
            }
          >
            <Icon className="size-4" aria-hidden="true" />
            {label}
            {count != null ? <span className="text-muted-foreground">({count})</span> : null}
          </button>
        ))}
      </div>

      {tab === "bill" && storeId ? (
        <OfflineNewBill
          snapshot={snapshot}
          queue={queue}
          block={block}
          online={status === "online"}
          onSaved={(bill) => {
            void reloadBills()
            setPrinting(bill)
          }}
        />
      ) : null}

      {tab === "bills" && storeId ? (
        <OfflineBillsList
          storeId={storeId}
          queue={queue}
          sent={sent}
          online={status === "online"}
          sending={heartbeat.sending}
          lastMessage={syncMessage}
          onPrint={(bill) => setPrinting(bill)}
          onSendNow={() => void sendNow()}
          onChanged={() => void reloadBills()}
        />
      ) : null}

      {tab === "stock" || tab === "parties" ? (
        <div className="relative max-w-xl">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            ref={searchRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setSelectedId(null)
            }}
            onKeyDown={onSearchKeyDown}
            aria-label={tab === "stock" ? "Scan a tag or search stock" : "Search parties"}
            placeholder={tab === "stock" ? "Scan a tag, or type a stock code / item name" : "Name, phone or party code"}
            className="pl-9"
          />
        </div>
      ) : null}

      {tab === "stock" ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Stock code</th>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2">Purity</th>
                  <th className="px-3 py-2 text-right">Net wt</th>
                  <th className="px-3 py-2 text-right">Qty</th>
                  <th className="px-3 py-2 text-right">Rate / g</th>
                </tr>
              </thead>
              <tbody>
                {stockMatches.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => setSelectedId(row.id)}
                    aria-selected={row.id === selectedId}
                    className={row.id === selectedId ? "cursor-pointer bg-accent" : "cursor-pointer border-t hover:bg-muted/40"}
                  >
                    <td className="px-3 py-2 font-medium">{row.stockCode}</td>
                    <td className="px-3 py-2">{row.productName}</td>
                    <td className="px-3 py-2">{row.purityLabel || row.productPurityLabel || "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{weight(row.netWeight)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.quantity}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{rateFor(row) > 0 ? inr.format(rateFor(row)) : "—"}</td>
                  </tr>
                ))}
                {stockMatches.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                      No piece in stock matches “{query}”.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <aside className="rounded-md border p-4 text-sm" aria-live="polite">
            {selected ? (
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                <dt className="col-span-2 text-base font-semibold">{selected.productName}</dt>
                <dt className="text-muted-foreground">Stock code</dt>
                <dd>{selected.stockCode}</dd>
                <dt className="text-muted-foreground">Product code</dt>
                <dd>{selected.productCode || "—"}</dd>
                <dt className="text-muted-foreground">Metal</dt>
                <dd>{selected.metalType?.name || "—"}</dd>
                <dt className="text-muted-foreground">Purity</dt>
                <dd>{selected.purityLabel || selected.productPurityLabel || "—"}</dd>
                <dt className="text-muted-foreground">Gross weight</dt>
                <dd>{weight(selected.grossWeight)}</dd>
                <dt className="text-muted-foreground">Net weight</dt>
                <dd>{weight(selected.netWeight)}</dd>
                <dt className="text-muted-foreground">Stone weight</dt>
                <dd>{weight(selected.stoneWeight)}</dd>
                <dt className="text-muted-foreground">Carat weight</dt>
                <dd>{selected.caratWeight ? `${grams.format(selected.caratWeight)} ct` : "—"}</dd>
                <dt className="text-muted-foreground">Selling rate</dt>
                <dd>{rateFor(selected) > 0 ? `${inr.format(rateFor(selected))} / g` : "—"}</dd>
                <dt className="text-muted-foreground">Making charge</dt>
                <dd>{making(selected)}</dd>
                <dt className="text-muted-foreground">HSN</dt>
                <dd>{selected.hsnCode || "—"}</dd>
                <dt className="text-muted-foreground">In stock</dt>
                <dd>{selected.quantity}</dd>
              </dl>
            ) : (
              <p className="text-muted-foreground">Scan a tag or pick a row to see the piece&apos;s details.</p>
            )}
          </aside>
        </div>
      ) : null}

      {tab === "parties" ? (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2">Code</th>
                <th className="px-3 py-2">Phone</th>
                <th className="px-3 py-2">State</th>
              </tr>
            </thead>
            <tbody>
              {partyMatches.map((party) => (
                <tr key={party.id} className="border-t">
                  <td className="px-3 py-2 font-medium">{party.name}</td>
                  <td className="px-3 py-2">{party.customerCode || "—"}</td>
                  <td className="px-3 py-2">{party.phone || "—"}</td>
                  <td className="px-3 py-2">{party.state || "—"}</td>
                </tr>
              ))}
              {partyMatches.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">
                    No party matches “{query}”.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "rates" ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {snapshot.sellingRates.map((group) => (
            <section key={group.metalId} className="rounded-md border p-4">
              <h2 className="mb-2 font-semibold">{group.metalName}</h2>
              <dl className="space-y-1 text-sm">
                {group.rows.map((row) => (
                  <div key={String(row.id)} className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{String(row.label)}</dt>
                    <dd className="tabular-nums">
                      {typeof row.price === "number" ? `${inr.format(row.price)} / ${group.unit}` : "Not set"}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          {snapshot.sellingRates.length === 0 ? (
            <p className="text-sm text-muted-foreground">No selling rates were set when this copy was made.</p>
          ) : null}
        </div>
      ) : null}
      </div>
    </main>
  )
}
