export type Rates = { date: string; perEuro: Record<string, number> };

// Converts a price for sorting and display; null when either currency has no daily rate.
export function convert(offer: { price: string; currency: string | null }, to: string, rates: Rates | null): number | null {
  const amount = Number(offer.price);
  if (offer.currency === to) return amount;
  const from = offer.currency ? rates?.perEuro[offer.currency] : undefined;
  const target = rates?.perEuro[to];
  return from && target ? (amount / from) * target : null;
}

// Marketplace-style titles are long ("Google Pixel 10 - Unlocked Android Smartphone with ..."); show the product name part.
export function shortName(name: string) {
  const cut = name.split(/\s[-–|:]\s|,\s|\s\(/)[0].trim();
  const short = cut.length >= 6 ? cut : name;
  return short.length > 70 ? `${short.slice(0, 67).trimEnd()}…` : short;
}
