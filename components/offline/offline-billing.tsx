"use client"

import { useEffect, useMemo, useState } from "react"
import { AlertTriangle, Printer, RefreshCw, Trash2 } from "lucide-react"

import type { BusinessSettings } from "@/lib/actions/settings-actions"
import type { Invoice } from "@/lib/actions/invoice-actions"
import { DEFAULT_WEIGHT_SETTINGS, type WeightSettings } from "@/lib/weight-calc"
import { WeightSettingsProvider } from "@/components/providers/weight-settings-provider"
import { InvoiceForm } from "@/components/billing/invoice-form"
import { InvoicePrintThermal } from "@/components/billing/invoice-print-thermal"
import { InvoicePrintClassic } from "@/components/billing/invoice-print-classic"
import { InvoicePrintModern } from "@/components/billing/invoice-print-modern"
import { InvoicePrintMinimal } from "@/components/billing/invoice-print-minimal"
import { InvoicePrintElegant } from "@/components/billing/invoice-print-elegant"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  buildPrintableInvoice,
  saveOfflineBill,
  WALK_IN_PREFIX,
  newClientId,
} from "@/lib/offline/offline-invoice"
import { discardOfflineBill, retryRefusedBill } from "@/lib/offline/offline-sync"
import {
  getQueue,
  getSent,
  saveQueue,
  saveSent,
  withQueueLock,
  type OfflineBill,
  type OfflineSnapshot,
  type OfflineWalkIn,
  type SentBill,
} from "@/lib/offline/offline-store"

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 })

function weightSettingsOf(snapshot: OfflineSnapshot): WeightSettings {
  return { ...DEFAULT_WEIGHT_SETTINGS, ...(snapshot.weightSettings as Partial<WeightSettings> | undefined) }
}

/** The store's own invoice layout, from the local copy. */
export function OfflineInvoicePrint({ invoice, snapshot }: { invoice: Invoice; snapshot: OfflineSnapshot }) {
  const settings = (snapshot.printSettings ?? {}) as unknown as BusinessSettings
  const props = { invoice, settings, exchange: null }
  if (settings.printLayout === "THERMAL") return <InvoicePrintThermal {...props} />
  if (settings.invoiceTemplate === "MODERN") return <InvoicePrintModern {...props} />
  if (settings.invoiceTemplate === "MINIMAL") return <InvoicePrintMinimal {...props} />
  if (settings.invoiceTemplate === "ELEGANT") return <InvoicePrintElegant {...props} />
  return <InvoicePrintClassic {...props} />
}

/** Stock still free on this PC: the copy less what bills made offline sold. */
function stockLeft(snapshot: OfflineSnapshot, queue: OfflineBill[]) {
  const sold = new Map<string, number>()
  for (const bill of queue) {
    try {
      for (const line of JSON.parse(bill.fields.itemsJson || "[]") as Array<{ inventoryStockId?: string; quantity?: number }>) {
        if (!line.inventoryStockId) continue
        sold.set(line.inventoryStockId, (sold.get(line.inventoryStockId) ?? 0) + Math.max(1, Number(line.quantity) || 1))
      }
    } catch {
      // ignore an unreadable bill here; the server checks stock at sync
    }
  }
  return snapshot.invoice.stockItems
    .map((row) => ({ ...row, quantity: row.quantity - (sold.get(row.id) ?? 0) }))
    .filter((row) => row.quantity > 0)
}

