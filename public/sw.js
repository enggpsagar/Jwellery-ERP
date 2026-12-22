/*
 * RatnaLekha service worker (offline phase 2).
 *
 * Caches ONLY what the app is built from — hashed /_next/static files, icons,
 * fonts — plus the offline counter page (/offline). It never caches an API
 * response, a server action or a page's data: the counter's local copy lives
 * in IndexedDB (lib/offline/offline-store.ts), written by the app itself.
 *
 * When a page can't be loaded because there's no connection, the offline
 * counter is shown instead; it decides for itself whether this PC is set up.
 *
 * Bump VERSION to drop old caches.
 */
const VERSION = "rl-sw-v2"
const STATIC_CACHE = `${VERSION}-static`
const PAGE_CACHE = `${VERSION}-pages`
const OFFLINE_URL = "/offline"

self.addEventListener("install", (event) => {
  event.waitUntil(
    warmOfflinePage()
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

function isStaticAsset(url) {
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    /\.(?:woff2?|ttf|otf)$/.test(url.pathname)
  )
}

/**
 * Keeps /offline and every build file it references, so the counter opens
 * with no connection. Asked for by the app after each refresh of the local
 * copy (components/offline/offline-device-provider.tsx).
 */
async function warmOfflinePage() {
  const response = await fetch(OFFLINE_URL, { cache: "no-store", credentials: "same-origin" })
  if (!response.ok || response.redirected) return
  const html = await response.clone().text()
  const pages = await caches.open(PAGE_CACHE)
  await pages.put(OFFLINE_URL, response)
  const assets = new Set()
  for (const match of html.matchAll(/\/_next\/static\/[^"'\s)\\]+/g)) assets.add(match[0])
  const statics = await caches.open(STATIC_CACHE)
  await Promise.all(
    [...assets].map(async (path) => {
      if (await statics.match(path)) return
      try {
        const asset = await fetch(path, { credentials: "same-origin" })
        if (asset.ok) await statics.put(path, asset)
      } catch {
        // next time
      }
    }),
  )
}

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "warm-offline") {
    event.waitUntil(warmOfflinePage().catch(() => undefined))
  }
})

self.addEventListener("fetch", (event) => {
  const request = event.request
  if (request.method !== "GET") return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // Build files never change under the same name: cache first.
  if (isStaticAsset(url)) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone()
              caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy))
            }
            return response
          }),
      ),
    )
    return
  }

  // Pages: always the network. With no connection, the offline counter.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await caches.match(OFFLINE_URL)
        return cached || new Response("You're offline.", { status: 503, headers: { "Content-Type": "text/plain" } })
      }),
    )
  }
  // Everything else (API, server actions, page data) goes straight to the
  // network and is never stored.
})
