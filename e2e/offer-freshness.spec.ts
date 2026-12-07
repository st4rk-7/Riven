import { expect, test } from "@playwright/test";

test("shows a first-failure warning and keeps GBP and USD history on separate axes", async ({ page }) => {
  const product = { id: "fixture", name: "Fixture Mouse", brand: "Example", itemId: null, ownPrice: null, ownCurrency: null };
  const offer = {
    productId: product.id, itemId: "B000000001", productName: product.name, seller: "Fixture Seller", source: "Amazon UK",
    availability: "unknown", shippingCost: null, shippingCurrency: null, condition: null, matchStatus: "confirmed",
    collectedVia: "extension",
    freshness: {
      lastCheckedAt: "2026-01-03T00:00:00.000Z", lastSuccessfulAt: "2026-01-02T09:00:00.000Z",
      checkStatus: "retrying", consecutiveFailures: 1, staleAt: "2026-01-02T21:00:00.000Z", isStale: true,
    },
  };
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    user: { id: "test", name: "Tester" }, retailer: { id: "fixture-store", name: "Fixture Store" },
  } }));
  await page.route("**/api/v1/products", (route) => route.fulfill({ json: { products: [product] } }));
  await page.route("**/api/v1/observations?includeFreshness=true", (route) => route.fulfill({ json: [
    { ...offer, id: "latest", observedAt: "2026-01-02T09:00:00.000Z", price: "25.00", currency: "GBP" },
    { ...offer, id: "prior-gbp", observedAt: "2026-01-01T15:00:00.000Z", price: "18.00", currency: "GBP" },
    { ...offer, id: "gap", observedAt: "2026-01-01T12:00:00.000Z", price: null, currency: null },
    { ...offer, id: "prior-usd", observedAt: "2026-01-01T09:00:00.000Z", price: "20.00", currency: "USD" },
  ] }));

  await page.goto("/app");
  await page.getByRole("button", { name: /^Fixture Mouse/ }).click();
  await expect(page.getByText("1 failed check", { exact: true })).toBeVisible();
  await expect(page.getByText("Check failing", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /^Fixture Seller/ }).click();
  await expect(page.getByText("1 failed check", { exact: true })).toBeVisible();
  await expect(page.getByText("Stale", { exact: true })).toBeVisible();

  const gbp = page.getByRole("img", { name: "GBP line chart for Fixture Seller" });
  const usd = page.getByRole("img", { name: "USD line chart for Fixture Seller" });
  await expect(gbp.getByText("£18.00", { exact: true })).toBeVisible();
  await expect(usd.getByText("20.00 USD", { exact: true })).toBeVisible();
  await expect(gbp.locator(".recharts-line-dot")).toHaveCount(1);
  await expect(usd.locator(".recharts-line-dot")).toHaveCount(1);
  await gbp.locator(".recharts-line-dot").hover();
  await expect(gbp.locator(".recharts-tooltip-wrapper")).toContainText("£18.00");
  await usd.locator(".recharts-line-dot").hover();
  await expect(usd.locator(".recharts-tooltip-wrapper")).toContainText("20.00 USD");
});
