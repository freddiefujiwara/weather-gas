import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { doGet, flushUrlFetchCount_, flushUrlFetchCountAtExit_, meteredUrlFetch_, meteredUrlFetchAll_, recordUrlFetch_ } from "../src/Code.js";

// Dummy values only.
let store;
let setProperty;

beforeEach(() => {
vi.useFakeTimers();
// 2026-12-22 05:00 JST = 2026-12-21 12:00 PST (Pacific date differs).
vi.setSystemTime(new Date("2026-12-22T05:00:00+09:00"));
setProperty = vi.fn((k, v) => { store[k] = v; });
store = { RSS_TOKEN: "test-token", URLFETCH_STATS_TOKEN: "stats-token" };
global.PropertiesService = {
getScriptProperties: () => ({
getProperty: (k) => (k in store ? store[k] : null),
setProperty,
getProperties: () => ({ ...store }),
deleteProperty: (k) => { delete store[k]; },
}),
};
global.Utilities = {}; // no formatDate: exercise the Intl fallback
global.UrlFetchApp = {
fetch: vi.fn(() => ({ getResponseCode: () => 200, getContentText: () => "{}" })),
fetchAll: vi.fn((reqs) => reqs.map(() => ({}))),
};
global.ContentService = {
MimeType: { XML: "text/xml", JSON: "application/json" },
createTextOutput: vi.fn((content) => ({
content,
setMimeType() { return this; },
})),
};
delete global.LockService;
// Clear any pending counts left by a previous test, then start clean.
flushUrlFetchCount_();
store = { RSS_TOKEN: "test-token", URLFETCH_STATS_TOKEN: "stats-token" };
setProperty.mockClear();
});

afterEach(() => {
vi.useRealTimers();
});

