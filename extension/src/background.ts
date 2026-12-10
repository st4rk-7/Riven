import type { Site } from "../../server/sources/sites.js";
import { type Capture, capturePage } from "./capture.js";
import { type EbayCard, readEbaySearch } from "./ebay-search.js";
import {
  CollectionError, collectionAction, collectionWorkspace, dueListings, flushPendingAttempts,
  recordAttempt, reportFailedCheck, sendPage, siteForPage, type CollectionAction,
} from "./send.js";

// "Fetch" from the Riven website, and the background checks: open the page in a background tab, take only
// its product part, send it to Riven, then close the tab. Only Riven's own pages can ask (externally_connectable).
export type FetchReply =
  | { ok: true; price: string | null; currency: string | null; alreadySaved?: true }
  | { ok: false; error: string; unconfirmed?: true };

const READ_TIMEOUT_MS = 30_000;
const POLL_MS = 800;
const CHECK_EVERY_MINUTES = 5;
const GAP_MS = 5_000;
// A Chrome event keeps the worker alive for about 5 minutes, so one run checks a few listings at most.
const MAX_CHECKS_PER_RUN = 6;
const PAUSE_AFTER_BLOCK_MS = 6 * 60 * 60 * 1000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Pages keep loading ads and trackers long after the product is on screen, so the tab may never
// report "complete". Take the page as soon as its product part exists, or it shows a challenge.
async function captureWhenReady(tabId: number, site: Site): Promise<NonNullable<Capture>> {
  const deadline = Date.now() + READ_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId },
        func: capturePage,
        args: [site.capture, site.strip, site.blocked.source],
      });
      if (injection?.result) return injection.result;
    } catch {
      // The new page has not committed yet; try again shortly.
    }
    await wait(POLL_MS);
  }
  throw new CollectionError(`The ${site.name} page did not show a product within 30 seconds.`);
}

async function isPaused(site: Site): Promise<boolean> {
  const { pausedUntil = {} } = await chrome.storage.local.get("pausedUntil");
  return ((pausedUntil as Record<string, number>)[site.name] ?? 0) > Date.now();
}

// A challenge page stops checks on that site for a while; Riven never tries to get past one.
async function pause(site: Site) {
  const { pausedUntil = {} } = await chrome.storage.local.get("pausedUntil");
  await chrome.storage.local.set({ pausedUntil: { ...(pausedUntil as Record<string, number>), [site.name]: Date.now() + PAUSE_AFTER_BLOCK_MS } });
}

async function fetchOffer(url: string, workspace?: string): Promise<FetchReply> {
  const site = siteForPage(url);
  if (!site) return { ok: false, error: "Riven can't read pages from this site yet." };
  let tabId: number | undefined;
  let action: CollectionAction | undefined;
  try {
    action = await collectionAction(workspace ?? await collectionWorkspace(), url);
    ({ id: tabId } = await chrome.tabs.create({ url, active: false }));
    if (tabId === undefined) throw new CollectionError("Could not open a tab for the listing.");
    const page = await captureWhenReady(tabId, site);
    if ("blocked" in page) {
      const reason = `${site.name} showed a challenge page.`;
      const [paused, report] = await Promise.all([
        pause(site).then(() => true, () => false),
        recordAttempt(action, "blocked", reason),
      ]);
      const details = paused ? `${reason} Checks on it are paused for 6 hours.` : reason;
      return { ok: false, error: report ? `${details} ${report}` : details };
    }
    const offer = await sendPage(action, page.html);
    return offer
      ? { ok: true, price: offer.price, currency: offer.currency }
      : { ok: true, price: null, currency: null, alreadySaved: true };
  } catch (error) {
    if (error instanceof CollectionError && error.outcome === "blocked") {
      await pause(site).catch(() => undefined);
    }
    const message = action ? await reportFailedCheck(action, error)
      : error instanceof CollectionError ? error.message : "Riven could not start the check.";
    return error instanceof CollectionError && error.outcome === "unknown"
      ? { ok: false, error: message, unconfirmed: true }
      : { ok: false, error: message };
  } finally {
    await action?.reservation?.close().catch(() => undefined);
    if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => undefined);
  }
}

export type SearchReply = { ok: true; cards: EbayCard[] } | { ok: false; error: string };

// "Discover competitors" on eBay: eBay blocks server requests, so search in a background tab of this browser.
async function searchEbay(query: string): Promise<SearchReply> {
  const url = "https://www.ebay.com/sch/i.html?LH_BIN=1&_nkw=" + encodeURIComponent(query.slice(0, 200));
  let tabId: number | undefined;
  try {
    ({ id: tabId } = await chrome.tabs.create({ url, active: false }));
    if (tabId === undefined) return { ok: false, error: "Could not open a tab for the eBay search." };
    const deadline = Date.now() + READ_TIMEOUT_MS;
    while (Date.now() < deadline) {
      try {
        const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: readEbaySearch });
        const result = injection?.result;
        if (result && "blocked" in result) return { ok: false, error: "eBay showed an error page instead of search results." };
        if (result) return { ok: true, cards: result.cards };
      } catch {
        // The results page has not committed yet; try again shortly.
      }
      await wait(POLL_MS);
    }
    return { ok: false, error: "eBay search results did not load within 30 seconds." };
  } finally {
    if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => undefined);
  }
}

chrome.runtime.onMessageExternal.addListener((message, _sender, sendResponse) => {
  if (message?.type === "search-ebay" && typeof message.query === "string" && message.query.trim()) {
    void searchEbay(message.query.trim()).then(sendResponse, () => {
      sendResponse({ ok: false, error: "Riven could not search eBay." });
    }).catch(() => undefined);
    return true;
  }
  if (message?.type !== "fetch-offer" || typeof message.url !== "string") return false;
  void fetchOffer(message.url).then(sendResponse, () => {
    sendResponse({ ok: false, error: "Riven could not finish this check." });
  }).catch(() => undefined);
  return true; // keeps the reply channel open for the async answer
});

// Background checks (RIV-43): while Chrome is open, check the shared listings Riven says are due.
// The retailer is told at install and can turn this off in the popup.
let checking = false;

async function checkDueListings() {
  if (checking) return;
  checking = true;
  try {
    const { backgroundChecks = true } = await chrome.storage.local.get("backgroundChecks");
    if (!backgroundChecks) {
      await flushPendingAttempts();
      return;
    }
    const workspace = await collectionWorkspace();
    void flushPendingAttempts(workspace).catch(() => undefined);
    let checked = 0;
    for (const url of await dueListings(workspace)) {
      const site = siteForPage(url);
      if (!site || (await isPaused(site))) continue;
      await fetchOffer(url, workspace);
      if (++checked >= MAX_CHECKS_PER_RUN) break;
      await wait(GAP_MS);
    }
  } catch {
    // The next alarm can retry reports when the original workspace is reachable.
  } finally {
    checking = false;
  }
}

function scheduleChecks() {
  void chrome.alarms.create("due-checks", { periodInMinutes: CHECK_EVERY_MINUTES });
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  scheduleChecks();
  if (reason === "install") void chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
});
chrome.runtime.onStartup.addListener(() => {
  scheduleChecks();
  void flushPendingAttempts().catch(() => undefined);
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "due-checks") void checkDueListings();
});
