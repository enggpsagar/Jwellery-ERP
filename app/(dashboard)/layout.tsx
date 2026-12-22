import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import Link from "next/link";
import { UserRole } from "@prisma/client";
import { ShieldCheck, Store as StoreIcon } from "lucide-react";

import { authOptions } from "@/lib/auth/auth-options";
import { prisma } from "@/lib/prisma";
import {
  getEffectiveStoreId,
  getUserStoreMemberships,
} from "@/lib/store-context";
import { getSidebarCounts } from "@/lib/actions/sidebar-actions";
import {
  BRAND_ACTION_CSS_PREFIX,
  BRAND_ACTION_KEYS,
  BRAND_FONT_STYLE_VALUE,
  BRAND_FONT_VARIABLE,
  BRAND_FONT_WEIGHT_VALUE,
  BRAND_RADIUS_VALUE,
  BRAND_STATUS_CSS_PREFIX,
  BRAND_STATUS_KEYS,
  pickReadableTextColor,
} from "@/lib/branding";

import { AppSidebar } from "@/components/dashboard/app-sidebar";
import { SessionProvider } from "@/components/providers/session-provider";
import { TopBar } from "@/components/dashboard/top-bar";
import { getSellingRateGroups, getLastSellingRateUpdate } from "@/lib/selling-rates";
import { getCachedWeightSettings } from "@/lib/weight-settings.server";
import { DEFAULT_WEIGHT_SETTINGS } from "@/lib/weight-calc";
import { WeightSettingsProvider } from "@/components/providers/weight-settings-provider";
import { ConnectionBanner } from "@/components/offline/connection-banner";
import { FormDraftScopeProvider } from "@/components/offline/form-draft-scope";
import { OfflineDeviceProvider } from "@/components/offline/offline-device-provider";

import { Button } from "@/components/ui/button";
import {
  SidebarInset,
  SidebarProvider,
} from "@/components/ui/sidebar";

/**
 * Every dashboard page's own server actions eventually call
 * requireStoreScope(), which throws once there's no store to resolve to —
 * a Super Admin who hasn't redeemed any Collaboration Code yet lands here
 * every time (the common case right after this feature shipped, since no
 * one has redeemed anything). Without this, that throw surfaced as the
 * generic error.tsx boundary ("Something went wrong") telling them to
 * "choose a store from the switcher" — which is impossible, since the
 * switcher has zero stores to offer when stores.length === 0. This renders
 * instead of {children} in exactly that case, with the one place they
 * CAN actually act: the Platform Stores console's own "Enter code" button,
 * which (deliberately) never depends on requireStoreScope().
 */
// Platform-level routes a Super Admin needs regardless of store access —
// none of them call requireStoreScope(), so they render fine on their own;
// this list only exists so the layout doesn't ALSO intercept them with the
// notice below, which would make /stores (the actual way out) unreachable.
const STORE_EXEMPT_PREFIXES = ["/stores", "/plans", "/profile", "/support-tickets", "/contact-faq"];

function NoStoreAccessNotice() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-amber-100">
        <ShieldCheck className="h-6 w-6 text-amber-600" />
      </div>

      <div className="space-y-1">
        <h2 className="text-lg font-semibold">
          Please provide the collaboration code to access this store
        </h2>
        <p className="max-w-md text-sm text-muted-foreground">
          As a Super Admin, you no longer reach a store&apos;s data by
          default. Ask the store owner for their Collaboration Code (Settings
          &gt; Collaboration on their end), then redeem it from the Platform
          Stores console.
        </p>
      </div>

      <Link href="/stores">
        <Button>Go to Stores</Button>
      </Link>
    </div>
  );
}

/**
 * A Super Admin who DOES hold at least one Collaboration Code grant, but
 * has deliberately cleared the switcher back to "All Stores (Global View)"
 * — see StoreSwitcher's own doc comment on that option and
 * resolveActiveStoreId's Super-Admin-only null branch. Every store-scoped
 * page's own server action still calls requireStoreScope() and throws in
 * this state (unchanged, and correctly so — it's the real, final guard);
 * without this notice that throw only surfaced as the generic error.tsx
 * boundary's "Something went wrong", which reads as a crash rather than the
 * expected, common result of an intentional choice. This renders instead of
 * {children} for exactly that case, on every route a store is actually
 * needed for.
 */
