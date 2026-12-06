import { describe, expect, it } from "vitest";
import { createFixtureSet, type FixtureFile, fixtureFileName, matchRequest, type MatchResult, parseFixtureName, shapeHash } from "./index.js";

const f = (state: string, name: string, content: unknown): FixtureFile => ({ state, name, content });
const body = (r: MatchResult): unknown => (r.kind === "answer" ? r.answer.body : r.kind);

describe("codec", () => {
  it("round-trips names", () => {
    for (const name of [
      "GET api.invoices",
      "GET api.invoices.[id]",
      "POST api.invoices",
      "gql.GetCustomers",
      "trpc.invoices.list",
      "GET _root",
      "GET api.invoices~page=2&sort=asc",
      "GET api.v1%2E2.items",
    ]) {
      const key = parseFixtureName(`${name}.json`);
      expect(key, name).not.toBeNull();
      expect(fixtureFileName(key!)).toBe(`${name}.json`);
    }
    expect(parseFixtureName("GET api.invoices.[id].json")).toEqual({ kind: "rest", method: "GET", path: "/api/invoices/[id]" });
    expect(parseFixtureName("GET api.v1%2E2.json")).toEqual({ kind: "rest", method: "GET", path: "/api/v1.2" });
    expect(parseFixtureName("_manifest.json")).toBeNull();
    expect(parseFixtureName("notes.txt")).toBeNull();
  });
});

