// System stock codes: STK-{year}-{NNNN}, one sequence per store.
//
// Numbers come from StockCodeCounter, which only moves forward — so a number
// is never handed out twice, even after its piece is deleted. (It used to be
// "highest existing + 1": deleting the newest piece gave its number to the
// next one, whose stock then shared the old piece's "Stock added — STK-…"
// ledger rows by description.) Gaps are expected: a number taken by a save
// that later fails is not reused either.
//
// The counter is also floored at the highest STK number on any stock row,
// so a code typed by hand or brought in by an import is never re-issued.
//
// Not a "use server" file — callers pass prisma or their transaction client.
// Allocating inside the caller's transaction holds the store's counter row
// until it commits, so two saves in one store take turns.
import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

const STOCK_CODE_RE = /^STK-(?:\d{4}-)?(\d+)$/;

/** "STK-2026-0042" / "STK-42" → 42; anything else → null. */
export function stockCodeNumber(code: string | null | undefined): number | null {
  const match = STOCK_CODE_RE.exec((code ?? "").trim());
  return match ? Number(match[1]) : null;
}

/** True for a code this system would generate (STK-{year}-{digits}). */
export function isSystemStockCode(code: string | null | undefined): boolean {
  return /^STK-\d{4}-\d+$/.test((code ?? "").trim());
}

export function formatStockCode(number: number, year = new Date().getFullYear()): string {
  return `STK-${year}-${String(number).padStart(4, "0")}`;
}

/** Highest STK number among codes (e.g. typed in an import file), 0 if none. */
export function highestStockCodeNumber(codes: Iterable<string | null | undefined>): number {
  let highest = 0;
  for (const code of codes) {
    const number = stockCodeNumber(code);
    if (number !== null && number > highest) highest = number;
  }
  return highest;
}

// Same pattern as STOCK_CODE_RE, capped at 9 digits so it fits an int.
const HIGHEST_ON_STOCK_SQL = `
  SELECT COALESCE(MAX(substring("stockCode" from '^STK-(?:[0-9]{4}-)?([0-9]{1,9})$')::int), 0) AS n
  FROM "InventoryStock" WHERE "storeId" = $1`;

/**
 * Takes the next `count` numbers for the store and returns their codes, in
 * order. `atLeast`: numbers up to it are treated as taken (codes typed in the
 * same import file, not yet in the table).
 */
export async function allocateStockCodes(
  db: Db,
  storeId: string,
  count: number,
  options: { atLeast?: number } = {},
): Promise<string[]> {
  const n = Math.trunc(count);
  if (n <= 0) return [];
  const atLeast = Math.max(0, Math.trunc(options.atLeast ?? 0));
  const rows = await db.$queryRawUnsafe<{ lastNumber: number }[]>(
    `WITH highest AS (${HIGHEST_ON_STOCK_SQL})
     INSERT INTO "StockCodeCounter" ("storeId", "lastNumber", "updatedAt")
     SELECT $1, GREATEST(highest.n, $2::int) + $3::int, CURRENT_TIMESTAMP FROM highest
     ON CONFLICT ("storeId") DO UPDATE
       SET "lastNumber" = GREATEST("StockCodeCounter"."lastNumber" + $3::int, EXCLUDED."lastNumber"),
           "updatedAt" = CURRENT_TIMESTAMP
     RETURNING "lastNumber"`,
    storeId,
    atLeast,
    n,
  );
  const last = Number(rows[0].lastNumber);
  const year = new Date().getFullYear();
  return Array.from({ length: n }, (_, i) => formatStockCode(last - n + 1 + i, year));
}

/** One code — see allocateStockCodes. */
export async function allocateStockCode(db: Db, storeId: string): Promise<string> {
  const [code] = await allocateStockCodes(db, storeId, 1);
  return code;
}

/**
 * The code the next allocation would give, without taking it — for showing
 * on a form. The save still allocates, so two open forms can't both use it.
 */
export async function peekNextStockCode(db: Db, storeId: string): Promise<string> {
  const rows = await db.$queryRawUnsafe<{ next: number }[]>(
    `WITH highest AS (${HIGHEST_ON_STOCK_SQL})
     SELECT GREATEST(
       COALESCE((SELECT "lastNumber" FROM "StockCodeCounter" WHERE "storeId" = $1), 0),
       (SELECT n FROM highest)
     ) + 1 AS next`,
    storeId,
  );
  return formatStockCode(Number(rows[0].next));
}