function SelectStoreNotice() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-blue-100">
        <StoreIcon className="h-6 w-6 text-blue-600" />
      </div>

      <div className="space-y-1">
        <h2 className="text-lg font-semibold">No store selected</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          Please select a store from the dropdown above to continue.
        </p>
      </div>
    </div>
  );
}

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession(authOptions);

  if (!session?.user) {
    redirect("/login");
  }

  const isSuperAdmin = session.user.role === UserRole.SUPER_ADMIN;

  const pathname = (await headers()).get("x-pathname") ?? "";
  const isStoreExemptRoute = STORE_EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix));

  // Store Owner Authorization: a Super Admin no longer reaches every store
  // unconditionally — getUserStoreMemberships() returns exactly the stores
  // they've redeemed a still-valid Collaboration Code for (same shape as a
  // real membership list), so this switcher is built identically for
  // everyone now. Restoring an archived store is a Platform Stores console
  // action (StoreStatusToggle et al.), not something that ever went through
  // this switcher's cookie, so excluding archived stores here (same as any
  // other member) doesn't block that.
  const [memberships, activeStoreId] = await Promise.all([
    getUserStoreMemberships(),
    getEffectiveStoreId(),
  ]);

  // /my-plan is "a store owner's own plan" (see its own doc comment) — it
  // has no meaning for a Super Admin, who owns no store of their own.
  // Exempting it like the routes above would just move the crash into the
  // page itself (getOwnStorePlan() has nothing to resolve without an active
  // store); sending them to the Stores console instead is where a Super
  // Admin actually manages every store's plan.
  if (isSuperAdmin && !activeStoreId && pathname.startsWith("/my-plan")) {
    redirect("/stores");
  }

  const stores = memberships.map((m) => ({
    id: m.storeId,
    name: m.storeName,
    code: m.storeCode,
    isArchived: false,
  }));

  // Brand the sidebar with the store actually being worked in, not the one
  // on the User row — those differ the moment someone switches.
  // Role in the active store, not on the User row (same rule as
  // resolveAccess): an Admin of one store may be Staff in this one.
  const activeRole = isSuperAdmin
    ? UserRole.SUPER_ADMIN
    : memberships.find((m) => m.storeId === activeStoreId)?.role ?? session.user.role;
  // Karigars see only their own jobs, never store prices.
  const showRates = Boolean(activeStoreId) && activeRole !== UserRole.KARIGAR;

  const [storeInfo, sidebarCounts, brandingSettings, sellingRates, ratesUpdated, weightSettings] = await Promise.all([
    activeStoreId
      ? prisma.store.findUnique({
          where: { id: activeStoreId },
          select: {
            name: true,
            planExpiresAt: true,
            businessSettings: { select: { logoUrl: true } },
          },
        })
      : Promise.resolve(null),
    getSidebarCounts(activeStoreId, session.user.role),
    // Store-customized theme (see /brand-guide, lib/actions/branding-actions.ts)
    // — a store that's never opened Branding has no row at all, which is
    // exactly "use every app default," same as a null field on one that does.
    activeStoreId
      ? prisma.storeBranding.findUnique({ where: { storeId: activeStoreId } })
      : Promise.resolve(null),
    showRates && activeStoreId ? getSellingRateGroups(activeStoreId) : Promise.resolve([]),
    showRates && activeStoreId ? getLastSellingRateUpdate(activeStoreId) : Promise.resolve(null),
    // Settings > Weights for every form's live net / fine preview (cached per store).
    activeStoreId ? getCachedWeightSettings(activeStoreId) : Promise.resolve(DEFAULT_WEIGHT_SETTINGS),
  ]);

  // Resolved fresh on every layout render, not read off the session token —
  // see lib/store-context.ts's EXPIRED_PLAN_MESSAGE doc comment for why the
  // JWT can't be trusted for this (it's signed once at login and never
  // re-signed for the life of the session).
  const isPlanExpired = Boolean(
    storeInfo?.planExpiresAt && storeInfo.planExpiresAt < new Date()
  );

  // Every field below is independently optional, so a store that has only
  // ever changed (say) the font gets exactly one override here — everything
  // else keeps inheriting the app's real default from globals.css untouched.
  // `display: contents` on the wrapper below means this carries zero layout
  // footprint of its own; it exists purely to put these custom properties
  // somewhere in the tree above the sidebar/topbar/page content that reads
  // them, without duplicating them onto each.
  const brandingStyle: Record<string, string> = {};
  if (brandingSettings?.accentColor) {
    brandingStyle["--chart-2"] = brandingSettings.accentColor;
    // Keeps the focus ring matching a customized accent instead of the
    // app's fixed gold-ish default — only when an accent is actually
    // customized, so an un-customized store's ring is unaffected.
    brandingStyle["--ring"] = "var(--chart-2)";
  }
  if (brandingSettings?.backgroundColor) {
    brandingStyle["--background"] = brandingSettings.backgroundColor;
  }
  if (brandingSettings?.cardColor) {
    brandingStyle["--card"] = brandingSettings.cardColor;
  }
  if (brandingSettings?.foregroundColor) {
    brandingStyle["--foreground"] = brandingSettings.foregroundColor;
    brandingStyle["--card-foreground"] = brandingSettings.foregroundColor;
  }
  if (brandingSettings?.sidebarColor) {
    brandingStyle["--sidebar"] = brandingSettings.sidebarColor;
    brandingStyle["--sidebar-foreground"] = pickReadableTextColor(brandingSettings.sidebarColor);
  }
  if (brandingSettings?.headerColor) {
    brandingStyle["--header"] = brandingSettings.headerColor;
  }

  // Edit/Delete/Cancel/Export/Import — each an independent bg swatch with
  // an auto-picked readable text color (see pickReadableTextColor's own
  // comment), applied only for the ones a store actually customized.
  for (const key of BRAND_ACTION_KEYS) {
    const value = brandingSettings?.[key];
    if (!value) continue;
    const prefix = BRAND_ACTION_CSS_PREFIX[key];
    brandingStyle[`--${prefix}-bg`] = value;
    brandingStyle[`--${prefix}-text`] = pickReadableTextColor(value);
    // Cancel's own border tracks its bg once customized, so a solid fill
    // doesn't show the old neutral outline-style border around it — see
    // button.tsx's `cancel` variant, which always renders this border.
    if (key === "cancelColor") {
      brandingStyle["--btn-cancel-border"] = value;
    }
  }

  // Draft/Pending/Completed/Active/Inactive status-bucket colors — same
  // auto-text-color rule as the action colors above.
  for (const key of BRAND_STATUS_KEYS) {
    const value = brandingSettings?.[key];
    if (!value) continue;
    const prefix = BRAND_STATUS_CSS_PREFIX[key];
    brandingStyle[`--${prefix}-bg`] = value;
    brandingStyle[`--${prefix}-text`] = pickReadableTextColor(value);
  }

  if (brandingSettings && brandingSettings.fontFamily !== "INTER") {
    brandingStyle["--font-sans"] = BRAND_FONT_VARIABLE[brandingSettings.fontFamily];
  }
  // Font Weight/Style are NOT set into brandingStyle as CSS custom
  // properties the way every other field above is — font-weight/font-style
  // are *inherited* properties, and inheritance can never win against any
  // rule that directly matches a descendant element, no matter how specific
  // or !important a rule on this wrapper (or `html`) is. Almost every
  // visible element in this app (headings, labels, table cells, buttons)
  // sets its own explicit Tailwind font-weight utility
  // (font-medium/semibold/bold), which directly matches that element and so
  // always wins over an inherited value — a `--brand-font-weight` custom
  // property here would only ever have reached genuinely unstyled text like
  // a bare <p>. fontWeightOverride/fontStyleOverride below instead render a
  // real `* { ... !important }` rule (see the <style> tag below) that
  // targets every element directly — but ONLY when actually customized: the
  // rule must not exist in the DOM at all for a store that hasn't touched
  // this, since even an "!important: normal" fallback would incorrectly
  // stomp every component's own intentional font-weight for every
  // uncustomized store.
  const fontWeightOverride =
    brandingSettings && brandingSettings.fontWeight !== "NORMAL"
      ? BRAND_FONT_WEIGHT_VALUE[brandingSettings.fontWeight]
      : null;
  const fontStyleOverride =
    brandingSettings && brandingSettings.fontStyle !== "NORMAL"
      ? BRAND_FONT_STYLE_VALUE[brandingSettings.fontStyle]
      : null;

  if (brandingSettings && brandingSettings.radius !== "DEFAULT") {
    brandingStyle["--radius"] = BRAND_RADIUS_VALUE[brandingSettings.radius];
  }

  // Groundwork for a store owner's own screen-layout preference (which
  // physical edge the nav sidebar renders against) — <Sidebar side=...>
  // already fully supports "right" (it's the same primitive the mobile
  // drawer already relies on), and AppSidebar/SidebarProvider both already
  // accept it. Hardcoded to "left" for now: the per-store setting itself
  // (a new StoreBranding.sidebarPosition column) needs a database migration
  // that hasn't been applied yet, so reading it here would break every
  // dashboard page the moment this deploys. Swap this for the real read
  // once that migration is live.
  const sidebarSide = "left" as "left" | "right";

  const sidebar = (
    <AppSidebar
      storeName={storeInfo?.name}
      storeLogoUrl={storeInfo?.businessSettings?.logoUrl}
      counts={sidebarCounts}
      side={sidebarSide}
    />
  );

  const content = (
    <SidebarInset>
      <TopBar
        stores={stores}
        activeStoreId={activeStoreId}
        canSwitchStores={isSuperAdmin || stores.length > 1}
        planExpired={isPlanExpired}
        sellingRates={sellingRates}
        ratesUpdated={ratesUpdated}
        canEditRates={activeRole === UserRole.ADMIN || activeRole === UserRole.SUPER_ADMIN}
      />

      {/* No connection / connection back — see components/offline. */}
      <ConnectionBanner />

      {/* bg-background, not a hardcoded slate — this is the one thing
          the whole page area actually shows a customized backgroundColor
          on; a fixed color here would make that Branding option
          silently do nothing for most of the visible screen. */}
      {/* overflow-x-hidden here (not just min-w-0, which alone didn't
          stop it — see the billing/new page investigation) is what
          actually enforces this column's width as a hard boundary, so
          a deeply nested fixed-min-width element (e.g. invoice-form.tsx's
          compact line-items grid, min-w-[900px] in its own
          overflow-x-auto) scrolls within that boundary instead of
          silently growing the whole page past the viewport. Every page
          in the app renders through this one wrapper, so this is a
          single, app-wide fix rather than one per page. */}
      <main className="flex min-w-0 flex-1 flex-col overflow-x-hidden bg-background p-6">
        {isSuperAdmin && !isStoreExemptRoute && stores.length === 0 ? (
          <NoStoreAccessNotice />
        ) : isSuperAdmin && !isStoreExemptRoute && !activeStoreId ? (
          <SelectStoreNotice />
        ) : (
          children
        )}
      </main>
    </SidebarInset>
  );

  return (
    // display: contents — zero layout footprint of its own. Exists only to
    // carry a customized store's theme overrides (if any) to everything
    // below it via plain CSS custom-property inheritance, without touching
    // SidebarProvider's own root element or duplicating these onto each of
    // AppSidebar/TopBar/main individually.
    <div
      className="contents"
      style={brandingStyle as React.CSSProperties}
      data-hide-icons={brandingSettings?.showIcons === false ? "true" : undefined}
    >
      {(fontWeightOverride || fontStyleOverride) && (
        <style>{`
          * {
            ${fontWeightOverride ? `font-weight: ${fontWeightOverride} !important;` : ""}
            ${fontStyleOverride ? `font-style: ${fontStyleOverride} !important;` : ""}
          }
        `}</style>
      )}
      <SessionProvider session={session}>
        <WeightSettingsProvider value={weightSettings}>
        {/* Which unsaved sale forms kept on this device belong to this user
            in this store (components/offline/use-form-autosave.tsx). */}
        <FormDraftScopeProvider userId={session.user.id} storeId={activeStoreId}>
        {/* Keeps the main billing PC's local copy fresh; inert elsewhere. */}
        <OfflineDeviceProvider storeId={activeStoreId}>
        <SidebarProvider side={sidebarSide}>
          {/* DOM order, not just <Sidebar side=...>, is what actually moves
              the sidebar to the right — see sidebarSide's own comment above. */}
          {sidebarSide === "right" ? (
            <>
              {content}
              {sidebar}
            </>
          ) : (
            <>
              {sidebar}
              {content}
            </>
          )}
        </SidebarProvider>
        </OfflineDeviceProvider>
        </FormDraftScopeProvider>
        </WeightSettingsProvider>
      </SessionProvider>
    </div>
  );
}