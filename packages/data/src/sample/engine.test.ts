/* eslint-disable @typescript-eslint/no-explicit-any -- a test reads whatever was made up */
import { describe, expect, it } from "vitest";
import { objectOf } from "../shape.js";
import type { Shape } from "../shape.js";
import { dataCall } from "./data-call.js";
import { createSample, type SampleModel } from "./engine.js";

const str: Shape = { type: "string" };
const num: Shape = { type: "number" };
const list = (items: Shape): Shape => ({ type: "array", items });
const customer = objectOf({ id: str, name: str, email: str, status: { type: "enum", values: ["active", "paused"] } });
const invoice = objectOf({
  id: str,
  customerId: str,
  customerName: str,
  total: num,
  lines: list(objectOf({ description: str, quantity: num, unitPrice: num })),
});
const model: SampleModel = {
  version: 1,
  seed: 1,
  made: "2026-01-20",
  shapes: [
    { key: "GET v1.customers", shape: list(customer), type: "Customer" },
    { key: "GET v1.customers.[id]", shape: customer, type: "Customer" },
    { key: "GET v1.invoices", shape: objectOf({ data: list(invoice), total: num }) },
  ],
  words: {},
  edits: {},
};
type Row = Record<string, any>;
const get = (m: SampleModel, url: string, state?: "empty" | "few" | "lots", look?: string) =>
  createSample(m).answer({ method: "GET", url: `http://dead.test${url}`, ...(state ? { state } : {}), ...(look ? { look } : {}) }, new Map()).body as any;

describe("sample data", () => {
  it("gives the same customer in the list, on its own page and on its invoices", () => {
    const customers: Row[] = get(model, "/v1/customers");
    expect(customers.length).toBeGreaterThan(5);
    expect(get(model, `/v1/customers/${customers[3]!.id}`)).toEqual(customers[3]);
    for (const inv of get(model, "/v1/invoices").data as Row[]) expect(customers.find((c) => c.id === inv.customerId)?.name).toBe(inv.customerName);
  });

  it("adds an invoice's lines up to its total", () => {
    for (const inv of get(model, "/v1/invoices").data as Row[])
      expect(inv.total).toBeCloseTo(
        inv.lines.reduce((n: number, l: Row) => n + l.quantity * l.unitPrice, 0),
        2,
      );
  });

  it("answers the same every time, and otherwise with another seed", () => {
    expect(get(model, "/v1/customers")).toEqual(get(model, "/v1/customers"));
    expect(get({ ...model, seed: 2 }, "/v1/customers")).not.toEqual(get(model, "/v1/customers"));
  });

  it("can be empty or have a lot", () => {
    expect(get(model, "/v1/customers", "empty")).toEqual([]);
    expect(get(model, "/v1/invoices", "empty")).toEqual({ data: [], total: 0 });
    expect(get(model, "/v1/customers", "few")).toHaveLength(2);
    expect(get(model, "/v1/customers", "lots").length).toBeGreaterThan(100);
  });

  it("shows one record in each of its statuses, on its own page only", () => {
    const looks = createSample(model).looks(["/v1/customers/abc"]);
    expect(looks).toEqual([
      { id: "status-active", label: "Active" },
      { id: "status-paused", label: "Paused" },
    ]);
    expect(createSample(model).looks(["/v1/customers"])).toEqual([]);
    const { id } = (get(model, "/v1/customers") as Row[])[0]!;
    for (const l of looks) expect(get(model, `/v1/customers/${id}`, undefined, l.id).status).toBe(l.label.toLowerCase());
  });

  it("shows what the AI wrote, and a person's change over it", () => {
    const m = { ...model, written: { "customer/0": { name: "Fern & Co", status: "paused" } }, edits: { "customer/0": { status: "active" } } };
    expect((get(m, "/v1/customers") as Row[])[0]).toMatchObject({ name: "Fern & Co", status: "active" });
  });

  it("shows a person's change everywhere the record is", () => {
    const m = { ...model, edits: { "customer/0": { name: "My first customer" } } };
    const [first] = get(m, "/v1/customers") as Row[];
    expect(first!.name).toBe("My first customer");
    const mine = (get(m, "/v1/invoices").data as Row[]).filter((i) => i.customerId === first!.id);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((i) => i.customerName === "My first customer")).toBe(true);
  });

  it("keeps what a page adds and removes, for that page only", () => {
    const s = createSample(model);
    const session = new Map();
    const url = "http://dead.test/v1/customers";
    const before = s.answer({ method: "GET", url }, session).body as Row[];
    const made = s.answer({ method: "POST", url, body: JSON.stringify({ name: "New Co" }) }, session);
    expect(made.status).toBeLessThan(300);
    s.answer({ method: "DELETE", url: `${url}/${before[0]!.id}` }, session);
    const after = s.answer({ method: "GET", url }, session).body as Row[];
    expect(after.some((c) => c.name === "New Co")).toBe(true);
    expect(after.some((c) => c.id === before[0]!.id)).toBe(false);
    expect(s.answer({ method: "GET", url }, new Map()).body).toEqual(before);
  });
});

describe("which requests are the app's data", () => {
  const kind = (method: string, url: string, accept = "*/*", known: string[] = []) => dataCall(method, new URL(url), "http://localhost:5000", accept, known);
  it("tells data from trackers and from the app's own files", () => {
    expect(kind("GET", "http://localhost:59999/v1/customers")).toBe("data");
    expect(kind("GET", "http://localhost:5000/api/customers")).toBe("data");
    expect(kind("POST", "http://localhost:5000/customers")).toBe("data");
    expect(kind("GET", "http://localhost:5000/customers", "*/*", ["/customers"])).toBe("data");
    expect(kind("POST", "https://www.google-analytics.com/g/collect")).toBe("drop");
    expect(kind("POST", "https://o1.ingest.sentry.io/api/1/envelope/")).toBe("drop");
    expect(kind("GET", "http://localhost:5000/src/App.tsx")).toBe("pass");
    expect(kind("GET", "http://localhost:5000/locales/en.json")).toBe("pass");
    expect(kind("GET", "https://fonts.googleapis.com/css2?family=Inter")).toBe("pass");
  });
});