describe("UrlFetch meter", () => {
it("counts fetch under the Pacific-time date key", () => {
meteredUrlFetch_("https://example.com/", { muteHttpExceptions: true });
meteredUrlFetch_("https://example.com/");
// Buffered in memory: nothing is written until a flush.
expect(store["urlfetch_count_2026-12-21"]).toBeUndefined();
expect(setProperty).not.toHaveBeenCalled();
flushUrlFetchCount_();
expect(store["urlfetch_count_2026-12-21"]).toBe("2");
expect(setProperty).toHaveBeenCalledTimes(1);
expect(global.UrlFetchApp.fetch).toHaveBeenCalledTimes(2);
});

it("counts fetchAll by the number of requests", () => {
meteredUrlFetchAll_([{ url: "https://a.example/" }, { url: "https://b.example/" }]);
expect(store["urlfetch_count_2026-12-21"]).toBeUndefined();
flushUrlFetchCount_();
expect(store["urlfetch_count_2026-12-21"]).toBe("2");
});

it("flushes automatically at 50 pending", () => {
meteredUrlFetchAll_(Array.from({ length: 49 }, () => ({ url: "https://a.example/" })));
expect(store["urlfetch_count_2026-12-21"]).toBeUndefined();
meteredUrlFetch_("https://example.com/");
expect(store["urlfetch_count_2026-12-21"]).toBe("50");
});

it("flushes after 10+ seconds only once 20 are pending", () => {
meteredUrlFetch_("https://example.com/");
vi.setSystemTime(new Date("2026-12-22T05:00:10+09:00"));
meteredUrlFetch_("https://example.com/");
// 10 seconds elapsed but only 2 pending: no Properties write.
expect(store["urlfetch_count_2026-12-21"]).toBeUndefined();
expect(setProperty).not.toHaveBeenCalled();
recordUrlFetch_(17); // 19 pending, still below the threshold
expect(store["urlfetch_count_2026-12-21"]).toBeUndefined();
meteredUrlFetch_("https://example.com/"); // 20 pending and 10+ seconds
expect(store["urlfetch_count_2026-12-21"]).toBe("20");
});

it("discards fewer than 20 pending at exit, flushes 20 or more", () => {
meteredUrlFetch_("https://example.com/");
flushUrlFetchCountAtExit_();
expect(store["urlfetch_count_2026-12-21"]).toBeUndefined();
expect(setProperty).not.toHaveBeenCalled();
recordUrlFetch_(20);
flushUrlFetchCountAtExit_();
expect(store["urlfetch_count_2026-12-21"]).toBe("20");
});

it("flushes under the script lock and releases it", () => {
const tryLock = vi.fn(() => true);
const releaseLock = vi.fn();
global.LockService = { getScriptLock: () => ({ tryLock, releaseLock }) };
recordUrlFetch_(2);
flushUrlFetchCount_();
expect(tryLock).toHaveBeenCalledWith(1000);
expect(store["urlfetch_count_2026-12-21"]).toBe("2");
expect(releaseLock).toHaveBeenCalledTimes(1);
});

it("discards pending without writing when the lock is contended", () => {
global.LockService = {
getScriptLock: () => ({ tryLock: () => false, releaseLock: vi.fn() }),
};
recordUrlFetch_(3);
flushUrlFetchCount_();
expect(store["urlfetch_count_2026-12-21"]).toBeUndefined();
expect(setProperty).not.toHaveBeenCalled();
delete global.LockService;
flushUrlFetchCount_();
expect(store["urlfetch_count_2026-12-21"]).toBeUndefined();
});

it("flushes unlocked when LockService is unavailable or throws", () => {
delete global.LockService;
recordUrlFetch_(1);
flushUrlFetchCount_();
expect(store["urlfetch_count_2026-12-21"]).toBe("1");
global.LockService = {
getScriptLock: () => { throw new Error("no lock service"); },
};
recordUrlFetch_(1);
expect(() => flushUrlFetchCount_()).not.toThrow();
expect(store["urlfetch_count_2026-12-21"]).toBe("2");
});

it("prunes keys older than the last 14 days", () => {
store["urlfetch_count_2026-12-07"] = "5";
store["urlfetch_count_2026-12-08"] = "6";
recordUrlFetch_(1);
flushUrlFetchCount_();
expect(store["urlfetch_count_2026-12-07"]).toBeUndefined();
expect(store["urlfetch_count_2026-12-08"]).toBe("6");
});

it("never blocks the real request when metering fails", () => {
global.PropertiesService = {
getScriptProperties: () => { throw new Error("props down"); },
};
expect(() => meteredUrlFetch_("https://example.com/")).not.toThrow();
expect(global.UrlFetchApp.fetch).toHaveBeenCalledTimes(1);
});

it("serves action=urlfetch_stats only behind URLFETCH_STATS_TOKEN", () => {
store["urlfetch_count_2026-12-20"] = "4";
store["urlfetch_count_2026-12-21"] = "2";
// The RSS token must not unlock the aggregate.
const rss = doGet({ parameter: { action: "urlfetch_stats", token: "test-token" } });
expect(JSON.parse(rss.content)).toEqual({ ok: false, error: "Unauthorized." });
const ok = doGet({ parameter: { action: "urlfetch_stats", token: "stats-token" } });
expect(JSON.parse(ok.content)).toEqual({
ok: true,
counts: { "2026-12-20": 4, "2026-12-21": 2 },
});
const ng = doGet({ parameter: { action: "urlfetch_stats", token: "wrong" } });
expect(JSON.parse(ng.content)).toEqual({ ok: false, error: "Unauthorized." });
});

it("fails urlfetch_stats closed while URLFETCH_STATS_TOKEN is unset", () => {
delete store.URLFETCH_STATS_TOKEN;
store["urlfetch_count_2026-12-21"] = "7";
for (const token of ["test-token", "stats-token", "anything"]) {
const res = doGet({ parameter: { action: "urlfetch_stats", token } });
expect(JSON.parse(res.content)).toEqual({ ok: false, error: "Unauthorized." });
}
});

it("flushes pending before urlfetch_stats, discards <20 at doGet exit", () => {
meteredUrlFetch_("https://example.com/");
// The stats readout flushes regardless of the pending count.
const ok = doGet({ parameter: { action: "urlfetch_stats", token: "stats-token" } });
expect(JSON.parse(ok.content)).toEqual({
ok: true,
counts: { "2026-12-21": 1 },
});
expect(store["urlfetch_count_2026-12-21"]).toBe("1");
meteredUrlFetch_("https://example.com/");
doGet({ parameter: { action: "unknown" } });
// A single pending fetch at exit is discarded, not written.
expect(store["urlfetch_count_2026-12-21"]).toBe("1");
recordUrlFetch_(20);
doGet({ parameter: { action: "unknown" } });
expect(store["urlfetch_count_2026-12-21"]).toBe("21");
});
});
