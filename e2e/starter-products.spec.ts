import { expect, test, type Browser } from "@playwright/test"

import { db, signedInPage, watchForPageCrash } from "./helpers"
import { STARTER_PRODUCTS, seedStarterMasters } from "../lib/inventory/starter-masters"

// A new store starts with ready-made, sold-by-weight products for every
// standard gold / silver / platinum purity and for loose natural and
// lab-grown diamonds (STARTER_PRODUCTS), so it can buy and sell loose metal
// without creating products first.

/** A store made the way new stores are, with an owner and one customer. */
async function newStore() {
  const stamp = Date.now()
  const name = `E2E Starter ${stamp}`
  return db().$transaction(async (tx) => {
    const store = await tx.store.create({ data: { name, code: `E2E-START-${stamp}` } })
    await seedStarterMasters(tx, store.id)
    const location = await tx.storeLocation.create({ data: { storeId: store.id, name: "Counter" } })
    await tx.store.update({ where: { id: store.id }, data: { defaultLocationId: location.id } })
    await tx.customer.create({ data: { storeId: store.id, name: "E2E Starter Customer" } })
    const owner = await tx.user.create({
      data: {
        name: "E2E Starter Owner",
        email: `e2e-starter-${stamp}@example.test`,
        role: "ADMIN",
        status: "ACTIVE",
        storeId: store.id,
        storeMemberships: { create: { storeId: store.id, role: "ADMIN" } },
      },
    })
    return { id: store.id, name, locationId: location.id, ownerId: owner.id }
  })
}

/** Removes the store through Stores → Force Delete, as a Super Admin would. */
async function forceDelete(browser: Browser, store: { id: string; name: string }) {
  const superAdmin = await db().user.findFirstOrThrow({ where: { role: "SUPER_ADMIN" } })
  const page = await signedInPage(browser, superAdmin.id)
  await page.goto(`/stores?search=${encodeURIComponent(store.name)}`)
  await page.getByRole("cell", { name: store.name }).first().click()
  await page.getByRole("button", { name: `Delete ${store.name}` }).click()
  await page.locator("#confirm-store-name").fill(store.name)
  await page.getByRole("button", { name: "Force Delete" }).click()
  await expect.poll(async () => db().store.count({ where: { id: store.id } }), { timeout: 15000 }).toBe(0)
  await page.context().close()
}

test("a new store starts with sold-by-weight gold, silver, platinum and diamond products", async ({ browser }) => {
  const store = await newStore()
  try {
    const products = await db().product.findMany({
      where: { storeId: store.id },
      include: {
        metalType: true,
        storeMetalPurity: true,
        stoneOriginOption: true,
        category: true,
        categoryType: true,
        targetStyle: true,
        metalComponents: { include: { gstRate: true, storeMetalPurity: true } },
      },
    })
    expect(products.map((p) => p.name).sort()).toEqual(STARTER_PRODUCTS.map((p) => p.name).sort())
    expect(new Set(products.map((p) => p.productCode)).size).toBe(products.length)
    for (const product of products) {
      expect(product.soldByWeight, product.name).toBe(true)
      expect(product.targetStyle?.name, product.name).toBe("Unisex")
      expect(product.metalComponents, product.name).toHaveLength(1)
    }

    const gold22 = products.find((p) => p.name === "22 Carat Gold")!
    expect(gold22.metalType?.name).toBe("Gold")
    expect(gold22.storeMetalPurity?.label).toBe("22K")
    expect(gold22.defaultPurity).toBe("GOLD_22K")
    expect(gold22.productCode).toBe("G22-UB-001")
    expect(gold22.hsnCode).toBe("7108")
    expect(gold22.category?.name).toBe("Bullion")
    expect(gold22.metalComponents[0].storeMetalPurity?.label).toBe("22K")
    expect(Number(gold22.metalComponents[0].gstRate?.ratePercent)).toBe(3)

    const silver = products.find((p) => p.name === "Sterling Silver 925")!
    expect(silver.storeMetalPurity?.label).toBe("925")
    expect(silver.hsnCode).toBe("7106")

    const labGrown = products.find((p) => p.name === "Lab-Grown Diamond (Loose)")!
    expect(labGrown.metalType?.name).toBe("Diamond")
    expect(labGrown.stoneOriginOption?.name).toBe("Lab-Grown")
    expect(labGrown.categoryType?.name).toBe("Loose Diamond")
    expect(Number(labGrown.defaultCaratWeight)).toBe(1)
    expect(Number(labGrown.defaultNetWeight)).toBeCloseTo(0.2, 5)
    expect(labGrown.hsnCode).toBe("7104")
    // The cut & polished diamond rate is disputed — picked on the bill.
    expect(labGrown.metalComponents[0].gstRateId).toBeNull()

    // The owner sees them on the Products page.
    const page = await signedInPage(browser, store.ownerId)
    const crashes = watchForPageCrash(page)
    await page.goto("/inventory/products?search=Carat")
    await expect(page.getByText("22 Carat Gold").first()).toBeVisible()
    await expect(page.getByText("14 Carat Gold").first()).toBeVisible()
    expect(crashes).toEqual([])
    await page.context().close()
  } finally {
    await forceDelete(browser, store)
  }
})

