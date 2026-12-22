import type { Metadata } from "next"
import { Suspense } from "react"

import { OfflineCounter } from "@/components/offline/offline-counter"

export const metadata: Metadata = {
  title: "Offline counter",
  robots: { index: false, follow: false },
}

/**
 * The offline counter (offline phase 2). A static page with no server data:
 * everything it shows comes from the main billing PC's local copy in
 * IndexedDB. The service worker keeps it and serves it whenever a page can't
 * load for lack of a connection; middleware lets it through without a
 * session for the same reason (with no local copy it shows nothing).
 */
export default function OfflineCounterPage() {
  // Suspense: the invoice form reads the URL's search params.
  return (
    <Suspense fallback={null}>
      <OfflineCounter />
    </Suspense>
  )
}
