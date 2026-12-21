import { expect, test, type Page } from "@playwright/test"

import { db, demoStoreId, watchForPageCrash } from "./helpers"

// Stock codes come from a per-store counter that only moves forward
// (lib/inventory/stock-code.ts). Before it, a new piece got "highest existing
// + 1", so deleting the newest piece handed its number — and its "Stock added"
// ledger rows — to the next one.

const PRODUCT_CODE = "PRD-RING-001"

const numberOf = (code: string) => Number(/^STK-\d{4}-(\d+)$/.exec(code)?.[1] ?? NaN)

/** Opens Add Stock for the product and returns the code the form shows. */
async function openAddStock(page: Page): Promise<string> {
  await page.goto("/inventory/stock/new")
  await page.getByRole("combobox").filter({ hasText: "Select Product" }).click()
  await page.getByPlaceholder(/search/i).last().fill(PRODUCT_CODE)
  await page.getByRole("option", { name: new RegExp(PRODUCT_CODE) }).click()
  await page.locator("#grossWeight").fill("5")
  await page.locator("#netWeight").fill("4.8")
  return page.locator('input[name="stockCode"]').inputValue()
}

async function save(page: Page) {
  await page.getByRole("button", { name: "Add Stock" }).click()
  await page.waitForURL(/\/inventory\/stock$/)
}

/** The stock rows of this product added since `since`, oldest first. */
async function addedSince(storeId: string, since: Date) {
  return db().inventoryStock.findMany({
    where: { storeId, product: { productCode: PRODUCT_CODE }, createdAt: { gte: since } },
    orderBy: { createdAt: "asc" },
    select: { id: true, stockCode: true },
  })
}

async function removeStock(storeId: string, ids: string[], codes: string[]) {
  await db().pieceComponent.deleteMany({ where: { inventoryStockId: { in: ids } } })
  await db().inventoryTransaction.deleteMany({ where: { inventoryStockId: { in: ids } } })
  await db().inventoryStock.deleteMany({ where: { id: { in: ids }, storeId } })
  for (const code of codes) {
    await db().ledgerEntry.deleteMany({ where: { storeId, description: { startsWith: `Stock added — ${code}` } } })
  }
}

test("a deleted piece's stock code is never given to the next piece", async ({ page }) => {
  const crashes = watchForPageCrash(page)
  const storeId = await demoStoreId()
  const since = new Date()
  const codes: string[] = []
  try {
    await openAddStock(page)
    await save(page)
    const [first] = await addedSince(storeId, since)
    codes.push(first.stockCode)
    expect(await db().ledgerEntry.count({ where: { storeId, description: { startsWith: `Stock added — ${first.stockCode}` } } })).toBe(1)

    // Delete the newest piece; its ledger row stays, as it does in the app.
    await db().pieceComponent.deleteMany({ where: { inventoryStockId: first.id } })
    await db().inventoryTransaction.deleteMany({ where: { inventoryStockId: first.id } })
    await db().inventoryStock.delete({ where: { id: first.id } })

    const preview = await openAddStock(page)
    expect(numberOf(preview)).toBeGreaterThan(numberOf(first.stockCode))
    await save(page)
    const [second] = await addedSince(storeId, since)
    codes.push(second.stockCode)
    expect(second.stockCode).toBe(preview)
    // Only this piece's own ledger row — none of the deleted one's.
    expect(await db().ledgerEntry.count({ where: { storeId, description: { startsWith: `Stock added — ${second.stockCode}` } } })).toBe(1)
    expect(crashes).toEqual([])
  } finally {
    const rows = await addedSince(storeId, since)
    await removeStock(storeId, rows.map((row) => row.id), [...codes, ...rows.map((row) => row.stockCode)])
  }
})

test("two Add Stock forms opened together both save, with different codes", async ({ page }) => {
  const storeId = await demoStoreId()
  const since = new Date()
  const other = await page.context().newPage()
  try {
    const shownA = await openAddStock(page)
    const shownB = await openAddStock(other)
    expect(shownB).toBe(shownA) // both show the same preview…
    await save(page)
    await save(other) // …which used to fail with "Stock code already exists"
    const rows = await addedSince(storeId, since)
    expect(rows).toHaveLength(2)
    expect(rows[0].stockCode).toBe(shownA)
    expect(numberOf(rows[1].stockCode)).toBe(numberOf(shownA) + 1)
  } finally {
    await other.close()
    const rows = await addedSince(storeId, since)
    await removeStock(storeId, rows.map((row) => row.id), rows.map((row) => row.stockCode))
  }
})