test("a new store sells part of a 22 Carat Gold lot at 3% GST", async ({ browser }) => {
  const store = await newStore()
  try {
    const product = await db().product.findFirstOrThrow({
      where: { storeId: store.id, name: "22 Carat Gold" },
      include: { storeMetalPurity: true },
    })
    // 50 g of 22K bought earlier (as a purchase would leave it).
    const lot = await db().inventoryStock.create({
      data: {
        storeId: store.id,
        productId: product.id,
        stockCode: `E2E-STARTER-LOT-${Date.now()}`,
        metalTypeId: product.metalTypeId,
        purity: product.defaultPurity,
        purityLabel: product.storeMetalPurity?.label,
        quantity: 1,
        grossWeight: 50,
        netWeight: 50,
        fineWeight: 45.8,
        saleRate: 7000,
        locationId: store.locationId,
      },
    })

    const page = await signedInPage(browser, store.ownerId)
    const crashes = watchForPageCrash(page)
    await page.goto("/billing/new")
    await page.getByRole("combobox").filter({ hasText: "Select a party" }).click()
    await page.getByRole("option", { name: /E2E Starter Customer/ }).click()
    await page.getByRole("combobox").filter({ hasText: "Search stock item" }).first().click()
    await page.getByPlaceholder(/search/i).last().fill(product.productCode)
    await page.getByRole("option", { name: new RegExp(product.productCode) }).click()
    const sold = page.getByLabel("Net weight", { exact: true }).first()
    await expect(page.getByTestId("sale-line-lot-hint").first()).toContainText("left — sold by weight")
    await sold.fill("10")
    const rate = page.locator('input[type="number"]').nth(3)
    if (!(Number(await rate.inputValue()) > 0)) await rate.fill("7000")
    await page.getByRole("button", { name: "Create Invoice" }).click()
    await page.waitForURL(/\/billing\/(?!new)[^/]+$/)
    const invoiceId = page.url().split("/").pop()!

    const line = await db().invoiceItem.findFirstOrThrow({ where: { invoiceId, inventoryStockId: lot.id } })
    expect(Number(line.netWeight)).toBe(10)
    expect(Number(line.gstRatePercent)).toBe(3)
    const left = await db().inventoryStock.findUniqueOrThrow({ where: { id: lot.id } })
    expect(Number(left.netWeight)).toBe(40)
    expect(left.status).toBe("IN_STOCK")
    expect(crashes).toEqual([])
    await page.context().close()
  } finally {
    await forceDelete(browser, store)
  }
})
