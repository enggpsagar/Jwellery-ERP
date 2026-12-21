"use client"

import { useEffect, useState } from "react"
import { useActionState } from "react"
import { useRouter } from "next/navigation"
import { Undo2 } from "lucide-react"

import {
  createCreditNote,
  getReturnContext,
  type CreditNoteFormState,
  type ReturnContext,
  type ReturnableInvoiceItem,
} from "@/lib/actions/credit-note-actions"
import {
  computeLineRefund,
  summariseRefund,
  type ExtraDeduction,
  type RefundMode,
} from "@/lib/billing/return-refund"
import { useToast } from "@/components/providers/toast-provider"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

const initialState: CreditNoteFormState = { success: false, message: "" }

type SelectableItem = ReturnableInvoiceItem & {
  selected: boolean
  returnQuantity: number
}

type ReturnItemsDialogProps = {
  invoiceId: string
  invoiceNumber: string
  /** Controlled open state — set by CustomerReturnLauncher, which already
   * ran its own "pick a sale invoice" step before this ever mounts, so
   * there's no separate trigger click needed here. Left undefined for the
   * invoice detail page's own usage, which still self-manages via its own
   * "Return Items" trigger button below. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Suppresses the built-in "Return Items" trigger button — set together
   * with `open`/`onOpenChange` by an external launcher that supplies its
   * own trigger instead. */
  hideTrigger?: boolean
}

/**
 * Raises a Credit Note against a subset of this invoice's line items —
 * only ever rendered for a PAID/PARTIAL invoice still within the store's
 * return window (see getReturnEligibility) by the caller. Fetches
 * returnable items lazily on open rather than at page load, since a
 * merchant may never open this for most invoices.
 */
