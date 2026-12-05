import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { betterAuth } from "better-auth";
import { hashPassword } from "better-auth/crypto";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { authOptions } from "./auth-options.js";
import { registrationSecretCodec, type SendRegistrationEmail } from "./registration-mail.js";

export type Identity = {
  user: { id: string; name: string };
  retailer: { id: string; name: string };
};
declare module "fastify" {
  interface FastifyRequest { identity: Identity | null }
}

export type AuthConfiguration = {
  secret: string;
  baseURL: string;
  webOrigin: string;
  extensionOrigin?: string;
  sendRegistrationEmail?: SendRegistrationEmail;
};

export function createAuth(database: Pool, config: AuthConfiguration) {
  if (config.secret.length < 32) throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters.");
  const base = new URL(config.baseURL);
  const web = new URL(config.webOrigin);
  if (!["http:", "https:"].includes(base.protocol) || !["http:", "https:"].includes(web.protocol)) {
    throw new Error("Configure HTTP(S) API and web origins.");
  }
  if (process.env.NODE_ENV === "production" && (base.protocol !== "https:" || web.protocol !== "https:")) {
    throw new Error("Production authentication requires HTTPS.");
  }
  if (config.extensionOrigin && !/^chrome-extension:\/\/[a-p]{32}$/.test(config.extensionOrigin)) {
    throw new Error("RIVEN_EXTENSION_ORIGIN must name one exact Chrome extension ID.");
  }
  const origins = [base.origin, web.origin, ...(config.extensionOrigin ? [config.extensionOrigin] : [])];
  const auth = betterAuth({
    ...authOptions,
    database,
    secret: config.secret,
    baseURL: base.origin,
    basePath: "/api/v1/auth",
    trustedOrigins: origins,
    session: { expiresIn: 60 * 60 * 24, disableSessionRefresh: true, cookieCache: { enabled: false } },
    rateLimit: { enabled: true, window: 60, max: 60, customRules: { "/sign-in/email": { window: 60, max: 5 } } },
    advanced: {
      useSecureCookies: base.protocol === "https:",
      ipAddress: { ipAddressHeaders: ["x-riven-ip"] },
    },
    logger: { disabled: true },
  });

  function headersOf(request: FastifyRequest) {
    const headers = fromNodeHeaders(request.headers);
    // Never trust a browser-supplied forwarding header for login rate limits.
    headers.set("x-riven-ip", request.ip);
    return headers;
  }
  async function identityOfUser(userId: string): Promise<Identity | null> {
    const { rows } = await database.query(`SELECT u.id, u.name, r.id AS "retailerId", r.name AS "retailerName"
      FROM "user" u JOIN retailers r ON r.id = u."retailerId" WHERE u.id = $1`, [userId]);
    const row = rows[0];
    return row ? { user: { id: row.id, name: row.name }, retailer: { id: row.retailerId, name: row.retailerName } } : null;
  }
  async function sessionOf(request: FastifyRequest) {
    return auth.api.getSession({ headers: headersOf(request), query: { disableCookieCache: true } });
  }
  async function identityOf(request: FastifyRequest) {
    const session = await sessionOf(request);
    return session ? identityOfUser(session.user.id) : null;
  }
  async function call(request: FastifyRequest, path: string, body?: unknown) {
    const headers = headersOf(request);
    // CLI writes are admitted only by the explicit non-simple-header check below.
    if (!headers.has("origin")) headers.set("origin", base.origin);
    if (body !== undefined) headers.set("content-type", "application/json");
    return auth.handler(new Request(`${base.origin}/api/v1/auth${path}`, {
      method: "POST", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }));
  }
  function cookies(response: Response, reply: FastifyReply) {
    const values = response.headers.getSetCookie();
    if (values.length) reply.header("set-cookie", values);
  }

  const registrationCodec = registrationSecretCodec(config.secret);
  const verificationBase = `${web.origin}/app#verify=`;
  return { auth, origins, identityOf, sessionOf, identityOfUser, call, cookies,
    registrationCodec, verificationBase, sendRegistrationEmail: config.sendRegistrationEmail };
}

export type AuthServices = ReturnType<typeof createAuth>;

