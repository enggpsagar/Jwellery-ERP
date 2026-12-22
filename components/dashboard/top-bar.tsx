"use client";

import { Plus, ChevronDown, LogOut, AlertTriangle } from "lucide-react";
import { signOut, useSession } from "next-auth/react";
import { clearAllFormDrafts } from "@/lib/offline/form-drafts";
import { prepareOfflineForSignOut } from "@/lib/offline/offline-sync";
import Link from "next/link";

import { SidebarTrigger } from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { hasModuleAccess, ROLE_LABELS } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { avatarColor, initialsOf } from "@/lib/avatar-color";
import { GlobalSearch } from "@/components/dashboard/global-search";
import { StoreSwitcher } from "@/components/dashboard/store-switcher";
import { NotificationBell } from "@/components/dashboard/notification-bell";
import { RatesChip } from "@/components/dashboard/rates-chip";
import type { SellingRateGroup, SellingRateLastUpdate } from "@/lib/selling-rates";

type StoreOption = {
  id: string;
  name: string;
  code: string;
};

type TopBarProps = {
  stores?: StoreOption[];
  activeStoreId?: string | null;
  /** Super Admin, or anyone holding more than one store membership. */
  canSwitchStores?: boolean;
  /** The active store's plan has expired — resolved server-side (never off
   * the session token, which is frozen for the life of the login). */
  planExpired?: boolean;
  /** Active store's selling rates for the Today's Rates chip; empty hides it. */
  sellingRates?: SellingRateGroup[];
  /** Last selling-rate change (time + who), shown in the rates popover. */
  ratesUpdated?: SellingRateLastUpdate;
  /** Store Owner in the active store — may edit the rates from the chip. */
  canEditRates?: boolean;
};

