import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { doGet, meteredUrlFetch_, meteredUrlFetchAll_, recordUrlFetch_ } from "../src/Code.js";

// Dummy values only.
let store;

beforeEach(() => {
vi.useFakeTimers();
// 2026-12-22 05:00 JST = 2026-12-21 12:00 PST (Pacific date differs).
vi.setSystemTime(new Date("2026-12-22T05:00:00+09:00"));
store = { RSS_TOKEN: "test-token" };
global.PropertiesService = {
getScriptProperties: () => ({
getProperty: (k) => (k in store ? store[k] : null),
setProperty: (k, v) => { store[k] = v; },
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
});

afterEach(() => {
vi.useRealTimers();
});

describe("UrlFetch meter", () => {
it("counts fetch under the Pacific-time date key", () => {
meteredUrlFetch_("https://example.com/", { muteHttpExceptions: true });
meteredUrlFetch_("https://example.com/");
expect(store["urlfetch_count_2026-12-21"]).toBe("2");
expect(global.UrlFetchApp.fetch).toHaveBeenCalledTimes(2);
});

it("counts fetchAll by the number of requests", () => {
meteredUrlFetchAll_([{ url: "https://a.example/" }, { url: "https://b.example/" }]);
expect(store["urlfetch_count_2026-12-21"]).toBe("2");
});

it("prunes keys older than the last 14 days", () => {
store["urlfetch_count_2026-12-07"] = "5";
store["urlfetch_count_2026-12-08"] = "6";
recordUrlFetch_(1);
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
});
