/**
 * How a returned invoice line is refunded — as store credit (money) or as
 * metal (fine grams of each metal, carats of each gemstone) plus whatever
 * money is left over. Pure and client-safe: the return dialog's preview and
 * createCreditNote both call it, so the two can't disagree.
 *
 * A line's money parts (all stored per line on InvoiceItem):
 *   lineTotal = metal value + making + hallmark + stones − discount + GST
 * so the metal value is what's left after the others are taken out.
 *
 * Discount comes off the making / hallmark charge first (offers are usually
 * on making); anything left of it comes off the other money parts and can
 * make the money refund negative — the party then owes that back, since a
 * gold refund gives back the full weight they were sold.
 *
 * MONEY mode: refund = line value − kept making / hallmark − kept GST.
 * METAL mode: each metal's fine weight × returned qty, less the weight
 *   deduction %, goes onto the party's metal balance; each stone whose
 *   gemstone is a store metal goes on in carats; the money refund is the
 *   charges not kept (making / hallmark, GST) and stones that aren't a
 *   store gemstone, less any discount left over.
 * A fixed extra deduction (₹, or grams of one metal) is applied once for the
 * whole credit note, by summariseRefund.
 */

export type RefundMode = "MONEY" | "METAL"

export type ReturnLineSource = {
  quantity: number
  lineTotal: number
  makingCharge: number
  hmCharge: number
  stoneCharge: number
  schemeDiscount: number
  gstAmount: number
  /** Per piece, as stored on the line (metalBreakdown). */
  metals: { metalTypeId: string | null; name: string; fineWeight: number }[]
  /** Per piece (stoneBreakdown); gemstoneId set when the stone's name is a store gemstone. */
  stones: { name: string; carats: number; gemstoneId: string | null }[]
}

export type RefundOptions = {
  mode: RefundMode
  deductMaking: boolean
  deductGst: boolean
  /** METAL mode only: % taken off each metal's fine weight. */
  weightDeductionPercent: number
}

export type MetalCredit = { metalTypeId: string; name: string; unit: "g" | "ct"; weight: number }

export type ReturnLineRefund = {
  returnQuantity: number
  /** Value of the goods returned (lineTotal share) — the credit note's line total. */
  lineValue: number
  metalValue: number
  makingKept: number
  gstKept: number
  /** Money refunded for this line before the note-level fixed ₹ deduction (may be < 0). */
  money: number
  /** METAL mode: fine grams before the weight deduction, per metal. */
  metalsGross: MetalCredit[]
  /** What goes onto the party's metal balance (METAL mode). */
  credits: MetalCredit[]
}

const r2 = (value: number) => Math.round(value * 100) / 100
const r5 = (value: number) => Math.round(value * 100000) / 100000
const r3 = (value: number) => Math.round(value * 1000) / 1000
const nz = (value: number) => (Number.isFinite(value) ? value : 0)

export function computeLineRefund(line: ReturnLineSource, returnQuantity: number, options: RefundOptions): ReturnLineRefund {
  const factor = line.quantity > 0 ? returnQuantity / line.quantity : 0
  const share = (value: number) => nz(value) * factor

  const lineValue = r2(share(line.lineTotal))
  const making = share(line.makingCharge) + share(line.hmCharge)
  const stones = share(line.stoneCharge)
  const gst = share(line.gstAmount)
  const discount = share(line.schemeDiscount)
  const metalValue = Math.max(0, lineValue - making - stones + discount - gst)

  // Discount reduces the making / hallmark charge first.
  const makingNet = Math.max(0, making - discount)
  const discountLeft = Math.max(0, discount - making)

  const makingKept = options.deductMaking ? r2(makingNet) : 0
  const gstKept = options.deductGst ? r2(gst) : 0

  if (options.mode === "MONEY") {
    return {
      returnQuantity,
      lineValue,
      metalValue: r2(metalValue),
      makingKept,
      gstKept,
      money: r2(lineValue - makingKept - gstKept),
      metalsGross: [],
      credits: [],
    }
  }

  const keep = 1 - Math.min(100, Math.max(0, nz(options.weightDeductionPercent))) / 100
  const metalsGross: MetalCredit[] = []
  const credits: MetalCredit[] = []
  for (const metal of line.metals) {
    if (!metal.metalTypeId || !(metal.fineWeight > 0)) continue
    const gross = r5(metal.fineWeight * returnQuantity)
    metalsGross.push({ metalTypeId: metal.metalTypeId, name: metal.name, unit: "g", weight: gross })
    credits.push({ metalTypeId: metal.metalTypeId, name: metal.name, unit: "g", weight: r5(gross * keep) })
  }

  // Stones that are a store gemstone go on in carats; the rest stay money.
  const totalCarats = line.stones.reduce((sum, stone) => sum + stone.carats, 0)
  let stoneCaratShare = 0
  for (const stone of line.stones) {
    if (!stone.gemstoneId || !(stone.carats > 0)) continue
    credits.push({ metalTypeId: stone.gemstoneId, name: stone.name, unit: "ct", weight: r3(stone.carats * returnQuantity) })
    stoneCaratShare += totalCarats > 0 ? stone.carats / totalCarats : 0
  }
  const stoneMoney = stones * (1 - Math.min(1, stoneCaratShare))

  const money = makingNet - makingKept + stoneMoney + gst - gstKept - discountLeft

  return {
    returnQuantity,
    lineValue,
    metalValue: r2(metalValue),
    makingKept,
    gstKept,
    money: r2(money),
    metalsGross,
    credits,
  }
}

