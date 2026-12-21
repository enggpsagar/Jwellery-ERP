-- Stock codes (STK-{year}-{NNNN}) used to be "highest existing + 1", so
-- deleting the newest piece handed its number to the next one, and that
-- number's "Stock added" ledger rows then read as the new piece's. A
-- per-store counter that only moves forward replaces it
-- (lib/inventory/stock-code.ts).

-- CreateTable
CREATE TABLE "StockCodeCounter" (
    "storeId" TEXT NOT NULL,
    "lastNumber" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockCodeCounter_pkey" PRIMARY KEY ("storeId")
);

-- AddForeignKey
ALTER TABLE "StockCodeCounter" ADD CONSTRAINT "StockCodeCounter_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: start each store past every STK number it has used — on a live
-- stock row, or only still named in a ledger description (a piece deleted
-- before this migration), so those numbers aren't handed out again either.
INSERT INTO "StockCodeCounter" ("storeId", "lastNumber", "updatedAt")
SELECT s."id", GREATEST(COALESCE(stk.n, 0), COALESCE(led.n, 0)), CURRENT_TIMESTAMP
FROM "Store" s
LEFT JOIN (
    SELECT "storeId", MAX(substring("stockCode" from '^STK-(?:[0-9]{4}-)?([0-9]{1,9})$')::int) AS n
    FROM "InventoryStock"
    GROUP BY "storeId"
) stk ON stk."storeId" = s."id"
LEFT JOIN (
    SELECT l."storeId", MAX(m[1]::int) AS n
    FROM "LedgerEntry" l,
         regexp_matches(l."description", 'STK-(?:[0-9]{4}-)?([0-9]{1,9})(?![0-9])', 'g') AS m
    WHERE l."description" LIKE '%STK-%'
    GROUP BY l."storeId"
) led ON led."storeId" = s."id";
