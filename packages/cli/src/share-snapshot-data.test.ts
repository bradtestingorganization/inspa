import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeSecret } from "../test-secrets.js";
import { buildSnapshotData } from "./share-snapshot-data.js";

let root = "";
let worker = "";
const put = (rel: string, v: unknown) => {
  const f = path.join(root, "inspa", "fixtures", rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(v));
};
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-snapdata-"));
  worker = path.join(root, "sw.js");
  writeFileSync(worker, "/* worker */");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("buildSnapshotData", () => {
  it("is undefined with no new-layout fixtures or no worker file", () => {
    expect(buildSnapshotData(root, worker)).toEqual({ data: undefined, leftOut: 0 });
    put("data/GET api.invoices.json", [{ id: 1 }]);
    expect(buildSnapshotData(root, null).data).toBeUndefined();
  });

  it("ships every state folder and counts them", () => {
    put("data/GET api.invoices.json", [{ id: 1 }]);
    put("empty/GET api.invoices.json", []);
    put("_manifest.json", { version: 1, endpoints: { "GET api.invoices": { from: "agent-run" } } });
    const { data, leftOut } = buildSnapshotData(root, worker);
    expect(leftOut).toBe(0);
    expect(data).toMatchObject({ fixtures: 2, states: { data: 1, empty: 1 }, worker: "/* worker */" });
    expect(JSON.parse(data!.fixturesJson).entries).toHaveLength(2);
  });

  it("never ships a recorded endpoint, in any state", () => {
    put("data/GET api.invoices.json", [{ id: 1 }]);
    put("error/GET api.invoices.json", { status: 500 });
    put("data/GET api.customers.json", [{ id: 2 }]);
    put("_manifest.json", { version: 1, endpoints: { "GET api.invoices": { from: "recording" }, "GET api.customers": { from: "hand" } } });
    const { data, leftOut } = buildSnapshotData(root, worker);
    expect(leftOut).toBe(2);
    expect(data!.fixtures).toBe(1);
    expect(data!.fixturesJson).not.toContain("api/invoices");
    expect(data!.fixturesJson).not.toContain('"recording"');
  });

  it("leaves out a credential-shaped fixture", () => {
    put("data/GET api.keys.json", { key: fakeSecret("stripe-live") });
    put("data/GET api.invoices.json", [{ id: 1 }]);
    const { data, leftOut } = buildSnapshotData(root, worker);
    expect(leftOut).toBe(1);
    expect(data!.fixturesJson).not.toContain(fakeSecret("stripe-live"));
    expect(data!.fixtures).toBe(1);
  });
});
