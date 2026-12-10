// The Riven Chrome extension's fixed ID (from the "key" in extension/manifest.json).
const RIVEN_EXTENSION_ID = "npehakhmjaahoopfplbjkknaaafcphko";

type ChromeRuntime = {
  sendMessage?: (id: string, message: unknown, callback: (reply: unknown) => void) => void;
  lastError?: { message?: string };
};
type FetchReply =
  | { ok: true; price: string | null; alreadySaved?: true }
  | { ok: false; error: string; unconfirmed?: true };

type FetchResult = { message: string | null; refresh: boolean };

// Asks the extension to read an offer's Amazon page and send it to Riven.
export function fetchWithExtension(url: string): Promise<FetchResult> {
  // chrome.runtime only exists here when the extension lists this site in externally_connectable.
  const runtime = (globalThis as { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime;
  const send = runtime?.sendMessage;
  if (!send) return Promise.resolve({ message: "Install the Riven extension in Chrome to fetch prices.", refresh: false });
  return new Promise((resolve) => {
    send(RIVEN_EXTENSION_ID, { type: "fetch-offer", url }, (reply) => {
      if (runtime.lastError || !reply) {
        return resolve({ message: "The Riven extension did not confirm the check. Refresh the dashboard to see whether it completed.", refresh: false });
      }
      const result = reply as FetchReply;
      if (!result.ok) {
        return resolve({ message: result.unconfirmed ? result.error : `Fetch failed: ${result.error}`, refresh: !result.unconfirmed });
      }
      const message = result.price === null && !result.alreadySaved ? "Riven saved the check. The listing price was unavailable." : null;
      resolve({ message, refresh: true });
    });
  });
}

export type EbayCard = { itemId: string; productName: string; price: string | null; currency: "USD" | null };

// Asks the extension to search eBay in a background tab; eBay blocks the same search from Riven's server.
// Resolves to no cards when the extension is missing or the search fails.
export function searchEbayWithExtension(query: string): Promise<EbayCard[]> {
  const runtime = (globalThis as { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime;
  const send = runtime?.sendMessage;
  if (!send) return Promise.resolve([]);
  return new Promise((resolve) => {
    send(RIVEN_EXTENSION_ID, { type: "search-ebay", query }, (reply) => {
      const result = reply as { ok?: boolean; cards?: EbayCard[] } | undefined;
      resolve(!runtime.lastError && result?.ok && Array.isArray(result.cards) ? result.cards : []);
    });
  });
}
