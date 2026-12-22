"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { reportClientError } from "@/lib/report-client-error";
import { isNetworkError } from "@/lib/offline/connection";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  // A page that couldn't load because the connection dropped isn't a bug —
  // say so plainly, and don't report it as one.
  const connectionLost = isNetworkError(error);

  useEffect(() => {
    console.error("Dashboard route error:", error);
    if (!connectionLost) reportClientError(error);
  }, [error, connectionLost]);

  if (connectionLost) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-amber-100">
          <WifiOff className="h-6 w-6 text-amber-700" />
        </div>

        <div className="space-y-1">
          <h2 className="text-lg font-semibold">No connection</h2>
          <p className="max-w-md text-sm text-muted-foreground">
            This page needs the internet to load. Try again once the connection is back.
          </p>
        </div>

        <Button variant="outline" onClick={() => reset()}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-red-100">
        <AlertTriangle className="h-6 w-6 text-red-600" />
      </div>

      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Something went wrong</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          {error.message || "An unexpected error occurred while loading this page."}
        </p>
        {error.digest ? (
          <p className="text-xs text-muted-foreground/70">Error ID: {error.digest}</p>
        ) : null}
      </div>

      <div className="flex gap-3 pt-2">
        <Button variant="outline" onClick={() => reset()}>
          Try again
        </Button>
        <Link href="/dashboard">
          <Button>Back to Dashboard</Button>
        </Link>
      </div>
    </div>
  );
}