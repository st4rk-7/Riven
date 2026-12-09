import { expect, test } from "vitest";
import { applyFreshnessDeadlines, averagePrice, buildCatalog, chartHistory, chartSeries, lowestPrice, type Offer } from "../web/data.js";
import type { ApiObservation } from "../web/riven-api.js";

const latest = "2026-01-02T09:00:00.000Z";
const prior = "2026-01-01T12:00:00.000Z";
const first = "2026-01-01T09:00:00.000Z";
const freshness = {
  lastCheckedAt: "2026-01-02T12:00:00.000Z", lastSuccessfulAt: latest,
  consecutiveFailures: 2, checkStatus: "failing", staleAt: "2026-01-02T21:00:00.000Z", isStale: true,
} as const;
const observation: ApiObservation = {
  id: "latest", productId: null, itemId: "B000000001", productName: "Wireless mouse",
  price: "25.00", currency: "GBP", availability: "unknown", seller: null, shippingCost: null,
  shippingCurrency: null, condition: null, source: "Amazon UK", observedAt: latest,
  matchStatus: "unverified", collectedVia: "extension", freshness,
};

test("keeps valid history and price gaps when the latest stale point is omitted", () => {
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

  const fresh: Offer = { ...offer, freshness: { ...freshness, isStale: false } };
  expect(chartHistory(fresh)).toEqual([...chartHistory(offer), { observedAt: latest, price: 25, currency: "GBP" }]);
  expect(offer.history).toHaveLength(3);

  const staleCompetitor = { ...offer, matchStatus: "confirmed", price: "10.00" } as const;
  const freshCompetitor = { ...fresh, matchStatus: "confirmed" } as const;
  expect(lowestPrice([staleCompetitor, freshCompetitor])).toBe("£25.00");
  expect(averagePrice([staleCompetitor, freshCompetitor])).toBe("£25.00");
  const dollars = { ...freshCompetitor, currency: "USD" };
  expect(lowestPrice([freshCompetitor, dollars])).toBe("Mixed currencies");
  expect(averagePrice([freshCompetitor, dollars])).toBe("Mixed currencies");

  const gap = { observedAt: prior, price: null, currency: null };
  const usd = { observedAt: first, price: 18, currency: "USD" };
  const gbp = { observedAt: latest, price: 25, currency: "GBP" };
  expect(chartSeries(chartHistory(fresh))).toEqual([
    { currency: "USD", points: [usd, gap] },
    { currency: "GBP", points: [gap, gbp] },
  ]);
  expect(chartSeries(chartHistory(offer))).toEqual([{ currency: "USD", points: [usd, gap] }]);
});

test("keeps a collected reading ahead of a newer discovery preview without charting the stale price", () => {
  const preview = { ...observation, id: "preview", observedAt: "2026-01-02T10:00:00.000Z",
    price: null, discoveryPreview: true };
  const [group] = buildCatalog([], [preview, observation, { ...observation, id: "prior", observedAt: prior, price: "18.00" }]);
  const [offer] = group.offers;
  expect(offer).toMatchObject({ id: "preview", price: "25.00", freshness });
  expect(offer.observationIds).toEqual(["preview", "latest", "prior"]);
  expect(chartHistory(offer)).toEqual([{ observedAt: prior, price: 18, currency: "GBP" }]);
});

test("expires open offers at their own deadlines and updates the chart", () => {
  const firstDeadline = Date.parse(freshness.staleAt);
  const laterStaleAt = "2026-01-02T22:00:00.000Z";
  const secondDeadline = Date.parse(laterStaleAt);
  const newObservation = { ...observation, freshness: { ...freshness, isStale: false } };
  const catalog = buildCatalog([], [
    newObservation,
    { ...newObservation, id: "later", itemId: "B000000002", freshness: { ...newObservation.freshness, staleAt: laterStaleAt } },
    { ...observation, id: "older", observedAt: prior, price: "16.00" },
  ]);

  const before = applyFreshnessDeadlines(catalog, firstDeadline - 1);
  expect(before.nextStaleAt).toBe(firstDeadline);
  expect(chartHistory(before.items[0].offers[0])).toHaveLength(2);

  const atDeadline = applyFreshnessDeadlines(catalog, firstDeadline);
  const [expired, fresh] = atDeadline.items[0].offers;
  expect(expired.freshness?.isStale).toBe(true);
  expect(chartHistory(expired)).toEqual([{ observedAt: prior, price: 16, currency: "GBP" }]);
  expect(fresh.freshness?.isStale).toBe(false);
  expect(atDeadline.nextStaleAt).toBe(secondDeadline);
  expect(catalog[0].offers[0].freshness?.isStale).toBe(false);

  const after = applyFreshnessDeadlines(catalog, secondDeadline);
  expect(after.items[0].offers.every((offer) => offer.freshness?.isStale)).toBe(true);
  expect(after.nextStaleAt).toBeNull();
});
