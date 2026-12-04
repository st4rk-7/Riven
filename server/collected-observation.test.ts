import { expect, test } from "vitest";
import { ExtensionOfferSchema } from "../shared/collected-observation.js";

test("accepts a twelve-digit eBay item ID", () => {
  const result = ExtensionOfferSchema.safeParse({
    pageUrl: "https://www.ebay.com/itm/123456789012",
    itemId: "123456789012",
    productName: "Test mouse",
    price: "25.00",
    currency: "USD",
    availability: "in_stock",
    seller: "Test seller",
  });

  expect(result.success).toBe(true);
  if (result.success) expect(result.data).toMatchObject({ shippingCost: null, shippingCurrency: null, condition: null });
});

test("rejects a shipping cost without currency", () => {
  const result = ExtensionOfferSchema.safeParse({
    pageUrl: "https://www.ebay.com/itm/123456789012", itemId: "123456789012", productName: "Test mouse",
    price: "25.00", currency: "USD", availability: "in_stock", seller: "Test seller",
    shippingCost: "4.00", shippingCurrency: null, condition: "Used",
  });
  expect(result.success).toBe(false);
});
