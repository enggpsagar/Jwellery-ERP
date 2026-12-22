"use client"

import { useEffect } from "react"

/**
 * Registers public/sw.js (production builds only — in `next dev` a service
 * worker would keep serving stale files while you edit). Rendered once in
 * the root layout.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return
    if (!("serviceWorker" in navigator)) return
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Not fatal: the app works the same, just not offline.
    })
  }, [])
  return null
}
