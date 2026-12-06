import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createFixtureStore, fixturesFilePath } from "./fixtures.js";
import { runFixtures } from "../fixtures-cli.js";

function root(): string {
  const r = mkdtempSync(path.join(tmpdir(), "inspa-layout-"));
  mkdirSync(path.join(r, "inspa/fixtures/data"), { recursive: true });
  mkdirSync(path.join(r, "inspa/fixtures/error"), { recursive: true });
  return r;
}

describe("the proxy store reads the new layout (DA-3)", () => {
  it("answers from inspa/fixtures/data, and keeps serving old flat files beside it", () => {
    const r = root();
    const dir = path.join(r, "inspa/fixtures");
    writeFileSync(path.join(dir, "data/GET api.invoices.json"), JSON.stringify([{ id: 1 }]));
    const store = createFixtureStore({ file: fixturesFilePath(r) });
    const hit = store.match("GET", "/api/invoices?page=2");
    expect(hit).toMatchObject({ status: 200, body: [{ id: 1 }], headers: { "content-type": "application/json" } });
    expect(store.match("GET", "/api/other")).toBeUndefined();
    store.add([{ method: "GET", urlPattern: "/api/other", status: 200, headers: {}, body: "old", recordedAt: "", from: "x" }]);
    expect(store.match("GET", "/api/other")?.body).toBe("old");
  });

  it("behaves as before with no new layout", () => {
    const r = mkdtempSync(path.join(tmpdir(), "inspa-layout-"));
    const store = createFixtureStore({ file: fixturesFilePath(r) });
    expect(store.match("GET", "/api/invoices")).toBeUndefined();
  });
});

describe("inspa fixtures migrate", () => {
  it("is a dry run until --write", () => {
    const r = mkdtempSync(path.join(tmpdir(), "inspa-layout-"));
    createFixtureStore({ file: fixturesFilePath(r) }).add([
      { method: "GET", urlPattern: "/api/me", status: 200, headers: {}, body: { n: 1 }, recordedAt: "", from: "x" },
    ]);
    let out = "";
    const io = { out: (t: string) => void (out += t), err: (t: string) => void (out += t) };
    expect(runFixtures(["migrate"], io, r)).toBe(0);
    expect(out).toContain("would write inspa/fixtures/data/GET api.me.json");
    expect(out).toContain("Dry run");
    out = "";
    expect(runFixtures(["migrate", "--write"], io, r)).toBe(0);
    expect(out).toContain("wrote inspa/fixtures/error/GET api.me.json");
    expect(createFixtureStore({ file: fixturesFilePath(r) }).match("GET", "/api/me")?.body).toEqual({ n: 1 });
  });
});
