import { describe, expect, it } from "vitest";
import { plaid } from "./plaid.js";
import { sampleRedis } from "./redis.js";
import { readSelect, supabaseRows, tablesOfSql, tablesOfTypes } from "./supabase.js";

describe("Supabase without a Supabase", () => {
  it("reads its tables from the generated types, and from the migrations", () => {
    const types = tablesOfTypes(`      posts: {\n        Row: {\n          id: string\n          likes: number | null\n        }\n`);
    expect(types.map((t) => [t.type, t.shape])).toEqual([
      [
        "posts",
        {
          type: "array",
          items: expect.objectContaining({ props: { id: expect.objectContaining({ type: "string" }), likes: expect.anything() }, required: ["id"] }),
        },
      ],
    ]);
    const sql = tablesOfSql(`create table public.teams (id uuid primary key, name text not null, check (name <> '')); create table auth.x (id int);`);
    expect(sql.map((t) => t.type)).toEqual(["teams"]);
  });

  it("answers a query with its joins, its order and its count of rows", () => {
    expect(readSelect("*, author:users!owner_id(name)")).toEqual(["*", { as: "author", table: "users", hint: "owner_id", select: ["name"] }]);
    const tables: Record<string, Array<Record<string, unknown>>> = {
      posts: [
        { id: 1, title: "a", owner_id: 7, status: "draft" },
        { id: 2, title: "b", owner_id: 8, status: "draft" },
      ],
      users: [
        { id: 7, name: "Ann" },
        { id: 8, name: "Bo" },
      ],
    };
    const ask = (q: string) => supabaseRows(new URL(`https://x.supabase.co/rest/v1/posts?${q}`), (t) => tables[t] ?? []);
    expect(ask("select=title,author:users!owner_id(name)&order=title.desc&limit=1")).toEqual([{ title: "b", author: { name: "Bo" } }]);
    // A condition makes the rows so: the page is there to be seen with something in it.
    expect(ask("select=id,status&status=eq.live")).toEqual([
      { id: 1, status: "live" },
      { id: 2, status: "live" },
    ]);
    expect(ask("select=id&id=eq.2")).toEqual([{ id: 2 }]);
  });
});

describe("Redis over the web", () => {
  it("gives back what was stored", () => {
    const redis = sampleRedis();
    expect(redis("/", ["SET", "a:1", { n: 1 }], false)).toEqual({ result: "OK" });
    expect(
      redis(
        "/pipeline",
        [
          ["GET", "a:1"],
          ["KEYS", "a:*"],
          ["GET", "b"],
        ],
        false,
      ),
    ).toEqual([{ result: `{"n":1}` }, { result: ["a:1"] }, { result: null }]);
    expect(redis("/get/a:1", undefined, true)).toEqual({ result: Buffer.from(`{"n":1}`).toString("base64") });
  });
});

describe("Plaid without a Plaid", () => {
  it("gives each bank its own account, and what went through it", () => {
    const now = Date.parse("2026-01-20");
    const of = (token: string) => plaid("/accounts/get", JSON.stringify({ access_token: token }), now) as { accounts: Array<{ account_id: string }> };
    expect(new Set(["sample-0", "sample-1", "sample-2"].map((t) => of(t).accounts[0]!.account_id)).size).toBe(3);
    const synced = plaid("/transactions/sync", JSON.stringify({ access_token: "sample-0" }), now) as {
      added: Array<{ account_id: string }>;
      has_more: boolean;
    };
    expect(synced.has_more).toBe(false);
    expect(synced.added.every((t) => t.account_id === of("sample-0").accounts[0]!.account_id)).toBe(true);
  });
});
