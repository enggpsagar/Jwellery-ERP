import { LedgerSourceType } from "@prisma/client"

export function formatLedgerSource(
  sourceType: LedgerSourceType | string | null | undefined
) {
  if (!sourceType) return "Manual"

  switch (sourceType) {
    case LedgerSourceType.MANUAL:
      return "Manual"
    case LedgerSourceType.SALE:
      return "Sale"
    case LedgerSourceType.SALE_RETURN:
      return "Credit Note"
    case LedgerSourceType.PURCHASE:
      return "Purchase"
    case LedgerSourceType.KARIGAR_ISSUE:
      return "Artisan Issue"
    case LedgerSourceType.KARIGAR_RECEIPT:
      return "Artisan Receipt"
    case LedgerSourceType.ADJUSTMENT:
      return "Adjustment"
    case LedgerSourceType.PAYMENT_IN:
      return "Payment In"
    case LedgerSourceType.PAYMENT_OUT:
      return "Payment Out"
    case LedgerSourceType.CREDIT_APPLIED:
      return "Credit Applied"
    case LedgerSourceType.OLD_GOLD_EXCHANGE:
      return "Customer Exchange"
    case LedgerSourceType.METAL_SETTLEMENT:
      return "Metal Balance"
    default:
      return String(sourceType)
        .replaceAll("_", " ")
        .toLowerCase()
        .replace(/\b\w/g, (char) => char.toUpperCase())
  }
}
