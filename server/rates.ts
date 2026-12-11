import type { FastifyInstance } from "fastify";

// Daily reference rates from the European Central Bank: free, no key, about 30 currencies, euro-based.
// Marketplaces show prices in the visitor's local currency, so offers are converted before they are compared.
const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
const KEEP_MS = 12 * 60 * 60 * 1000;

export type Rates = { date: string; perEuro: Record<string, number> };

export function parseEcbRates(xml: string): Rates | null {
  const date = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  const perEuro: Record<string, number> = { EUR: 1 };
  for (const [, currency, rate] of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) {
    const value = Number(rate);
    if (value > 0) perEuro[currency] = value;
  }
  return date && Object.keys(perEuro).length > 1 ? { date, perEuro } : null;
}

let cached: { rates: Rates; at: number } | null = null;

export async function currentRates(): Promise<Rates | null> {
  if (cached && Date.now() - cached.at < KEEP_MS) return cached.rates;
  try {
    const response = await fetch(ECB_URL, { signal: AbortSignal.timeout(10_000) });
    const rates = response.ok ? parseEcbRates(await response.text()) : null;
    if (rates) cached = { rates, at: Date.now() };
  } catch {
    // Keep the last good rates; without any, the app compares same-currency offers only.
  }
  return cached?.rates ?? null;
}

// The last fetched rates without a network call, for code that runs inside a database transaction.
export function cachedRates(): Rates | null {
  return cached?.rates ?? null;
}

export function registerRateRoutes(app: FastifyInstance) {
  app.get("/api/v1/rates", async (_request, reply) => {
    const rates = await currentRates();
    return rates ?? reply.code(503).send({ code: "RATES_UNAVAILABLE", message: "Exchange rates are unavailable." });
  });
}
