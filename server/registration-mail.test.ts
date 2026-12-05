import { afterEach, expect, test, vi } from "vitest";
import { resendRegistrationEmail } from "./registration-mail.js";

afterEach(() => vi.unstubAllGlobals());

test("sends the verification link and account notice through Resend without exposing the key", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return new Response(JSON.stringify({ id: "mail-1" }), { status: 200 });
  });
  const send = resendRegistrationEmail("test-key", "Riven <accounts@riven.sbs>");
  await send({ kind: "verify", to: "new@example.test", verificationUrl: "https://riven.sbs/app#verify=test-token" });
  await send({ kind: "existing", to: "known@example.test" });
  expect(requests.map((request) => request.url)).toEqual(["https://api.resend.com/emails", "https://api.resend.com/emails"]);
  const first = JSON.parse(String(requests[0].init.body));
  const second = JSON.parse(String(requests[1].init.body));
  expect(first).toMatchObject({ from: "Riven <accounts@riven.sbs>", to: ["new@example.test"] });
  expect(first.text).toContain("#verify=test-token");
  expect(second.to).toEqual(["known@example.test"]);
  expect(second.text).toContain("Sign in");
  expect((requests[0].init.headers as Record<string, string>).authorization).toBe("Bearer test-key");
  expect(JSON.stringify(first)).not.toContain("test-key");
});

test("does not include a provider error body in a delivery failure", async () => {
  vi.stubGlobal("fetch", async () => new Response("private provider details", { status: 500 }));
  const send = resendRegistrationEmail("test-key", "Riven <accounts@riven.sbs>");
  await expect(send({ kind: "existing", to: "known@example.test" })).rejects.toThrow("Registration email delivery failed.");
});
