import { expect, test, type Page } from "@playwright/test"
import * as XLSX from "xlsx"
import fs from "node:fs"

import { db, demoStoreId, watchForPageCrash } from "./helpers"

/**
 * Stock › Supplier sheet: any supplier's own layout (title rows, their own
 * column names, a totals row), columns guessed + fixed + remembered per
 * supplier, every row checked before anything is saved, new designs listed
 * first, then saved as opening stock or as one purchase bill.
 */

function sheet(rows: (string | number)[][], path: string) {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Stock list")
  XLSX.writeFile(wb, path)
  return path
}

// "Wt." is not a name we guess — the user matches it by hand.
const HEADER = ["Sr", "Design No.", "Item Description", "Kt", "Pcs", "Wt.", "Net Wt", "Rate", "MC/g", "Amount", "Notes"]

async function openWith(page: Page, supplier: string, path: string) {
  await page.goto("/inventory/stock/supplier-sheet")
  await page.getByLabel("Supplier", { exact: true }).selectOption({ label: supplier })
  await page.getByLabel("Supplier sheet file").setInputFiles(path)
  await expect(page.getByLabel("Column for Item name")).toHaveValue("Item Description")
}

test("a supplier's own sheet: columns matched once and remembered, rows checked, opening stock then a purchase bill", async ({ page }) => {
  watchForPageCrash(page)
  const storeId = await demoStoreId()
  const stamp = Date.now()
  const gold = await db().storeMetal.findFirstOrThrow({ where: { storeId, name: "Gold" } })
  // The demo store sets up no purities; "916" and "22K" must both find this one.
  const p22 = await db().storeMetalPurity.upsert({
    where: { storeMetalId_label: { storeMetalId: gold.id, label: "22K" } },
    create: { storeId, storeMetalId: gold.id, label: "22K", skuCode: "22", finenessPercent: 91.6 },
    update: {},
  })
  const supplier = await db().customer.create({
    data: { storeId, name: `E2E Sheet Supplier ${stamp}`, isSupplier: true, gstType: "REGULAR", state: "Maharashtra", gstin: "27ABCDE1234F1Z5" },
  })
  const bangle = `E2E Bangle ${stamp}`
  const chain = `E2E Chain ${stamp}`
  const title = [["Shree E2E Jewellers — stock list"], ["Bill no. SL-1"], []]

  // 1. A bad row stops the whole sheet; nothing is saved.
  await openWith(page, supplier.name, sheet([...title, HEADER, ["1", `B-${stamp}`, bangle, "19K", 2, 20, "", "", "", "", ""]], "test-results/supplier-bad.xlsx"))
  await page.getByLabel("Column for Gross weight (g)").selectOption("Wt.")
  await page.getByRole("button", { name: "Check the sheet" }).click()
  await expect(page.getByText(/"19K" is not a purity of Gold/)).toBeVisible()
  await expect(page.getByRole("button", { name: /Add 1 stock entry/ })).toBeDisabled()

  // 2. Opening stock: title rows and the totals row are skipped, weights are
  //    the row's total (÷ pieces), net worked out, two new designs listed.
  const good = sheet(
    [
      ...title,
      HEADER,
      ["1", `B-${stamp}`, bangle, "916", 2, 20, "", "", "", "", "first lot"],
      ["2", `C-${stamp}`, chain, "22K", 1, 8.5, 8.4, "", "", "", ""],
      ["", "", "Total", "", 3, 28.5, "", "", "", "", ""],
    ],
    "test-results/supplier-good.xlsx",
  )
  await openWith(page, supplier.name, good)
  await expect(page.getByLabel("Column for Pieces")).toHaveValue("Pcs")
  await expect(page.getByLabel("Column for Supplier design no.")).toHaveValue("Design No.")
  await page.getByLabel("Column for Gross weight (g)").selectOption("Wt.")
  await page.getByLabel("Column for Remarks").selectOption("Notes")
  await page.getByRole("button", { name: "Check the sheet" }).click()
  const newDesigns = page.getByRole("table", { name: "New designs" })
  await expect(newDesigns.getByRole("row")).toHaveCount(3)
  await expect(newDesigns).toContainText(bangle)
  await expect(newDesigns).toContainText(`B-${stamp}`)
  await page.getByRole("button", { name: "Add 2 stock entries" }).click()
  await expect(page.getByText(/Added 2 stock entries and 2 new designs/).first()).toBeVisible()

  const bangleProduct = await db().product.findFirstOrThrow({ where: { storeId, name: bangle } })
  expect({ design: bangleProduct.designCode, metal: bangleProduct.metalTypeId, purity: bangleProduct.storeMetalPurityId }).toEqual({
    design: `B-${stamp}`,
    metal: gold.id,
    purity: p22.id,
  })
  const bangleStock = await db().inventoryStock.findFirstOrThrow({ where: { storeId, productId: bangleProduct.id } })
  expect({ qty: bangleStock.quantity, gross: Number(bangleStock.grossWeight), net: Number(bangleStock.netWeight), vendor: bangleStock.vendorId, remarks: bangleStock.remarks }).toEqual({
    qty: 2,
    gross: 10,
    net: 10,
    vendor: supplier.id,
    remarks: "first lot",
  })
  // Same metal-in entry Add Stock posts; no bill, nothing owed.
  expect(await db().ledgerEntry.count({ where: { storeId, sourceType: "ADJUSTMENT", description: { startsWith: `Stock added — ${bangleStock.stockCode} ·` } } })).toBe(1)
  expect(await db().purchase.count({ where: { storeId, vendorId: supplier.id } })).toBe(0)

  // 3. Next sheet from the same supplier: the hand-made match is remembered,
  //    the designs are found again, and it goes in as a purchase bill.
  await openWith(
    page,
    supplier.name,
    sheet(
      [
        ...title,
        HEADER,
        ["1", `B-${stamp}`, bangle, "916", 1, 10, 10, 6000, 500, "", ""],
        ["2", `C-${stamp}`, chain, "22K", 1, 8, 7.9, "", "", 51000, ""],
      ],
      "test-results/supplier-purchase.xlsx",
    ),
  )
  await expect(page.getByLabel("Column for Gross weight (g)")).toHaveValue("Wt.")
  await expect(page.getByLabel("Column for Remarks")).toHaveValue("Notes")
  await page.getByText("Purchase from this supplier").click()
  await page.getByLabel("Supplier's bill number").fill(`SL-${stamp}`)
  await page.getByLabel("GST rate").selectOption({ label: "GST 3% (Standard)" })
  await page.getByRole("button", { name: "Check the sheet" }).click()
  await expect(page.getByRole("table", { name: "New designs" })).toHaveCount(0)
  await expect(page.getByText(/Rate worked out from the amount/)).toBeVisible()
  await page.getByRole("button", { name: /Make the purchase bill \(2 rows\)/ }).click()
  await expect(page.getByText(/Purchase bill made with 2 rows/).first()).toBeVisible()

  const purchase = await db().purchase.findFirstOrThrow({ where: { storeId, vendorId: supplier.id }, include: { items: true } })
  // 6000 × 10 + 500 × 10 = 65,000; 51,000; + 3% GST = 1,19,480.
  expect({ items: purchase.items.length, total: Number(purchase.totalAmount), balance: Number(purchase.balanceAmount), bill: purchase.vendorInvoiceNumber }).toEqual({
    items: 2,
    total: 119480,
    balance: 119480,
    bill: `SL-${stamp}`,
  })
  expect(new Set(purchase.items.map((item) => item.productId))).toEqual(
    new Set([bangleProduct.id, (await db().product.findFirstOrThrow({ where: { storeId, name: chain } })).id]),
  )
  expect(await db().product.count({ where: { storeId, name: { in: [bangle, chain] } } })).toBe(2)
})

