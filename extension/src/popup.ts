import { capturePage } from "./capture.js";
import {
  CollectionError, collectionAction, collectionWorkspace, recordAttempt, reportFailedCheck, sendPage, siteForPage,
  type CollectionAction, type SavedOffer,
} from "./send.js";

const result = document.getElementById("result")!;
const toggle = document.getElementById("background-checks") as HTMLInputElement;

function show(html: string) {
  result.innerHTML = html;
}

function escape(text: string) {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function render(offer: SavedOffer) {
  const price = offer.price === null ? "Price unavailable" : `${offer.price} ${offer.currency ?? ""}`;
  const stock = { in_stock: "In stock", out_of_stock: "Out of stock", unknown: "Unknown" }[offer.availability];
  show(`
    <h1>${escape(offer.productName)}</h1>
    <dl>
      <dt>Price</dt><dd>${escape(price)}</dd>
      <dt>Stock</dt><dd>${stock}</dd>
      <dt>Seller</dt><dd>${escape(offer.seller ?? "Unknown")}</dd>
      <dt>Shipping</dt><dd>${escape(offer.shippingCost === null ? "Shipping cost unknown" : `${offer.shippingCost} ${offer.shippingCurrency ?? ""}`)}</dd>
      <dt>Condition</dt><dd>${escape(offer.condition ?? "Condition unknown")}</dd>
      <dt>Item</dt><dd>${escape(offer.itemId)}</dd>
      <dt>Source</dt><dd>${escape(offer.source)}</dd>
    </dl>
    <p class="ok">Saved to Riven at ${new Date(offer.observedAt).toLocaleTimeString()}</p>`);
}

function captureErrorMessage(error: unknown): string {
  const reason = error instanceof Error ? error.message : "";
  if (/tab was closed|no tab with id|invalid tab/i.test(reason)) return "The tab closed before Chrome could read it.";
  if (/permission|cannot access|may not access/i.test(reason)) return "Chrome could not access this tab. Reopen the product page and try again.";
  return "Chrome could not run the capture script. Reload the product page and try again.";
}

async function main() {
  const { backgroundChecks = true } = await chrome.storage.local.get("backgroundChecks");
  toggle.checked = Boolean(backgroundChecks);
  toggle.addEventListener("change", () => void chrome.storage.local.set({ backgroundChecks: toggle.checked }));

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const pageUrl = tab?.url;
  const tabId = tab?.id;
  const site = siteForPage(pageUrl);
  if (tabId === undefined || !pageUrl || !site) {
    show('<p class="muted">Open a supported Amazon or eBay item page, then click Riven again.</p>');
    return;
  }

  show('<button id="send">Send this page to Riven</button><p id="status" class="muted"></p>');
  const button = document.getElementById("send") as HTMLButtonElement;
  const status = document.getElementById("status")!;
  button.addEventListener("click", async () => {
    button.disabled = true;
    status.className = "muted";
    status.textContent = "Sending...";
    let action: CollectionAction | undefined;
    let saved = false;
    try {
      action = await collectionAction(await collectionWorkspace(), pageUrl);
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId },
        func: capturePage,
        args: [site.capture, site.strip, site.blocked.source],
      }).catch((error: unknown) => { throw new CollectionError(captureErrorMessage(error)); });
      const page = injection?.result;
      if (!page) throw new CollectionError("No product found on this page.");
      if ("blocked" in page) {
        const reason = `${site.name} showed a challenge page.`;
        status.className = "error";
        const report = await recordAttempt(action, "blocked", reason);
        status.textContent = report ? `${reason} ${report}` : reason;
        return;
      }
      const offer = await sendPage(action, page.html);
      if (offer) render(offer);
      else show('<p class="ok">Riven saved this check. Refresh the dashboard to see the result.</p>');
      saved = true;
    } catch (error) {
      status.className = "error";
      status.textContent = action ? await reportFailedCheck(action, error)
        : error instanceof CollectionError ? error.message : "Riven could not start the check.";
    } finally {
      await action?.reservation?.close().catch(() => undefined);
      if (!saved) button.disabled = false;
    }
  });
}

void main();
