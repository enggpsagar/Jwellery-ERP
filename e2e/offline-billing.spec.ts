import { expect, test } from "@playwright/test"

import type { Page } from "@playwright/test"

import { formatInvoiceNumber, invoiceDatePart, nextSeq } from "../lib/billing/invoice-number"
import { db, demoStoreId, signedInPage, watchForPageCrash } from "./helpers"

/**
 * Offline phase 3: billing on the main billing PC with no connection.
 * - the PC bills from its local copy after the wait, numbering in the
 *   store's one series, with a walk-in party;
 * - meanwhile every other device is held from creating invoices;
 * - back online the bill is sent once (a resend returns the same invoice),
 *   a number someone else took is refused with the right one, and the hold
 *   ends.
 */

type Kv = Record<string, unknown>

async function idb(page: Page, op: "get" | "put", key: string, value?: unknown) {
  return page.evaluate(
    async ({ op, key, value }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("rl-offline", 1)
        request.onupgradeneeded = () => request.result.createObjectStore("kv")
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const result = await new Promise<unknown>((resolve, reject) => {
        const store = db.transaction("kv", op === "get" ? "readonly" : "readwrite").objectStore("kv")
        const request = op === "get" ? store.get(key) : store.put(value, key)
        request.onsuccess = () => resolve(op === "get" ? (request.result ?? null) : null)
        request.onerror = () => reject(request.error)
      })
      db.close()
      return result
    },
    { op, key, value },
  )
}

/** A complete "Create New Line Item" invoice line (same as offline.spec.ts). */
async function fillNewLine(page: Page, itemName: string) {
  await page.getByRole("combobox").filter({ hasText: "Search stock item" }).first().click()
  await page.getByRole("option", { name: "Create New Line Item" }).click()
  await page.getByPlaceholder("Item name").fill(itemName)
  const lineNumbers = page.locator('input[type="number"]')
  await lineNumbers.nth(0).fill("1")
  await lineNumbers.nth(2).fill("5")
  await lineNumbers.nth(3).fill("5000")
  await page.getByRole("combobox").filter({ hasText: "Select metal" }).click()
  await page.getByRole("option", { name: "Gold", exact: true }).click()
  await page.getByRole("combobox").filter({ hasText: "Select category" }).click()
  await page.getByRole("option", { name: "Ornament", exact: true }).click()
  await page.getByLabel("Gross weight", { exact: true }).first().fill("6")
  await page.getByRole("combobox").filter({ hasText: "Not recorded" }).click()
  await page.getByRole("option", { name: /Chandra Bullion Suppliers/ }).click()
}

