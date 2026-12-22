import { expect, test } from "@playwright/test"

import type { Page } from "@playwright/test"

import { db, demoStoreId, watchForPageCrash } from "./helpers"

/**
 * Offline phase 1: a dropped connection never loses a sale being typed.
 * - the banner says when there's no connection (and when it's back),
 * - saving while offline keeps the whole form and writes nothing,
 * - a save whose request is lost says so (it might have gone through),
 * - an unsaved invoice / estimate is kept on the device and offered back.
 */

async function pickParty(page: Page) {
  await page.getByRole("combobox").filter({ hasText: "Select a party" }).click()
  await page.getByRole("option", { name: /Ananya Kulkarni/ }).click()
}

/** A complete "Create New Line Item" invoice line (same as billing.spec.ts). */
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
  await expect(page.getByText(/Still needed:/)).toHaveCount(0)
}

async function invoicesFor(itemName: string) {
  const storeId = await demoStoreId()
  return db().invoiceItem.count({ where: { invoice: { storeId }, itemName } })
}

async function keptDraftKeys(page: Page) {
  return page.evaluate(() =>
    Object.keys(window.localStorage).filter((key) => key.startsWith("rl-form-draft:")),
  )
}

test("offline: the invoice form survives a save with no connection and saves once it's back", async ({ page, context }) => {
  const crashes = watchForPageCrash(page)
  const itemName = `E2E Offline Ring ${Date.now()}`

  await page.goto("/billing/new")
  await pickParty(page)
  await fillNewLine(page, itemName)

  // 1. Offline: banner, and Create keeps everything.
  await context.setOffline(true)
  const banner = page.getByTestId("connection-banner")
  await expect(banner).toContainText("No internet connection")

  await page.getByRole("button", { name: "Create Invoice" }).click()
  await expect(page.getByText(/You're offline, so the invoice was not saved/)).toBeVisible()
  await expect(page.getByPlaceholder("Item name")).toHaveValue(itemName)
  await expect(page.getByText("Something went wrong")).toHaveCount(0)
  expect(await invoicesFor(itemName)).toBe(0)

  // 2. Back online: the banner says so.
  await context.setOffline(false)
  await expect(banner).toContainText("Back online")

  // 3. Online, but the request is lost on the way (router up, line down):
  //    we can't know if it was saved, so say so — and keep the form.
  const dropSaves = (route: import("@playwright/test").Route) =>
    route.request().method() === "POST" ? route.abort("failed") : route.continue()
  await page.route("**/billing/new", dropSaves)
  await page.getByRole("button", { name: "Create Invoice" }).click()
  await expect(page.getByText(/connection dropped while saving/)).toBeVisible()
  await expect(banner).toContainText("Can't reach the server")
  await expect(page.getByPlaceholder("Item name")).toHaveValue(itemName)
  expect(await invoicesFor(itemName)).toBe(0)

  // 4. The line comes back: the banner clears by itself, and the save works.
  await page.unroute("**/billing/new", dropSaves)
  await expect(banner).not.toContainText("Can't reach the server", { timeout: 20_000 })

  await page.getByRole("button", { name: "Create Invoice" }).click()
  await page.waitForURL(/\/billing\/(?!new)[^/]+$/)
  expect(await invoicesFor(itemName)).toBe(1)
  // Saved, so nothing is kept on the device any more.
  expect(await keptDraftKeys(page)).toEqual([])

  expect(crashes).toEqual([])
})

test("an unsaved invoice is kept on the device and offered back; Discard and Reset forget it", async ({ page }) => {
  const crashes = watchForPageCrash(page)

  await page.goto("/billing/new")
  await expect(page.getByTestId("form-draft-notice")).toHaveCount(0)
  await pickParty(page)
  await expect.poll(() => keptDraftKeys(page)).toHaveLength(1)

  // A reload (or a closed tab, or a crash) — the invoice is offered back.
  await page.reload()
  const notice = page.getByTestId("form-draft-notice")
  await expect(notice).toContainText("You have an unsaved invoice")
  await expect(notice).toContainText("Ananya Kulkarni")
  await notice.getByRole("button", { name: "Restore it" }).click()
  await expect(notice).toHaveCount(0)
  await expect(page.getByRole("combobox").filter({ hasText: /Ananya Kulkarni/ })).toBeVisible()

  // Discard forgets it.
  await page.reload()
  await page.getByTestId("form-draft-notice").getByRole("button", { name: "Discard" }).click()
  await page.reload()
  await expect(page.getByRole("combobox").filter({ hasText: "Select a party" })).toBeVisible()
  await expect(page.getByTestId("form-draft-notice")).toHaveCount(0)
  expect(await keptDraftKeys(page)).toEqual([])

  // So does the page's Reset button.
  await pickParty(page)
  await expect.poll(() => keptDraftKeys(page)).toHaveLength(1)
  await page.getByRole("button", { name: "Reset form" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Reset Form" }).click()
  await expect.poll(() => keptDraftKeys(page)).toEqual([])

  expect(crashes).toEqual([])
})

test("an unsaved estimate and quotation are kept on the device too", async ({ page }) => {
  for (const [path, label] of [
    ["/billing/kacha/new", "estimate"],
    ["/quotations/new", "quotation"],
  ] as const) {
    await page.goto(path)
    await pickParty(page)
    await expect.poll(() => keptDraftKeys(page)).not.toHaveLength(0)
    await page.reload()
    const notice = page.getByTestId("form-draft-notice")
    await expect(notice).toContainText(`You have an unsaved ${label}`)
    await notice.getByRole("button", { name: "Discard" }).click()
  }
  expect(await keptDraftKeys(page)).toEqual([])
})
