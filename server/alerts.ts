import type { Pool, PoolClient } from "pg";

import { cachedRates, type Rates } from "./rates.js";

// FR-08 alerts: decided when a new reading of a confirmed offer is saved, emailed by a worker.
export type AlertKind = "below_own_price" | "price_change" | "stock_change";
export type Reading = { price: string | null; currency: string | null; availability: string };
type OwnPrice = { name: string; ownPrice: string | null; ownCurrency: string | null };

const PRICE_CHANGE = 0.05;
const STOCK = new Set(["in_stock", "out_of_stock"]);
const money = (price: string, currency: string | null) => `${price} ${currency ?? ""}`.trim();

// Daily ECB rates; null when either currency has no rate, so no alert is guessed.
function toCurrency(amount: number, from: string | null, to: string | null, rates: Rates | null): number | null {
  if (from === to) return amount;
  const fromRate = from ? rates?.perEuro[from] : undefined;
  const toRate = to ? rates?.perEuro[to] : undefined;
  return fromRate && toRate ? (amount / fromRate) * toRate : null;
}

// Compares a listing's new reading with its previous one. Each condition fires on the change itself,
// so a price that stays below the retailer's price does not alert again on every check.
// "Below your price" compares in the retailer's currency, converting the marketplace's currency when needed;
// a 5% change is judged in the offer's own currency only, so exchange-rate moves never count as price changes.
export function alertsFor(previous: Reading, current: Reading, product: OwnPrice, where: string, rates: Rates | null = null): { kind: AlertKind; message: string }[] {
  const alerts: { kind: AlertKind; message: string }[] = [];
  const sameCurrency = previous.currency === current.currency;
  const before = previous.price === null ? null : Number(previous.price);
  const now = current.price === null ? null : Number(current.price);

  if (now !== null && product.ownPrice) {
    const own = Number(product.ownPrice);
    const nowOwn = toCurrency(now, current.currency, product.ownCurrency, rates);
    const beforeOwn = before === null ? null : toCurrency(before, previous.currency, product.ownCurrency, rates);
    if (nowOwn !== null && nowOwn < own && (beforeOwn === null || beforeOwn >= own)) {
      const converted = current.currency === product.ownCurrency ? "" : ` (≈ ${money(nowOwn.toFixed(2), product.ownCurrency)})`;
      alerts.push({ kind: "below_own_price", message: `${where} is now ${money(current.price!, current.currency)}${converted}, below your price of ${money(product.ownPrice, product.ownCurrency)} for ${product.name}.` });
    }
  }
  if (before !== null && now !== null && sameCurrency && before > 0 && Math.abs(now - before) / before >= PRICE_CHANGE) {
    const change = Math.round(((now - before) / before) * 1000) / 10;
    alerts.push({ kind: "price_change", message: `${where} changed from ${money(previous.price!, previous.currency)} to ${money(current.price!, current.currency)} (${change > 0 ? "+" : ""}${change}%) for ${product.name}.` });
  }
  if (STOCK.has(previous.availability) && STOCK.has(current.availability) && previous.availability !== current.availability) {
    alerts.push({ kind: "stock_change", message: `${where} is now ${current.availability === "in_stock" ? "in stock" : "out of stock"} for ${product.name}.` });
  }
  return alerts;
}

// Runs inside the caller's save transaction, after the new observation row exists.
export async function recordAlerts(
  connection: PoolClient, retailerId: string, saved: Reading & { id: string; productId: string | null; matchStatus: string; source: string; seller: string | null },
  previous: Reading | undefined,
): Promise<void> {
  if (!previous || !saved.productId || saved.matchStatus !== "confirmed") return;
  const { rows: [product] } = await connection.query<OwnPrice>(
    `SELECT name, own_price AS "ownPrice", own_currency AS "ownCurrency" FROM products WHERE id = $1 AND retailer_id = $2`,
    [saved.productId, retailerId]);
  if (!product) return;
  const where = saved.seller ? `${saved.seller} on ${saved.source}` : `An offer on ${saved.source}`;
  for (const alert of alertsFor(previous, saved, product, where, cachedRates())) {
    await connection.query(
      `INSERT INTO alerts (retailer_id, product_id, observation_id, kind, message) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (observation_id, kind) DO NOTHING`,
      [retailerId, saved.productId, saved.id, alert.kind, alert.message.slice(0, 1000)]);
  }
}

export type SendEmail = (to: string[], subject: string, text: string) => Promise<void>;

// Sends one summary email per retailer to every user of that workspace. Returns false when nothing is due.
export async function deliverAlertEmails(database: Pool, send: SendEmail): Promise<boolean> {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const { rows: [next] } = await client.query<{ retailer_id: string }>(
      `SELECT retailer_id FROM alerts WHERE emailed_at IS NULL AND next_email_at <= now()
        ORDER BY next_email_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!next) {
      await client.query("COMMIT");
      return false;
    }
    const { rows: alerts } = await client.query<{ id: string; message: string; attempts: number }>(
      `SELECT id, message, email_attempts AS attempts FROM alerts
        WHERE retailer_id = $1 AND emailed_at IS NULL AND next_email_at <= now()
        ORDER BY created_at, id LIMIT 50 FOR UPDATE SKIP LOCKED`, [next.retailer_id]);
    const { rows: users } = await client.query<{ email: string }>(
      `SELECT email FROM "user" WHERE "retailerId" = $1 AND "emailVerified" ORDER BY email`, [next.retailer_id]);
    const ids = alerts.map((alert) => alert.id);
    if (users.length === 0) {
      // Nobody to tell: mark them handled so they do not block the queue.
      await client.query("UPDATE alerts SET emailed_at = now() WHERE id = ANY($1)", [ids]);
    } else {
      const subject = alerts.length === 1 ? "Riven alert: a competitor offer changed" : `Riven alerts: ${alerts.length} competitor offers changed`;
      const text = `${alerts.map((alert) => `- ${alert.message}`).join("\n")}\n\nOpen Riven: https://riven.sbs/app`;
      try {
        await send(users.map((user) => user.email), subject, text);
        await client.query("UPDATE alerts SET emailed_at = now() WHERE id = ANY($1)", [ids]);
      } catch {
        // Back off and retry; give up after five tries so one bad address cannot block the queue forever.
        await client.query(
          `UPDATE alerts SET email_attempts = email_attempts + 1,
             next_email_at = now() + interval '5 minutes',
             emailed_at = CASE WHEN email_attempts + 1 >= 5 THEN now() END
           WHERE id = ANY($1)`, [ids]);
      }
    }
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function startAlertMailWorker(database: Pool, send: SendEmail) {
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    try {
      for (let count = 0; count < 20; count++) {
        if (!await deliverAlertEmails(database, send)) break;
      }
    } catch {
      // Never log addresses; unsent alerts stay queued for the next pass.
      console.error("Alert mail worker failed; delivery will retry.");
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => { void run(); }, 60_000);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}
