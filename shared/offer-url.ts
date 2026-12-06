const AMAZON_HOSTS: Record<string, string> = {
  "Amazon UK": "www.amazon.co.uk",
  "Amazon US": "www.amazon.com",
  "Amazon SG": "www.amazon.sg",
};

export function offerUrl(source: string, itemId: string): string | null {
  const host = AMAZON_HOSTS[source];
  if (host && /^[A-Z0-9]{10}$/.test(itemId)) return `https://${host}/dp/${itemId}`;
  const ebayHost = source === "eBay US" ? "www.ebay.com" : source === "eBay UK" ? "www.ebay.co.uk" : null;
  const ebayId = /^(\d{12})(?::(\d{1,20}))?$/.exec(itemId);
  if (ebayHost && ebayId) return `https://${ebayHost}/itm/${ebayId[1]}${ebayId[2] ? `?var=${ebayId[2]}` : ""}`;
  return null;
}