test("the main billing PC bills offline, holds other devices, and sends the bill once when back", async ({ page, context, browser }) => {
  test.setTimeout(180_000)
  const crashes = watchForPageCrash(page)
  const storeId = await demoStoreId()
  const walkInName = `E2E Walk-in ${Date.now()}`
  const walkInPhone = `9${String(Date.now()).slice(-9)}`

  // A plain single piece to sell: not a lot, no parts.
  const [piece] = await plainPieces(storeId, 1)
  const pieceLabel = piece.product.productCode || piece.stockCode
  /** The same user on another device: the session, without this PC's device cookie. */
  const otherDeviceState = async () => {
    const state = await context.storageState()
    return { ...state, cookies: state.cookies.filter((cookie) => cookie.name !== "rl_offline_device") }
  }

  // 1. Make this browser the main billing PC (clearing any left by a run
  //    that stopped half-way).
  await db().offlineBillingDevice.updateMany({ where: { storeId, revokedAt: null }, data: { revokedAt: new Date() } })
  await page.goto("/settings/offline")
  await page.getByLabel("Name for this PC").fill("E2E Counter")
  await page.getByRole("button", { name: "Make this PC the main billing PC" }).click()
  await expect(page.getByText("This PC (“E2E Counter”) is the main billing PC")).toBeVisible()
  await expect
    .poll(() => page.evaluate(async () => Boolean(await caches.match("/offline"))), { timeout: 20_000 })
    .toBe(true)
  // The heartbeat has checked in at least once.
  await expect.poll(async () => Boolean(await idb(page, "get", `checkin:${storeId}`)), { timeout: 30_000 }).toBe(true)
  const device = await db().offlineBillingDevice.findFirstOrThrow({ where: { storeId, revokedAt: null } })
  expect(device.lastCheckInAt).not.toBeNull()

  // 2. Connection drops. Pretend it dropped three minutes ago, so the wait
  //    before the first offline number has passed (server side too).
  await context.setOffline(true)
  const checkIn = (await idb(page, "get", `checkin:${storeId}`)) as Kv & { numbering: { prefix: string; startingNo: number; count: number } }
  await idb(page, "put", `checkin:${storeId}`, { ...checkIn, at: Date.now() - 3 * 60_000 })
  await db().offlineBillingDevice.update({
    where: { id: device.id },
    data: { lastCheckInAt: new Date(Date.now() - 3 * 60_000), signedOffAt: null },
  })

  // 3. Another device is held from billing while the PC is silent.
  const otherPage = await browser.newPage({ storageState: await otherDeviceState() })
  await otherPage.goto("/billing/new")
  await otherPage.getByRole("combobox").filter({ hasText: "Select a party" }).click()
  await otherPage.getByRole("option", { name: /Ananya Kulkarni/ }).click()
  await fillNewLine(otherPage, `E2E Held ${Date.now()}`)
  await otherPage.getByRole("button", { name: "Create Invoice" }).click()
  await expect(otherPage.getByText(/main billing PC \(“E2E Counter”\) is offline/)).toBeVisible()
  await otherPage.close()

  // 4. The PC makes a bill offline, for a walk-in customer.
  await page.goto("/offline")
  await expect(page.getByRole("heading", { name: /Offline counter/ })).toBeVisible()
  await expect(page.getByTestId("offline-bill-blocked")).toHaveCount(0)

  await page.getByRole("combobox").filter({ hasText: "Select a party" }).click()
  await page.getByRole("option", { name: /Create new/ }).click()
  const walkIn = page.getByRole("dialog", { name: "Walk-in party" })
  await walkIn.getByLabel("Name").fill(walkInName)
  await walkIn.getByLabel("Phone (optional)").fill(walkInPhone)
  await walkIn.getByRole("button", { name: "Use this party" }).click()
  await expect(page.getByRole("combobox").filter({ hasText: walkInName })).toBeVisible()

  // No new line items offline — only stock from the copy.
  await page.getByRole("combobox").filter({ hasText: "Search stock item" }).first().click()
  await expect(page.getByRole("option", { name: "Create New Line Item" })).toHaveCount(0)
  await page.getByPlaceholder(/search/i).last().fill(piece.stockCode)
  await page.getByRole("option", { name: new RegExp(pieceLabel) }).first().click()

  await page.getByRole("button", { name: "Create Invoice" }).click()
  const expectedNumber = formatInvoiceNumber(checkIn.numbering.prefix, invoiceDatePart(new Date()), nextSeq(checkIn.numbering))
  await expect(page.getByTestId("offline-print-number")).toHaveText(`Bill ${expectedNumber}`)
  expect(await db().invoice.count({ where: { storeId, invoiceNumber: expectedNumber } })).toBe(0)

  const queue = (await idb(page, "get", `queue:${storeId}`)) as Array<Kv & { clientId: string; fields: Kv; walkIn: Kv }>
  expect(queue).toHaveLength(1)
  const bill = queue[0]

  await page.getByRole("button", { name: "Done" }).click()
  await page.getByRole("tab", { name: /Bills made offline/ }).click()
  await expect(page.getByTestId("offline-queue")).toContainText(expectedNumber)

  // 5. Back online: the bill is sent by itself.
  await context.setOffline(false)
  await expect(page.getByTestId("offline-sent")).toContainText(expectedNumber, { timeout: 60_000 })
  await expect(page.getByText("Nothing waiting — every bill made offline is in your books.")).toBeVisible()

  const saved = await db().invoice.findUniqueOrThrow({
    where: { offlineClientId: bill.clientId },
    include: { customer: true, items: true },
  })
  expect(saved.invoiceNumber).toBe(expectedNumber)
  expect(saved.customer.name).toBe(walkInName)
  expect(saved.customer.phone).toBe(walkInPhone)
  expect(saved.items.map((item) => item.inventoryStockId)).toContain(piece.id)
  expect((await db().inventoryStock.findUniqueOrThrow({ where: { id: piece.id } })).status).not.toBe("IN_STOCK")

  // 6. A resend (lost reply) returns the same invoice, never a second one.
  const local = (await idb(page, "get", `device:${storeId}`)) as { id: string; secret: string }
  const header = { "X-Offline-Device": `${local.id}.${local.secret}` }
  const resend = await page.request.post("/api/offline/sync", {
    headers: header,
    data: { clientId: bill.clientId, invoiceNumber: expectedNumber, fields: bill.fields, walkIn: bill.walkIn },
  })
  expect(await resend.json()).toMatchObject({ status: "SAVED", invoiceId: saved.id })
  expect(await db().invoice.count({ where: { offlineClientId: bill.clientId } })).toBe(1)
  expect(await db().customer.count({ where: { storeId, phone: walkInPhone } })).toBe(1)

  // 7. A number already used is refused with the one to use (another
  //    piece, so only the number is wrong).
  const [secondPiece] = await plainPieces(storeId, 1)
  const otherFields = { ...bill.fields, itemsJson: String(bill.fields.itemsJson).split(piece.id).join(secondPiece.id) }
  const taken = await page.request.post("/api/offline/sync", {
    headers: header,
    data: { clientId: `e2e-${Date.now()}`, invoiceNumber: expectedNumber, fields: otherFields, walkIn: bill.walkIn },
  })
  const takenBody = await taken.json()
  expect(takenBody.status, JSON.stringify(takenBody)).toBe("NUMBER_TAKEN")
  expect(takenBody.expectedNumber).toBe(
    formatInvoiceNumber(checkIn.numbering.prefix, invoiceDatePart(new Date()), nextSeq(checkIn.numbering) + 1),
  )

  // 8. The hold has ended: the PC checked in with nothing pending.
  await expect
    .poll(async () => (await db().offlineBillingDevice.findUniqueOrThrow({ where: { id: device.id } })).pendingCount, {
      timeout: 40_000,
    })
    .toBe(0)
  const other = await browser.newPage({ storageState: await otherDeviceState() })
  const heldItem = `E2E After hold ${Date.now()}`
  await other.goto("/billing/new")
  await other.getByRole("combobox").filter({ hasText: "Select a party" }).click()
  await other.getByRole("option", { name: /Ananya Kulkarni/ }).click()
  await fillNewLine(other, heldItem)
  await other.getByRole("button", { name: "Create Invoice" }).click()
  await other.waitForURL(/\/billing\/(?!new)[^/]+$/)
  await other.close()

  // Clean up: remove the PC so other specs start from scratch.
  await page.goto("/settings/offline")
  await page.getByRole("button", { name: "Remove the main billing PC" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click()
  await expect(page.getByRole("button", { name: "Make this PC the main billing PC" })).toBeVisible()

  expect(crashes).toEqual([])
})

test("the Store Owner can release the hold when the main PC went away without signing off", async ({ page }) => {
  const storeId = await demoStoreId()
  const user = await db().user.findFirstOrThrow({ where: { storeId, role: "ADMIN" } })
  const device = await db().offlineBillingDevice.create({
    data: {
      storeId,
      name: "E2E Gone PC",
      keyHash: `e2e-${Date.now()}`,
      registeredById: user.id,
      lastCheckInAt: new Date(Date.now() - 10 * 60_000),
    } as never,
  })
  try {
    await page.goto("/settings/offline")
    await expect(page.getByTestId("offline-hold")).toBeVisible()
    await page.getByRole("button", { name: "Let other devices bill now" }).click()
    await page.getByRole("dialog").getByRole("button", { name: /Let other devices bill/ }).click()
    await expect(page.getByTestId("offline-hold")).toHaveCount(0)
    const row = await db().offlineBillingDevice.findUniqueOrThrow({ where: { id: device.id } })
    expect(row.holdReleasedAt).not.toBeNull()
  } finally {
    await db().offlineBillingDevice.update({ where: { id: device.id }, data: { revokedAt: new Date() } })
  }
})

// ── Shared steps for the follow-up flows ────────────────────────────────

/**
 * Fresh plain pieces (not lots, no parts) for this test: copies of a seeded
 * plain piece with their own stock codes, so repeated runs never run out of
 * stock to sell. Created before the PC takes its local copy.
 */
async function plainPieces(storeId: string, count: number) {
  const template = await db().inventoryStock.findFirstOrThrow({
    where: { storeId, quantity: 1, netWeight: { gt: 0 }, components: { none: {} }, product: { soldByWeight: false } },
    orderBy: { stockCode: "asc" },
  })
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, stockCode: _code, tagNumber: _tag, ...fields } =
    template as typeof template & { tagNumber?: string | null }
  const stamp = Date.now()
  const pieces = []
  for (let index = 0; index < count; index += 1) {
    const created = await db().inventoryStock.create({
      data: { ...(fields as Record<string, unknown>), stockCode: `E2E-OFF-${stamp}-${index}`, tagNumber: null, status: "IN_STOCK" } as never,
      include: { product: { select: { productCode: true } } },
    })
    pieces.push(created)
  }
  return pieces
}

async function registerMainPc(page: Page, storeId: string) {
  // Start clean even if an earlier test stopped half-way.
  await db().offlineBillingDevice.updateMany({ where: { storeId, revokedAt: null }, data: { revokedAt: new Date() } })
  await page.goto("/settings/offline")
  await page.getByLabel("Name for this PC").fill("E2E Counter")
  await page.getByRole("button", { name: "Make this PC the main billing PC" }).click()
  await expect(page.getByText("This PC (“E2E Counter”) is the main billing PC")).toBeVisible()
  await expect
    .poll(() => page.evaluate(async () => Boolean(await caches.match("/offline"))), { timeout: 20_000 })
    .toBe(true)
  await expect.poll(async () => Boolean(await idb(page, "get", `checkin:${storeId}`)), { timeout: 30_000 }).toBe(true)
  return db().offlineBillingDevice.findFirstOrThrow({ where: { storeId, revokedAt: null } })
}

/** Connection drops "three minutes ago", so the PC may bill straight away. */
async function goOfflinePastTheWait(page: Page, storeId: string, deviceId: string) {
  await page.context().setOffline(true)
  const checkIn = (await idb(page, "get", `checkin:${storeId}`)) as Kv & {
    numbering: { prefix: string; startingNo: number; count: number }
  }
  await idb(page, "put", `checkin:${storeId}`, { ...checkIn, at: Date.now() - 3 * 60_000 })
  await db().offlineBillingDevice.update({
    where: { id: deviceId },
    data: { lastCheckInAt: new Date(Date.now() - 3 * 60_000), signedOffAt: null },
  })
  await page.goto("/offline")
  await expect(page.getByRole("heading", { name: /Offline counter/ })).toBeVisible()
  await expect(page.getByTestId("offline-bill-blocked")).toHaveCount(0)
  return checkIn.numbering
}

/** One offline bill to Ananya Kulkarni for the piece; returns its number. */
async function makeOfflineBill(page: Page, piece: { stockCode: string; product: { productCode: string | null } }) {
  await page.getByRole("tab", { name: /New bill/ }).click()
  await page.getByRole("combobox").filter({ hasText: "Select a party" }).click()
  await page.getByRole("option", { name: /Ananya Kulkarni/ }).click()
  await page.getByRole("combobox").filter({ hasText: "Search stock item" }).first().click()
  await page.getByPlaceholder(/search/i).last().fill(piece.stockCode)
  // The picker shows the Product Code (else the stock code); the search
  // above has narrowed it to this piece.
  await page.getByRole("option").filter({ hasText: piece.product.productCode || piece.stockCode }).first().click()
  await page.getByRole("button", { name: "Create Invoice" }).click()
  const heading = page.getByTestId("offline-print-number")
  await expect(heading).toHaveText(/^Bill /)
  const number = (await heading.textContent())!.replace(/^Bill /, "").trim()
  await page.getByRole("button", { name: "Done" }).click()
  return number
}

async function queuedBills(page: Page, storeId: string) {
  return ((await idb(page, "get", `queue:${storeId}`)) ?? []) as Array<{ clientId: string; invoiceNumber: string }>
}

async function removeMainPc(page: Page) {
  await page.goto("/settings/offline")
  await page.getByRole("button", { name: "Remove the main billing PC" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click()
  await expect(page.getByRole("button", { name: "Make this PC the main billing PC" })).toBeVisible()
}

/** The same user on another device: the session without the PC's device cookie. */
async function otherDevice(page: Page) {
  const state = await page.context().storageState()
  return page
    .context()
    .browser()!
    .newPage({ storageState: { ...state, cookies: state.cookies.filter((cookie) => cookie.name !== "rl_offline_device") } })
}

const at = (numbering: { prefix: string; startingNo: number; count: number }, offset: number) =>
  formatInvoiceNumber(numbering.prefix, invoiceDatePart(new Date()), nextSeq(numbering) + offset)

test("a number used meanwhile by another device is renumbered and flagged for a reprint", async ({ page }) => {
  test.setTimeout(180_000)
  const crashes = watchForPageCrash(page)
  const storeId = await demoStoreId()
  const [piece] = await plainPieces(storeId, 1)
  const device = await registerMainPc(page, storeId)
  const numbering = await goOfflinePastTheWait(page, storeId, device.id)

  const printed = await makeOfflineBill(page, piece)
  expect(printed).toBe(at(numbering, 0))
  const [bill] = await queuedBills(page, storeId)

  // The owner lets the other devices bill; one of them takes that number.
  await db().offlineBillingDevice.update({ where: { id: device.id }, data: { holdReleasedAt: new Date() } })
  const other = await otherDevice(page)
  await other.goto("/billing/new")
  await other.getByRole("combobox").filter({ hasText: "Select a party" }).click()
  await other.getByRole("option", { name: /Ananya Kulkarni/ }).click()
  await fillNewLine(other, `E2E Meanwhile ${Date.now()}`)
  await other.getByRole("button", { name: "Create Invoice" }).click()
  await other.waitForURL(/\/billing\/(?!new)[^/]+$/)
  await other.close()
  expect(await db().invoice.count({ where: { storeId, invoiceNumber: printed } })).toBe(1)

  // Back online: the bill is saved under the next number, marked as reprinted.
  await page.context().setOffline(false)
  await page.getByRole("tab", { name: /Bills made offline/ }).click()
  const sent = page.getByTestId("offline-sent")
  await expect(sent).toContainText(at(numbering, 1), { timeout: 60_000 })
  await expect(sent).toContainText(`printed as ${printed}`)
  const saved = await db().invoice.findUniqueOrThrow({ where: { offlineClientId: bill.clientId } })
  expect(saved.invoiceNumber).toBe(at(numbering, 1))

  await removeMainPc(page)
  expect(crashes).toEqual([])
})

test("a refused bill holds back the rest until Try again; Discard moves the later bills up", async ({ page }) => {
  test.setTimeout(240_000)
  const crashes = watchForPageCrash(page)
  const storeId = await demoStoreId()
  const [first, second, third, fourth] = await plainPieces(storeId, 4)
  const device = await registerMainPc(page, storeId)
  let numbering = await goOfflinePastTheWait(page, storeId, device.id)

  // 1. Two bills; the first piece is sold elsewhere before they are sent.
  expect(await makeOfflineBill(page, first)).toBe(at(numbering, 0))
  expect(await makeOfflineBill(page, second)).toBe(at(numbering, 1))
  const [billA, billB] = await queuedBills(page, storeId)
  await db().inventoryStock.update({ where: { id: first.id }, data: { status: "SOLD" } })

  await page.context().setOffline(false)
  await page.getByRole("tab", { name: /Bills made offline/ }).click()
  const queue = page.getByTestId("offline-queue")
  await expect(queue).toContainText("Refused:", { timeout: 60_000 })
  await expect(queue).toContainText(first.stockCode)
  // Nothing after it went through.
  expect(await db().invoice.count({ where: { offlineClientId: { in: [billA.clientId, billB.clientId] } } })).toBe(0)

  // 2. The cause is fixed; Try again sends both, in order.
  await db().inventoryStock.update({ where: { id: first.id }, data: { status: "IN_STOCK" } })
  await queue.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByText("Nothing waiting — every bill made offline is in your books.")).toBeVisible({ timeout: 60_000 })
  const savedA = await db().invoice.findUniqueOrThrow({ where: { offlineClientId: billA.clientId } })
  const savedB = await db().invoice.findUniqueOrThrow({ where: { offlineClientId: billB.clientId } })
  expect([savedA.invoiceNumber, savedB.invoiceNumber]).toEqual([at(numbering, 0), at(numbering, 1)])

  // 3. Again two bills, the first refused — this time it is discarded.
  numbering = await goOfflinePastTheWait(page, storeId, device.id)
  expect(await makeOfflineBill(page, third)).toBe(at(numbering, 0))
  expect(await makeOfflineBill(page, fourth)).toBe(at(numbering, 1))
  const [billC, billD] = await queuedBills(page, storeId)
  await db().inventoryStock.update({ where: { id: third.id }, data: { status: "SOLD" } })
  try {
    await page.context().setOffline(false)
    await page.getByRole("tab", { name: /Bills made offline/ }).click()
    await expect(queue).toContainText("Refused:", { timeout: 60_000 })
    const refusedRow = queue.getByRole("row").filter({ hasText: "Refused:" })
    await refusedRow.getByRole("button", { name: "Discard" }).click()
    await refusedRow.getByRole("button", { name: /Discard — the bills after it get new numbers/ }).click()

    // The later bill takes the discarded number and is sent.
    await expect(page.getByText("Nothing waiting — every bill made offline is in your books.")).toBeVisible({ timeout: 60_000 })
    const savedD = await db().invoice.findUniqueOrThrow({ where: { offlineClientId: billD.clientId } })
    expect(savedD.invoiceNumber).toBe(at(numbering, 0))
    await expect(page.getByTestId("offline-sent")).toContainText(`printed as ${at(numbering, 1)}`)
    expect(await db().invoice.count({ where: { offlineClientId: billC.clientId } })).toBe(0)
  } finally {
    await db().inventoryStock.update({ where: { id: third.id }, data: { status: "IN_STOCK" } })
  }

  await removeMainPc(page)
  expect(crashes).toEqual([])
})

test("signing out keeps bills that weren't sent yet; they go after the next sign-in", async ({ page }) => {
  test.setTimeout(180_000)
  const storeId = await demoStoreId()
  const [piece] = await plainPieces(storeId, 1)
  const device = await registerMainPc(page, storeId)
  await goOfflinePastTheWait(page, storeId, device.id)
  await makeOfflineBill(page, piece)
  const [bill] = await queuedBills(page, storeId)

  // Back online, but the bill can't get through before the user signs out.
  const session = (await page.context().cookies()).filter((cookie) => cookie.name.includes("next-auth"))
  await page.route("**/api/offline/sync", (route) => route.abort("failed"))
  await page.context().setOffline(false)
  await page.goto("/dashboard")
  await page.getByRole("button", { name: "Account menu" }).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await page.waitForURL(/\/login/)

  expect(await queuedBills(page, storeId)).toHaveLength(1)
  await page.goto("/offline")
  await expect(page.getByRole("heading", { name: /made offline still on this PC/ })).toBeVisible()
  expect(await db().invoice.count({ where: { offlineClientId: bill.clientId } })).toBe(0)
  const signedOff = await db().offlineBillingDevice.findUniqueOrThrow({ where: { id: device.id } })
  expect(signedOff.signedOffAt).not.toBeNull()
  expect(signedOff.pendingCount).toBe(1)

  // Signed in again: the bill is sent by itself.
  await page.unroute("**/api/offline/sync")
  await page.context().addCookies(session)
  await page.goto("/dashboard")
  await expect
    .poll(() => db().invoice.count({ where: { offlineClientId: bill.clientId } }), { timeout: 60_000 })
    .toBe(1)

  await removeMainPc(page)
})

test("a Super Admin in the store can set up the main billing PC; staff can't", async ({ browser }) => {
  test.setTimeout(120_000)
  const storeId = await demoStoreId()
  await db().offlineBillingDevice.updateMany({ where: { storeId, revokedAt: null }, data: { revokedAt: new Date() } })
  const store = await db().store.findUniqueOrThrow({ where: { id: storeId } })
  const superAdmin = await db().user.findFirstOrThrow({ where: { role: "SUPER_ADMIN" } })
  await db().storeCollaborationAccess.upsert({
    where: { storeId_superAdminUserId: { storeId, superAdminUserId: superAdmin.id } },
    create: { storeId, superAdminUserId: superAdmin.id, grantedCodeVersion: store.collaborationCodeVersion },
    update: { grantedCodeVersion: store.collaborationCodeVersion },
  })
  const page = await signedInPage(browser, superAdmin.id)
  await page.context().addCookies([
    { name: "active_store_id", value: storeId, domain: "localhost", path: "/", httpOnly: false, secure: false, sameSite: "Lax" },
  ])
  try {
    await page.goto("/settings")
    await expect(page.getByRole("link", { name: "Offline billing" })).toBeVisible()
    await expect(page.getByRole("link", { name: "Collaboration" })).toHaveCount(0)

    await page.getByRole("link", { name: "Offline billing" }).click()
    await page.getByLabel("Name for this PC").fill("E2E Support PC")
    await page.getByRole("button", { name: "Make this PC the main billing PC" }).click()
    await expect(page.getByText("This PC (“E2E Support PC”) is the main billing PC")).toBeVisible()
    await expect(page.getByTestId("offline-local-copy")).toContainText("from")
    const row = await db().offlineBillingDevice.findFirstOrThrow({ where: { storeId, revokedAt: null } })
    expect(row.registeredById).toBe(superAdmin.id)

    await removeMainPc(page)
  } finally {
    await page.context().close()
    await db().storeCollaborationAccess.deleteMany({ where: { storeId, superAdminUserId: superAdmin.id } })
  }

  // A staff member never gets the tab or the page.
  const staff = await db().user.findFirst({
    where: { storeMemberships: { some: { storeId, role: "STAFF" } }, status: "ACTIVE" },
  })
  if (staff) {
    const staffPage = await signedInPage(browser, staff.id)
    await staffPage.goto("/settings/offline")
    await expect(staffPage).toHaveURL(/\/dashboard/)
    await staffPage.context().close()
  }
})
