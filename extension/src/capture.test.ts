import { readFileSync } from "node:fs";

import { JSDOM } from "jsdom";
import { describe, expect, test } from "vitest";

import { extractOffer } from "../../server/sources/extract.js";
import { AMAZON, EBAY, type Site } from "../../server/sources/sites.js";
import { capturePage } from "./capture.js";

const fixture = (name: string) => readFileSync(new URL(`../../server/sources/fixtures/${name}`, import.meta.url), "utf8");

// capturePage runs inside a page, so each test gives it one.
async function inPage(html: string, site: Site = AMAZON) {
  // Capturing reads the DOM, not page CSS. Large saved-page styles make jsdom parse slowly and can time out.
  const { window } = new JSDOM(html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ""));
  if (window.document.readyState === "loading") await new Promise((done) => window.addEventListener("DOMContentLoaded", done));
  globalThis.document = window.document;
  return capturePage(site.capture, site.strip, site.blocked.source);
}

describe("capturePage", () => {
  test("keeps the eBay offer fields and item ID in the captured section", async () => {
    const page = fixture("ebay-buy-it-now.html").replace("<body>",
      '<body><header id="account-area">Signed in as private@example.test</header>');
    const captured = await inPage(page, EBAY);

    expect(captured).toHaveProperty("html");
    const html = (captured as { html: string }).html;
    expect(extractOffer(html, EBAY)).toEqual(extractOffer(page, EBAY));
    expect(html).not.toContain("private@example.test");
    expect(html).not.toContain("account-area");
  });

  test("keeps the auction marker so a bid is not collected as a fixed price", async () => {
    const captured = await inPage(fixture("ebay-auction.html"), EBAY);
    expect(captured).toHaveProperty("html");
    const html = (captured as { html: string }).html;
    expect(html).toContain('id="bidBtn_btn"');
    expect(extractOffer(html, EBAY).offer).toMatchObject({
      itemId: "257877897281", price: null, currency: null, availability: "unknown",
    });
  });

  test.each(["amazon-uk-in-stock.html", "amazon-uk-centre-price.html", "amazon-sg-no-offer.html"])(
    "sends a small part of %s that reads the same as the whole page",
    async (name) => {
      const page = fixture(name);
      const captured = await inPage(page);

      expect(captured).toHaveProperty("html");
      const html = (captured as { html: string }).html;
      expect(html.length).toBeLessThan(page.length / 4);
      expect(extractOffer(html, AMAZON)).toEqual(extractOffer(page, AMAZON));
    }, 20_000,
  );

  test("leaves out the header, account and delivery address", async () => {
    const html = ((await inPage(fixture("amazon-uk-in-stock.html"))) as { html: string }).html;

    for (const selector of ["nav-link-accountList", "nav-belt", ...AMAZON.strip.map((s) => s.slice(1))]) {
      expect(html).not.toContain(`id="${selector}"`);
    }
  });

  test("keeps only Product JSON-LD", async () => {
    const page = `<html><head>
      <script type="application/ld+json">{"@type":"Organization","name":"Shop"}</script>
      <script type="application/ld+json">{"@type":"Product","name":"Mouse"}</script>
      </head><body><div id="centerCol"><h1 id="productTitle">Mouse</h1></div></body></html>`;

    const html = ((await inPage(page)) as { html: string }).html;

    expect(html).toContain('"Product"');
    expect(html).not.toContain("Organization");
  });

  test("reports a challenge page and waits for a page with no product yet", async () => {
    expect(await inPage("<html><head><title>Robot Check</title></head><body></body></html>")).toEqual({ blocked: true });
    expect(await inPage("<html><body><p>Loading</p></body></html>")).toBeNull();
  });
});
