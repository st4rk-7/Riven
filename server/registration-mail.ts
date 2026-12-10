import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";

export type RegistrationEmail =
  | { kind: "verify"; to: string; verificationUrl: string }
  | { kind: "existing"; to: string };

export type SendRegistrationEmail = (message: RegistrationEmail) => Promise<void>;

export function registrationSecretCodec(secret: string) {
  const key = createHash("sha256").update(secret).digest();
  return {
    encrypt(value: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
    },
    decrypt(value: string) {
      const [iv, tag, encrypted] = value.split(".").map((part) => Buffer.from(part, "base64url"));
      if (!iv || !tag || !encrypted) throw new Error("Invalid registration secret.");
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    },
  };
}

export async function deliverQueuedRegistrationEmail(database: Pool, send: SendRegistrationEmail,
  decrypt: (value: string) => string, verificationBase: string): Promise<boolean> {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const { rows: [queued] } = await client.query(`SELECT id, email, kind, encrypted_token
      FROM registration_mail_outbox WHERE available_at <= now()
      ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!queued) {
      await client.query("COMMIT");
      return false;
    }
    let message: RegistrationEmail;
    if (queued.kind === "verify") {
      const token = decrypt(queued.encrypted_token);
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const { rowCount } = await client.query(`SELECT email FROM pending_signups
        WHERE email = $1 AND token_hash = $2 AND expires_at > now()`, [queued.email, tokenHash]);
      if (!rowCount) {
        await client.query("DELETE FROM registration_mail_outbox WHERE id = $1", [queued.id]);
        await client.query("COMMIT");
        return true;
      }
      message = { kind: "verify", to: queued.email, verificationUrl: `${verificationBase}${token}` };
    } else {
      message = { kind: "existing", to: queued.email };
    }
    try {
      await send(message);
      await client.query("DELETE FROM registration_mail_outbox WHERE id = $1", [queued.id]);
    } catch {
      await client.query(`UPDATE registration_mail_outbox SET attempts = attempts + 1,
        available_at = now() + interval '30 seconds' WHERE id = $1`, [queued.id]);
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

export function startRegistrationMailWorker(database: Pool, send: SendRegistrationEmail,
  decrypt: (value: string) => string, verificationBase: string) {
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    try {
      for (let count = 0; count < 20; count++) {
        if (!await deliverQueuedRegistrationEmail(database, send, decrypt, verificationBase)) break;
      }
    } catch {
      // The queued rows remain for the next pass. Never log addresses or tokens.
      console.error("Registration mail worker failed; delivery will retry.");
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => { void run(); }, 5000);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}

// Plain-text email through Resend; shared by sign-up and alert emails.
export function resendEmail(apiKey: string, from: string) {
  if (!apiKey || !from) throw new Error("Configure RESEND_API_KEY and RIVEN_MAIL_FROM together.");
  return async (to: string[], subject: string, text: string) => {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to, subject, text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Email delivery failed.");
  };
}

export function resendRegistrationEmail(apiKey: string, from: string): SendRegistrationEmail {
  const send = resendEmail(apiKey, from);
  return async (message) => {
    const subject = message.kind === "verify" ? "Verify your Riven account" : "A Riven account already exists";
    const text = message.kind === "verify"
      ? `Open this link within 24 hours to create your Riven workspace:\n${message.verificationUrl}\n\nIf you did not request this, ignore this email.`
      : "A Riven account already uses this email address. Sign in at https://riven.sbs/app. If you forgot your password, contact the Riven team to request a reset. If you did not request this, ignore this email.";
    await send([message.to], subject, text).catch(() => {
      throw new Error("Registration email delivery failed.");
    });
  };
}
