"use client"

import { useActionState, useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Coins } from "lucide-react"

import {
  getPartyMetalBalances,
  handOverMetalBalance,
  setOffMetalBalance,
  type MetalBalance,
  type MetalBalanceFormState,
} from "@/lib/actions/metal-balance-actions"
import { useToast } from "@/components/providers/toast-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

const initial: MetalBalanceFormState = { success: false, message: "" }

/**
 * "Use metal balance" — shown only when the store owes the party metal or
 * stones (e.g. gold credited on a return). Set it off against their bills
 * at a rate, or record handing the metal over.
 */
export function MetalBalanceActions({ customerId }: { customerId: string }) {
  const [balances, setBalances] = useState<MetalBalance[]>([])
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<"SET_OFF" | "HAND_OVER">("SET_OFF")
  const [metalTypeId, setMetalTypeId] = useState("")
  const [weight, setWeight] = useState("")
  const [rate, setRate] = useState("")
  const [note, setNote] = useState("")
  const router = useRouter()
  const toast = useToast()

  const [setOffState, setOffAction, setOffPending] = useActionState(setOffMetalBalance, initial)
  const [handOverState, handOverAction, handOverPending] = useActionState(handOverMetalBalance, initial)
  const state = mode === "SET_OFF" ? setOffState : handOverState
  const pending = setOffPending || handOverPending

  const load = () =>
    getPartyMetalBalances(customerId).then((rows) => setBalances(rows.filter((row) => row.balance > 0)))

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId])

  useEffect(() => {
    if (setOffState.success || handOverState.success) {
      toast.success((setOffState.success ? setOffState : handOverState).message)
      setOpen(false)
      load()
      router.refresh()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setOffState, handOverState])

  if (balances.length === 0) return null

  const selected = balances.find((row) => row.metalTypeId === metalTypeId) ?? balances[0]
  const amount = (Number(weight) || 0) * (Number(rate) || 0)

  const openDialog = (next: "SET_OFF" | "HAND_OVER") => {
    const first = balances[0]
    setMode(next)
    setMetalTypeId(first.metalTypeId)
    setWeight(String(first.balance))
    setRate(first.defaultRate != null ? String(first.defaultRate) : "")
    setNote("")
    setOpen(true)
  }

  const pickMetal = (id: string) => {
    const row = balances.find((item) => item.metalTypeId === id)
    if (!row) return
    setMetalTypeId(id)
    setWeight(String(row.balance))
    setRate(row.defaultRate != null ? String(row.defaultRate) : "")
  }

  return (
    <>
      <Button type="button" variant="outline" className="gap-2" onClick={() => openDialog("SET_OFF")}>
        <Coins className="h-4 w-4" />
        Use metal balance
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Use metal balance</DialogTitle>
            <DialogDescription>
              {balances
                .map((row) => `${row.name}: ${row.balance.toFixed(3)} ${row.unit === "ct" ? "ct" : "g fine"}`)
                .join(" · ")}{" "}
              owed to this party.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(event) => {
              event.preventDefault()
              const formData = new FormData()
              formData.set("customerId", customerId)
              formData.set("metalTypeId", selected.metalTypeId)
              formData.set("weight", weight)
              if (mode === "SET_OFF") {
                formData.set("rate", rate)
                setOffAction(formData)
              } else {
                formData.set("note", note)
                handOverAction(formData)
              }
            }}
            className="space-y-4"
          >
            {!state.success && state.message && <p className="text-sm text-red-600">{state.message}</p>}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex items-start gap-2 rounded-md border p-2 text-sm">
                <input
                  type="radio"
                  className="mt-0.5 h-4 w-4"
                  checked={mode === "SET_OFF"}
                  onChange={() => setMode("SET_OFF")}
                />
                <span>
                  <span className="font-medium">Set off against bills</span>
                  <span className="block text-xs text-muted-foreground">At a rate; oldest bills first</span>
                </span>
              </label>
              <label className="flex items-start gap-2 rounded-md border p-2 text-sm">
                <input
                  type="radio"
                  className="mt-0.5 h-4 w-4"
                  checked={mode === "HAND_OVER"}
                  onChange={() => setMode("HAND_OVER")}
                />
                <span>
                  <span className="font-medium">Hand over metal</span>
                  <span className="block text-xs text-muted-foreground">Give it to the party</span>
                </span>
              </label>
            </div>

            {balances.length > 1 && (
              <div className="space-y-1">
                <Label htmlFor="metalBalanceMetal">Metal</Label>
                <select
                  id="metalBalanceMetal"
                  value={selected.metalTypeId}
                  onChange={(event) => pickMetal(event.target.value)}
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                >
                  {balances.map((row) => (
                    <option key={row.metalTypeId} value={row.metalTypeId}>
                      {row.name} ({row.balance.toFixed(3)} {row.unit})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor="metalBalanceWeight">
                {selected.unit === "ct" ? "Carats" : "Fine grams (24K)"}
              </Label>
              <Input
                id="metalBalanceWeight"
                type="number"
                min={0}
                step="any"
                max={selected.balance}
                value={weight}
                onChange={(event) => setWeight(event.target.value)}
              />
            </div>

            {mode === "SET_OFF" ? (
              <div className="space-y-1">
                <Label htmlFor="metalBalanceRate">Rate per {selected.unit === "ct" ? "carat" : "gram (24K)"} (₹)</Label>
                <Input
                  id="metalBalanceRate"
                  type="number"
                  min={0}
                  step="0.01"
                  value={rate}
                  onChange={(event) => setRate(event.target.value)}
                />
                <p className="text-sm font-medium">Value: ₹{amount.toFixed(2)}</p>
                <p className="text-xs text-muted-foreground">
                  Settles this party&apos;s oldest open bills first; anything left stays as store credit.
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                <Label htmlFor="metalBalanceNote">Note (optional)</Label>
                <Input
                  id="metalBalanceNote"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="e.g. 24K bar handed over at counter"
                />
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? "Saving..." : mode === "SET_OFF" ? "Set off" : "Record hand-over"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
