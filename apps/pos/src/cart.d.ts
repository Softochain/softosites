export type TenderMethod = 'cash' | 'card' | 'bkash' | 'due'
export type CartLine = { unitPriceCents: number; quantity: number; discountCents?: number }
export type Tax = { ratePercent: number; included: boolean }
export type Tender = { method: TenderMethod; amountCents: number; reference?: string | null }
export declare const TENDER_METHODS: TenderMethod[]
export declare const ROUNDING_STEPS: number[]
export declare function spread(amount: number, weights: number[]): number[]
export declare function taxOf(amountCents: number, tax: Tax | null | undefined): number
export declare function roundDown(cents: number, step: number): number
export declare function cartTotals(
  lines: CartLine[],
  opts?: { orderDiscountCents?: number; tax?: Tax | null; roundingStepCents?: number },
): {
  subtotalCents: number
  lineDiscountCents: number[]
  lineDiscountTotalCents: number
  orderDiscountCents: number
  roundingCents: number
  discountCents: number
  taxCents: number
  taxesIncluded: boolean
  totalCents: number
}
export declare function previewPayment(
  totalCents: number,
  tenders: Tender[],
  allowDue: boolean,
): {
  tenderedCents: number
  changeCents: number
  dueCents: number
  taken: { method: Exclude<TenderMethod, 'due'>; amountCents: number; reference: string | null }[]
  takenCents: number
  error: 'OVERPAID_NON_CASH' | 'UNDERPAID' | null
}
export declare function newSaleKey(): string
