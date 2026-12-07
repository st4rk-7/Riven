import { expect, test } from "vitest";

import { offerUrl } from "../web/data.js";
import { itemIdFromPageUrl } from "./save-observation.js";

test("opens the exact eBay item variant stored in an offer", () => {
  expect(offerUrl("eBay US", "389832446625:123456789012"))
    .toBe("https://www.ebay.com/itm/389832446625?var=123456789012");
  expect(offerUrl("eBay UK", "389832446625"))
    .toBe("https://www.ebay.co.uk/itm/389832446625");
  expect(offerUrl("eBay US", "389832446625:bad")).toBeNull();
});

test.each([
  ["https://www.amazon.co.uk/Mouse/dp/b000000001?ref=product", "B000000001"],
  ["https://amazon.sg/gp/product/B000000001", "B000000001"],
  ["https://www.ebay.com/itm/389832446625", "389832446625"],
  ["https://www.ebay.co.uk/itm/Wireless-mouse/389832446625?var=123456", "389832446625:123456"],
  ["https://www.ebay.co.uk/itm/389832446625?var=unknown", null],
  ["https://www.ebay.co.uk/itm/389832446625?var=1&var=2", null],
  ["https://www.amazon.com/s?k=B000000001", null],
  ["https://example.test/dp/B000000001", null],
])("uses only an explicit supported listing ID in %s", (url, itemId) => {
  expect(itemIdFromPageUrl(url)).toBe(itemId);
});
