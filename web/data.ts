import { offerUrl } from "../shared/offer-url.js";
import type { ApiObservation, ApiProduct, Rates } from "./riven-api.js";

export { offerUrl } from "../shared/offer-url.js";

export type Availability = ApiObservation["availability"];
export type MatchStatus = ApiObservation["matchStatus"];

export type PricePoint = { observedAt: string; price: number | null; currency: string | null; discoveryPreview?: true };

// One competitor listing: its newest observation plus every earlier one.
export type Offer = {
  id: string;
  seller: string;
  // The competitor's own listing title and page, so the retailer can judge the match.
  productName: string;
  url: string | null;
  source: string;
  price: string | null;
  currency: string | null;
  shippingCost: string | null;
  shippingCurrency: string | null;
  condition: string | null;
  availability: Availability;
  matchStatus: MatchStatus;
  observedAt: string;
  collectedVia: ApiObservation["collectedVia"];
  freshness?: ApiObservation["freshness"];
  history: PricePoint[];
  // Keep reading IDs for older links. Use the local tracking ID for match and remove actions.
  observationIds: string[];
};

export type Product = {
  id: string;
  brand: string;
  name: string;
  ownPrice: string | null;
  ownCurrency: string | null;
  offers: Offer[];
  // Daily exchange rates, so offers shown in another currency can still be compared.
  rates?: Rates | null;
};

export const UNLINKED_ID = "unlinked";

// Observations arrive newest first. Prefer a collected reading over a discovery preview.
// A listing is one source and item ID; its seller can change between observations.
export function buildCatalog(products: ApiProduct[], observations: ApiObservation[], rates: Rates | null = null): Product[] {
  const offersByProduct = new Map<string, Map<string, Offer>>();
  const previewOffers = new Set<Offer>();
  for (const o of observations) {
    const productKey = o.productId ?? UNLINKED_ID;
    const listingKey = `${o.source}|${o.itemId}`;
    const listings = offersByProduct.get(productKey) ?? new Map<string, Offer>();
    offersByProduct.set(productKey, listings);
    const point: PricePoint = { observedAt: o.observedAt, price: o.price === null ? null : Number(o.price),
      currency: o.currency, ...(o.discoveryPreview ? { discoveryPreview: true } : {}) };
    const existing = listings.get(listingKey);
    if (existing) {
      existing.history.unshift(point);
      existing.observationIds.push(o.id);
      if (o.discoveryPreview || !previewOffers.delete(existing)) continue;
    }
    const current: Offer = {
      id: existing?.id ?? o.trackingId ?? o.id,
      seller: o.seller ?? "Unknown seller",
      productName: o.productName,
      url: offerUrl(o.source, o.itemId),
      source: o.source,
      price: o.price,
      currency: o.currency,
      shippingCost: o.shippingCost,
      shippingCurrency: o.shippingCurrency,
      condition: o.condition,
      availability: o.availability,
      matchStatus: existing?.matchStatus ?? o.matchStatus,
      observedAt: o.observedAt,
      collectedVia: o.collectedVia,
      freshness: o.freshness,
      history: existing?.history ?? [point],
      observationIds: existing?.observationIds ?? [o.id],
    };
    if (o.discoveryPreview) previewOffers.add(current);
    listings.set(listingKey, current);
  }

  const catalog: Product[] = products.map((p) => ({
    id: p.id,
    brand: p.brand,
    name: p.name,
    ownPrice: p.ownPrice,
    ownCurrency: p.ownCurrency,
    offers: [...(offersByProduct.get(p.id)?.values() ?? [])],
    rates,
  }));
  const unlinked = offersByProduct.get(UNLINKED_ID);
  if (unlinked) catalog.push({ id: UNLINKED_ID, brand: "", name: "Offers not linked to a product", ownPrice: null, ownCurrency: null, offers: [...unlinked.values()], rates });
  return catalog;
}