test("supplier sheet: CSV, no supplier, metal + purity in one cell, per-piece weights, an unregistered supplier's bill has no GST", async ({ page }) => {
  watchForPageCrash(page)
  const storeId = await demoStoreId()
  const stamp = Date.now()
  const gold = await db().storeMetal.findFirstOrThrow({ where: { storeId, name: "Gold" } })
  await db().storeMetalPurity.upsert({
    where: { storeMetalId_label: { storeMetalId: gold.id, label: "22K" } },
    create: { storeId, storeMetalId: gold.id, label: "22K", skuCode: "22", finenessPercent: 91.6 },
    update: {},
  })
  const ring = `E2E CSV Ring ${stamp}`
  const csv = `test-results/supplier-${stamp}.csv`
  fs.writeFileSync(csv, `Particulars,Quality,Qty,Gross Weight,Net Weight,Rate,Labour\n${ring},Gold 22K,3,4.5,4.4,6100,900\n`)

  // No supplier, CSV, no metal column and no default metal: "Gold 22K" names both.
  await page.goto("/inventory/stock/supplier-sheet")
  await page.getByLabel("Supplier", { exact: true }).selectOption({ label: "No supplier — stock we already own" })
  await page.getByLabel("Supplier sheet file").setInputFiles(csv)
  await expect(page.getByLabel("Column for Item name")).toHaveValue("Particulars")
  await expect(page.getByLabel("Column for Purity")).toHaveValue("Quality")
  await expect(page.getByLabel("Column for Making charge (₹)")).toHaveValue("Labour")
  await expect(page.getByLabel("Purchase from this supplier")).toBeDisabled()
  await page.getByLabel("Default metal").selectOption("")
  await page.getByText("for each piece").click()
  await page.getByRole("button", { name: "Check the sheet" }).click()
  await page.getByRole("button", { name: "Add 1 stock entry" }).click()
  await expect(page.getByText(/Added 1 stock entry and 1 new design/).first()).toBeVisible()
  const product = await db().product.findFirstOrThrow({ where: { storeId, name: ring } })
  const stock = await db().inventoryStock.findFirstOrThrow({ where: { storeId, productId: product.id } })
  expect({ metal: product.metalTypeId, qty: stock.quantity, gross: Number(stock.grossWeight), net: Number(stock.netWeight), vendor: stock.vendorId, making: Number(stock.makingCharge) }).toEqual({
    metal: gold.id,
    qty: 3,
    gross: 4.5,
    net: 4.4,
    vendor: null,
    making: 900,
  })

  // An unregistered supplier's bill: no GST picker, no GST on the bill.
  const supplier = await db().customer.create({ data: { storeId, name: `E2E Unreg Supplier ${stamp}`, isSupplier: true, gstType: "UNREGISTERED" } })
  await page.goto("/inventory/stock/supplier-sheet")
  await page.getByLabel("Supplier", { exact: true }).selectOption({ label: supplier.name })
  await page.getByLabel("Supplier sheet file").setInputFiles(csv)
  await expect(page.getByLabel("Column for Item name")).toHaveValue("Particulars")
  await page.getByText("Purchase from this supplier").click()
  await expect(page.getByLabel("GST rate")).toHaveCount(0)
  await page.getByText("for each piece").click()
  await page.getByRole("button", { name: "Check the sheet" }).click()
  await expect(page.getByRole("table", { name: "New designs" })).toHaveCount(0)
  await page.getByRole("button", { name: /Make the purchase bill \(1 row\)/ }).click()
  await expect(page.getByText(/Purchase bill made with 1 row\b/).first()).toBeVisible()
  const purchase = await db().purchase.findFirstOrThrow({ where: { storeId, vendorId: supplier.id } })
  // 6100 × 4.4 × 3 + 900 = 81,420, no GST.
  expect({ tax: Number(purchase.taxAmount), total: Number(purchase.totalAmount) }).toEqual({ tax: 0, total: 81420 })
})
