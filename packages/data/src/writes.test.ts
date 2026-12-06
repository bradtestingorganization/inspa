import { describe, expect, it } from "vitest";
import { createFixtureSet, type FixtureFile, type MatchResult, matchRequest } from "./match.js";
import { clearWrites, createWriteStore, dirtyFiles, echoWrite, matchWithWrites } from "./writes.js";

const f = (state: string, name: string, content: unknown): FixtureFile => ({ state, name, content });
const rows = () => [
  { id: "INV-1001", customer: "A" },
  { id: "INV-1002", customer: "B" },
];
const set = createFixtureSet(
  [
    f("data", "GET api.invoices.json", rows()),
    f("empty", "GET api.invoices.json", []),
    f("data", "GET api.users.json", [{ id: 1 }, { id: 2 }]),
    f("data", "GET api.tags.json", [{ name: "x" }]),
    f("data", "GET api.orders.json", [{ id: 7 }]),
    f("data", "GET api.orders.[id].json", { id: 7, explicit: true }),
    f("data", "POST api.orders.json", { status: 202, body: { queued: true } }),
    f("data", "gql.CreateInvoice.json", { createInvoice: { id: "g" } }),
  ],
  { version: 1, auth: { user: { id: "u1", name: "Ada" } } },
);
const call = (store: ReturnType<typeof createWriteStore>, method: string, url: string, body?: unknown, state = "data"): MatchResult =>
  matchWithWrites(set, store, { method, url, state, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const out = (r: MatchResult) => (r.kind === "answer" ? { status: r.answer.status, body: r.answer.body } : r.kind);

describe("writes", () => {
  it("POST appends a row with the next id in the rows' style, and the list shows it", () => {
    const s = createWriteStore();
    expect(out(call(s, "POST", "https://x.test/api/invoices", { customer: "C" }))).toEqual({ status: 201, body: { customer: "C", id: "INV-1003" } });
    expect(out(call(s, "GET", "/api/invoices"))).toMatchObject({
      status: 200,
      body: [{ id: "INV-1001" }, { id: "INV-1002" }, { id: "INV-1003", customer: "C" }],
    });
    expect(s.count).toBe(1);
    expect(dirtyFiles(s)).toEqual([{ key: "GET api.invoices", body: expect.any(Array) }]);
    // the fixture itself is untouched
    expect(matchRequest(set, { method: "GET", url: "/api/invoices" })).toMatchObject({ answer: { body: rows() } });
  });

  it("numeric ids count up, a sent id is kept, rows with no id style get a uuid", () => {
    const s = createWriteStore();
    expect(out(call(s, "POST", "/api/users", {}))).toEqual({ status: 201, body: { id: 3 } });
    expect(out(call(s, "POST", "/api/users", { id: 99 }))).toEqual({ status: 201, body: { id: 99 } });
    const tag = out(call(s, "POST", "/api/tags", { name: "y" })) as { body: { id: string } };
    expect(tag.body.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("PUT replaces, PATCH merges, DELETE removes, and the item path derives from the collection", () => {
    const s = createWriteStore();
    expect(out(call(s, "GET", "/api/invoices/INV-1002"))).toEqual({ status: 200, body: { id: "INV-1002", customer: "B" } });
    expect(out(call(s, "PATCH", "/api/invoices/INV-1002", { paid: true }))).toEqual({ status: 200, body: { id: "INV-1002", customer: "B", paid: true } });
    expect(out(call(s, "PUT", "/api/invoices/INV-1001", { customer: "Z" }))).toEqual({ status: 200, body: { customer: "Z", id: "INV-1001" } });
    expect(out(call(s, "GET", "/api/invoices/INV-1002"))).toMatchObject({ body: { paid: true } });
    expect(out(call(s, "DELETE", "/api/invoices/INV-1001"))).toEqual({ status: 204, body: undefined });
    expect(out(call(s, "GET", "/api/invoices"))).toMatchObject({ body: [{ id: "INV-1002", paid: true }] });
    expect(out(call(s, "GET", "/api/invoices/INV-1001"))).toMatchObject({ status: 404 });
    expect(out(call(s, "PATCH", "/api/invoices/nope", {}))).toMatchObject({ status: 404 });
    expect(s.count).toBe(3);
  });

  it("an explicit item fixture wins, and an explicit write fixture answers while the copy still changes", () => {
    const s = createWriteStore();
    expect(out(call(s, "GET", "/api/orders/7"))).toEqual({ status: 200, body: { id: 7, explicit: true } });
    expect(out(call(s, "POST", "/api/orders", { total: 5 }))).toEqual({ status: 202, body: { queued: true } });
    expect(out(call(s, "GET", "/api/orders"))).toMatchObject({ body: [{ id: 7 }, { total: 5, id: 8 }] });
  });

  it("a write with no collection is no match (the worker echoes it), GraphQL mutations answer unchanged", () => {
    const s = createWriteStore();
    expect(out(call(s, "POST", "/api/nothing", { a: 1 }))).toBe("none");
    expect(echoWrite("POST", '{"a":1}')).toMatchObject({ status: 201, body: { a: 1 } });
    expect(echoWrite("PUT", "nonsense")).toMatchObject({ status: 200, body: {} });
    expect(echoWrite("DELETE", undefined)).toMatchObject({ status: 204 });
    expect(echoWrite("GET", undefined)).toBeNull();
    const gql = call(s, "POST", "/graphql", { operationName: "CreateInvoice", query: "mutation CreateInvoice { x }" });
    expect(out(gql)).toEqual({ status: 200, body: { data: { createInvoice: { id: "g" } } } });
    expect(s.count).toBe(0);
  });

  it("works from the frame's state folder, holds the loading state and clears", () => {
    const s = createWriteStore();
    call(s, "POST", "/api/invoices", { customer: "E" }, "empty");
    expect(out(call(s, "GET", "/api/invoices", undefined, "empty"))).toMatchObject({ body: [{ customer: "E", id: expect.any(String) }] });
    clearWrites(s);
    expect(s.count).toBe(0);
    expect(out(call(s, "GET", "/api/invoices", undefined, "empty"))).toMatchObject({ body: [] });
  });
});

describe("fake auth (manifest.auth)", () => {
  const m = (method: string, url: string, state = "data") => out(matchRequest(set, { method, url, state }));
  it("answers sign-in calls with the fake user, 401 when signed out, and a token on login", () => {
    for (const p of ["/api/me", "/api/user", "/api/session", "/api/auth/session", "/auth/v1/user", "/api/auth/me"]) {
      expect(m("GET", `https://x.test${p}`), p).toEqual({ status: 200, body: { id: "u1", name: "Ada" } });
      expect(m("GET", p, "signed-out"), p).toEqual({ status: 401, body: { error: "unauthorized" } });
    }
    for (const p of ["/api/login", "/api/auth/login", "/auth/v1/token"])
      expect(m("POST", p)).toEqual({ status: 200, body: { user: { id: "u1", name: "Ada" }, token: "inspa-fake-token" } });
  });

  it("an explicit fixture wins; in signed-out only that folder's own file does", () => {
    const own = createFixtureSet(
      [
        f("data", "GET api.me.json", { id: "file" }),
        f("signed-out", "GET api.user.json", { status: 403, body: {} }),
        f("data", "GET api.user.json", { id: "d" }),
      ],
      {
        version: 1,
        auth: { user: { id: "u1" }, signedOutStatus: 403 },
      },
    );
    const get = (url: string, state: string) => out(matchRequest(own, { method: "GET", url, state }));
    expect(get("/api/me", "data")).toEqual({ status: 200, body: { id: "file" } });
    expect(get("/api/me", "signed-out")).toEqual({ status: 403, body: { error: "unauthorized" } });
    expect(get("/api/user", "signed-out")).toMatchObject({ status: 403 });
    expect(out(matchRequest(createFixtureSet([]), { method: "GET", url: "/api/me" }))).toBe("none");
  });
});
