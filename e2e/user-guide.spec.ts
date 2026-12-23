import { expect, test } from "@playwright/test"
import { db, demoStoreId, signedInPage, watchForPageCrash } from "./helpers"

/** The Store Owner's Guide (docs/USER-GUIDE.md) is shown in the app:
 *  reached from the account menu, rendered with its sections, tables and
 *  call-outs, and kept away from artisans. */
test("owner opens the User Guide from the account menu", async ({ page }) => {
  const crashes = watchForPageCrash(page)
  await page.goto("/dashboard")
  await page.getByRole("button", { name: "Account menu" }).click()
  await page.getByRole("menuitem", { name: "User Guide" }).click()
  await expect(page).toHaveURL(/\/user-guide$/)

  await expect(page.getByRole("heading", { level: 1, name: /Store Owner's Guide/ })).toBeVisible()
  // Section list links to each "## " heading.
  await page.getByRole("link", { name: "5. Day-to-day work" }).click()
  await expect(page).toHaveURL(/#5-day-to-day-work$/)
  await expect(page.getByRole("heading", { level: 2, name: "5. Day-to-day work" })).toBeInViewport()
  // Tables, nested lists and bold text render as elements, not Markdown.
  await expect(page.getByRole("columnheader", { name: "Already set up for you" })).toBeVisible()
  await expect(page.locator("li li", { hasText: "Small Local Jeweler (Composition)" })).toBeVisible()
  await expect(page.locator("main").first()).not.toContainText("**")
  // The offline billing section is listed and its table renders.
  await page.getByRole("link", { name: "6. Working without internet" }).click()
  await expect(page).toHaveURL(/#6-working-without-internet$/)
  await expect(page.getByRole("columnheader", { name: "Needs the internet" })).toBeVisible()
  expect(crashes).toEqual([])
})

test("artisans don't get the User Guide", async ({ browser }) => {
  const storeId = await demoStoreId()
  const stamp = Date.now()
  const artisan = await db().user.create({
    data: {
      name: "E2E Guide Artisan",
      email: `e2e-guide-artisan-${stamp}@example.test`,
      role: "KARIGAR",
      status: "ACTIVE",
      storeId,
      storeMemberships: { create: { storeId, role: "KARIGAR" } },
    },
  })
  try {
    const page = await signedInPage(browser, artisan.id)
    await page.goto("/user-guide")
    await expect(page).toHaveURL(/\/my-jobs/)
    await page.context().close()
  } finally {
    await db().user.delete({ where: { id: artisan.id } })
  }
})
