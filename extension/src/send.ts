import { ATTEMPT_REPORT_TTL_MS, ATTEMPT_REPORT_FUTURE_SKEW_MS } from "../../shared/attempt-report-window.js";
import { safeAttemptPageUrl, sourceOf } from "../../shared/offer-url.js";
import { type Site, siteForHost } from "../../server/sources/sites.js";
import {
  confirmPendingSubmission, pendingSubmissionKey, preparePendingSubmission, prunePendingSubmissions, reservePendingSubmission,
} from "./pending-submission.js";

// Shared by the popup and the background worker, so both talk to Riven the same way.
// Set at build time: npm run build:extension (local) or build:extension:live (https://riven.sbs).
declare const __RIVEN_API__: string;
const RIVEN_API = __RIVEN_API__;

export type SavedOffer = {
  productName: string;
  price: string | null;
  currency: string | null;
  availability: "in_stock" | "out_of_stock" | "unknown";
  seller: string | null;
  shippingCost: string | null;
  shippingCurrency: string | null;
  condition: string | null;
  itemId: string;
  source: string;
  observedAt: string;
};

export type CollectionAction = {
  workspace: string; pageUrl: string; clientAttemptId: string; pendingKey: string | null;
  reservation?: Awaited<ReturnType<typeof reservePendingSubmission>>;
};

export class CollectionError extends Error {
  constructor(message: string, readonly outcome: "capture-failed" | "failed" | "blocked" | "unknown" = "capture-failed") {
    super(message);
  }
}

type AttemptReport = Pick<CollectionAction, "pageUrl" | "clientAttemptId"> & {
  status: "failed" | "blocked";
  reason: string;
};

const QUEUE_PREFIX = "pending-attempt/";
const MAX_PENDING = 50;
const MAX_PER_RETRY = 6;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

type PendingAttempt = { key: string; workspace: string; attemptedAt: number; report: AttemptReport };

// The site whose rules read this page, or null for a page Riven does not support.
export function siteForPage(url: string | undefined): Site | null {
  return url && sourceOf(url) ? siteForHost(new URL(url).hostname) : null;
}

