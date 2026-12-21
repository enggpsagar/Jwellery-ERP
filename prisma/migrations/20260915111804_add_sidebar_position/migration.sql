-- CreateEnum
CREATE TYPE "SidebarPosition" AS ENUM ('LEFT', 'RIGHT');

-- AlterTable
ALTER TABLE "StoreBranding" ADD COLUMN     "sidebarPosition" "SidebarPosition" NOT NULL DEFAULT 'LEFT';
