import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { doGet, flushUrlFetchCount_, meteredUrlFetch_, meteredUrlFetchAll_, recordUrlFetch_ } from "../src/Code.js";

// Dummy values only.
let store;
let setProperty;

beforeEach(() => {
vi.useFakeTimers();
// 2026-12-22 05:00 JST = 2026-12-21 12:00 PST (Pacific date differs).
vi.setSystemTime(new Date("2026-12-22T05:00:00+09:00"));
setProperty = vi.fn((k, v) => { store[k] = v; });
store = { RSS_TOKEN: "test-token" };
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
// Clear any pending counts left by a previous test, then start clean.
flushUrlFetchCount_();
store = { RSS_TOKEN: "test-token" };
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

it("flushes on the first fetch 10+ seconds after the first pending count", () => {
meteredUrlFetch_("https://example.com/");
vi.setSystemTime(new Date("2026-12-22T05:00:09+09:00"));
meteredUrlFetch_("https://example.com/");
expect(store["urlfetch_count_2026-12-21"]).toBeUndefined();
vi.setSystemTime(new Date("2026-12-22T05:00:10+09:00"));
meteredUrlFetch_("https://example.com/");
expect(store["urlfetch_count_2026-12-21"]).toBe("3");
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

it("serves action=urlfetch_stats behind the RSS_TOKEN check", () => {
store["urlfetch_count_2026-12-20"] = "4";
store["urlfetch_count_2026-12-21"] = "2";
const ok = doGet({ parameter: { action: "urlfetch_stats", token: "test-token" } });
expect(JSON.parse(ok.content)).toEqual({
ok: true,
counts: { "2026-12-20": 4, "2026-12-21": 2 },
});
const ng = doGet({ parameter: { action: "urlfetch_stats", token: "wrong" } });
expect(JSON.parse(ng.content)).toEqual({ ok: false, error: "Unauthorized." });
});

it("flushes pending counts before the urlfetch_stats readout and at doGet exit", () => {
meteredUrlFetch_("https://example.com/");
const ok = doGet({ parameter: { action: "urlfetch_stats", token: "test-token" } });
expect(JSON.parse(ok.content)).toEqual({
ok: true,
counts: { "2026-12-21": 1 },
});
expect(store["urlfetch_count_2026-12-21"]).toBe("1");
meteredUrlFetch_("https://example.com/");
expect(store["urlfetch_count_2026-12-21"]).toBe("1");
doGet({ parameter: { action: "unknown" } });
expect(store["urlfetch_count_2026-12-21"]).toBe("2");
});
});
