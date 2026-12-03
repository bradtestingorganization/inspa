import { describe, expect, it } from "vitest";
import { emptyBody, gapKey, gapOf, isListKey, looksLikeApiCall, needsLiveHost } from "./gap.js";
import { createFixtureSet, matchRequest } from "./match.js";

describe("gap keys", () => {
  it("keys REST calls by the matcher's stem: ids become [id], the query is dropped", () => {
    expect(gapKey("get", "https://api.x.test/api/invoices?page=2")).toBe("GET api.invoices");
    expect(gapKey("GET", "/api/invoices/42")).toBe("GET api.invoices.[id]");
    expect(gapKey("GET", "/api/users/3f2b8c1e-1d2a-4b3c-8d4e-5f6a7b8c9d0e/posts")).toBe("GET api.users.[id].posts");
    expect(gapKey("DELETE", "/api/invoices/7")).toBe("DELETE api.invoices.[id]");
  });
  it("keys GraphQL by operation and tRPC by procedure", () => {
    expect(gapKey("POST", "/graphql", JSON.stringify({ operationName: "GetCustomers", query: "{ a }" }))).toBe("gql.GetCustomers");
    expect(gapKey("POST", "/graphql", JSON.stringify([{ query: "query Big { a }" }]))).toBe("gql.Big");
    expect(gapKey("GET", "/api/trpc/invoices.list?batch=1")).toBe("trpc.invoices.list");
  });
});

describe("the empty answer", () => {
  it("is [] for a plural collection and {} for one thing", () => {
    expect(isListKey("GET api.invoices")).toBe(true);
    expect(isListKey("GET rest.v1.todos")).toBe(true);
    expect(isListKey("GET api.invoices.[id]")).toBe(false);
    expect(isListKey("GET api.status")).toBe(false);
    expect(isListKey("POST api.invoices")).toBe(false);
    expect(emptyBody("GET api.invoices")).toEqual([]);
    expect(emptyBody("GET api.me")).toEqual({});
    expect(emptyBody("trpc.invoices.list")).toEqual({ result: { data: [] } });
    expect(emptyBody("gql.GetCustomers")).toEqual({ data: {} });
  });
});

describe("which calls are gaps", () => {
  it("takes API calls and leaves assets alone", () => {
    expect(looksLikeApiCall("GET", "http://a.test/api/x", "*/*", true)).toBe(true);
    expect(looksLikeApiCall("GET", "http://a.test/logo.txt", "*/*", true)).toBe(false);
    expect(looksLikeApiCall("GET", "http://a.test/anything", "application/json", true)).toBe(true);
    expect(looksLikeApiCall("POST", "http://a.test/x", null, true)).toBe(true);
    expect(looksLikeApiCall("GET", "https://fonts.googleapis.com/css", "*/*", false)).toBe(false);
    expect(looksLikeApiCall("GET", "https://api.stripe.test/v1/x", "*/*", false)).toBe(true);
    expect(looksLikeApiCall("OPTIONS", "http://a.test/api/x", null, true)).toBe(false);
  });
  it("sees Firebase", () => {
    expect(needsLiveHost("firestore.googleapis.com")).toBe(true);
    expect(needsLiveHost("my-app.firebaseio.com")).toBe(true);
    expect(needsLiveHost("example.com")).toBe(false);
    expect(gapOf("POST", "https://firestore.googleapis.com/v1/projects/p/databases/(default)/documents:runQuery").needsLive).toBe(true);
  });
});

describe("Supabase and PostgREST are matched by table", () => {
  it("answers a table call from `GET rest.v1.<table>.json` on any host, with its query", () => {
    const set = createFixtureSet([{ state: "data", name: "GET rest.v1.todos.json", content: [{ id: 1, title: "Ship" }] }]);
    const hit = matchRequest(set, { method: "GET", url: "https://abc.supabase.co/rest/v1/todos?select=*&order=id.asc", state: "data" });
    expect(hit).toMatchObject({ kind: "answer", answer: { status: 200, body: [{ id: 1, title: "Ship" }] } });
    expect(matchRequest(set, { method: "GET", url: "https://abc.supabase.co/rest/v1/people?select=*", state: "data" })).toEqual({ kind: "none" });
  });
});
