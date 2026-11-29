import { describe, expect, it } from "vitest";
import type { Fixture } from "./fixtures.js";
import { deriveStates, emptyBody, ERROR_STATUS, findStateVariant, LOADING_DELAY_MS, stateResponse } from "./states.js";

const rows = [1, 2, 3, 4, 5].map((n) => ({ id: `inv-${n}`, customer: `Customer ${n}`, amount: n * 100 }));
const fixture = (over: Partial<Fixture> = {}): Fixture => ({
  method: "GET",
  urlPattern: "/api/invoices",
  status: 200,
  headers: { "content-type": "application/json" },
  body: rows,
  recordedAt: "2026-11-29T00:00:00.000Z",
  from: "http://localhost:5173",
  ...over,
});

describe("deriveStates", () => {
  const states = deriveStates([fixture(), fixture({ urlPattern: "/api/summary", body: { total: 5, invoiceCount: 5, items: rows, title: "Invoices" } })]);

  it("builds as recorded, empty, loading and error, in that order", () => {
    expect(states.map((s) => [s.id, s.kind])).toEqual([
      ["default", "as-recorded"],
      ["empty", "empty"],
      ["loading", "loading"],
      ["error", "error"],
    ]);
  });

  it("as recorded answers the 5 rows", () => {
    const hit = stateResponse(findStateVariant(states, "default")!, { method: "GET", url: "/api/invoices" });
    expect(hit?.fixture.body).toEqual(rows);
    expect(hit?.delayMs).toBe(0);
  });

  it("empty answers [] for the 5-row list, and zeroes counts but keeps other fields", () => {
    const empty = findStateVariant(states, "empty")!;
    expect(stateResponse(empty, { method: "GET", url: "/api/invoices" })?.fixture.body).toEqual([]);
    expect(stateResponse(empty, { method: "GET", url: "/api/summary" })?.fixture.body).toEqual({ total: 0, invoiceCount: 0, items: [], title: "Invoices" });
  });

  it("error answers status 500 with a plain body", () => {
    const hit = stateResponse(findStateVariant(states, "error")!, { method: "GET", url: "/api/invoices" });
    expect(hit?.fixture.status).toBe(ERROR_STATUS);
    expect(hit?.fixture.status).toBe(500);
    expect(hit?.fixture.headers["content-type"]).toMatch(/^text\/plain/);
    expect(hit?.fixture.body).toBe("Internal Server Error");
  });

  it("loading holds the recorded answer for its delay", () => {
    const hit = stateResponse(findStateVariant(states, "loading")!, { method: "GET", url: "/api/invoices" });
    expect(hit?.delayMs).toBe(LOADING_DELAY_MS);
    expect(hit?.fixture.body).toEqual(rows);
    const quick = deriveStates([fixture()], { delayMs: 250 });
    expect(stateResponse(findStateVariant(quick, "loading")!, { method: "GET", url: "/api/invoices" })?.delayMs).toBe(250);
  });

  it("answers nothing for a request no fixture matches", () => {
    expect(stateResponse(findStateVariant(states, "empty")!, { method: "GET", url: "/api/customers" })).toBeUndefined();
    expect(stateResponse(findStateVariant(states, "empty")!, { method: "POST", url: "/api/invoices" })).toBeUndefined();
  });

  it("names the recorded state after its file, and leaves the input alone", () => {
    const input = [fixture()];
    const named = deriveStates(input, { name: "staging" });
    expect(named[0]?.id).toBe("staging");
    expect(named.every((s) => s.fixture === "staging")).toBe(true);
    expect(input[0]?.body).toEqual(rows);
  });
});

describe("emptyBody", () => {
  it("keeps scalars and empties nested lists", () => {
    expect(emptyBody(null)).toBeNull();
    expect(emptyBody("x")).toBe("x");
    expect(emptyBody({ data: { rows: [1], count: 3 }, page: 2 })).toEqual({ data: { rows: [], count: 0 }, page: 2 });
  });
});
