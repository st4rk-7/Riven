import { expect, test } from "vitest";
import { ATTEMPT_REPORT_FUTURE_SKEW_MS, ATTEMPT_REPORT_TTL_MS } from "../shared/attempt-report-window.js";
import { normalizeReportedAttemptTime, summarizeFreshness } from "./attempts.js";

const success = new Date("2026-01-01T09:00:00.000Z");
const failed = new Date("2026-01-01T11:00:00.000Z");
const twelveHours = 12 * 60 * 60 * 1000;
const staleAt = "2026-01-01T21:00:00.000Z";

test.each([
  [0, true],
  [-60 * 60 * 1000, true],
  [1 - ATTEMPT_REPORT_TTL_MS, true],
  [-ATTEMPT_REPORT_TTL_MS, false],
  [-ATTEMPT_REPORT_TTL_MS - 1, false],
  [ATTEMPT_REPORT_FUTURE_SKEW_MS, true],
  [ATTEMPT_REPORT_FUTURE_SKEW_MS + 1, false],
])("validates delayed attempt times with an offset of %i ms", (offset, accepted) => {
  const now = success.getTime();
  const reported = new Date(now + offset).toISOString();
  expect(normalizeReportedAttemptTime(reported, now)).toBe(accepted ? new Date(now + Math.min(offset, 0)).toISOString() : null);
});

test("rejects a timestamp that does not parse", () => {
  expect(normalizeReportedAttemptTime("not a date", success.getTime())).toBeNull();
});

test.each([
  [0, false],
  [twelveHours - 1, false],
  [twelveHours, true],
  [twelveHours + 1, true],
])("marks an offer stale at 12 hours since success (%i ms)", (elapsed, isStale) => {
  expect(summarizeFreshness(success, success, 0, null, success.getTime() + elapsed))
    .toMatchObject({ lastCheckedAt: success.toISOString(), lastSuccessfulAt: success.toISOString(),
      staleAt, isStale, checkStatus: "healthy" });
});

test("checks freshness without inventing a successful attempt for older data", () => {
  expect(summarizeFreshness(null, null, 0, null, failed.getTime())).toEqual({
    lastCheckedAt: null, lastSuccessfulAt: null, consecutiveFailures: 0, checkStatus: "unknown", staleAt: null, isStale: false,
  });
  expect(summarizeFreshness(null, null, 0, success, success.getTime() + twelveHours))
    .toMatchObject({ lastCheckedAt: null, lastSuccessfulAt: null, checkStatus: "unknown", staleAt, isStale: true });
});

test.each([[1, "retrying"], [2, "failing"], [3, "failing"]])(
  "counts a failure separately from the last successful check (%i failures)",
  (failures, checkStatus) => {
    expect(summarizeFreshness(failed, success, failures, success, success.getTime() + twelveHours)).toEqual({
      lastCheckedAt: failed.toISOString(), lastSuccessfulAt: success.toISOString(),
      consecutiveFailures: failures, checkStatus, staleAt, isStale: true,
    });
  },
);
