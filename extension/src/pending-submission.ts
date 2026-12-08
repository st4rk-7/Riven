import { ATTEMPT_REPORT_FUTURE_SKEW_MS, ATTEMPT_REPORT_TTL_MS } from "../../shared/attempt-report-window.js";
import { itemIdFromPageUrl, sourceOf } from "../../shared/offer-url.js";

const PREFIX = "pending-page/";
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

// An absent phase means the submission may have reached Riven. This also
// covers unresolved metadata written by earlier extension versions.
type PendingSubmission = { clientAttemptId: string; startedAt: number; phase?: "capturing" | "confirmed" };

type CollectionReservation = {
  clientAttemptId: string;
  close: () => Promise<void>;
  claimCaptureFailure: () => Promise<"report" | "unconfirmed" | "covered">;
};

export function pendingSubmissionKey(api: string, workspace: string, pageUrl: string): string | null {
  const source = sourceOf(pageUrl);
  const itemId = itemIdFromPageUrl(pageUrl);
  if (!source || !itemId) return null;
  return PREFIX + [api, workspace, source, itemId].map(encodeURIComponent).join("/");
}

function isPendingSubmission(value: unknown): value is PendingSubmission {
  if (typeof value !== "object" || value === null) return false;
  const { clientAttemptId, startedAt, phase } = value as Partial<PendingSubmission>;
  return typeof clientAttemptId === "string" && UUID.test(clientAttemptId)
    && typeof startedAt === "number" && Number.isSafeInteger(startedAt) && startedAt > 0
    && (phase === undefined || phase === "capturing" || phase === "confirmed");
}

function canDiscard(value: unknown, now: number): boolean {
  return !isPendingSubmission(value) || value.phase === "confirmed"
    || now - value.startedAt >= ATTEMPT_REPORT_TTL_MS || value.startedAt - now > ATTEMPT_REPORT_FUTURE_SKEW_MS;
}

function captureLockName(key: string, clientAttemptId: string): string {
  return key + "/capture/" + clientAttemptId;
}

async function hasActiveCapture(name: string): Promise<boolean> {
  const { held } = await navigator.locks.query();
  return held?.some((lock) => lock.name === name) ?? false;
}

// Hold the listing's metadata lock while inspecting storage and capture locks.
async function readActive(key: string): Promise<PendingSubmission | undefined> {
  const { [key]: value } = await chrome.storage.local.get(key);
  if (isPendingSubmission(value) &&
      (!canDiscard(value, Date.now()) || await hasActiveCapture(captureLockName(key, value.clientAttemptId)))) return value;
  if (value !== undefined) await chrome.storage.local.remove(key);
  return undefined;
}

export function reservePendingSubmission(key: string): Promise<CollectionReservation> {
  return navigator.locks.request(key, async () => {
    let current = await readActive(key);
    if (!current) {
      current = { clientAttemptId: crypto.randomUUID(), startedAt: Date.now(), phase: "capturing" };
      await chrome.storage.local.set({ [key]: current });
    }
    const { clientAttemptId } = current;
    const name = captureLockName(key, clientAttemptId);

    // A shared lock lives as long as this collection, including in a popup.
    // Chrome releases it if the popup or worker is destroyed.
    let release!: () => void;
    const captureDone = new Promise<void>((resolve) => { release = resolve; });
    let held!: Promise<void>;
    await new Promise<void>((resolve, reject) => {
      held = navigator.locks.request(name, { mode: "shared" }, () => {
        resolve();
        return captureDone;
      });
      void held.catch(reject);
    });

    return {
      clientAttemptId,
      async close() {
        release();
        await held;
        await navigator.locks.request(key, () => readActive(key));
      },
      async claimCaptureFailure() {
        return navigator.locks.request(key, async () => {
          const active = await readActive(key);
          // Leave under the metadata lock so the last failed capture can report.
          release();
          await held;
          if (active?.clientAttemptId !== clientAttemptId || active.phase === "confirmed") return "covered";
          if (active.phase === undefined) return "unconfirmed";
          if (await hasActiveCapture(name)) return "covered";
          await chrome.storage.local.remove(key);
          return "report";
        });
      },
    };
  });
}

// Mark that a request may reach Riven before sending it. A staggered capture
// sees a confirmed result and can reconcile without posting its page again.
export function preparePendingSubmission(key: string, clientAttemptId: string): Promise<boolean> {
  return navigator.locks.request(key, async () => {
    const current = await readActive(key);
    if (current?.clientAttemptId !== clientAttemptId) throw new Error("The collection reservation is missing.");
    if (current.phase === "confirmed") return false;
    if (current.phase === "capturing") {
      await chrome.storage.local.set({ [key]: { clientAttemptId, startedAt: current.startedAt } });
    }
    return true;
  });
}

export function confirmPendingSubmission(key: string, clientAttemptId: string): Promise<void> {
  return navigator.locks.request(key, async () => {
    const current = await readActive(key);
    if (current?.clientAttemptId === clientAttemptId && current.phase !== "confirmed") {
      await chrome.storage.local.set({ [key]: { ...current, phase: "confirmed" } });
    }
  });
}

export async function prunePendingSubmissions(stored: Record<string, unknown>): Promise<void> {
  const now = Date.now();
  for (const [key, value] of Object.entries(stored)) {
    if (key.startsWith(PREFIX) && canDiscard(value, now)) await navigator.locks.request(key, () => readActive(key));
  }
}