export function TopBar({
  stores = [],
  activeStoreId = null,
  canSwitchStores = false,
  planExpired = false,
  sellingRates = [],
  ratesUpdated = null,
  canEditRates = false,
}: TopBarProps) {
  const { data: session } = useSession();
  const isSuperAdmin = session?.user?.role === "SUPER_ADMIN";
  // Settings is Admin/Super Admin only (enforced in middleware.ts) — hiding
  // the link for every other role matches the sidebar's own `showSettings`
  // gate (components/dashboard/app-sidebar.tsx) instead of showing a link
  // that just bounces Karigar/Staff/Manager back to /dashboard.
  const canAccessSettings =
    session?.user?.role === "ADMIN" || session?.user?.role === "SUPER_ADMIN";
  // A user whose module access doesn't cover Billing gets no billing entry
  // points in the header — middleware would bounce them off /billing anyway.
  const canAccessBilling = hasModuleAccess("billing", {
    role: session?.user?.role,
    permissions: session?.user?.permissions,
  });
  const canAccessPurchases = hasModuleAccess("purchases", {
    role: session?.user?.role,
    permissions: session?.user?.permissions,
  });
  const userName = session?.user?.name ?? "User";
  const userInitials = initialsOf(userName);
  // Same colour for the same person everywhere, derived from the name.
  const avatar = avatarColor(userName);
  const roleLabel = session?.user?.role
    ? ROLE_LABELS[session.user.role as keyof typeof ROLE_LABELS]
    : null;

  return (
    <header
      className={cn(
        "sticky top-0 z-30 flex h-16 shrink-0 items-center gap-3 px-4 md:px-6",
        // --header (globals.css) defaults to var(--background), so an
        // un-customized store renders this exactly as bg-background/85
        // always did — Branding's own Header Color field overrides --header
        // specifically, independent of the page's own background.
        "bg-[var(--header)]/85 backdrop-blur-md",
        // A gold hairline instead of the default grey rule. Drawn as a
        // gradient border-image so it fades at both ends rather than
        // stopping dead — a hard gold line across the full width reads as a
        // warning banner, which is not what a chrome divider should say.
        "border-b border-b-transparent [border-image:linear-gradient(90deg,transparent,color-mix(in_oklab,var(--chart-2)_38%,transparent),transparent)_1]",
      )}
    >
      <SidebarTrigger className="text-muted-foreground" />

      <Separator orientation="vertical" className="h-6" />

      <GlobalSearch />

      {/* Shown to a Super Admin, and to any user who belongs to more than
          one store. A single-store user has nothing to choose. Deliberately
          not additionally gated on stores.length > 0 — a Super Admin with
          zero granted stores still needs this to reach "All Stores (Global
          View)" and to see (via its own search list) that they have no
          access yet; StoreSwitcher already renders that state cleanly. For
          the non-Super-Admin branch, canSwitchStores (stores.length > 1)
          already guarantees stores.length > 0, so this never hid anything
          real for that case — only for the Super Admin one. */}
      {canSwitchStores && (
        <StoreSwitcher stores={stores} activeStoreId={activeStoreId} />
      )}

      {planExpired && (
        <Link
          href="/my-plan"
          className="flex items-center gap-2 rounded-full border border-destructive/30 bg-destructive/5 px-3 py-1.5 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="hidden sm:inline">Your plan has expired —</span>
          <span className="underline underline-offset-2">Renew now</span>
        </Link>
      )}

      <div className="ml-auto flex min-w-0 items-center gap-1.5">
        <RatesChip groups={sellingRates} canEdit={canEditRates} lastUpdate={ratesUpdated} />

        {canAccessBilling && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                // Gold, because this is the one action the bar exists to offer.
                // Deep enough (slot 2's dark step) to hold white text at 4.5:1 —
                // the light gold used for chart fills would not.
                className="bg-[var(--chart-2)] text-white shadow-sm hover:bg-[color-mix(in_oklab,var(--chart-2)_88%,black)]"
              >
                <Plus className="h-4 w-4 sm:mr-1" />
                <span className="hidden sm:inline">Sale</span>
              </Button>
            </DropdownMenuTrigger>

            <DropdownMenuContent align="end">
              {/* Pakka and Kacha are different documents with different
                  forms/number series — asking here instead of guessing
                  avoids landing on the wrong one and having to start over. */}
              <DropdownMenuItem asChild>
                <Link href="/billing/new">Tax Invoice</Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/billing/kacha/new">Estimate</Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {canAccessPurchases && (
          <Link href="/purchases/new">
            <Button
              size="sm"
              // Blue (chart-1) — distinct from Sale's gold so the two
              // don't compete for the same "primary action" read, but still
              // one of this app's own chart hues rather than an ad-hoc color.
              className="bg-[var(--chart-1)] text-white shadow-sm hover:bg-[color-mix(in_oklab,var(--chart-1)_88%,black)]"
            >
              <Plus className="h-4 w-4 sm:mr-1" />
              <span className="hidden sm:inline">Purchase</span>
            </Button>
          </Link>
        )}

        <NotificationBell />

        <Separator orientation="vertical" className="mx-1 h-6" />

        <DropdownMenu>
          <DropdownMenuTrigger aria-label="Account menu" className="inline-flex h-10 cursor-pointer items-center gap-2.5 rounded-full px-1.5 pr-2.5 transition-colors hover:bg-accent">
            <Avatar
              className="h-7 w-7 ring-1 ring-inset"
              // Ringed in the person's own hue, so the avatar reads as a
              // deliberate token rather than a grey circle.
              style={{
                // @ts-expect-error -- CSS custom property
                "--tw-ring-color": `color-mix(in oklab, ${avatar.hue} 35%, transparent)`,
              }}
            >
              <AvatarFallback
                className="text-xs font-semibold"
                style={avatar.style}
              >
                {userInitials}
              </AvatarFallback>
            </Avatar>

            {/* Name over role: two lines of hierarchy where there was one
                flat label, and the role answers "which hat am I wearing"
                for anyone who works across stores. */}
            <span className="hidden min-w-0 flex-col items-start leading-tight sm:flex">
              <span className="max-w-[9rem] truncate text-sm font-medium">
                {userName}
              </span>
              {roleLabel ? (
                <span className="text-[11px] text-muted-foreground">
                  {roleLabel}
                </span>
              ) : null}
            </span>

            <ChevronDown className="hidden h-4 w-4 text-muted-foreground sm:inline" />
          </DropdownMenuTrigger>

          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuLabel>My Account</DropdownMenuLabel>

            <DropdownMenuSeparator />

            <DropdownMenuGroup>
              <DropdownMenuItem asChild>
                <Link href="/profile">Profile</Link>
              </DropdownMenuItem>

              <DropdownMenuItem asChild>
                <Link href="/calendar">Calendar</Link>
              </DropdownMenuItem>

              {canAccessSettings ? (
                <DropdownMenuItem asChild>
                  <Link href="/settings">Store Settings</Link>
                </DropdownMenuItem>
              ) : null}

              {/* Same Admin/Super Admin gate as Settings above and the
                  sidebar's own former /users entry (app-sidebar.tsx) — moved
                  here instead of its own sidebar item. */}
              {canAccessSettings ? (
                <DropdownMenuItem asChild>
                  <Link href="/users">Users</Link>
                </DropdownMenuItem>
              ) : null}

              {/* Same Admin/Super Admin gate — moved here from its own
                  sidebar item (app-sidebar.tsx), same reasoning as Users
                  above: store-owner configuration, not a daily-use nav
                  entry. */}
              {canAccessSettings ? (
                <DropdownMenuItem asChild>
                  <Link href="/brand-guide">Branding</Link>
                </DropdownMenuItem>
              ) : null}

              {/* Artisans only reach My Jobs, Profile and Contact & FAQ
                  (middleware), so the guide isn't offered to them. */}
              {session?.user?.role !== "KARIGAR" ? (
                <DropdownMenuItem asChild>
                  <Link href="/user-guide">User Guide</Link>
                </DropdownMenuItem>
              ) : null}

              <DropdownMenuItem asChild>
                <Link href="/contact-faq">Contact & FAQ</Link>
              </DropdownMenuItem>

              {isSuperAdmin ? (
                <DropdownMenuItem asChild>
                  <Link href="/support-tickets">Support Tickets</Link>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuGroup>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              variant="destructive"
              className="cursor-pointer"
              onClick={async () => {
                clearAllFormDrafts();
                await prepareOfflineForSignOut();
                signOut({
                  callbackUrl: "/login",
                });
              }}
            >
              <LogOut className="mr-2 h-4 w-4" />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