export function registerAuthRoutes(app: FastifyInstance, services: AuthServices, database: Pool) {
  const credentials = z.object({ email: z.email().max(254), password: z.string().min(1).max(128) }).strict();
  const registration = z.object({
    retailerName: z.string().trim().min(1).max(200),
    email: z.email().max(254).transform((value) => value.trim().toLowerCase()),
    password: z.string().min(12).max(128),
  }).strict();
  const registrationAttempts = new Map<string, { count: number; resetAt: number }>();
  app.post("/api/v1/auth/sign-up", async (request, reply) => {
    const now = Date.now();
    const prior = registrationAttempts.get(request.ip);
    const attempts = prior && prior.resetAt > now ? prior : { count: 0, resetAt: now + 60_000 };
    attempts.count++;
    registrationAttempts.set(request.ip, attempts);
    if (attempts.count > 5) {
      reply.header("retry-after", String(Math.max(1, Math.ceil((attempts.resetAt - now) / 1000))));
      return reply.code(429).send({ code: "RATE_LIMITED", message: "Too many sign-up attempts. Try again later." });
    }
    const parsed = registration.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST", message: "Provide a store name, valid email and password of at least 12 characters." });
    if (!services.sendRegistrationEmail) return reply.code(503).send({ code: "SIGNUP_UNAVAILABLE", message: "Sign-up is temporarily unavailable." });
    const { retailerName, email, password } = parsed.data;
    const start = performance.now();
    try {
      const client = await database.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM pending_signups WHERE expires_at <= now()");
        const { rowCount } = await client.query('SELECT id FROM "user" WHERE lower(email) = $1', [email]);
        if (rowCount) {
          await client.query("INSERT INTO registration_mail_outbox (email, kind) VALUES ($1, 'existing')", [email]);
        } else {
          const token = randomBytes(32).toString("base64url");
          const tokenHash = createHash("sha256").update(token).digest("hex");
          await client.query(`INSERT INTO pending_signups (email, retailer_name, encrypted_password, token_hash, expires_at)
            VALUES ($1, $2, $3, $4, now() + interval '24 hours')
            ON CONFLICT (email) DO UPDATE SET retailer_name = EXCLUDED.retailer_name,
              encrypted_password = EXCLUDED.encrypted_password, token_hash = EXCLUDED.token_hash,
              expires_at = EXCLUDED.expires_at, created_at = now()`,
          [email, retailerName, services.registrationCodec.encrypt(password), tokenHash]);
          await client.query(`INSERT INTO registration_mail_outbox (email, kind, encrypted_token)
            VALUES ($1, 'verify', $2)`, [email, services.registrationCodec.encrypt(token)]);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      // A database error must not reveal account existence through the response.
      request.log.error({ error }, "Sign-up request could not be queued");
    } finally {
      await delay(Math.max(0, 1000 - (performance.now() - start)));
    }
    return reply.code(202).send({ message: "Check your inbox to finish creating your account." });
  });
  app.post("/api/v1/auth/verify-sign-up", async (request, reply) => {
    const parsed = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_TOKEN", message: "This verification link is invalid or expired." });
    const tokenHash = createHash("sha256").update(parsed.data.token).digest("hex");
    const client = await database.connect();
    let email: string;
    let password: string;
    try {
      await client.query("BEGIN");
      const { rows: [pending] } = await client.query(`SELECT email, retailer_name, encrypted_password
        FROM pending_signups WHERE token_hash = $1 AND expires_at > now() FOR UPDATE`, [tokenHash]);
      if (!pending) {
        await client.query("ROLLBACK");
        return reply.code(400).send({ code: "INVALID_TOKEN", message: "This verification link is invalid or expired." });
      }
      email = pending.email;
      password = services.registrationCodec.decrypt(pending.encrypted_password);
      const hash = await hashPassword(password);
      const { rows: [retailer] } = await client.query("INSERT INTO retailers (name) VALUES ($1) RETURNING id", [pending.retailer_name]);
      const userId = randomUUID();
      await client.query(`INSERT INTO "user" (id, name, email, "emailVerified", "retailerId") VALUES ($1, $2, $3, true, $4)`,
        [userId, pending.retailer_name, email, retailer.id]);
      await client.query(`INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "updatedAt") VALUES ($1, $2, 'credential', $2, $3, now())`,
        [randomUUID(), userId, hash]);
      await client.query("DELETE FROM pending_signups WHERE token_hash = $1", [tokenHash]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        return reply.code(400).send({ code: "INVALID_TOKEN", message: "This verification link is invalid or expired." });
      }
      throw error;
    } finally {
      client.release();
    }
    const response = await services.call(request, "/sign-in/email", { email, password });
    if (!response.ok) throw new Error("Registration sign-in failed.");
    const result = await response.json() as { user: { id: string } };
    const identity = await services.identityOfUser(result.user.id);
    if (!identity) throw new Error("Verified user has no retailer.");
    services.cookies(response, reply);
    return reply.code(200).send(identity);
  });
  app.post("/api/v1/auth/sign-in", async (request, reply) => {
    const parsed = credentials.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST", message: "Provide a valid email and password." });
    const response = await services.call(request, "/sign-in/email", parsed.data);
    if (response.status === 429) {
      reply.header("retry-after", response.headers.get("retry-after") ?? "60");
      return reply.code(429).send({ code: "RATE_LIMITED", message: "Too many sign-in attempts. Try again later." });
    }
    if (!response.ok) {
      if (response.status >= 500) throw new Error("Authentication service failed.");
      return reply.code(401).send({ code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." });
    }
    const result = await response.json() as { user: { id: string } };
    const identity = await services.identityOfUser(result.user.id);
    if (!identity) throw new Error("User has no retailer.");
    services.cookies(response, reply);
    return identity;
  });
  app.get("/api/v1/auth/me", async (request, reply) => {
    const identity = await services.identityOf(request);
    return identity ?? reply.code(401).send({ code: "UNAUTHENTICATED", message: "Please sign in." });
  });
  app.post("/api/v1/auth/sign-out", async (request, reply) => {
    const session = await services.sessionOf(request);
    const response = await services.call(request, "/sign-out");
    if (!response.ok) throw new Error("Sign-out failed.");
    // Better Auth clears the cookie even if its database delete fails. Verify revocation.
    if (session) {
      const { rowCount } = await database.query('SELECT id FROM "session" WHERE id = $1', [session.session.id]);
      if (rowCount) throw new Error("Session was not revoked.");
    }
    services.cookies(response, reply);
    return reply.code(204).send();
  });
}
