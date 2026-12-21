import { expect, test } from "@playwright/test"

import { db, demoStoreId, signedInPage, watchForPageCrash } from "./helpers"

/**
 * A return refunded in gold instead of store credit (createCreditNote's
 * METAL mode, lib/billing/return-refund.ts), accepted by the owner after
 * the return window, then the party's gold balance used: part set off as
 * money, the rest handed over (lib/actions/metal-balance-actions.ts).
 */

const DAY = 24 * 60 * 60 * 1000

async function seedPaidInvoice(daysAgo: number) {
  const storeId = await demoStoreId()
  const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`
  const gold = await db().storeMetal.findFirstOrThrow({ where: { storeId, name: "Gold" }, select: { id: true } })
  const customer = await db().customer.create({ data: { storeId, name: `E2E Gold Refund ${suffix}` } })
  // 10 g of 22K (9.16 g fine): metal ₹60,000 + making ₹5,000 + GST ₹3,000.
  const invoice = await db().invoice.create({
    data: {
      storeId,
      invoiceNumber: `E2E-GR-${suffix}`,
      customerId: customer.id,
      invoiceDate: new Date(Date.now() - daysAgo * DAY),
      status: "PAID",
      totalAmount: 68000,
      paidAmount: 68000,
      balanceAmount: 0,
      items: {
        create: {
          itemName: `E2E 22K Chain ${suffix}`,
          metalTypeId: gold.id,
          quantity: 1,
          grossWeight: 10,
          netWeight: 10,
          fineWeight: 9.16,
          makingCharge: 5000,
          cgstAmount: 1500,
          sgstAmount: 1500,
          lineTotal: 68000,
        },
      },
    },
    include: { items: true },
  })
  return { storeId, gold, customer, invoice, itemName: invoice.items[0].itemName }
}

test("owner accepts a late return as gold, then sets off and hands over the balance", async ({ page }) => {
  watchForPageCrash(page)
  const { storeId, gold, customer, invoice, itemName } = await seedPaidInvoice(45)

  await page.goto(`/billing/${invoice.id}`)
  await page.getByRole("button", { name: "Return Items" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("return window for this invoice expired")

  await dialog.getByLabel(`Return ${itemName}`).check()
  await dialog.getByRole("radio", { name: /Gold \/ metal by weight/ }).check()
  await dialog.getByLabel("Weight deduction (melting / loss) %").fill("2")
  const summary = dialog.getByTestId("refund-summary")
  // 9.16 g × 98% = 8.9768 g; making and GST kept → no money back.
  await expect(summary).toContainText("Gold: 8.977 g fine credited")
  await expect(summary).toContainText("Plus money refund: ₹0.00")

  // Can't save until the late return is accepted with a reason.
  const create = dialog.getByRole("button", { name: "Create Credit Note" })
  await expect(create).toBeDisabled()
  await dialog.getByLabel("Accept outside the return window").check()
  await dialog.getByLabel(/Why is it being accepted/).fill("Regular customer, approved by owner")
  await create.click()
  await expect.poll(() => db().creditNote.count({ where: { invoiceId: invoice.id } })).toBe(1)

  const note = await db().creditNote.findFirstOrThrow({ where: { invoiceId: invoice.id } })
  expect(note.refundMode).toBe("METAL")
  expect(note.acceptedLate).toBe(true)
  expect(note.lateReason).toBe("Regular customer, approved by owner")
  expect(Number(note.totalAmount)).toBe(68000)
  expect(Number(note.moneyRefund)).toBe(0)
  expect(Number(note.deductionAmount)).toBe(8000)

  const entries = await db().ledgerEntry.findMany({ where: { creditNoteId: note.id } })
  expect(entries).toHaveLength(1)
  expect(entries[0].type).toBe("CREDIT")
  expect(entries[0].metalTypeId).toBe(gold.id)
  expect(Number(entries[0].metalWeightFine)).toBeCloseTo(8.9768, 4)
  expect(Number(entries[0].amount)).toBe(0)

  const settings = await db().businessSettings.findUniqueOrThrow({ where: { storeId } })
  expect(settings.businessUnits).toContain(gold.id)
  // Bill unchanged: the refund went onto the gold balance, not money.
  expect(Number((await db().invoice.findUniqueOrThrow({ where: { id: invoice.id } })).balanceAmount)).toBe(0)

  // The credit note shows the split and the late-return reason.
  await page.goto(`/billing/credit-notes/${note.id}`)
  const refund = page.getByTestId("credit-note-refund")
  await expect(refund).toContainText("Value of items returned")
  await expect(refund).toContainText("Gold credited (fine 24K)")
  await expect(refund).toContainText("8.977 g")
  await expect(page.getByText("Regular customer, approved by owner")).toBeVisible()

  // Set off 2 g at ₹7,000/g against the party's bills (none open → store credit).
  await page.goto(`/customers/${customer.id}`)
  await page.getByRole("button", { name: "Use metal balance" }).click()
  const use = page.getByRole("dialog")
  await use.getByLabel("Fine grams (24K)").fill("2")
  await use.getByLabel(/Rate per gram/).fill("7000")
  await expect(use).toContainText("Value: ₹14000.00")
  await use.getByRole("button", { name: "Set off" }).click()
  await expect
    .poll(() => db().ledgerEntry.count({ where: { customerId: customer.id, sourceType: "METAL_SETTLEMENT" } }))
    .toBe(2)

  const money = await db().ledgerEntry.findFirstOrThrow({
    where: { customerId: customer.id, sourceType: "METAL_SETTLEMENT", type: "CREDIT" },
  })
  expect(Number(money.amount)).toBe(14000)

  // Hand over the rest (pre-filled with what's left).
  await page.getByRole("button", { name: "Use metal balance" }).click()
  await use.getByRole("radio", { name: /Hand over metal/ }).check()
  await expect(use.getByLabel("Fine grams (24K)")).toHaveValue("6.9768")
  await use.getByRole("button", { name: "Record hand-over" }).click()
  await expect
    .poll(() => db().ledgerEntry.count({ where: { customerId: customer.id, sourceType: "METAL_SETTLEMENT" } }), { timeout: 20000 })
    .toBe(3)
  await expect(page.getByRole("button", { name: "Use metal balance" })).toBeHidden()

  const metal = await db().ledgerEntry.findMany({ where: { customerId: customer.id, metalTypeId: gold.id } })
  const balance = metal.reduce((sum, e) => sum + (e.type === "CREDIT" ? 1 : -1) * Number(e.metalWeightFine ?? 0), 0)
  expect(balance).toBeCloseTo(0, 5)
})

test("store credit refund keeps the old behaviour; staff can't return late", async ({ page, browser }) => {
  watchForPageCrash(page)
  const { storeId, invoice, itemName } = await seedPaidInvoice(2)

  await page.goto(`/billing/${invoice.id}`)
  await page.getByRole("button", { name: "Return Items" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel(`Return ${itemName}`).check()
  await expect(dialog.getByTestId("refund-summary")).toContainText("Refund total: ₹68000.00")
  // A ₹ deduction can't exceed the money refunded.
  await dialog.getByLabel("Other deduction", { exact: true }).selectOption("RUPEES")
  await dialog.getByLabel("Other deduction in rupees").fill("70000")
  await expect(dialog.getByTestId("refund-summary")).toContainText("can't be more than the ₹68000.00")
  await expect(dialog.getByRole("button", { name: "Create Credit Note" })).toBeDisabled()
  await dialog.getByLabel("Other deduction", { exact: true }).selectOption("NONE")
  await dialog.getByRole("button", { name: "Create Credit Note" }).click()
  await expect.poll(() => db().creditNote.count({ where: { invoiceId: invoice.id } })).toBe(1)
  const note = await db().creditNote.findFirstOrThrow({ where: { invoiceId: invoice.id } })
  expect(note.refundMode).toBe("MONEY")
  expect(Number(note.moneyRefund)).toBe(68000)
  expect(Number((await db().invoice.findUniqueOrThrow({ where: { id: invoice.id } })).balanceAmount)).toBe(-68000)

  const late = await seedPaidInvoice(45)
  const staff = await db().user.create({
    data: {
      name: "E2E Return Staff",
      email: `e2e-return-${Date.now()}@example.test`,
      role: "STAFF",
      status: "ACTIVE",
      storeId,
      storeMemberships: { create: { storeId, role: "STAFF" } },
    },
  })
  const staffPage = await signedInPage(browser, staff.id)
  await staffPage.goto(`/billing/${late.invoice.id}`)
  await expect(staffPage.getByText(late.invoice.invoiceNumber).first()).toBeVisible()
  await expect(staffPage.getByRole("button", { name: "Return Items" })).toHaveCount(0)
  await staffPage.close()
})
