import { JSDOM } from "jsdom";
import { expect, test } from "vitest";

import { readEbaySearch } from "./ebay-search.js";

// Card markup as eBay served it on 2026-12-10 (classes and data-listingid only).
const card = (id: string, title: string, price: string) =>
  `<li data-listingid="${id}"><div class="su-item-card__title">${title}</div><span class="su-item-card__price">${price}</span></li>`;

function inPage(html: string, title = "Sony Wh-1000xm6 for sale | eBay") {
  globalThis.document = new JSDOM(`<title>${title}</title><body>${html}</body>`).window.document;
  return readEbaySearch();
}

test("reads listing cards, keeping only single US dollar prices", () => {
  expect(inPage(`<ul class="srp-results">
    <li data-listingid="2500219655424533"><div class="su-item-card__title">Shop on eBay</div></li>
    ${card("317159518381", "New listingSony WH-1000XM6 Headphones | Black", "$360.00")}
    ${card("366805918437", "Sony WH-1000XM6 Foldable Headphones", "US $1,300.00")}
    ${card("257561910431", "Sony WH-1000XM6/B", "$20.00 to $30.00")}
    ${card("800978742999", "Sony WH-1000XM6 Pre-Owned", "S$ 280.00")}</ul>`)).toEqual({ cards: [
    { itemId: "317159518381", productName: "Sony WH-1000XM6 Headphones | Black", price: "360.00", currency: "USD" },
    { itemId: "366805918437", productName: "Sony WH-1000XM6 Foldable Headphones", price: "1300.00", currency: "USD" },
    { itemId: "257561910431", productName: "Sony WH-1000XM6/B", price: null, currency: null },
    { itemId: "800978742999", productName: "Sony WH-1000XM6 Pre-Owned", price: null, currency: null },
  ] });
});

test("tells loading, no results and eBay's error page apart", () => {
  expect(inPage("<div>loading</div>")).toBeNull();
  expect(inPage('<ul class="srp-results"></ul>')).toEqual({ cards: [] });
  expect(inPage("", "Error Page | eBay")).toEqual({ blocked: true });
});
