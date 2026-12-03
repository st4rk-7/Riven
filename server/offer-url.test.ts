import { expect, test } from "vitest";

import { offerUrl } from "../web/data.js";

test("opens the exact eBay item variant stored in an offer", () => {
  expect(offerUrl("eBay US", "389832446625:123456789012"))
    .toBe("https://www.ebay.com/itm/389832446625?var=123456789012");
  expect(offerUrl("eBay UK", "389832446625"))
    .toBe("https://www.ebay.co.uk/itm/389832446625");
  expect(offerUrl("eBay US", "389832446625:bad")).toBeNull();
});
