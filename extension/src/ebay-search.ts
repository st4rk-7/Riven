// Runs inside an eBay search tab (chrome.scripting), so it must not use anything from outside this function.
// Returns null while results are still loading, { blocked } for eBay's error page, or the listing cards.
export type EbayCard = { itemId: string; productName: string; price: string | null; currency: "USD" | null };

export function readEbaySearch(): { blocked: true } | { cards: EbayCard[] } | null {
  if (/Error Page \| eBay|Pardon Our Interruption/i.test(document.title)) return { blocked: true };
  const items = [...document.querySelectorAll<HTMLElement>("li[data-listingid]")]
    .filter((card) => /^\d{12}$/.test(card.dataset.listingid ?? ""));
  if (items.length === 0) {
    // A search with no results is finished, not loading.
    return document.querySelector(".srp-results, .srp-save-null-search") ? { cards: [] } : null;
  }
  const cards: EbayCard[] = [];
  for (const card of items) {
    const productName = (card.querySelector(".su-item-card__title, .s-card__title")?.textContent ?? "")
      .replace(/^New listing\s*/i, "").replace(/Opens in a new window or tab$/i, "").trim();
    const priceText = (card.querySelector(".su-item-card__price, .s-card__price")?.textContent ?? "").trim();
    // Only a single US dollar price is the seller's own; ranges and converted currencies are left out.
    const usd = /^(?:US\s*)?\$\s?([\d,]+\.\d{2})$/.exec(priceText);
    const price = usd ? Number(usd[1].replace(/,/g, "")).toFixed(2) : null;
    if (productName.length >= 3) {
      cards.push({ itemId: card.dataset.listingid!, productName: productName.slice(0, 500), price, currency: price ? "USD" : null });
    }
  }
  return { cards: cards.slice(0, 60) };
}