export function OfflineNewBill({
  snapshot,
  queue,
  block,
  online,
  onSaved,
}: {
  snapshot: OfflineSnapshot
  queue: OfflineBill[]
  /** Why billing offline isn't possible right now (lib/offline/offline-invoice.ts). */
  block: string | null
  online: boolean
  onSaved: (bill: OfflineBill) => void
}) {
  const [formKey, setFormKey] = useState(0)
  const [walkIns, setWalkIns] = useState<OfflineWalkIn[]>(() =>
    queue.flatMap((bill) => (bill.walkIn ? [bill.walkIn] : [])),
  )
  const [walkInOpen, setWalkInOpen] = useState(false)
  const [walkInName, setWalkInName] = useState("")
  const [walkInPhone, setWalkInPhone] = useState("")
  const [walkInError, setWalkInError] = useState("")
  const [picked, setPicked] = useState<string | undefined>(undefined)

  const data = snapshot.invoice as Record<string, unknown>
  const stockItems = useMemo(() => stockLeft(snapshot, queue), [snapshot, queue])
  const customers = useMemo(
    () => [
      ...walkIns.map((w) => ({ id: w.id, name: `${w.name} (walk-in)`, phone: w.phone, customerCode: null, state: null })),
      ...snapshot.invoice.customers,
    ],
    [walkIns, snapshot],
  )

  if (block) {
    return (
      <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950" data-testid="offline-bill-blocked">
        {online && block.startsWith("Waiting") ? (
          <p>
            <strong>You&apos;re online.</strong> Make bills in the app as usual —{" "}
            <a href="/billing/new" className="font-semibold underline">New invoice</a>. This counter takes over when the
            connection drops.
          </p>
        ) : (
          <p>{block}</p>
        )}
      </div>
    )
  }

  const addWalkIn = () => {
    const name = walkInName.trim()
    const phone = walkInPhone.replace(/\D/g, "")
    if (!name) {
      setWalkInError("Enter the customer's name.")
      return
    }
    if (phone && phone.length !== 10) {
      setWalkInError("Phone number should be 10 digits, or leave it blank.")
      return
    }
    const known = phone ? snapshot.invoice.customers.find((c) => (c.phone ?? "").replace(/\D/g, "") === phone) : null
    if (known) {
      setPicked(known.id)
    } else {
      const walkIn = { id: `${WALK_IN_PREFIX}${newClientId()}`, name, phone: phone || null }
      setWalkIns((prev) => [walkIn, ...prev])
      setPicked(walkIn.id)
    }
    setWalkInOpen(false)
    setWalkInName("")
    setWalkInPhone("")
    setWalkInError("")
  }

  return (
    <div className="space-y-3">
      <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
        Billing offline: the bill gets the next invoice number and prints now; it is saved to your books when the
        connection is back. Offers, gift vouchers, store credit, customer exchange and new line items need the
        connection.
      </p>
      {walkInOpen ? (
        <div role="dialog" aria-label="Walk-in party" className="space-y-3 rounded-md border p-4">
          <h2 className="font-semibold">New walk-in party</h2>
          <p className="text-sm text-muted-foreground">Added to your parties when the bill is sent.</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="walkin-name">Name</Label>
              <Input id="walkin-name" value={walkInName} onChange={(e) => setWalkInName(e.target.value)} autoFocus />
            </div>
            <div className="space-y-1">
              <Label htmlFor="walkin-phone">Phone (optional)</Label>
              <Input id="walkin-phone" inputMode="tel" value={walkInPhone} onChange={(e) => setWalkInPhone(e.target.value)} />
            </div>
          </div>
          {walkInError ? <p className="text-sm text-destructive">{walkInError}</p> : null}
          <div className="flex gap-2">
            <Button type="button" onClick={addWalkIn}>Use this party</Button>
            <Button type="button" variant="outline" onClick={() => setWalkInOpen(false)}>Cancel</Button>
          </div>
        </div>
      ) : null}
      <WeightSettingsProvider value={weightSettingsOf(snapshot)}>
        <InvoiceForm
          key={formKey}
          {...(data as unknown as React.ComponentProps<typeof InvoiceForm>)}
          stockItems={stockItems as unknown as React.ComponentProps<typeof InvoiceForm>["stockItems"]}
          customers={customers}
          initialMetalPurities={snapshot.metalPurities as React.ComponentProps<typeof InvoiceForm>["initialMetalPurities"]}
          offline={{
            pickedCustomerId: picked,
            addWalkIn: () => setWalkInOpen(true),
            save: async (formData, summary) => {
              const result = await saveOfflineBill({ snapshot, formData, summary, walkIns })
              if (!result.ok) return { success: false, message: result.message }
              setFormKey((key) => key + 1)
              setPicked(undefined)
              onSaved(result.bill)
              return { success: true, message: `Bill ${result.bill.invoiceNumber} saved on this PC` }
            },
          }}
        />
      </WeightSettingsProvider>
    </div>
  )
}

/** One bill, as printed, with Print / New bill. */
export function OfflinePrintView({
  bill,
  snapshot,
  onDone,
  onPrinted,
}: {
  bill: OfflineBill
  snapshot: OfflineSnapshot
  onDone: () => void
  onPrinted: () => void
}) {
  const invoice = useMemo(() => buildPrintableInvoice(bill, snapshot), [bill, snapshot])
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <div>
          <h2 className="text-lg font-semibold" data-testid="offline-print-number">Bill {bill.invoiceNumber}</h2>
          <p className="text-sm text-muted-foreground">
            Saved on this PC — it goes to your books when the connection is back.
            {bill.previousNumbers.length ? ` Earlier printed as ${bill.previousNumbers.join(", ")}.` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            onClick={() => {
              onPrinted()
              window.print()
            }}
          >
            <Printer className="mr-1.5 size-4" /> Print
          </Button>
          <Button type="button" variant="outline" onClick={onDone}>
            Done
          </Button>
        </div>
      </div>
      <WeightSettingsProvider value={weightSettingsOf(snapshot)}>
        <OfflineInvoicePrint invoice={invoice} snapshot={snapshot} />
      </WeightSettingsProvider>
    </div>
  )
}

export async function clearReprintFlag(storeId: string, clientId: string) {
  await withQueueLock(storeId, async () => {
    const queue = await getQueue(storeId)
    await saveQueue(storeId, queue.map((b) => (b.clientId === clientId ? { ...b, needsReprint: false } : b)))
  })
  const sent = await getSent(storeId)
  if (sent.some((b) => b.clientId === clientId)) {
    await saveSent(storeId, sent.map((b) => (b.clientId === clientId ? { ...b, needsReprint: false } : b)))
  }
}

