-- Supplier-sheet stock import: each supplier's column matches, remembered.
CREATE TABLE "SupplierSheetMapping" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "partyKey" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "options" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupplierSheetMapping_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SupplierSheetMapping_storeId_partyKey_key" ON "SupplierSheetMapping"("storeId", "partyKey");

ALTER TABLE "SupplierSheetMapping" ADD CONSTRAINT "SupplierSheetMapping_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
