import { describe, expect, it } from "vitest";
import { pastPrices } from "./seed-demo-history.js";

describe("pastPrices", () => {
  it("returns one positive price per step, ending near the current price", () => {
    const prices = pastPrices(100, 28);
    expect(prices).toHaveLength(28);
    expect(prices.every((p) => p > 0)).toBe(true);
    expect(prices[27]).toBeGreaterThan(94);
    expect(prices[27]).toBeLessThan(106);
  });

  it("keeps the price when the random draw says no change", () => {
    expect(pastPrices(50, 3, () => 0.9)).toEqual([50, 50, 50]);
  });
});
