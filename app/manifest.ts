import type { MetadataRoute } from "next"

import { APP_NAME } from "@/lib/constants/app"

/**
 * Makes the app installable ("Install app" in Chrome / Edge), so the main
 * billing PC opens it in its own window and the offline counter is one click
 * away when the internet drops. See public/sw.js and CLAUDE.md "offline".
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: APP_NAME,
    short_name: APP_NAME,
    description: "Billing, stock and accounts for jewellers.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#a57918",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }
}