export function applyFreshnessDeadlines(products: Product[], now: number): { items: Product[]; nextStaleAt: number | null } {
  let nextStaleAt = Infinity;
  const items = products.map((product) => {
    let changed = false;
    const offers = product.offers.map((offer) => {
      const { freshness } = offer;
      if (!freshness?.staleAt || freshness.isStale) return offer;

      const deadline = Date.parse(freshness.staleAt);
      if (deadline <= now) {
        changed = true;
        return { ...offer, freshness: { ...freshness, isStale: true } };
      }
      if (deadline < nextStaleAt) nextStaleAt = deadline;
      return offer;
    });
    return changed ? { ...product, offers } : product;
  });

  return { items, nextStaleAt: Number.isFinite(nextStaleAt) ? nextStaleAt : null };
}

export function chartHistory(offer: Pick<Offer, "history" | "freshness">): PricePoint[] {
  const collected = offer.history.filter((point) => !point.discoveryPreview);
  const history = collected.length ? collected : offer.history;
  return offer.freshness?.isStale ? history.slice(0, -1) : history;
}

export function chartSeries(history: PricePoint[]): { currency: string; points: PricePoint[] }[] {
  const currencies = new Set(history.flatMap((point) => point.price !== null && point.currency ? [point.currency] : []));
  return [...currencies].map((currency) => ({
    currency,
    points: history.filter((point) => point.currency === currency || (point.price === null && point.currency === null)),
  }));
}

export function formatPrice(price: string | null, currency: string | null): string {
  if (price === null) return "Price unavailable";
  return currency === "GBP" ? `£${price}` : `${price} ${currency ?? ""}`.trim();
}
export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

// Compare confirmed, fresh prices in one currency: the retailer's own when it can be reached, else the
// first offer's. Marketplaces show prices in the visitor's local currency, so other currencies are
// converted with daily rates. A null result means some offer could not be converted.
function comparable(list: Offer[], ownCurrency: string | null = null, rates: Rates | null = null) {
  const priced = list.filter((o) => o.matchStatus === "confirmed" && o.price !== null && !o.freshness?.isStale);
  const reachable = ownCurrency !== null && (rates?.perEuro[ownCurrency] || priced.every((o) => o.currency === ownCurrency));
  const currency = reachable ? ownCurrency : priced[0]?.currency ?? null;
  const prices: number[] = [];
  let converted = false;
  for (const o of priced) {
    if (o.currency === currency) {
      prices.push(Number(o.price));
      continue;
    }
    const from = o.currency ? rates?.perEuro[o.currency] : undefined;
    const to = currency ? rates?.perEuro[currency] : undefined;
    if (!from || !to) return null;
    prices.push((Number(o.price) / from) * to);
    converted = true;
  }
  return { currency, prices, converted };
}

function summarise(list: Offer[], ownCurrency: string | null, rates: Rates | null, pick: (prices: number[]) => number): string {
  const offers = comparable(list, ownCurrency, rates);
  if (offers === null) return "Mixed currencies";
  if (offers.prices.length === 0) return formatPrice(null, null);
  const text = formatPrice(pick(offers.prices).toFixed(2), offers.currency);
  return offers.converted ? `≈ ${text}` : text;
}

// FR-07: where the retailer's own price sits among its confirmed, fresh offers; says why when it cannot tell.
export function pricePosition(product: Pick<Product, "ownPrice" | "ownCurrency" | "offers" | "rates">): string {
  if (!product.ownPrice) return "Set your price to see your position";
  const offers = comparable(product.offers, product.ownCurrency, product.rates);
  if (offers === null) return "Offers are in mixed currencies";
  if (offers.prices.length === 0) return "No confirmed offers to compare yet";
  if (offers.currency !== product.ownCurrency) return `Offers are in ${offers.currency}, not ${product.ownCurrency}`;
  const own = Number(product.ownPrice);
  if (own <= Math.min(...offers.prices)) return "You are the cheapest";
  if (own >= Math.max(...offers.prices)) return "You are the most expensive";
  return "You are in the middle";
}

export const lowestPrice = (list: Offer[], ownCurrency: string | null = null, rates: Rates | null = null) =>
  summarise(list, ownCurrency, rates, (p) => Math.min(...p));
export const averagePrice = (list: Offer[], ownCurrency: string | null = null, rates: Rates | null = null) =>
  summarise(list, ownCurrency, rates, (p) => p.reduce((a, b) => a + b, 0) / p.length);