describe("matcher", () => {
  const set = createFixtureSet(
    [
      f("data", "GET api.invoices.json", [{ id: 1 }]),
      f("data", "GET api.invoices.[id].json", { id: "x" }),
      f("data", "GET api.invoices.new.json", { id: "new" }),
      f("data", "GET api.invoices~page=2.json", [{ id: 2 }]),
      f("data", "POST api.invoices.json", { created: true }),
      f("empty", "GET api.invoices.json", []),
      f("error", "GET api.invoices.json", { status: 500, headers: { "x-why": "boom" }, delay: 250 }),
      f("data", "gql.GetCustomers.json", { customers: [] }),
      f("data", "gql.GetOrders.json", { data: { orders: [1] } }),
      f("data", "trpc.invoices.list.json", [1, 2]),
      f("data", "trpc.me.json", { name: "Ada" }),
      f("error", "trpc.me.json", { status: 401, body: { message: "Unauthorized" } }),
    ],
    { version: 1, endpoints: { "GET api.invoices": { from: "hand" } } },
  );

  it("matches method + path, any host, ignoring the query", () => {
    expect(body(matchRequest(set, { method: "GET", url: "/api/invoices?q=x" }))).toEqual([{ id: 1 }]);
    expect(body(matchRequest(set, { method: "get", url: "https://api.other.com/api/invoices/" }))).toEqual([{ id: 1 }]);
    expect(body(matchRequest(set, { method: "POST", url: "/api/invoices" }))).toEqual({ created: true });
    expect(matchRequest(set, { method: "DELETE", url: "/api/invoices" }).kind).toBe("none");
  });

  it("matches [param] segments, a literal beating a parameter", () => {
    const r = matchRequest(set, { method: "GET", url: "/api/invoices/INV-9" });
    expect(r.kind === "answer" && r.params).toEqual({ id: "INV-9" });
    expect(body(matchRequest(set, { method: "GET", url: "/api/invoices/new" }))).toEqual({ id: "new" });
    expect(matchRequest(set, { method: "GET", url: "/api/invoices/a/b" }).kind).toBe("none");
  });

  it("uses the query only when the file name has it", () => {
    expect(body(matchRequest(set, { method: "GET", url: "/api/invoices?page=2&x=1" }))).toEqual([{ id: 2 }]);
    expect(body(matchRequest(set, { method: "GET", url: "/api/invoices?page=3" }))).toEqual([{ id: 1 }]);
  });

  it("pins a host when the manifest says so", () => {
    const pinned = createFixtureSet([f("data", "GET api.invoices.json", [])], { version: 1, host: "api.ledgerly.com", endpoints: {} });
    expect(matchRequest(pinned, { method: "GET", url: "https://api.ledgerly.com/api/invoices" }).kind).toBe("answer");
    expect(matchRequest(pinned, { method: "GET", url: "https://other.com/api/invoices" }).kind).toBe("none");
    expect(matchRequest(pinned, { method: "GET", url: "/api/invoices" }).kind).toBe("none");
  });

  it("picks the state's folder and falls back to data/", () => {
    expect(body(matchRequest(set, { method: "GET", url: "/api/invoices", state: "empty" }))).toEqual([]);
    expect(body(matchRequest(set, { method: "GET", url: "/api/invoices/7", state: "empty" }))).toEqual({ id: "x" });
    expect(body(matchRequest(set, { method: "GET", url: "/api/invoices", state: "no-such-state" }))).toEqual([{ id: 1 }]);
  });

  it("error files carry status, headers and delay", () => {
    const r = matchRequest(set, { method: "GET", url: "/api/invoices", state: "error" });
    expect(r.kind === "answer" && r.answer).toMatchObject({ status: 500, headers: { "x-why": "boom" }, delayMs: 250 });
  });

  it("holds loading, never answering", () => {
    expect(matchRequest(set, { method: "GET", url: "/api/invoices", state: "loading" })).toMatchObject({ kind: "held" });
    expect(matchRequest(set, { method: "GET", url: "/nothing", state: "loading" }).kind).toBe("none");
  });

  it("matches GraphQL by operation name, single and batched", () => {
    const one = matchRequest(set, {
      method: "POST",
      url: "/graphql",
      body: JSON.stringify({ operationName: "GetCustomers", query: "query GetCustomers { x }" }),
    });
    expect(body(one)).toEqual({ data: { customers: [] } });
    const byQuery = matchRequest(set, { method: "POST", url: "https://x.io/graphql", body: { query: "query GetOrders { orders }" } });
    expect(body(byQuery)).toEqual({ data: { orders: [1] } });
    const batch = matchRequest(set, { method: "POST", url: "/graphql", body: [{ operationName: "GetCustomers" }, { operationName: "GetOrders" }] });
    expect(body(batch)).toEqual([{ data: { customers: [] } }, { data: { orders: [1] } }]);
    expect(matchRequest(set, { method: "POST", url: "/graphql", body: { operationName: "Unknown" } }).kind).toBe("none");
  });

  it("matches tRPC by procedure and splits batch calls", () => {
    const single = matchRequest(set, { method: "GET", url: "/api/trpc/me" });
    expect(body(single)).toEqual({ result: { data: { name: "Ada" } } });
    const batch = matchRequest(set, { method: "GET", url: "/api/trpc/invoices.list,me?batch=1&input=%7B%7D" });
    expect(body(batch)).toEqual([{ result: { data: [1, 2] } }, { result: { data: { name: "Ada" } } }]);
    expect(batch.kind === "answer" && batch.sources).toEqual(["data/trpc.invoices.list", "data/trpc.me"]);
    const err = matchRequest(set, { method: "GET", url: "/api/trpc/me", state: "error" });
    expect(err.kind === "answer" && err.answer.status).toBe(401);
    expect(body(err)).toMatchObject({ error: { message: "Unauthorized", data: { httpStatus: 401 } } });
    expect(matchRequest(set, { method: "GET", url: "/api/trpc/invoices.list,nope?batch=1" }).kind).toBe("none");
  });

  it("reports files it cannot use", () => {
    expect(createFixtureSet([f("data", "readme.json", {})]).problems).toHaveLength(1);
  });
});

describe("shapeHash", () => {
  it("is stable under key order and changes with the shape", () => {
    const a = { type: "object", properties: { id: { type: "string" }, n: { type: "number" } } };
    const b = { properties: { n: { type: "number" }, id: { type: "string" } }, type: "object" };
    expect(shapeHash(a)).toBe(shapeHash(b));
    expect(shapeHash(a)).toMatch(/^s1:[0-9a-f]{14}$/);
    expect(shapeHash(a)).not.toBe(shapeHash({ ...a, required: ["id"] }));
  });
});
