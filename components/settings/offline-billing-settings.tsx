"use client"

import { useEffect, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { CheckCircle2, Download, Monitor, RefreshCw, WifiOff } from "lucide-react"

import {
  registerMainBillingDevice,
  revokeMainBillingDevice,
  type OfflineDeviceRow,
} from "@/lib/actions/offline-device-actions"
import { forgetDevice, getDeviceKey, saveDeviceKey } from "@/lib/offline/offline-store"
import { useOfflineDevice } from "@/components/offline/offline-device-provider"
import { useToast } from "@/components/providers/toast-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

function formatWhen(iso: string | null) {
  if (!iso) return "never"
  return new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })
}

/**
 * Settings › Offline billing (offline phase 2). Makes the browser it's
 * opened in the store's main billing PC — the one that keeps a local copy
 * of stock, parties and rates for when the internet is down — or replaces /
 * removes it. The device key is created on the server, shown to this
 * browser once and kept in its IndexedDB (lib/offline/offline-store.ts).
 */
export function OfflineBillingSettings({
  storeId,
  device,
}: {
  storeId: string
  device: OfflineDeviceRow | null
}) {
  const router = useRouter()
  const toast = useToast()
  const offline = useOfflineDevice()
  const [pending, startTransition] = useTransition()
  const [name, setName] = useState("Counter PC")
  const [localKeyId, setLocalKeyId] = useState<string | null | undefined>(undefined)
  const [confirm, setConfirm] = useState<"replace" | "remove" | null>(null)
  const [installPrompt, setInstallPrompt] = useState<InstallPrompt | null>(null)
  const [installed, setInstalled] = useState(false)

  useEffect(() => {
    getDeviceKey(storeId).then((key) => setLocalKeyId(key?.id ?? null))
  }, [storeId, device?.id])

  useEffect(() => {
    setInstalled(window.matchMedia?.("(display-mode: standalone)").matches ?? false)
    const onPrompt = (event: Event) => {
      event.preventDefault()
      setInstallPrompt(event as InstallPrompt)
    }
    window.addEventListener("beforeinstallprompt", onPrompt)
    return () => window.removeEventListener("beforeinstallprompt", onPrompt)
  }, [])

  const isThisPc = Boolean(device && localKeyId === device.id)

  const register = () =>
    startTransition(async () => {
      const result = await registerMainBillingDevice(name)
      if (!result.success) {
        toast.error(result.message)
        return
      }
      await saveDeviceKey(result.storeId, { id: result.deviceId, secret: result.secret, name: result.name })
      setLocalKeyId(result.deviceId)
      setConfirm(null)
      await offline.refresh()
      toast.success("This PC is now the main billing PC. Its local copy is ready.")
      router.refresh()
    })

  const remove = () =>
    startTransition(async () => {
      if (!device) return
      const result = await revokeMainBillingDevice(device.id)
      if (!result.success) {
        toast.error(result.message)
        return
      }
      if (isThisPc) await forgetDevice(storeId)
      setLocalKeyId(null)
      setConfirm(null)
      await offline.refresh()
      toast.success(result.message)
      router.refresh()
    })

  return (
    <div className="space-y-6">
      <section className="space-y-2 rounded-lg border p-5 text-sm">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <WifiOff className="size-4 text-amber-700" aria-hidden="true" />
          What the main billing PC does
        </h2>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>It keeps a copy of your stock, parties and today&apos;s rates, refreshed every few minutes while online.</li>
          <li>
            When the internet drops, it opens the offline counter: scan a tag or search to look up a piece, a party or a rate.
          </li>
          <li>Saving bills while offline is coming next. Until then, note offline sales and enter them once you&apos;re back online.</li>
          <li>Only one PC per store. The copy is deleted when someone signs out of it, and when you remove the PC here.</li>
        </ul>
      </section>

      <section className="space-y-4 rounded-lg border p-5">
        {!device ? (
          <>
            <p className="text-sm">No main billing PC is set up yet. Open this page on the counter PC and set it up from there.</p>
            <div className="grid max-w-md grid-cols-1 gap-2">
              <Label htmlFor="offline-device-name">Name for this PC</Label>
              <Input
                id="offline-device-name"
                value={name}
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <Button type="button" onClick={register} disabled={pending || !name.trim()}>
              <Monitor className="mr-2 size-4" aria-hidden="true" />
              Make this PC the main billing PC
            </Button>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-1 text-sm">
              <p className="flex items-center gap-2 text-base font-semibold">
                {isThisPc ? <CheckCircle2 className="size-5 text-emerald-600" aria-hidden="true" /> : <Monitor className="size-5" aria-hidden="true" />}
                {isThisPc ? `This PC (“${device.name}”) is the main billing PC` : `Main billing PC: “${device.name}”`}
              </p>
              <p className="text-muted-foreground">
                Set up {formatWhen(device.createdAt)}
                {device.registeredByName ? ` by ${device.registeredByName}` : ""} · last updated its copy{" "}
                {formatWhen(device.lastSeenAt)}
              </p>
              {isThisPc ? (
                <p className="text-muted-foreground" data-testid="offline-local-copy">
                  Local copy on this PC: {offline.snapshotAt ? `from ${formatWhen(offline.snapshotAt)}` : "not made yet"}
                  {offline.error ? ` — ${offline.error}` : ""}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              {isThisPc ? (
                <Button type="button" variant="outline" onClick={() => void offline.refresh()} disabled={offline.refreshing}>
                  <RefreshCw className={offline.refreshing ? "mr-2 size-4 animate-spin" : "mr-2 size-4"} aria-hidden="true" />
                  Update the copy now
                </Button>
              ) : (
                <Button type="button" variant="outline" onClick={() => setConfirm("replace")} disabled={pending}>
                  <Monitor className="mr-2 size-4" aria-hidden="true" />
                  Make this PC the main billing PC instead
                </Button>
              )}
              <Button type="button" variant="destructive" onClick={() => setConfirm("remove")} disabled={pending}>
                Remove the main billing PC
              </Button>
            </div>
          </>
        )}
      </section>

      {isThisPc ? (
        <section className="space-y-2 rounded-lg border p-5 text-sm">
          <h2 className="text-base font-semibold">Install the app on this PC</h2>
          {installed ? (
            <p className="text-muted-foreground">Installed — open it from the desktop or Start menu.</p>
          ) : installPrompt ? (
            <>
              <p className="text-muted-foreground">It then opens in its own window, and the offline counter works even after a restart without internet.</p>
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  await installPrompt.prompt()
                  const choice = await installPrompt.userChoice
                  if (choice.outcome === "accepted") setInstalled(true)
                  setInstallPrompt(null)
                }}
              >
                <Download className="mr-2 size-4" aria-hidden="true" />
                Install app
              </Button>
            </>
          ) : (
            <p className="text-muted-foreground">
              In Chrome or Edge, use the install icon at the right end of the address bar (or the browser menu › “Install
              app”). Not required — the offline counter also works in a normal browser tab.
            </p>
          )}
        </section>
      ) : null}

      <Dialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {confirm === "replace" ? "Make this PC the main billing PC?" : "Remove the main billing PC?"}
            </DialogTitle>
            <DialogDescription>
              {confirm === "replace"
                ? `“${device?.name}” stops being the main billing PC and deletes its local copy the next time it connects.`
                : `“${device?.name}” stops keeping a local copy and won't open the offline counter. You can set up a PC again at any time.`}
            </DialogDescription>
          </DialogHeader>
          {confirm === "replace" ? (
            <div className="grid grid-cols-1 gap-2">
              <Label htmlFor="offline-device-name-replace">Name for this PC</Label>
              <Input
                id="offline-device-name-replace"
                value={name}
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            {confirm === "replace" ? (
              <Button type="button" onClick={register} disabled={pending || !name.trim()}>
                Make this PC the main billing PC
              </Button>
            ) : (
              <Button type="button" variant="destructive" onClick={remove} disabled={pending}>
                Remove
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
