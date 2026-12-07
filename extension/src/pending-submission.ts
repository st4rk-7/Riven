import { ATTEMPT_REPORT_FUTURE_SKEW_MS, ATTEMPT_REPORT_TTL_MS } from "../../shared/attempt-report-window.js";
import { itemIdFromPageUrl, sourceOf } from "../../shared/offer-url.js";

const PREFIX = "pending-page/";
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

type PendingSubmission = { clientAttemptId: string; startedAt: number };

export function pendingSubmissionKey(api: string, workspace: string, pageUrl: string): string | null {
  const source = sourceOf(pageUrl);
  const itemId = itemIdFromPageUrl(pageUrl);
  if (!source || !itemId) return null;
  return PREFIX + [api, workspace, source, itemId].map(encodeURIComponent).join("/");
}

function isActive(value: unknown, now: number): value is PendingSubmission {
  if (typeof value !== "object" || value === null) return false;
  const { clientAttemptId, startedAt } = value as Partial<PendingSubmission>;
  return typeof clientAttemptId === "string" && UUID.test(clientAttemptId)
    && typeof startedAt === "number" && Number.isSafeInteger(startedAt) && startedAt > 0
    && now - startedAt < ATTEMPT_REPORT_TTL_MS && startedAt - now <= ATTEMPT_REPORT_FUTURE_SKEW_MS;
}

// Call with the listing's lock held so expiry cannot delete a replacement.
async function readActive(key: string): Promise<PendingSubmission | undefined> {
  const { [key]: value } = await chrome.storage.local.get(key);
  if (isActive(value, Date.now())) return value;
  if (value !== undefined) await chrome.storage.local.remove(key);
  return undefined;
}

export function readPendingSubmission(key: string): Promise<PendingSubmission | undefined> {
  return navigator.locks.request(key, () => readActive(key));
}

export function reservePendingSubmission(key: string, clientAttemptId: string): Promise<string> {
  return navigator.locks.request(key, async () => {
    const current = await readActive(key);
    if (current) return current.clientAttemptId;
    await chrome.storage.local.set({ [key]: { clientAttemptId, startedAt: Date.now() } });
    return clientAttemptId;
  });
}

export function clearPendingSubmission(key: string, clientAttemptId: string): Promise<void> {
  return navigator.locks.request(key, async () => {
    const current = await readActive(key);
    if (current?.clientAttemptId === clientAttemptId) await chrome.storage.local.remove(key);
  });
}

export async function prunePendingSubmissions(stored: Record<string, unknown>): Promise<void> {
  const now = Date.now();
  for (const [key, value] of Object.entries(stored)) {
    if (key.startsWith(PREFIX) && !isActive(value, now)) await readPendingSubmission(key);
  }
}