export function OfflineBillsList({
  storeId,
  queue,
  sent,
  online,
  sending,
  lastMessage,
  onPrint,
  onSendNow,
  onChanged,
}: {
  storeId: string
  queue: OfflineBill[]
  sent: SentBill[]
  online: boolean
  sending: boolean
  lastMessage: string | null
  onPrint: (bill: OfflineBill) => void
  onSendNow: () => void
  onChanged: () => void
}) {
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null)
  useEffect(() => setConfirmDiscard(null), [queue.length])
  const recentSent = [...sent].reverse().slice(0, 100)

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Waiting to be sent ({queue.length})</h2>
          {queue.length && online ? (
            <Button type="button" size="sm" onClick={onSendNow} disabled={sending}>
              <RefreshCw className={sending ? "mr-1.5 size-4 animate-spin" : "mr-1.5 size-4"} />
              {sending ? "Sending…" : "Send now"}
            </Button>
          ) : null}
        </div>
        {lastMessage ? <p className="text-sm text-muted-foreground">{lastMessage}</p> : null}
        {queue.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing waiting — every bill made offline is in your books.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[640px] text-sm" data-testid="offline-queue">
              <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Invoice no.</th>
                  <th className="px-3 py-2">Party</th>
                  <th className="px-3 py-2 text-right">Total</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {queue.map((bill) => (
                  <tr key={bill.clientId} className="border-t align-top">
                    <td className="px-3 py-2 font-medium">
                      {bill.invoiceNumber}
                      {bill.previousNumbers.length ? (
                        <div className="text-xs text-muted-foreground">was {bill.previousNumbers.join(", ")}</div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">{bill.customerName}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{inr.format(bill.summary.totalAmount)}</td>
                    <td className="px-3 py-2">
                      {bill.status === "REFUSED" ? (
                        <span className="text-destructive">Refused: {bill.problem}</span>
                      ) : (
                        "Waiting"
                      )}
                      {bill.needsReprint ? (
                        <div className="mt-1 flex items-center gap-1 text-amber-800">
                          <AlertTriangle className="size-3.5" /> Number changed — reprint and give the customer the new copy
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap justify-end gap-1">
                        <Button type="button" size="sm" variant="outline" onClick={() => onPrint(bill)}>
                          <Printer className="mr-1 size-3.5" /> Print
                        </Button>
                        {bill.status === "REFUSED" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={async () => {
                              await retryRefusedBill(storeId, bill.clientId)
                              onChanged()
                            }}
                          >
                            Try again
                          </Button>
                        ) : null}
                        {confirmDiscard === bill.clientId ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            onClick={async () => {
                              await discardOfflineBill(storeId, bill.clientId)
                              onChanged()
                            }}
                          >
                            Discard — the bills after it get new numbers
                          </Button>
                        ) : (
                          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDiscard(bill.clientId)}>
                            <Trash2 className="mr-1 size-3.5" /> Discard
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {queue.some((bill) => bill.status === "REFUSED") ? (
          <p className="text-sm text-muted-foreground">
            A refused bill holds back the ones after it. Fix the cause (for example, the piece was sold elsewhere) and
            choose Try again, or discard it and make the sale again in the app once these are sent.
          </p>
        ) : null}
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">Sent in the last 7 days ({sent.length})</h2>
        {recentSent.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[640px] text-sm" data-testid="offline-sent">
              <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Invoice no.</th>
                  <th className="px-3 py-2">Party</th>
                  <th className="px-3 py-2 text-right">Printed</th>
                  <th className="px-3 py-2 text-right">Saved</th>
                  <th className="px-3 py-2">Check</th>
                </tr>
              </thead>
              <tbody>
                {recentSent.map((bill) => {
                  const differs = bill.savedTotal != null && Math.abs(bill.savedTotal - bill.printedTotal) >= 0.01
                  return (
                    <tr key={bill.clientId} className="border-t">
                      <td className="px-3 py-2 font-medium">
                        {online && bill.invoiceId ? (
                          <a href={`/billing/${bill.invoiceId}`} className="underline">{bill.invoiceNumber}</a>
                        ) : (
                          bill.invoiceNumber
                        )}
                        {bill.previousNumbers.length ? (
                          <div className="text-xs text-muted-foreground">printed as {bill.previousNumbers.join(", ")}</div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2">{bill.customerName}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{inr.format(bill.printedTotal)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {bill.savedTotal != null ? inr.format(bill.savedTotal) : "—"}
                      </td>
                      <td className="px-3 py-2">
                        {differs ? (
                          <span className="text-amber-800">Saved total differs from the printed bill — check it</span>
                        ) : bill.needsReprint ? (
                          <span className="text-amber-800">Number changed — give the customer a reprint</span>
                        ) : (
                          <span className="text-emerald-700">OK</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