export function ReturnItemsDialog({
  invoiceId,
  invoiceNumber,
  open: openProp,
  onOpenChange,
  hideTrigger,
}: ReturnItemsDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const isControlled = openProp !== undefined
  const open = isControlled ? openProp : internalOpen
  const setOpen = isControlled ? (onOpenChange ?? (() => {})) : setInternalOpen
  const [loading, setLoading] = useState(false)
  const [items, setItems] = useState<SelectableItem[]>([])
  const [context, setContext] = useState<Omit<ReturnContext, "items"> | null>(null)
  const [reason, setReason] = useState("")
  const [refundMode, setRefundMode] = useState<RefundMode>("MONEY")
  const [deductMaking, setDeductMaking] = useState(false)
  const [deductGst, setDeductGst] = useState(false)
  const [weightPercent, setWeightPercent] = useState("0")
  const [extraKind, setExtraKind] = useState<"NONE" | "RUPEES" | "GRAMS">("NONE")
  const [extraValue, setExtraValue] = useState("")
  const [extraMetalId, setExtraMetalId] = useState("")
  const [acceptLate, setAcceptLate] = useState(false)
  const [lateReason, setLateReason] = useState("")
  const router = useRouter()
  const toast = useToast()

  const createCreditNoteWithId = createCreditNote.bind(null, invoiceId)
  const [state, formAction, pending] = useActionState(createCreditNoteWithId, initialState)

  useEffect(() => {
    if (!open) return

    setLoading(true)
    getReturnContext(invoiceId)
      .then((result) => {
        setItems(
          (result?.items ?? []).map((item) => ({
            ...item,
            selected: false,
            returnQuantity: item.returnableQuantity,
          })),
        )
        if (result) {
          const { items: _items, ...rest } = result
          setContext(rest)
          setWeightPercent(String(rest.defaultWeightDeductionPercent))
        }
      })
      .finally(() => setLoading(false))
  }, [open, invoiceId])

  useEffect(() => {
    if (state.success) {
      toast.success(state.message || "Credit note created")
      setOpen(false)
      router.refresh()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])

  const toggleItem = (id: string, selected: boolean) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, selected } : item)))
  }

  const setReturnQuantity = (id: string, quantity: number) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, returnQuantity: Math.max(1, Math.min(quantity, item.returnableQuantity)) }
          : item,
      ),
    )
  }

  const chooseMode = (mode: RefundMode) => {
    setRefundMode(mode)
    // A gold refund normally keeps the making and GST; store credit gives
    // back what was paid. Either can be changed after.
    setDeductMaking(mode === "METAL")
    setDeductGst(mode === "METAL")
    if (mode === "MONEY" && extraKind === "GRAMS") setExtraKind("NONE")
  }

  const selectedItems = items.filter((item) => item.selected)
  const weightDeductionPercent = Number(weightPercent) || 0
  const lineRefunds = selectedItems.map((item) =>
    computeLineRefund(item.refundSource, item.returnQuantity, {
      mode: refundMode,
      deductMaking,
      deductGst,
      weightDeductionPercent,
    }),
  )
  const extraAmount = Number(extraValue) || 0
  const extraDeduction: ExtraDeduction =
    extraKind === "RUPEES" && extraAmount > 0
      ? { rupees: extraAmount }
      : extraKind === "GRAMS" && extraAmount > 0
        ? { grams: extraAmount, metalTypeId: extraMetalId }
        : null
  const summary = summariseRefund(lineRefunds, extraDeduction)
  // Metals being credited — the choices for a gram deduction.
  const creditedMetals = [
    ...new Map(
      lineRefunds.flatMap((line) => line.metalsGross).map((metal) => [metal.metalTypeId, metal.name]),
    ),
  ]
  useEffect(() => {
    if (extraKind === "GRAMS" && !creditedMetals.some(([id]) => id === extraMetalId)) {
      setExtraMetalId(creditedMetals[0]?.[0] ?? "")
    }
  }, [extraKind, creditedMetals, extraMetalId])

  const outsideWindow = context ? !context.withinWindow : false
  const lateBlocked = outsideWindow && (!context?.canAcceptLate || !acceptLate || lateReason.trim().length < 3)
  const unpaidForMetal = refundMode === "METAL" && (context?.invoiceBalance ?? 0) > 0.005
  const noMetalToCredit = refundMode === "METAL" && selectedItems.length > 0 && summary.credits.length === 0

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!hideTrigger && (
        <DialogTrigger asChild>
          <Button
            className="gap-2 bg-[var(--chart-5)] text-white shadow-sm hover:bg-[color-mix(in_oklab,var(--chart-5)_88%,black)]"
            title="Return Items"
          >
            <Undo2 className="h-4 w-4" />
            Return Items
          </Button>
        </DialogTrigger>
      )}

      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Return items from {invoiceNumber}</DialogTitle>
          <DialogDescription>
            Selected items are restored to inventory and refunded to the party's
            ledger as a Credit Note — as store credit, or as gold / stones by
            weight. This can't be undone from here.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            const formData = new FormData()
            formData.set("reason", reason)
            formData.set("refundMode", refundMode)
            formData.set("deductMaking", deductMaking ? "1" : "0")
            formData.set("deductGst", deductGst ? "1" : "0")
            formData.set("weightDeductionPercent", String(weightDeductionPercent))
            if (extraKind === "RUPEES") formData.set("extraRupees", extraValue)
            if (extraKind === "GRAMS") {
              formData.set("extraGrams", extraValue)
              formData.set("extraMetalTypeId", extraMetalId)
            }
            if (outsideWindow && acceptLate) {
              formData.set("acceptLate", "1")
              formData.set("lateReason", lateReason)
            }
            formData.set(
              "itemsJson",
              JSON.stringify(
                selectedItems.map((item) => ({
                  invoiceItemId: item.id,
                  quantity: item.returnQuantity,
                })),
              ),
            )
            formAction(formData)
          }}
          className="space-y-4"
        >
          {!state.success && state.message && (
            <div className="text-sm text-red-600">{state.message}</div>
          )}

          {outsideWindow && context && (
            <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:bg-amber-950/30">
              <p className="text-amber-900 dark:text-amber-200">{context.windowMessage}</p>
              {context.canAcceptLate ? (
                <>
                  <label className="flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      className="h-4 w-4"
                      checked={acceptLate}
                      onChange={(event) => setAcceptLate(event.target.checked)}
                    />
                    Accept outside the return window
                  </label>
                  {acceptLate && (
                    <div className="space-y-1">
                      <Label htmlFor="lateReason">Why is it being accepted? (printed on the credit note)</Label>
                      <Textarea
                        id="lateReason"
                        value={lateReason}
                        onChange={(event) => setLateReason(event.target.value)}
                        rows={2}
                        placeholder="e.g. Regular customer, approved by owner"
                      />
                    </div>
                  )}
                </>
              ) : (
                <p className="text-amber-900 dark:text-amber-200">Only the store owner can accept it now.</p>
              )}
            </div>
          )}

          {loading ? (
            <p className="text-sm text-muted-foreground">Loading returnable items...</p>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Every item on this invoice has already been fully returned.
            </p>
          ) : (
            <div className="max-h-72 space-y-2 overflow-y-auto rounded-md border p-3">
              {items.map((item) => (
                <div key={item.id} className="flex items-center gap-3 rounded-md border p-2">
                  <input
                    type="checkbox"
                    aria-label={`Return ${item.itemName}`}
                    checked={item.selected}
                    onChange={(event) => toggleItem(item.id, event.target.checked)}
                    className="h-4 w-4"
                  />
                  <div className="flex-1">
                    <p className="text-sm font-medium">{item.itemName}</p>
                    <p className="text-xs text-muted-foreground">
                      {item.returnableQuantity} of {item.quantity} left to return
                    </p>
                  </div>
                  <Input
                    type="number"
                    min={1}
                    max={item.returnableQuantity}
                    value={item.returnQuantity}
                    disabled={!item.selected}
                    onChange={(event) => setReturnQuantity(item.id, Number(event.target.value) || 1)}
                    className="h-9 w-20"
                  />
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <Label>Reason</Label>
            <Textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={2}
              placeholder="Optional — why are these items being returned?"
            />
          </div>

          <fieldset className="space-y-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">Refund as</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex items-start gap-2 rounded-md border p-2 text-sm has-[:checked]:border-primary">
                <input
                  type="radio"
                  name="refundMode"
                  className="mt-0.5 h-4 w-4"
                  checked={refundMode === "MONEY"}
                  onChange={() => chooseMode("MONEY")}
                />
                <span>
                  <span className="font-medium">Store credit (₹)</span>
                  <span className="block text-xs text-muted-foreground">Money on the party's balance</span>
                </span>
              </label>
              <label className="flex items-start gap-2 rounded-md border p-2 text-sm has-[:checked]:border-primary">
                <input
                  type="radio"
                  name="refundMode"
                  className="mt-0.5 h-4 w-4"
                  checked={refundMode === "METAL"}
                  onChange={() => chooseMode("METAL")}
                />
                <span>
                  <span className="font-medium">Gold / metal by weight</span>
                  <span className="block text-xs text-muted-foreground">Fine (24K) grams, stones in carats</span>
                </span>
              </label>
            </div>

            <div className="space-y-2 text-sm">
              <p className="font-medium">Deductions</p>
              <label className="flex items-center gap-2">
                <input type="checkbox" className="h-4 w-4" checked={deductMaking} onChange={(e) => setDeductMaking(e.target.checked)} />
                Making &amp; hallmark charges not refunded
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" className="h-4 w-4" checked={deductGst} onChange={(e) => setDeductGst(e.target.checked)} />
                GST not refunded
              </label>
              {refundMode === "METAL" && (
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="weightDeductionPercent" className="font-normal">
                    Weight deduction (melting / loss) %
                  </Label>
                  <Input
                    id="weightDeductionPercent"
                    type="number"
                    min={0}
                    max={99}
                    step="0.01"
                    value={weightPercent}
                    onChange={(e) => setWeightPercent(e.target.value)}
                    className="h-9 w-24"
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor="extraKind" className="font-normal">Other deduction</Label>
                <select
                  id="extraKind"
                  value={extraKind}
                  onChange={(e) => setExtraKind(e.target.value as typeof extraKind)}
                  className="h-9 rounded-md border bg-background px-2"
                >
                  <option value="NONE">None</option>
                  <option value="RUPEES">Fixed ₹</option>
                  {refundMode === "METAL" && <option value="GRAMS">Fixed grams</option>}
                </select>
                {extraKind !== "NONE" && (
                  <Input
                    aria-label={extraKind === "RUPEES" ? "Other deduction in rupees" : "Other deduction in grams"}
                    type="number"
                    min={0}
                    step={extraKind === "RUPEES" ? "0.01" : "any"}
                    value={extraValue}
                    onChange={(e) => setExtraValue(e.target.value)}
                    className="h-9 w-28"
                  />
                )}
                {extraKind === "GRAMS" && creditedMetals.length > 1 && (
                  <select
                    aria-label="Metal for the gram deduction"
                    value={extraMetalId}
                    onChange={(e) => setExtraMetalId(e.target.value)}
                    className="h-9 rounded-md border bg-background px-2"
                  >
                    {creditedMetals.map(([id, name]) => (
                      <option key={id} value={id}>{name}</option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          </fieldset>

          {selectedItems.length > 0 && (
            <div className="space-y-1 rounded-md bg-muted/50 p-3 text-sm" data-testid="refund-summary">
              <p className="text-muted-foreground">Value of items returned: ₹{summary.totalValue.toFixed(2)}</p>
              {summary.deductionAmount > 0 && (
                <p className="text-muted-foreground">Deducted: ₹{summary.deductionAmount.toFixed(2)}</p>
              )}
              {summary.credits.map((credit) => (
                <p key={`${credit.metalTypeId}-${credit.unit}`} className="font-medium">
                  {credit.name}: {credit.unit === "ct" ? `${credit.weight.toFixed(3)} ct` : `${credit.weight.toFixed(3)} g fine`} credited
                </p>
              ))}
              <p className="font-medium">
                {summary.money >= 0
                  ? `${refundMode === "METAL" ? "Plus money refund" : "Refund total"}: ₹${summary.money.toFixed(2)}`
                  : `Party owes back: ₹${Math.abs(summary.money).toFixed(2)} (discount given on these items)`}
              </p>
              {summary.error && <p className="text-red-600">{summary.error}</p>}
              {unpaidForMetal && (
                <p className="text-red-600">
                  This invoice still has ₹{context?.invoiceBalance.toFixed(2)} to pay. Collect it first, or refund as store credit.
                </p>
              )}
              {noMetalToCredit && (
                <p className="text-red-600">None of these items has a metal weight to credit.</p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                pending ||
                selectedItems.length === 0 ||
                lateBlocked ||
                unpaidForMetal ||
                noMetalToCredit ||
                !!summary.error
              }
            >
              {pending ? "Processing..." : "Create Credit Note"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