async function call(path: string, workspace?: string, body?: object): Promise<Response> {
  const headers = new Headers({ "X-Riven-Client": "riven" });
  if (workspace) headers.set("X-Riven-Workspace", workspace);
  if (body) headers.set("Content-Type", "application/json");
  return fetch(RIVEN_API + path, {
    credentials: "include", headers, signal: AbortSignal.timeout(20_000),
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
}

export async function collectionWorkspace(): Promise<string> {
  const response = await call("/auth/me").catch(() => null);
  if (response?.status === 401) throw new CollectionError("Sign in to Riven in this Chrome profile first.");
  const body = response?.ok ? await response.json().catch(() => null) : null;
  if (typeof body?.retailer?.id !== "string" || !body.retailer.id) {
    throw new CollectionError("Riven could not confirm your workspace. Try again when Riven is reachable.");
  }
  return body.retailer.id;
}

export async function collectionAction(workspace: string, pageUrl: string): Promise<CollectionAction> {
  const pendingKey = pendingSubmissionKey(RIVEN_API, workspace, pageUrl);
  const reservation = pendingKey ? await reservePendingSubmission(pendingKey).catch(() => {
    throw new CollectionError("Chrome could not keep the check ID. No page was submitted.", "unknown");
  }) : undefined;
  return {
    workspace, pageUrl, pendingKey, reservation,
    clientAttemptId: reservation?.clientAttemptId ?? crypto.randomUUID(),
  };
}

// Reconcile an uncertain submission without sending another attempt or keeping the page.
async function reconcilePage(workspace: string, clientAttemptId: string, pendingKey: string, alreadyRecorded: boolean): Promise<null> {
  const response = await call("/attempts/" + clientAttemptId, workspace).catch(() => null);
  const result = response?.ok ? await response.json().catch(() => null) : null;
  if (result?.status === "ok" || result?.status === "blocked" || result?.status === "failed") {
    await confirmPendingSubmission(pendingKey, clientAttemptId).catch(() => undefined);
    if (result.status === "ok") return null;
    if (result.status === "blocked") throw new CollectionError("The marketplace showed a challenge page.", "blocked");
    throw new CollectionError("Riven recorded this check as unsuccessful.", "failed");
  }

  const message = alreadyRecorded
    ? "Riven already recorded this check. Refresh the dashboard to see its result."
    : "Riven has not confirmed this check yet. Refresh the dashboard to see whether it completed.";
  throw new CollectionError(message, "unknown");
}

// A null result means Riven confirmed a save whose original response was unavailable.
export async function sendPage(action: CollectionAction, html: string): Promise<SavedOffer | null> {
  const { workspace, pageUrl, pendingKey, clientAttemptId } = action;
  if (!pendingKey) throw new CollectionError("Open a direct marketplace listing link before sending the page.", "unknown");

  const shouldPost = await preparePendingSubmission(pendingKey, clientAttemptId).catch(() => {
    throw new CollectionError("Chrome could not keep the check ID. No page was submitted.", "unknown");
  });
  if (!shouldPost) return reconcilePage(workspace, clientAttemptId, pendingKey, true);
  const response = await call("/pages", workspace, { pageUrl, html, clientAttemptId }).catch(() => null);
  const body = response ? await response.json().catch(() => null) : null;
  if (response?.status === 401) {
    throw new CollectionError("Sign in to Riven in this Chrome profile first.", "unknown");
  }
  if (response?.status === 409 && body?.code === "WORKSPACE_CHANGED") {
    throw new CollectionError("Your Riven workspace changed during this check.", "unknown");
  }
  if (response?.status === 422 && (body?.code === "UNREADABLE_PAGE" || body?.code === "BLOCKED_PAGE")) {
    await confirmPendingSubmission(pendingKey, clientAttemptId).catch(() => undefined);
    if (body.code === "BLOCKED_PAGE") throw new CollectionError("The marketplace showed a challenge page.", "blocked");
    throw new CollectionError("Riven could not read a valid offer from this page.", "failed");
  }
  if (response?.status === 201 && typeof body?.observedAt === "string") {
    await confirmPendingSubmission(pendingKey, clientAttemptId).catch(() => undefined);
    return body;
  }
  return reconcilePage(workspace, clientAttemptId, pendingKey, body?.code === "ATTEMPT_ALREADY_RECORDED");
}

function readPendingAttempt(key: string, value: unknown, now: number): PendingAttempt | null {
  const [workspace, time, id, ...rest] = key.slice(QUEUE_PREFIX.length).split("/");
  const attemptedAt = Number(time);
  if (!workspace || !time || !UUID.test(id ?? "") || rest.length !== 0
      || !Number.isSafeInteger(attemptedAt) || attemptedAt <= 0 || now - attemptedAt >= ATTEMPT_REPORT_TTL_MS
      || attemptedAt - now > ATTEMPT_REPORT_FUTURE_SKEW_MS || typeof value !== "object" || value === null) return null;

  const report = value as Partial<AttemptReport>;
  if (report.clientAttemptId !== id || typeof report.pageUrl !== "string"
      || safeAttemptPageUrl(report.pageUrl) !== report.pageUrl
      || (report.status !== "failed" && report.status !== "blocked")
      || typeof report.reason !== "string" || !report.reason.trim() || report.reason.length > 300) return null;
  return { key, workspace, attemptedAt, report: report as AttemptReport };
}

async function pendingAttempts(): Promise<PendingAttempt[]> {
  const now = Date.now();
  const entries: PendingAttempt[] = [];
  const discard: string[] = [];
  const stored = await chrome.storage.local.get(null);
  await prunePendingSubmissions(stored);
  for (const [key, value] of Object.entries(stored)) {
    if (!key.startsWith(QUEUE_PREFIX)) continue;
    const entry = readPendingAttempt(key, value, now);
    if (entry) entries.push(entry);
    else discard.push(key);
  }
  entries.sort((a, b) => a.attemptedAt - b.attemptedAt || a.key.localeCompare(b.key));
  discard.push(...entries.splice(0, Math.max(0, entries.length - MAX_PENDING)).map((entry) => entry.key));
  if (discard.length) await chrome.storage.local.remove(discard);
  return entries;
}

async function deliverAttempt(workspace: string, report: AttemptReport, attemptedAt: number) {
  const response = await call("/attempts", workspace, {
    ...report, attemptedAt: new Date(attemptedAt).toISOString(),
  }).catch(() => null);
  if (response?.ok) {
    const body = await response.json().catch(() => null);
    if (response.status === 200 && body?.duplicate === true) return "duplicate";
    if (response.status === 201 && typeof body?.id === "string") return "recorded";
    return "pending";
  }
  if (!response || [401, 403, 408, 409, 425, 429].includes(response.status) || response.status >= 500) return "pending";
  return "rejected";
}

export async function recordAttempt(action: CollectionAction, status: AttemptReport["status"], reason: string): Promise<string> {
  if (action.reservation) {
    const decision = await action.reservation.claimCaptureFailure().catch(() => "covered");
    if (decision === "unconfirmed") return "The earlier page submission is still unconfirmed.";
    if (decision === "covered") return "";
  }
  const pageUrl = safeAttemptPageUrl(action.pageUrl);
  if (!pageUrl) return "The marketplace was not recognized.";
  const { workspace, clientAttemptId } = action;
  const attemptedAt = Date.now();
  const key = QUEUE_PREFIX + encodeURIComponent(workspace) + "/" + attemptedAt + "/" + clientAttemptId;
  const report = { pageUrl, clientAttemptId, status, reason: reason.trim().slice(0, 300) || "The page could not be checked." };
  const stored = await chrome.storage.local.set({ [key]: report }).then(() => true, () => false);
  const outcome = await deliverAttempt(workspace, report, attemptedAt);
  if (outcome === "pending") {
    if (stored) {
      await pendingAttempts().catch(() => undefined);
      return "The attempt will be reported when Riven is reachable in this workspace.";
    }
    return "Riven is unreachable and the attempt could not be saved for retry.";
  }
  if (stored) await chrome.storage.local.remove(key).catch(() => undefined);
  if (outcome === "duplicate") return "Riven already recorded this check.";
  return outcome === "recorded" ? "Attempt recorded in Riven." : "Riven did not accept the attempt report.";
}

export async function reportFailedCheck(action: CollectionAction, error: unknown): Promise<string> {
  const message = error instanceof CollectionError ? error.message : "Chrome could not read the listing tab.";
  if (error instanceof CollectionError && error.outcome !== "capture-failed") return message;
  const report = await recordAttempt(action, "failed", message);
  return report ? message + " " + report : message;
}

export async function flushPendingAttempts(workspace?: string): Promise<void> {
  const entries = await pendingAttempts();
  if (!entries.length) return;
  const current = workspace ?? await collectionWorkspace();
  const scoped = entries.filter((entry) => entry.workspace === encodeURIComponent(current)).slice(0, MAX_PER_RETRY);
  for (const entry of scoped) {
    const outcome = await deliverAttempt(current, entry.report, entry.attemptedAt);
    if (outcome === "pending") break;
    await chrome.storage.local.remove(entry.key);
  }
}

// The scheduler supplies the existing due list for the signed-in workspace.
export async function dueListings(workspace: string): Promise<string[]> {
  const response = await call("/listings/due", workspace).catch(() => null);
  if (!response?.ok) return [];
  const body = (await response.json()) as { listings?: { url?: unknown }[] };
  return (body.listings ?? []).map((listing) => listing.url).filter((url): url is string => typeof url === "string");
}
