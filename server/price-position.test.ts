import { expect, test } from "vitest";
import { pricePosition, type Offer } from "../web/data.js";

const offer = (price: string | null, extra: Partial<Offer> = {}) =>
  ({ price, currency: "GBP", matchStatus: "confirmed", ...extra }) as Offer;
const product = (ownPrice: string | null, offers: Offer[], ownCurrency: string | null = "GBP") =>
  ({ ownPrice, ownCurrency, offers });

test("places the own price among confirmed offers (RIV-41)", () => {
  const offers = [offer("10.00"), offer("20.00"), offer("30.00")];
  expect(pricePosition(product("9.99", offers))).toBe("You are the cheapest");
  expect(pricePosition(product("10.00", offers))).toBe("You are the cheapest");
  expect(pricePosition(product("15.00", offers))).toBe("You are in the middle");
  expect(pricePosition(product("30.00", offers))).toBe("You are the most expensive");
});

test("says why instead of guessing (RIV-41)", () => {
  expect(pricePosition(product(null, [offer("10.00")]))).toBe("Set your price to see your position");
  expect(pricePosition(product("10.00", []))).toBe("No confirmed offers to compare yet");
  // Unverified, priceless and stale offers do not count.
  expect(pricePosition(product("10.00", [offer("5.00", { matchStatus: "unverified" }), offer(null),
    offer("5.00", { freshness: { isStale: true } as Offer["freshness"] })]))).toBe("No confirmed offers to compare yet");
  expect(pricePosition(product("10.00", [offer("5.00"), offer("6.00", { currency: "USD" })]))).toBe("Offers are in mixed currencies");
  expect(pricePosition(product("10.00", [offer("5.00", { currency: "USD" })]))).toBe("Offers are in USD, not GBP");
});
