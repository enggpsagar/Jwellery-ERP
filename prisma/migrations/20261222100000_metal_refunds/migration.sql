-- Returns refunded in gold / stones, owner-accepted late returns, and using
-- a party's metal balance (set off against bills or handed over).

-- CreateEnum
CREATE TYPE "CreditNoteRefundMode" AS ENUM ('MONEY', 'METAL');

-- AlterEnum
ALTER TYPE "LedgerSourceType" ADD VALUE 'METAL_SETTLEMENT';

-- AlterTable
ALTER TABLE "BusinessSettings" ADD COLUMN "returnWeightDeductionPercent" DECIMAL(5,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "CreditNote" ADD COLUMN "refundMode" "CreditNoteRefundMode" NOT NULL DEFAULT 'MONEY',
ADD COLUMN "moneyRefund" DECIMAL(12,2),
ADD COLUMN "metalCredits" JSONB,
ADD COLUMN "deductionAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN "deductMaking" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "deductGst" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "weightDeductionPercent" DECIMAL(5,2),
ADD COLUMN "extraDeduction" JSONB,
ADD COLUMN "acceptedLate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "lateReason" TEXT;

-- AlterTable
ALTER TABLE "CreditNoteItem" ADD COLUMN "refundBreakdown" JSONB;
