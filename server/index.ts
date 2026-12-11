import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { startScheduledCrawler } from "./crawler.js";
import { buildApp } from "./app.js";
import pg from "pg";
import { registrationSecretCodec, resendEmail, resendRegistrationEmail, startRegistrationMailWorker } from "./registration-mail.js";
import { startAlertMailWorker } from "./alerts.js";
import { currentRates } from "./rates.js";

if (!process.env.DATABASE_URL || !process.env.BETTER_AUTH_SECRET) {
  throw new Error("Set DATABASE_URL and BETTER_AUTH_SECRET in .env before starting the server.");
}
const database = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const mailSender = process.env.RESEND_API_KEY || process.env.RIVEN_MAIL_FROM
  ? resendRegistrationEmail(process.env.RESEND_API_KEY ?? "", process.env.RIVEN_MAIL_FROM ?? "")
  : undefined;
const sharedReadingRetailerIds = new Set(
  (process.env.RIVEN_SHARED_READING_RETAILER_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean),
);
const app = buildApp({ database, sharedReadingRetailerIds, trustProxy: process.env.TRUST_PROXY === "true", authentication: {
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3000",
  webOrigin: process.env.WEB_ORIGIN ?? "http://127.0.0.1:5173",
  extensionOrigin: process.env.RIVEN_EXTENSION_ORIGIN || undefined,
  sendRegistrationEmail: mailSender,
} });
// Deployments can explicitly enable the Amazon server fallback. eBay stays extension-only.
// Warm the exchange-rate cache that alerts read inside save transactions.
void currentRates();
const stopCrawler = startScheduledCrawler(database, Number(process.env.CRAWLER_INTERVAL_MS ?? 0));
let stopMailWorker: (() => void) | undefined;
let stopAlertWorker: (() => void) | undefined;
app.addHook("onClose", async () => {
  stopCrawler();
  stopMailWorker?.();
  stopAlertWorker?.();
  await database.end();
});

// Production: serve the built website from the same address as the API.
const webDist = fileURLToPath(new URL("../web/dist", import.meta.url));
if (existsSync(webDist)) {
  await app.register(fastifyStatic, { root: webDist });
  app.setNotFoundHandler((request, reply) =>
    request.url.startsWith("/api/")
      ? reply.code(404).send({ code: "NOT_FOUND", message: "Not found." })
      : reply.sendFile("index.html"));
}

try {
  await app.listen({
    host: process.env.HOST ?? "127.0.0.1",
    port: Number(process.env.PORT ?? 3000),
  });
  if (mailSender) {
    stopMailWorker = startRegistrationMailWorker(database, mailSender,
      registrationSecretCodec(process.env.BETTER_AUTH_SECRET).decrypt,
      `${new URL(process.env.WEB_ORIGIN ?? "http://127.0.0.1:5173").origin}/app#verify=`);
    stopAlertWorker = startAlertMailWorker(database, resendEmail(process.env.RESEND_API_KEY ?? "", process.env.RIVEN_MAIL_FROM ?? ""));
  }
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
  await app.close();
}