export type ExtraDeduction = { rupees: number } | { grams: number; metalTypeId: string } | null

export type RefundSummary = {
  totalValue: number
  /** ₹ to the party (negative = they owe it). */
  money: number
  credits: MetalCredit[]
  /** ₹ the store keeps: making / hallmark + GST + fixed ₹. */
  deductionAmount: number
  error: string | null
}

/** Adds the lines up per metal and applies the one fixed extra deduction. */
export function summariseRefund(lines: ReturnLineRefund[], extra: ExtraDeduction): RefundSummary {
  const totalValue = r2(lines.reduce((sum, line) => sum + line.lineValue, 0))
  let money = lines.reduce((sum, line) => sum + line.money, 0)
  let deductionAmount = lines.reduce((sum, line) => sum + line.makingKept + line.gstKept, 0)

  const byMetal = new Map<string, MetalCredit>()
  for (const credit of lines.flatMap((line) => line.credits)) {
    const key = `${credit.metalTypeId}|${credit.unit}`
    const existing = byMetal.get(key)
    if (existing) existing.weight += credit.weight
    else byMetal.set(key, { ...credit })
  }
  const credits = [...byMetal.values()].map((credit) => ({
    ...credit,
    weight: credit.unit === "ct" ? r3(credit.weight) : r5(credit.weight),
  }))

  let error: string | null = null
  if (extra && "rupees" in extra && extra.rupees > 0) {
    // A ₹ deduction can only come out of money being refunded — never
    // leave the party owing the store on a return.
    const available = Math.max(0, r2(money))
    if (extra.rupees > available + 0.005) {
      error =
        available > 0
          ? `The ₹ deduction can't be more than the ₹${available.toFixed(2)} being refunded in money.`
          : "There's no money being refunded to take a ₹ deduction from. Use a gram deduction instead."
    }
    money -= extra.rupees
    deductionAmount += extra.rupees
  } else if (extra && "grams" in extra && extra.grams > 0) {
    const target = credits.find((credit) => credit.metalTypeId === extra.metalTypeId && credit.unit === "g")
    if (!target) error = "The extra deduction's metal isn't being credited on this return."
    else if (extra.grams > target.weight) error = `The extra deduction is more than the ${target.weight} g of ${target.name} being credited.`
    else target.weight = r5(target.weight - extra.grams)
  }

  return {
    totalValue,
    money: r2(money),
    credits: credits.filter((credit) => credit.weight > 0),
    deductionAmount: r2(deductionAmount),
    error,
  }
}

export type StoredRefund = {
  mode: RefundMode
  money: number
  credits: MetalCredit[]
  deductionAmount: number
  deductMaking: boolean
  deductGst: boolean
  weightDeductionPercent: number | null
  extraDeduction: ExtraDeduction
}

/**
 * The rows a credit note prints under its items when the refund wasn't
 * simply "the value, in money": what was kept, what went onto the party's
 * metal balance, and the money left. Empty for a plain money refund, so
 * old credit notes print exactly as before.
 */
export function refundBreakdownRows(refund: StoredRefund, totalValue: number): { label: string; value: string }[] {
  const plain = refund.mode === "MONEY" && refund.deductionAmount === 0 && Math.abs(refund.money - totalValue) < 0.005
  if (plain) return []
  const inr = (value: number) => `₹${value.toFixed(2)}`
  const rows: { label: string; value: string }[] = []
  if (refund.deductionAmount > 0) {
    const kept = [
      refund.deductMaking && "making & hallmark",
      refund.deductGst && "GST",
      refund.extraDeduction && "rupees" in refund.extraDeduction && "other",
    ].filter(Boolean)
    rows.push({ label: `Less: not refunded (${kept.join(", ")})`, value: `− ${inr(refund.deductionAmount)}` })
  }
  if (refund.mode === "METAL" && refund.weightDeductionPercent) {
    rows.push({ label: "Weight deduction (melting / loss)", value: `${refund.weightDeductionPercent}%` })
  }
  if (refund.extraDeduction && "grams" in refund.extraDeduction) {
    rows.push({ label: "Other deduction", value: `${refund.extraDeduction.grams} g` })
  }
  for (const credit of refund.credits) {
    rows.push({
      label: credit.unit === "ct" ? `${credit.name} credited` : `${credit.name} credited (fine 24K)`,
      value: credit.unit === "ct" ? `${credit.weight.toFixed(3)} ct` : `${credit.weight.toFixed(3)} g`,
    })
  }
  rows.push(
    refund.money >= 0
      ? { label: "Money refunded", value: inr(refund.money) }
      : { label: "Owed back by party (discount on returned items)", value: inr(Math.abs(refund.money)) },
  )
  return rows
}
