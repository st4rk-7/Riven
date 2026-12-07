import { afterEach, expect, test, vi } from "vitest";
import { ATTEMPT_REPORT_TTL_MS } from "../../shared/attempt-report-window.js";

const amazonUrl = "https://www.amazon.co.uk/dp/B000000001";
const ebayUrl = "https://www.ebay.com/itm/389832446625?var=12&tracking=private";
const sampleHtml = "<h1>Fixture only</h1>";
const saved = {
  productName: "Fixture product", price: "19.00", currency: "GBP", availability: "in_stock",
  seller: null, shippingCost: null, shippingCurrency: null, condition: null,
  itemId: "B000000001", source: "Amazon UK", observedAt: "2026-01-02T00:00:00.000Z",
};

type CaptureResult = { result: { html: string } | { blocked: true } | null };
type FetchListener = (message: { type: string; url: string }, sender: object, reply: (value: unknown) => void) => boolean;
type Call = { path: string; workspace: string | null; body: Record<string, unknown> };

function setup(pageUrl = amazonUrl, pending: Record<string, unknown> = {}) {
  vi.resetModules();
  vi.stubGlobal("__RIVEN_API__", "http://127.0.0.1:3000/api/v1");
  const calls: Call[] = [];
  const locks = new Map<string, Promise<unknown>>();
  vi.stubGlobal("navigator", {
    locks: {
      request<T>(key: string, callback: () => Promise<T>): Promise<T> {
        const task = (locks.get(key) ?? Promise.resolve()).then(callback);
        locks.set(key, task.catch(() => undefined));
        return task;
      },
    },
  });
  const storage = {
    get: vi.fn(async (key: string | null) => key === null ? { ...pending } : { [key]: pending[key] }),
    set: vi.fn(async (fields: Record<string, unknown>) => { Object.assign(pending, fields); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const key of [keys].flat()) delete pending[key]; }),
  };
  const executeScript = vi.fn(async (): Promise<CaptureResult[]> => [{ result: { html: sampleHtml } }]);
  const create = vi.fn(async () => ({ id: 7 }));
  const remove = vi.fn(async () => undefined);
  const listener = vi.fn<(callback: FetchListener) => void>();
  const alarm = vi.fn<(callback: (alarm: { name: string }) => void) => void>();
  const noListener = { addListener: vi.fn() };
  vi.stubGlobal("chrome", {
    tabs: { query: async () => [{ id: 7, url: pageUrl }], create, remove },
    scripting: { executeScript },
    storage: { local: storage },
    alarms: { create: vi.fn(), onAlarm: { addListener: alarm } },
    runtime: { onMessageExternal: { addListener: listener }, onStartup: noListener, onInstalled: noListener },
  });

  let click: (() => Promise<void>) | undefined;
  const result = { innerHTML: "" };
  const status = { className: "", textContent: "" };
  const button = { disabled: false, addEventListener: (_event: string, callback: () => Promise<void>) => { click = callback; } };
  const toggle = { checked: true, addEventListener: vi.fn() };
  const elements = { result, status, send: button, "background-checks": toggle };
  vi.stubGlobal("document", { getElementById: (id: keyof typeof elements) => elements[id] });

  const handler = vi.fn(async ({ path }: Call) => {
    if (path === "/auth/me") return Response.json({ retailer: { id: "store-a" } });
    if (path === "/pages") return Response.json(saved, { status: 201 });
    if (path === "/attempts") return Response.json({ id: "fixture-attempt" }, { status: 201 });
    if (path.startsWith("/attempts/")) return Response.json({ code: "ATTEMPT_NOT_FOUND" }, { status: 404 });
    return Response.json({ listings: [] });
  });
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    const call = {
      path: new URL(url).pathname.replace("/api/v1", ""),
      workspace: new Headers(options?.headers).get("X-Riven-Workspace"),
      body: JSON.parse(String(options?.body ?? "{}")) as Record<string, unknown>,
    };
    calls.push(call);
    return handler(call);
  });

  return {
    calls, pending, storage, executeScript, create, remove, handler, button, status, result, alarm,
    reports: () => calls.filter((call) => call.path === "/attempts"),
    async openPopup() {
      await import("./popup.js");
      await vi.waitFor(() => expect(click).toBeTypeOf("function"));
      return click!;
    },
    async backgroundFetch() {
      await import("./background.js");
      return new Promise((resolve) => {
        const callback = listener.mock.calls[0][0];
        expect(callback({ type: "fetch-offer", url: pageUrl }, {}, resolve)).toBe(true);
      });
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("reports one listing failure when background capture cannot start", async () => {
  const fixture = setup();
  fixture.create.mockRejectedValueOnce(new Error("Could not open the tab"));
  expect(await fixture.backgroundFetch()).toMatchObject({ ok: false });
  expect(fixture.calls.some(({ path }) => path === "/pages")).toBe(false);
  expect(fixture.reports()).toEqual([expect.objectContaining({ workspace: "store-a", body: expect.objectContaining({
    clientAttemptId: expect.any(String), pageUrl: amazonUrl, status: "failed",
  }) })]);
});

test("reports one blocked attempt and pauses background checks after a challenge", async () => {
  const fixture = setup();
  fixture.executeScript.mockResolvedValueOnce([{ result: { blocked: true } }]);
  expect(await fixture.backgroundFetch()).toMatchObject({ ok: false });
  expect(fixture.calls.some(({ path }) => path === "/pages")).toBe(false);
  expect(fixture.reports()).toHaveLength(1);
  expect(fixture.reports()[0].body.status).toBe("blocked");
  expect(fixture.pending.pausedUntil).toBeDefined();
});

test("does not report a second attempt after the server records an unreadable page", async () => {
  const fixture = setup();
  const defaultHandler = fixture.handler.getMockImplementation()!;
  fixture.handler.mockImplementation((call) => call.path === "/pages"
    ? Promise.resolve(Response.json({ code: "UNREADABLE_PAGE" }, { status: 422 }))
    : defaultHandler(call));
  expect(await fixture.backgroundFetch()).toMatchObject({ ok: false });
  expect(fixture.calls.filter(({ path }) => path === "/pages")).toHaveLength(1);
  expect(fixture.reports()).toHaveLength(0);
  expect(Object.keys(fixture.pending)).toHaveLength(0);
});

test("keeps the background pause when the server identifies a challenge page", async () => {
  const fixture = setup();
  const defaultHandler = fixture.handler.getMockImplementation()!;
  fixture.handler.mockImplementation((call) => call.path === "/pages"
    ? Promise.resolve(Response.json({ code: "BLOCKED_PAGE" }, { status: 422 }))
    : defaultHandler(call));
  expect(await fixture.backgroundFetch()).toMatchObject({ ok: false });
  expect(fixture.reports()).toHaveLength(0);
  expect(fixture.pending.pausedUntil).toBeDefined();
});

test("reconciles a lost response with the existing successful attempt ID", async () => {
  const fixture = setup();
  const defaultHandler = fixture.handler.getMockImplementation()!;
  fixture.handler.mockImplementation((call) => {
    if (call.path === "/pages") return Promise.reject(new TypeError("Connection interrupted"));
    if (call.path.startsWith("/attempts/")) return Promise.resolve(Response.json({ status: "ok" }));
    return defaultHandler(call);
  });
  expect(await fixture.backgroundFetch()).toMatchObject({ ok: true });
  const submitted = fixture.calls.find(({ path }) => path === "/pages")!;
  expect(fixture.calls.at(-1)).toMatchObject({ path: "/attempts/" + submitted.body.clientAttemptId, workspace: "store-a" });
  expect(fixture.reports()).toHaveLength(0);
  expect(fixture.remove).toHaveBeenCalledExactlyOnceWith(7);
  expect(Object.keys(fixture.pending)).toHaveLength(0);
});

test("recognizes a duplicate page submission with an existing successful result", async () => {
  const fixture = setup();
  const defaultHandler = fixture.handler.getMockImplementation()!;
  fixture.handler.mockImplementation((call) => {
    if (call.path === "/pages") return Promise.resolve(Response.json({ code: "ATTEMPT_ALREADY_RECORDED" }, { status: 409 }));
    if (call.path.startsWith("/attempts/")) return Promise.resolve(Response.json({ status: "ok" }));
    return defaultHandler(call);
  });
  const click = await fixture.openPopup();
  await click();
  expect(fixture.result.innerHTML).toContain("Riven saved this check");
  expect(fixture.reports()).toHaveLength(0);
  expect(fixture.pending).toEqual({});
});

function timeOutPageSubmission(fixture: ReturnType<typeof setup>) {
  const defaultHandler = fixture.handler.getMockImplementation()!;
  fixture.handler.mockImplementation((call) => call.path === "/pages"
    ? Promise.reject(new DOMException("Page request timed out", "TimeoutError"))
    : defaultHandler(call));
}

test("does not report a failed attempt while a timed-out page remains unconfirmed", async () => {
  const fixture = setup();
  timeOutPageSubmission(fixture);
  expect(await fixture.backgroundFetch()).toMatchObject({
    ok: false, error: "Riven has not confirmed this check yet. Refresh the dashboard to see whether it completed.",
  });
  const submitted = fixture.calls.find(({ path }) => path === "/pages")!;
  expect(fixture.calls.at(-1)).toMatchObject({ path: "/attempts/" + submitted.body.clientAttemptId, workspace: "store-a" });
  expect(fixture.calls.filter(({ path }) => path === "/pages")).toHaveLength(1);
  expect(fixture.reports()).toHaveLength(0);
  expect(fixture.remove).toHaveBeenCalledExactlyOnceWith(7);
  expect(Object.values(fixture.pending)).toEqual([{
    clientAttemptId: submitted.body.clientAttemptId,
    startedAt: expect.any(Number),
  }]);
  expect(JSON.stringify(fixture.storage.set.mock.calls)).not.toContain(sampleHtml);
});

test.each(["popup", "background"] as const)("reuses the unresolved ID after reopening the %s context", async (context) => {
  const first = setup();
  timeOutPageSubmission(first);
  expect(await first.backgroundFetch()).toMatchObject({ ok: false, unconfirmed: true });
  const original = first.calls.find(({ path }) => path === "/pages")!;
  expect(first.calls.at(-1)?.path).toBe("/attempts/" + original.body.clientAttemptId);

  const retry = setup("https://amazon.co.uk/gp/product/b000000001?ref=tracking", first.pending);
  if (context === "popup") {
    await (await retry.openPopup())();
    expect(retry.result.innerHTML).toContain("Fixture product");
  } else {
    expect(await retry.backgroundFetch()).toMatchObject({ ok: true });
  }
  expect(retry.calls.filter(({ path }) => path === "/pages")).toEqual([expect.objectContaining({
    workspace: "store-a",
    body: expect.objectContaining({ clientAttemptId: original.body.clientAttemptId }),
  })]);
  expect(retry.reports()).toHaveLength(0);
  expect(retry.pending).toEqual({});
});

test("keeps unresolved submissions isolated by retailer", async () => {
  const first = setup();
  timeOutPageSubmission(first);
  expect(await first.backgroundFetch()).toMatchObject({ unconfirmed: true });
  const original = first.calls.find(({ path }) => path === "/pages")!;
  const originalMetadata = { ...first.pending };

  const other = setup(amazonUrl, first.pending);
  const defaultHandler = other.handler.getMockImplementation()!;
  other.handler.mockImplementation((call) => call.path === "/auth/me"
    ? Promise.resolve(Response.json({ retailer: { id: "store-b" } }))
    : defaultHandler(call));
  expect(await other.backgroundFetch()).toMatchObject({ ok: true });
  const submitted = other.calls.find(({ path }) => path === "/pages")!;
  expect(submitted.workspace).toBe("store-b");
  expect(submitted.body.clientAttemptId).not.toBe(original.body.clientAttemptId);
  expect(other.pending).toEqual(originalMetadata);
});

test("expires unresolved metadata at 24 hours and allocates a fresh ID", async () => {
  const fixture = setup();
  vi.useFakeTimers({ toFake: ["Date"] });
  const startedAt = Date.now();
  const defaultHandler = fixture.handler.getMockImplementation()!;
  timeOutPageSubmission(fixture);
  expect(await fixture.backgroundFetch()).toMatchObject({ unconfirmed: true });
  const original = fixture.calls.find(({ path }) => path === "/pages")!;
  const { flushPendingAttempts } = await import("./send.js");

  vi.setSystemTime(startedAt + ATTEMPT_REPORT_TTL_MS - 1);
  await flushPendingAttempts("store-a");
  expect(Object.keys(fixture.pending)).toHaveLength(1);
  vi.setSystemTime(startedAt + ATTEMPT_REPORT_TTL_MS);
  await flushPendingAttempts("store-a");
  expect(fixture.pending).toEqual({});

  fixture.handler.mockImplementation(defaultHandler);
  expect(await fixture.backgroundFetch()).toMatchObject({ ok: true });
  const retry = fixture.calls.filter(({ path }) => path === "/pages").at(-1)!;
  expect(retry.body.clientAttemptId).not.toBe(original.body.clientAttemptId);
});

test("does not report a failed recapture against an unresolved submission", async () => {
  const first = setup();
  timeOutPageSubmission(first);
  expect(await first.backgroundFetch()).toMatchObject({ unconfirmed: true });
  const originalMetadata = { ...first.pending };

  const retry = setup(amazonUrl, first.pending);
  retry.executeScript.mockResolvedValueOnce([{ result: null }]);
  await (await retry.openPopup())();
  expect(retry.calls.some(({ path }) => path === "/pages")).toBe(false);
  expect(retry.reports()).toHaveLength(0);
  expect(retry.pending).toEqual(originalMetadata);
});

test("simultaneous submits reserve one attempt ID before either request is sent", async () => {
  const fixture = setup();
  timeOutPageSubmission(fixture);
  const { collectionAction, sendPage } = await import("./send.js");
  const actions = await Promise.all([collectionAction("store-a", amazonUrl), collectionAction("store-a", amazonUrl)]);
  expect(actions[0].clientAttemptId).not.toBe(actions[1].clientAttemptId);
  const outcomes = await Promise.allSettled(actions.map((action) => sendPage(action, sampleHtml)));
  expect(outcomes.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  const submissions = fixture.calls.filter(({ path }) => path === "/pages");
  expect(submissions).toHaveLength(2);
  expect(submissions[1].body.clientAttemptId).toBe(submissions[0].body.clientAttemptId);
  expect(fixture.storage.set).toHaveBeenCalledTimes(1);
});

test("requires a canonical listing identity before posting a captured page", async () => {
  const fixture = setup("https://www.amazon.co.uk/s?k=fixture");
  expect(await fixture.backgroundFetch()).toMatchObject({
    ok: false, error: "Open a direct marketplace listing link before sending the page.",
  });
  expect(fixture.calls.some(({ path }) => path === "/pages")).toBe(false);
  expect(fixture.pending).toEqual({});
});

test("keeps the page local when Chrome cannot persist the attempt ID", async () => {
  const fixture = setup();
  fixture.storage.set.mockRejectedValueOnce(new Error("Storage unavailable"));
  expect(await fixture.backgroundFetch()).toMatchObject({ ok: false });
  expect(fixture.calls.some(({ path }) => path === "/pages")).toBe(false);
  expect(fixture.reports()).toHaveLength(0);
});

test("reports a permanent script-injection failure and closes the hidden tab", async () => {
  const fixture = setup();
  fixture.executeScript.mockRejectedValue(new Error("No permission for https://private.example/"));
  await import("./background.js");
  vi.useFakeTimers();
  const result = fixture.backgroundFetch();
  await vi.waitFor(() => expect(fixture.executeScript).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(31_000);

  expect(await result).toMatchObject({ ok: false, error: expect.stringContaining("did not show a product") });
  expect(fixture.calls.some(({ path }) => path === "/pages")).toBe(false);
  expect(fixture.reports()).toHaveLength(1);
  expect(fixture.reports()[0].body).toMatchObject({ pageUrl: amazonUrl, status: "failed" });
  expect(fixture.reports()[0].body.reason).not.toContain("private.example");
  expect(fixture.remove).toHaveBeenCalledExactlyOnceWith(7);
});

test("closes the hidden tab after a successful background check", async () => {
  const fixture = setup();
  expect(await fixture.backgroundFetch()).toMatchObject({ ok: true, price: "19.00", currency: "GBP" });
  expect(fixture.remove).toHaveBeenCalledExactlyOnceWith(7);
  expect(fixture.reports()).toHaveLength(0);
});

test("queues a known capture failure if reporting loses connectivity, then retries in its own workspace", async () => {
  const fixture = setup(ebayUrl);
  fixture.create.mockRejectedValueOnce(new Error("Could not open the tab"));
  const defaultHandler = fixture.handler.getMockImplementation()!;
  fixture.handler.mockImplementation((call) => call.path === "/attempts"
    ? Promise.reject(new TypeError("Connection interrupted"))
    : defaultHandler(call));
  expect(await fixture.backgroundFetch()).toMatchObject({ ok: false, error: expect.stringContaining("will be reported") });
  const [queued] = Object.values(fixture.pending);
  const initiallyReported = fixture.reports()[0].body;
  expect(queued).toEqual({
    clientAttemptId: initiallyReported.clientAttemptId,
    pageUrl: "https://www.ebay.com/itm/389832446625?var=12",
    status: "failed",
    reason: expect.any(String),
  });
  const { flushPendingAttempts } = await import("./send.js");
  fixture.handler.mockImplementation(defaultHandler);
  await flushPendingAttempts("store-b");
  expect(fixture.reports()).toHaveLength(1);
  await flushPendingAttempts("store-a");
  await flushPendingAttempts("store-a");
  expect(fixture.reports()).toHaveLength(2);
  expect(fixture.reports()[1]).toMatchObject({ workspace: "store-a", body: initiallyReported });
  expect(Object.keys(fixture.pending)).toHaveLength(0);
});

test("keeps the retry report until Riven confirms it even after an unexpected HTTP success", async () => {
  const fixture = setup();
  const { collectionAction, flushPendingAttempts, recordAttempt } = await import("./send.js");
  fixture.handler.mockResolvedValueOnce(new Response("<html>Unexpected response</html>", { status: 200 }));
  const action = await collectionAction("store-a", amazonUrl);
  expect(await recordAttempt(action, "failed", "Fixture failure")).toContain("will be reported");
  expect(Object.keys(fixture.pending)).toHaveLength(1);
  await flushPendingAttempts("store-a");
  expect(Object.keys(fixture.pending)).toHaveLength(0);
  expect(fixture.reports()).toHaveLength(2);
  expect(fixture.reports()[1].body).toEqual(fixture.reports()[0].body);
});

test("prunes expired, malformed and excess queue entries without changing extension preferences", async () => {
  const fixture = setup();
  const now = Date.now();
  fixture.pending.backgroundChecks = false;
  fixture.pending["pending-attempt/invalid"] = {};
  const storeEntry = (time: number) => {
    const clientAttemptId = crypto.randomUUID();
    fixture.pending["pending-attempt/store-a/" + time + "/" + clientAttemptId] = {
      clientAttemptId, pageUrl: amazonUrl, status: "failed", reason: "Fixture failure",
    };
  };
  storeEntry(now - 25 * 60 * 60 * 1000);
  for (let index = 0; index < 51; index++) storeEntry(now - index);

  const { flushPendingAttempts } = await import("./send.js");
  await flushPendingAttempts("store-b");
  const queued = Object.keys(fixture.pending).filter((key) => key.startsWith("pending-attempt/"));
  expect(queued).toHaveLength(50);
  expect(queued.every((key) => Number(key.split("/")[2]) > now - 50)).toBe(true);
  expect(fixture.pending.backgroundChecks).toBe(false);
  expect(fixture.reports()).toHaveLength(0);
});

test.each([
  ["no product", null, "failed", "No product found"],
  ["challenge", { blocked: true }, "blocked", "challenge page"],
  ["injection failure", new Error("Cannot access https://private.example/"), "failed", "Chrome could not access this tab"],
] as const)("popup restores its button after %s", async (_case, outcome, status, message) => {
  const fixture = setup();
  if (outcome instanceof Error) fixture.executeScript.mockRejectedValueOnce(outcome);
  else fixture.executeScript.mockResolvedValueOnce([{ result: outcome }]);
  const click = await fixture.openPopup();
  await click();
  expect(fixture.button.disabled).toBe(false);
  expect(fixture.status.textContent).toContain(message);
  expect(fixture.reports()).toHaveLength(1);
  expect(fixture.reports()[0].body).toMatchObject({ status, pageUrl: amazonUrl });
  expect(fixture.reports()[0].body.reason).not.toContain("private.example");
});

test("popup is disabled during the save and can be retried after an API error", async () => {
  const fixture = setup();
  const defaultHandler = fixture.handler.getMockImplementation()!;
  let complete!: (value: Response) => void;
  const sending = new Promise<Response>((resolve) => { complete = resolve; });
  fixture.handler.mockImplementation((call) => call.path === "/pages" ? sending : defaultHandler(call));
  const click = await fixture.openPopup();
  const inProgress = click();
  expect(fixture.button.disabled).toBe(true);
  await vi.waitFor(() => expect(fixture.calls.some(({ path }) => path === "/pages")).toBe(true));
  expect(fixture.button.disabled).toBe(true);
  complete(Response.json({}, { status: 503 }));
  await inProgress;
  expect(fixture.button.disabled).toBe(false);
  expect(fixture.status.textContent).toContain("not confirmed");
  expect(fixture.reports()).toHaveLength(0);
});

test("popup renders the saved-offer result without posting a failure", async () => {
  const fixture = setup();
  const click = await fixture.openPopup();
  await click();
  expect(fixture.result.innerHTML).toContain("Fixture product");
  expect(fixture.result.innerHTML).toContain("Saved to Riven");
  expect(fixture.button.disabled).toBe(true);
  expect(fixture.reports()).toHaveLength(0);
});
