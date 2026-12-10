export type Rates = { date: string; perEuro: Record<string, number> };

// Converts a price for sorting and display; null when either currency has no daily rate.
export function convert(offer: { price: string; currency: string | null }, to: string, rates: Rates | null): number | null {
  const amount = Number(offer.price);
  if (offer.currency === to) return amount;
  const from = offer.currency ? rates?.perEuro[offer.currency] : undefined;
  const target = rates?.perEuro[to];
  return from && target ? (amount / from) * target : null;
}
