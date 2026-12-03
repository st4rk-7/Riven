import { expect, test } from "vitest";
import { buildApp } from "./app.js";
import { buildObservation, sourceOf } from "./save-observation.js";

const offer = { itemId: "1529922607",
  productName: "Billion-Dollar Ransom", price: "18.01", currency: "GBP",
  availability: "in_stock" as const, seller: "Amazon" };

test("links an offer to the retailer product with the same ASIN", () => {
  expect(buildObservation(offer, "Amazon UK", "extension", new Date(), [{ id: "p1", name: offer.productName, itemId: offer.itemId }]))
    .toMatchObject({ productId: "p1", matchStatus: "confirmed" });
});
test("leaves an offer unlinked when no product matches", () => {
  expect(buildObservation(offer, "Amazon UK", "extension", new Date(), [{ id: "p1", name: "Something else", itemId: "B004YAVF8I" }]))
    .toMatchObject({ productId: null, matchStatus: "unverified" });
});
test("eBay item IDs do not automatically confirm a retailer product", () => {
  const ebay = { ...offer, itemId: "123456789012" };
  expect(sourceOf("https://www.ebay.com/itm/123456789012")).toBe("eBay US");
  expect(buildObservation(ebay, "eBay US", "extension", new Date(),
    [{ id: "p1", name: ebay.productName, itemId: ebay.itemId }]))
    .toMatchObject({ productId: "p1", matchStatus: "unverified", itemId: ebay.itemId });
});
test("does not expose real-data routes without database/auth configuration", async () => {
  const app = buildApp({ logger: false });
  try {
    for (const resource of ["products", "observations", "attempts"]) {
      expect((await app.inject(`/api/v1/${resource}`)).statusCode).toBe(404);
    }
  } finally { await app.close(); }
});
// Database-backed route cases formerly in this file now run in auth.integration.test.ts.
