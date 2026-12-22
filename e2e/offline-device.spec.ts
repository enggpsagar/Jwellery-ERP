import { expect, test } from "@playwright/test"

import type { Page } from "@playwright/test"

import { db, demoStoreId, watchForPageCrash } from "./helpers"

/**
 * Offline phase 2: the main billing PC.
 * - the Store Owner makes this browser the main billing PC in Settings;
 * - its local copy comes only with BOTH the session and the device key;
 * - with no connection, any page opens the offline counter, which finds a
 *   piece by its stock code, a party, and today's rates from that copy;
 * - removing the PC deletes the key and the copy.
 */

async function localDevice(page: Page, storeId: string) {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("rl-offline", 1)
      request.onupgradeneeded = () => request.result.createObjectStore("kv")
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const read = (key: string) =>
      new Promise<unknown>((resolve) => {
        const request = db.transaction("kv", "readonly").objectStore("kv").get(key)
        request.onsuccess = () => resolve(request.result ?? null)
        request.onerror = () => resolve(null)
      })
    const device = (await read(`device:${id}`)) as { id: string; secret: string } | null
    const snapshot = (await read(`snapshot:${id}`)) as { generatedAt: string } | null
    db.close()
    return { device, snapshotAt: snapshot?.generatedAt ?? null }
  }, storeId)
}

test("the owner sets up the main billing PC, which opens the offline counter with no connection", async ({ page, context }) => {
  const crashes = watchForPageCrash(page)
  const storeId = await demoStoreId()

  await page.goto("/settings/offline")
  await expect(page.getByRole("heading", { name: "Offline billing" })).toBeVisible()
  await page.getByLabel("Name for this PC").fill("E2E Counter")
  await page.getByRole("button", { name: "Make this PC the main billing PC" }).click()
  await expect(page.getByText("This PC (“E2E Counter”) is the main billing PC")).toBeVisible()
  await expect(page.getByTestId("offline-local-copy")).toContainText("from")

  // One live row; only the secret's hash is stored.
  const rows = await db().offlineBillingDevice.findMany({ where: { storeId, revokedAt: null } })
  expect(rows).toHaveLength(1)
  const local = await localDevice(page, storeId)
  expect(local.device?.id).toBe(rows[0].id)
  expect(rows[0].keyHash).not.toContain(local.device!.secret)
  expect(rows[0].lastSeenAt).not.toBeNull()
  expect(local.snapshotAt).not.toBeNull()

  // The copy needs the device key as well as the session…
  const withoutKey = await page.request.get("/api/offline/snapshot")
  expect(withoutKey.status()).toBe(403)
  expect((await withoutKey.json()).code).toBe("DEVICE_NOT_REGISTERED")
  const wrongKey = await page.request.get("/api/offline/snapshot", {
    headers: { "X-Offline-Device": `${local.device!.id}.not-the-secret` },
  })
  expect(wrongKey.status()).toBe(403)
  // …and the session as well as the key.
  const anonymous = await page.context().browser()!.newContext({ storageState: { cookies: [], origins: [] } })
  const signedOut = await anonymous.request.get(new URL("/api/offline/snapshot", page.url()).toString(), {
    headers: { "X-Offline-Device": `${local.device!.id}.${local.device!.secret}` },
  })
  expect(signedOut.status()).toBe(401)
  await anonymous.close()

  // The service worker has kept the offline counter page.
  await expect
    .poll(() => page.evaluate(async () => Boolean(await caches.match("/offline"))), { timeout: 20_000 })
    .toBe(true)

  const piece = await db().inventoryStock.findFirstOrThrow({
    where: { storeId, status: "IN_STOCK", quantity: { gt: 0 } },
    orderBy: { stockCode: "asc" },
    include: { product: { select: { name: true } } },
  })

  // No connection: opening any page shows the offline counter.
  await context.setOffline(true)
  await page.goto("/dashboard")
  await expect(page.getByRole("heading", { name: /Offline counter/ })).toBeVisible()
  await expect(page.getByText("Main billing PC “E2E Counter”")).toBeVisible()

  // The counter opens on New bill; a scanner on the Stock tab types the
  // stock code and Enter.
  await page.getByRole("tab", { name: /Stock/ }).click()
  const search = page.getByLabel("Scan a tag or search stock")
  await search.fill(piece.stockCode)
  await search.press("Enter")
  await expect(page.locator("aside")).toContainText(piece.product.name)
  await expect(page.locator("aside")).toContainText(piece.stockCode)

  await page.getByRole("tab", { name: /Parties/ }).click()
  await page.getByLabel("Search parties").fill("Ananya")
  await expect(page.getByRole("cell", { name: /Ananya Kulkarni/ })).toBeVisible()

  await page.getByRole("tab", { name: /Today's rates/ }).click()
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible()

  await context.setOffline(false)

  // Removing the PC deletes its key and its copy.
  await page.goto("/settings/offline")
  await page.getByRole("button", { name: "Remove the main billing PC" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click()
  await expect(page.getByRole("button", { name: "Make this PC the main billing PC" })).toBeVisible()
  expect(await db().offlineBillingDevice.count({ where: { storeId, revokedAt: null } })).toBe(0)
  expect(await localDevice(page, storeId)).toEqual({ device: null, snapshotAt: null })

  await page.goto("/offline")
  await expect(page.getByRole("heading", { name: "This PC isn't set up for offline use" })).toBeVisible()

  expect(crashes).toEqual([])
})
