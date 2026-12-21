import type { Browser, Page } from "@playwright/test"
import { encode } from "next-auth/jwt"
import { PrismaClient } from "@prisma/client"
import { prismaAdapter } from "../lib/prisma-adapter"

/** Collects uncaught browser errors (a crashed component, a failed
 *  hydration) for the page's lifetime — assert it's empty at the end. */
export function watchForPageCrash(page: Page) {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  return errors
}

let prisma: PrismaClient | undefined

/** Direct DB access for asserting what a UI flow actually wrote. Same
 *  throwaway DATABASE_URL the app under test uses (see global-setup). */
export function db() {
  prisma ??= new PrismaClient({ adapter: prismaAdapter() })
  return prisma
}

export async function demoStoreId() {
  const store = await db().store.findFirstOrThrow({ where: { code: "DEMO-AURUM" }, select: { id: true } })
  return store.id
}

/** A browser context signed in as `userId` — same JWT shape global-setup mints
 *  for the demo Admin; checkedAt: 0 makes the app re-read role/store/location
 *  grants from the DB on the first request. */
export async function signedInPage(browser: Browser, userId: string): Promise<Page> {
  const user = await db().user.findUniqueOrThrow({ where: { id: userId } })
  const token = await encode({
    secret: process.env.NEXTAUTH_SECRET!,
    token: {
      sub: user.id,
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      storeId: user.storeId,
      permissions: [],
      locationIds: [],
      disabled: false,
      checkedAt: 0,
      loginAt: Date.now(),
    },
  })
  const context = await browser.newContext({
    storageState: {
      cookies: [
        {
          name: "next-auth.session-token",
          value: token,
          domain: "localhost",
          path: "/",
          expires: Math.floor(Date.now() / 1000) + 3600,
          httpOnly: true,
          secure: false,
          sameSite: "Lax",
        },
      ],
      origins: [],
    },
  })
  return context.newPage()
}
