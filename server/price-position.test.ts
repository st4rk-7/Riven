import { expect, test } from "vitest";
import { averagePrice, lowestPrice, pricePosition, type Offer } from "../web/data.js";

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

test("converts offers shown in a visitor's local currency before comparing", () => {
  const rates = { date: "2026-12-09", perEuro: { EUR: 1, GBP: 0.8, SGD: 1.6 } };
  // 40 SGD is 20 GBP at these rates.
  const offers = [offer("40.00", { currency: "SGD" }), offer("30.00")];
  expect(pricePosition({ ...product("19.00", offers), rates })).toBe("You are the cheapest");
  expect(pricePosition({ ...product("25.00", offers), rates })).toBe("You are in the middle");
  expect(lowestPrice(offers, "GBP", rates)).toBe("≈ £20.00");
  expect(averagePrice(offers, null, rates)).toBe("≈ 50.00 SGD");
  expect(lowestPrice([offer("30.00")], "GBP", rates)).toBe("£30.00");
  // A currency without a rate cannot be compared.
  expect(pricePosition({ ...product("19.00", [offer("100", { currency: "LKR" })]), rates })).toBe("Offers are in mixed currencies");
});
