import { expect, test } from "vitest";
import { averagePrice, buildCatalog, chartHistory, lowestPrice, type Offer } from "../web/data.js";
import type { ApiObservation } from "../web/riven-api.js";

test("keeps valid history and price gaps when the latest stale point is omitted", () => {
  const latest = "2026-01-02T09:00:00.000Z";
  const prior = "2026-01-01T12:00:00.000Z";
  const first = "2026-01-01T09:00:00.000Z";
  const observation: ApiObservation = {
    id: "latest", productId: null, itemId: "B000000001", productName: "Wireless mouse",
    price: "25.00", currency: "GBP", availability: "unknown", seller: null, shippingCost: null,
    shippingCurrency: null, condition: null, source: "Amazon UK", observedAt: latest,
    matchStatus: "unverified", collectedVia: "extension",
    freshness: {
      lastCheckedAt: "2026-01-02T12:00:00.000Z", lastSuccessfulAt: latest,
      consecutiveFailures: 2, checkStatus: "failing", staleAt: "2026-01-02T21:00:00.000Z", isStale: true,
    },
  };
  const [group] = buildCatalog([], [
    observation,
    { ...observation, id: "prior", observedAt: prior, price: null, currency: null },
    { ...observation, id: "first", observedAt: first, price: "18.00", currency: "USD" },
  ]);
  const [offer] = group.offers;
  expect(offer).toMatchObject({ source: "Amazon UK", observedAt: latest, price: "25.00", availability: "unknown" });
  expect(chartHistory(offer)).toEqual([
    { observedAt: first, price: 18, currency: "USD" },
    { observedAt: prior, price: null, currency: null },
  ]);

  const fresh: Offer = { ...offer, freshness: { ...observation.freshness!, isStale: false } };
  expect(chartHistory(fresh)).toEqual([...chartHistory(offer), { observedAt: latest, price: 25, currency: "GBP" }]);
  expect(offer.history).toHaveLength(3);

  const staleCompetitor = { ...offer, matchStatus: "confirmed", price: "10.00" } as const;
  const freshCompetitor = { ...fresh, matchStatus: "confirmed" } as const;
  expect(lowestPrice([staleCompetitor, freshCompetitor])).toBe("£25.00");
  expect(averagePrice([staleCompetitor, freshCompetitor])).toBe("£25.00");
});
