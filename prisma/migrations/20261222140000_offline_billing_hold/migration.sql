-- Offline phase 3: the main billing PC's hold, and offline bills' own ids.
ALTER TABLE "OfflineBillingDevice" ADD COLUMN "lastCheckInAt" TIMESTAMP(3),
ADD COLUMN "signedOffAt" TIMESTAMP(3),
ADD COLUMN "pendingCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "holdReleasedAt" TIMESTAMP(3),
ADD COLUMN "holdReleasedById" TEXT;

ALTER TABLE "Invoice" ADD COLUMN "offlineClientId" TEXT;

CREATE UNIQUE INDEX "Invoice_offlineClientId_key" ON "Invoice"("offlineClientId");
