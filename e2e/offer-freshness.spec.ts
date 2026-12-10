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

test("updates current comparisons at the stale deadline and restores them after a successful check", async ({ page }) => {
  const staleAt = "2026-01-02T21:00:00.000Z";
  const start = new Date(Date.parse(staleAt) - 60_000);
  await page.clock.install({ time: start });
  await page.addInitScript(() => {
    type Browser = typeof globalThis & {
      chrome?: { runtime?: { sendMessage: (_id: string, _message: unknown, reply: (value: unknown) => void) => void } };
    };
    const browser = globalThis as Browser;
    browser.chrome ??= {};
    let calls = 0;
    browser.chrome.runtime = {
      sendMessage: (_id, _message, reply) => {
        if (++calls === 1) reply({ ok: false, unconfirmed: true, error: "Riven has not confirmed this check yet." });
        else reply({ ok: true, alreadySaved: true, price: null, currency: null });
      },
    };
  });
  const product = { id: "timed", name: "Timed Mouse", brand: "Example", itemId: null, ownPrice: null, ownCurrency: null };
  const offer = {
    productId: product.id, itemId: "B000000001", productName: product.name, seller: "Timed Seller", source: "Amazon UK",
    availability: "in_stock", shippingCost: null, shippingCurrency: null, condition: null, matchStatus: "confirmed",
    collectedVia: "extension", currency: "GBP",
    freshness: {
      lastCheckedAt: "2026-01-02T10:00:00.000Z", lastSuccessfulAt: "2026-01-02T09:00:00.000Z",
      checkStatus: "retrying", consecutiveFailures: 1, staleAt, isStale: false,
    },
  };
  const latest = { ...offer, id: "latest", observedAt: "2026-01-02T09:00:00.000Z", price: "15.00" };
  const earlier = { ...offer, id: "earlier", observedAt: "2026-01-01T09:00:00.000Z", price: "12.00" };
  const other = {
    ...offer, id: "other", itemId: "B000000002", seller: "Other Seller", observedAt: "2026-01-02T18:00:00.000Z", price: "25.00",
    freshness: { ...offer.freshness, checkStatus: "healthy", consecutiveFailures: 0, staleAt: "2026-01-03T06:00:00.000Z" },
  };
  const refreshed = {
    ...latest, id: "refresh", observedAt: "2026-01-02T21:00:02.000Z", price: "14.00",
    freshness: { ...offer.freshness, lastCheckedAt: "2026-01-02T21:00:02.000Z", lastSuccessfulAt: "2026-01-02T21:00:02.000Z",
      checkStatus: "healthy", consecutiveFailures: 0, staleAt: "2026-01-03T09:00:02.000Z" },
  };
  let loads = 0;
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    user: { id: "test", name: "Tester" }, retailer: { id: "fixture-store", name: "Fixture Store" },
  } }));
  await page.route("**/api/v1/products", (route) => route.fulfill({ json: { products: [product] } }));
  await page.route("**/api/v1/observations?includeFreshness=true", (route) => route.fulfill({
    json: ++loads === 1 ? [other, latest, earlier] : [refreshed, other, latest, earlier],
  }));

  await page.goto("/app");
  await page.getByRole("button", { name: /^Timed Mouse/ }).click();
  const stat = (label: string) => page.getByText(label, { exact: true }).first().locator("..");
  await expect(stat("Lowest confirmed offer")).toContainText("£15.00");
  await expect(stat("Average (confirmed)")).toContainText("£20.00");
  await expect(stat("In stock")).toContainText("2 of 2");
  await page.getByRole("button", { name: /^Timed Seller/ }).click();

  const chart = page.getByRole("img", { name: "GBP line chart for Timed Seller" });
  await expect(chart.locator(".recharts-line-dot")).toHaveCount(2);
  await expect(page.getByText("Stale", { exact: true })).toHaveCount(0);
  await page.clock.fastForward(60_000);
  await expect(page.getByText("Stale", { exact: true })).toBeVisible();
  await expect(chart.locator(".recharts-line-dot")).toHaveCount(1);
  await chart.locator(".recharts-line-dot").hover({ force: true }); // the chart re-lays out after the clock jump in headless CI, so skip the stability wait
  await expect(chart.locator(".recharts-tooltip-wrapper")).toContainText("£12.00");
  expect(loads).toBe(1);

  await page.getByRole("button", { name: "Back to offers" }).click();
  await expect(stat("Lowest confirmed offer")).toContainText("£25.00");
  await expect(stat("Average (confirmed)")).toContainText("£25.00");
  await expect(stat("In stock")).toContainText("1 of 2");
  const fetch = page.getByRole("button", { name: "Fetch the current price from Timed Seller's listing" });

  await fetch.click();
  await expect(page.getByText("Riven has not confirmed this check yet.", { exact: true })).toBeVisible();
  expect(loads).toBe(1);
  await fetch.click();
  await expect(stat("Lowest confirmed offer")).toContainText("£14.00");
  await expect(stat("Average (confirmed)")).toContainText("£19.50");
  await expect(stat("In stock")).toContainText("2 of 2");
  await expect(page.getByText("1 failed check", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Stale", { exact: true })).toHaveCount(0);
});
