const MARKETPLACE_HOSTS: Record<string, string> = {
  "Amazon UK": "www.amazon.co.uk",
  "Amazon US": "www.amazon.com",
  "Amazon SG": "www.amazon.sg",
  "eBay US": "www.ebay.com",
  "eBay UK": "www.ebay.co.uk",
};
const SOURCES = new Map(Object.entries(MARKETPLACE_HOSTS).map(([source, host]) => [host.slice(4), source]));

export function sourceOf(pageUrl: unknown): string | null {
  if (typeof pageUrl !== "string" || !URL.canParse(pageUrl)) return null;
  const url = new URL(pageUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return SOURCES.get(url.hostname.replace(/^www\./, "")) ?? null;
}

// An unsuccessful check has no parsed offer, so use only IDs explicit in its URL.
export function itemIdFromPageUrl(pageUrl: unknown): string | null {
  const source = sourceOf(pageUrl);
  if (!source || typeof pageUrl !== "string") return null;
  const url = new URL(pageUrl);
  if (source.startsWith("Amazon ")) {
    return /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:\/|$)/i.exec(url.pathname)?.[1].toUpperCase() ?? null;
  }
  const listing = /^\/itm\/(?:[^/]+\/)?(\d{12})\/?$/.exec(url.pathname);
  if (!listing) return null;
  const variants = url.searchParams.getAll("var");
  if (variants.length === 0) return listing[1];
  if (variants.length !== 1 || !/^\d{1,20}$/.test(variants[0])) return null;
  return [listing[1], variants[0]].join(":");
}

// Keep only the marketplace and explicit listing ID when persisting a failed check.
export function safeAttemptPageUrl(pageUrl: string): string | null {
  const source = sourceOf(pageUrl);
  if (!source) return null;
  const itemId = itemIdFromPageUrl(pageUrl);
  return (itemId && offerUrl(source, itemId)) || "https://" + MARKETPLACE_HOSTS[source] + "/";
}

export function offerUrl(source: string, itemId: string): string | null {
  const host = MARKETPLACE_HOSTS[source];
  if (host && source.startsWith("Amazon ") && /^[A-Z0-9]{10}$/.test(itemId)) return `https://${host}/dp/${itemId}`;
  const ebayHost = source.startsWith("eBay ") ? host : null;
  const ebayId = /^(\d{12})(?::(\d{1,20}))?$/.exec(itemId);
  if (ebayHost && ebayId) return `https://${ebayHost}/itm/${ebayId[1]}${ebayId[2] ? `?var=${ebayId[2]}` : ""}`;
  return null;
}
