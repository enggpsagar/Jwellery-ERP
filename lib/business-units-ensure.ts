import type { Prisma } from "@prisma/client"
import { MONEY_UNIT } from "@/lib/business-units"

/**
 * Makes sure the store settles in these metals / gemstones too, so a balance
 * posted in them (e.g. gold credited on a return) shows on the party's
 * ledger — the ledger only buckets units listed in
 * BusinessSettings.businessUnits. Never removes anything; an empty list
 * means Money only, so Money is kept.
 */
export async function ensureBusinessUnits(
  tx: Prisma.TransactionClient,
  storeId: string,
  metalTypeIds: string[],
): Promise<void> {
  if (metalTypeIds.length === 0) return
  const settings = await tx.businessSettings.findUnique({
    where: { storeId },
    select: { businessUnits: true },
  })
  if (!settings) return
  const current = settings.businessUnits.length ? settings.businessUnits : [MONEY_UNIT]
  const missing = [...new Set(metalTypeIds)].filter((id) => !current.includes(id))
  if (missing.length === 0) return
  await tx.businessSettings.update({
    where: { storeId },
    data: { businessUnits: [...current, ...missing] },
  })
}
