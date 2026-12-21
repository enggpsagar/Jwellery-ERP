import { expect, test, type Page } from "@playwright/test"
import { db, demoStoreId } from "./helpers"

/**
 * Layout check at phone width (390 px, iPhone 12–15 size) and on a
 * 1920 × 1080 desktop screen. On each page,
 * nothing may stick out past the right edge of the screen unless it sits
 * inside a sideways-scrolling box (wide tables and the invoice line-item
 * grid scroll on purpose), and every visible table must be in such a box
 * or fit. Catches a table wrapper with overflow-hidden (columns silently
 * cut off) and a row of buttons or tabs that can't wrap.
 */
const PAGES = [
  "/dashboard",
  "/billing",
  "/billing/new",
  "/billing/kacha",
  "/billing/credit-notes",
  "/customers",
  "/purchases",
  "/purchases/new",
  "/quotations",
  "/orders",
  "/inventory/products",
  "/inventory/products/new",
  "/inventory/stock",
  "/inventory/stock/new",
  "/karigars",
  "/ledger",
  "/payments/in",
  "/payments/out",
  "/metal-rates",
  "/reports",
  "/users",
  "/settings",
  "/user-guide",
]

const SCREENS = [
  { name: "a phone screen (390 px)", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  { name: "a 1920 × 1080 screen", use: { viewport: { width: 1920, height: 1080 } } },
]

async function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = window.innerWidth
    const visible = (el: Element) => {
      const style = getComputedStyle(el)
      const box = el.getBoundingClientRect()
      return style.visibility !== "hidden" && style.display !== "none" && box.width > 0 && box.height > 0
    }
    const sideways = (el: Element) => {
      for (let a: Element | null = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const o = getComputedStyle(a).overflowX
        if (o === "auto" || o === "scroll") return true
      }
      return false
    }
    const name = (el: Element) => {
      const text = ((el as HTMLElement).innerText ?? "").trim().replace(/\s+/g, " ").slice(0, 40)
      const cls = (el.getAttribute("class") ?? "").split(" ").slice(0, 4).join(".")
      return `${el.tagName.toLowerCase()}.${cls} "${text}"`
    }
    const problems: string[] = []
    for (const el of Array.from(document.querySelectorAll("main *"))) {
      if (!visible(el) || el.closest("[aria-hidden=true],.sr-only,[data-radix-popper-content-wrapper]")) continue
      if (getComputedStyle(el).position === "fixed" || sideways(el)) continue
      const right = el.getBoundingClientRect().right
      // Report only the outermost offender, not every child inside it.
      if (right > vw + 1 && el.parentElement!.getBoundingClientRect().right <= vw + 1) {
        problems.push(`past the screen edge (right ${Math.round(right)}): ${name(el)}`)
      }
    }
    for (const table of Array.from(document.querySelectorAll("main table"))) {
      if (!visible(table) || sideways(table)) continue
      let box: Element | null = table.parentElement
      while (box && getComputedStyle(box).overflowX === "visible") box = box.parentElement
      if (box && box !== document.body && table.scrollWidth > box.clientWidth + 2) {
        problems.push(`table cut off with no sideways scroll: ${name(box)}`)
      }
    }
    return problems.slice(0, 10)
  })
}

for (const screen of SCREENS) {
  test.describe(screen.name, () => {
    test.use(screen.use)

    test(`main pages fit ${screen.name}`, async ({ page }) => {
      test.setTimeout(180_000)
      const storeId = await demoStoreId()
      const first = async (model: { findFirst: (args: object) => Promise<{ id: string } | null> }) =>
        (await model.findFirst({ where: { storeId }, select: { id: true } }))?.id
      const details = [
        ["/billing", await first(db().invoice)],
        ["/inventory/stock", await first(db().inventoryStock)],
        ["/quotations", await first(db().quotation)],
        ["/billing/kacha", await first(db().kachaInvoice)],
        ["/billing/credit-notes", await first(db().creditNote)],
        ["/purchases", await first(db().purchase)],
      ]
        .filter(([, id]) => id)
        .map(([base, id]) => `${base}/${id}`)

      const failures: string[] = []
      for (const path of [...PAGES, ...details]) {
        await page.goto(path)
        await page.waitForLoadState("networkidle")
        for (const problem of await layoutProblems(page)) failures.push(`${path}: ${problem}`)
      }
      expect(failures).toEqual([])
    })
  })
}
