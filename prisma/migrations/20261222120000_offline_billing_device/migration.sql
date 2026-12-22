-- The store's main billing PC (offline phase 2): the one device that keeps a
-- local copy of the counter's data. Only the SHA-256 of its secret is kept.

-- CreateTable
CREATE TABLE "OfflineBillingDevice" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "registeredById" TEXT,
    "registeredByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,

    CONSTRAINT "OfflineBillingDevice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OfflineBillingDevice_storeId_revokedAt_idx" ON "OfflineBillingDevice"("storeId", "revokedAt");

-- AddForeignKey
ALTER TABLE "OfflineBillingDevice" ADD CONSTRAINT "OfflineBillingDevice_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
