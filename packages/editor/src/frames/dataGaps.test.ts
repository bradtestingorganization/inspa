import { describe, expect, it } from "vitest";
import {
  clearFrameGaps,
  gapChipText,
  gapLabel,
  generatable,
  getFrameGaps,
  parsePaste,
  resolveGap,
  resultNote,
  setFrameGaps,
  type DataGap,
} from "./dataGaps.js";

const gap = (key: string, extra: Partial<DataGap> = {}): DataGap => ({ key, method: "GET", path: "/api/invoices?page=2", list: true, ...extra });

describe("missing data chip (DA-6)", () => {
  it("says what is missing, or that only a Live URL helps", () => {
    expect(gapChipText([])).toBeNull();
    expect(gapChipText([gap("GET api.invoices"), gap("GET api.orders")])).toEqual({ label: "Missing data", count: 2, needsLive: false });
    expect(gapChipText([gap("POST x", { needsLive: true })])).toEqual({ label: "Needs a Live URL", count: null, needsLive: true });
    expect(gapChipText([gap("POST x", { needsLive: true }), gap("GET api.invoices")])?.label).toBe("Missing data");
  });

  it("names a call the way a person reads it, and leaves out the ones Generate can't make", () => {
    expect(gapLabel(gap("GET api.invoices"))).toBe("GET /api/invoices");
    expect(gapLabel(gap("gql.GetCustomers", { method: "POST", path: "/graphql" }))).toBe("GraphQL GetCustomers");
    expect(gapLabel(gap("trpc.invoices.list"))).toBe("tRPC invoices.list");
    expect(generatable([gap("GET api.a"), gap("GET fire", { needsLive: true })])).toEqual(["GET api.a"]);
  });

  it("checks pasted JSON and an optional status", () => {
    expect(parsePaste("", "")).toMatchObject({ ok: false });
    expect(parsePaste("[{", "")).toMatchObject({ ok: false, error: expect.stringContaining("valid JSON") });
    expect(parsePaste('[{"id":1}]', "")).toEqual({ ok: true, body: [{ id: 1 }] });
    expect(parsePaste("{}", "200")).toEqual({ ok: true, body: {} });
    expect(parsePaste('{"m":1}', "500")).toEqual({ ok: true, body: { m: 1 }, status: 500 });
    expect(parsePaste("{}", "abc")).toMatchObject({ ok: false });
    expect(parsePaste("{}", "700")).toMatchObject({ ok: false });
  });

  it("words a command that did not succeed", () => {
    expect(resultNote({ ok: true })).toBeNull();
    expect(resultNote({ ok: false, reason: "no-agent" })).toBe("Connect an agent in Settings to generate data.");
    expect(resultNote({ ok: false, reason: "unavailable" })).toContain("Paste JSON");
    expect(resultNote({ ok: false, reason: "error", message: "boom" })).toBe("boom");
  });

  it("keeps a list per frame: filled calls leave it, dismissed ones stay away until the page loads again", () => {
    const keys = () => getFrameGaps("f-test").map((g) => g.key);
    setFrameGaps("f-test", [gap("GET api.a"), gap("GET api.b")]);
    expect(keys()).toEqual(["GET api.a", "GET api.b"]);
    resolveGap("f-test", "GET api.a");
    resolveGap("f-test", "GET api.b", { dismiss: true });
    expect(keys()).toEqual([]);
    // the overlay re-sends its whole list: a dismissed call stays out, a filled one is back only if the page still asks for it
    setFrameGaps("f-test", [gap("GET api.a"), gap("GET api.b"), gap("GET api.c")]);
    expect(keys()).toEqual(["GET api.a", "GET api.c"]);
    clearFrameGaps("f-test");
    expect(keys()).toEqual([]);
    setFrameGaps("f-test", [gap("GET api.b")]);
    expect(keys()).toEqual(["GET api.b"]);
    clearFrameGaps("f-test");
  });
});
