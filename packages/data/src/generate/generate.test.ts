import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FakeAgent } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import { checkFixture } from "../index.js";
import { checkFixtureDir, dataStatus, findShapes, fixturesDirOf, generateSampleData, readRepoMocks } from "../node.js";
import { buildFixturesPrompt, FIXED_BRIEF } from "./brief.js";

const dirs: string[] = [];
afterEach(() => {
  delete process.env.INSPA_FAKE_BAD_FIXTURE;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-gen-"));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}
const TYPES = `export interface Invoice { id: string; customer: string; amountCents: number; due: string; status: "Paid" | "Overdue"; note?: string }\n`;
const APP = {
  "src/types.ts": TYPES,
  "src/api.ts": `import type { Invoice } from "./types"; export const list = () => fetch("/api/invoices").then((r) => r.json() as Promise<Invoice[]>); export const one = (id: string) => fetch(\`/api/invoices/\${id}\`).then((r) => r.json() as Promise<Invoice>);`,
};
const ledgerly = () => repo(APP);
const read = (root: string, rel: string) => JSON.parse(readFileSync(path.join(fixturesDirOf(root), rel), "utf8"));
const agent = () => new FakeAgent();

describe("the brief", () => {
  it("carries the shapes, the project, the fixed brief and the machine-readable block", () => {
    const root = ledgerly();
    const { shapes } = findShapes(root);
    const p = buildFixturesPrompt({
      dir: "inspa/fixtures",
      endpoints: shapes,
      context: "Ledgerly: invoices for small teams",
      today: new Date("2026-11-30T00:00:00Z"),
    });
    for (const line of FIXED_BRIEF) expect(p).toContain(line);
    expect(p).toContain("never lorem ipsum");
    expect(p).toContain(
      '`GET api.invoices` -> file `GET api.invoices.json`: { id: string; customer: string; amountCents: number; due: string; status: "Paid" | "Overdue"; note?: string }[]',
    );
    expect(p).toContain("Ledgerly: invoices for small teams");
    expect(p).toContain("<inspa-fixtures-brief>");
    expect(p).toContain("only write inside `inspa/fixtures/`");
  });
});

describe("repo mocks (step 1, no AI)", () => {
  const known = ["GET api.invoices", "GET api.invoices.[id]", "GET api.customers"];
  it("reads MSW literals, JSON files and seed exports; lists what it cannot read", () => {
    const root = repo({
      "src/mocks/handlers.ts": `import { http, HttpResponse } from "msw";
const rows = [{ id: "a", n: 1 }];
export const handlers = [
  http.get("/api/invoices", () => HttpResponse.json(rows)),
  http.get("https://x.test/api/invoices/:id", () => HttpResponse.json({ id: "a", n: -2, ok: true, none: null })),
  http.get("/api/dyn", () => HttpResponse.json(compute())),
  http.get("/api/invoices", () => HttpResponse.json({ error: 1 }, { status: 500 })),
];`,
      "src/__mocks__/customers.json": `[{"id":"c1","name":"Acme"}]`,
      "src/__mocks__/weird.json": `[1]`,
    });
    const r = readRepoMocks(root, known);
    expect(r.mocks.map((m) => [m.key, m.body]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ["GET api.customers", [{ id: "c1", name: "Acme" }]],
      ["GET api.invoices", [{ id: "a", n: 1 }]],
      ["GET api.invoices.[id]", { id: "a", n: -2, ok: true, none: null }],
    ]);
    expect(r.skipped.join("\n")).toMatch(/GET api\.dyn is not an endpoint|api\.dyn/);
    expect(r.skipped.join("\n")).toMatch(/weird\.json: no endpoint/);
    expect(r.skipped.join("\n")).toMatch(/error response \(500\)/);
  });
  it("turns a seed file's exported literal into a mock", () => {
    const root = repo({ "src/seed.ts": `export const invoices = [{ id: "s1" }];\nexport const customers = makeCustomers();` });
    const r = readRepoMocks(root, known);
    expect(r.mocks).toMatchObject([{ key: "GET api.invoices", source: "src/seed.ts" }]);
    expect(r.skipped.join()).toMatch(/customers is not a literal/);
  });
});

describe("generateSampleData", () => {
  it("fills every call through the fake agent: data, empty and error pass the shape check, manifest says agent-run + sample", async () => {
    const root = ledgerly();
    const res = await generateSampleData({ root, agent: agent() });
    expect(res.generated.sort()).toEqual(["GET api.invoices", "GET api.invoices.[id]"]);
    expect(res.failed).toEqual([]);
    expect(res.passes).toBe(1);
    expect(res.usage?.provider).toBe("fake");
    const dir = fixturesDirOf(root);
    expect(checkFixtureDir(dir, findShapes(root))).toEqual([]);
    const list = read(root, "data/GET api.invoices.json");
    expect(list).toHaveLength(5);
    expect(read(root, "empty/GET api.invoices.json")).toEqual([]);
    expect(existsSync(path.join(dir, "empty/GET api.invoices.[id].json"))).toBe(false);
    expect(read(root, "error/GET api.invoices.json")).toMatchObject({ status: 500 });
    const shape = findShapes(root).shapes.find((s) => s.key === "GET api.invoices")!;
    expect(checkFixture(shape.shape, list).ok).toBe(true);
    const m = read(root, "_manifest.json");
    expect(m.endpoints["GET api.invoices"]).toMatchObject({ from: "agent-run", sample: true, hash: shape.hash, shape: shape.source });
    expect(m.endpoints["GET api.invoices"].contentHash).toMatch(/^s1:/);
    const s = dataStatus(root);
    expect(s.layout).toBe(true);
    expect(s.outOfDate).toBe(0);
    expect(s.endpoints.find((e) => e.key === "GET api.invoices")).toMatchObject({
      fixtures: { data: true, empty: true, error: true },
      from: "agent-run",
      sample: true,
      outOfDate: false,
      handEdited: false,
    });
  });

  it("catches a bad fixture, sends it back once, and the retry fixes it", async () => {
    process.env.INSPA_FAKE_BAD_FIXTURE = "1";
    const root = ledgerly();
    const res = await generateSampleData({ root, agent: agent() });
    expect(res.passes).toBe(2);
    expect(res.failed).toEqual([]);
    expect(res.generated).toHaveLength(2);
    expect(checkFixtureDir(fixturesDirOf(root), findShapes(root))).toEqual([]);
  });

  it("lists what still fails after the one retry and never writes it", async () => {
    process.env.INSPA_FAKE_BAD_FIXTURE = "1";
    const root = ledgerly();
    const stubborn = {
      ...agent(),
      name: "stubborn",
      // The retry does not fix anything: it writes nothing.
      run: async (task: Parameters<FakeAgent["run"]>[0], opts: Parameters<FakeAgent["run"]>[1]) => {
        const first = !task.prompt.includes('"pass":2');
        return first ? new FakeAgent().run(task, opts) : { changedFiles: [], summary: "no change" };
      },
    };
    const res = await generateSampleData({ root, agent: stubborn as never });
    expect(res.passes).toBe(2);
    expect(res.failed.map((f) => f.key)).toEqual(["GET api.invoices"]);
    expect(res.failed[0]!.errors.join()).toMatch(/expected array, got string/);
    expect(existsSync(path.join(fixturesDirOf(root), "data/GET api.invoices.json"))).toBe(false);
    expect(read(root, "_manifest.json").endpoints["GET api.invoices"]).toBeUndefined();
    expect(res.generated).toEqual(["GET api.invoices.[id]"]);
  });

  it("with no agent nothing is invented; mocks still import", async () => {
    const root = repo({
      ...APP,
      "src/__mocks__/invoices.json": JSON.stringify([{ id: "i1", customer: "Acme", amountCents: 100, due: "2026-12-01", status: "Paid" }]),
    });
    const res = await generateSampleData({ root, agent: null });
    expect(res.imported).toEqual(["GET api.invoices"]);
    expect(res.error).toBe("no-agent");
    expect(res.generated).toEqual([]);
    expect(existsSync(path.join(fixturesDirOf(root), "data/GET api.invoices.[id].json"))).toBe(false);
    expect(read(root, "_manifest.json").endpoints["GET api.invoices"]).toMatchObject({ from: "repo-mock", sample: true });
    expect(read(root, "empty/GET api.invoices.json")).toEqual([]);
  });

  it("a repo mock that does not match the shape is not written", async () => {
    const root = repo({ ...APP, "src/__mocks__/invoices.json": `[{"id": 1}]` });
    const res = await generateSampleData({ root, agent: null, mode: "mocks" });
    expect(res.imported).toEqual([]);
    expect(res.skipped.join()).toMatch(/does not match its shape/);
  });

  it("only a changed type marks its fixture out of date; regenerating clears it and touches nothing else", async () => {
    const root = ledgerly();
    await generateSampleData({ root, agent: agent() });
    const before = readFileSync(path.join(fixturesDirOf(root), "data/GET api.invoices.[id].json"), "utf8");
    expect(dataStatus(root).outOfDate).toBe(0);
    // Change Invoice: both calls read it, so make a second type for the list only.
    writeFileSync(path.join(root, "src/types.ts"), `${TYPES}export interface Customer { id: string }\n`);
    writeFileSync(
      path.join(root, "src/api.ts"),
      `import type { Invoice, Customer } from "./types"; export const list = () => fetch("/api/invoices").then((r) => r.json() as Promise<Invoice[]>); export const one = (id: string) => fetch(\`/api/invoices/\${id}\`).then((r) => r.json() as Promise<Customer>);`,
    );
    const s = dataStatus(root);
    expect(s.endpoints.filter((e) => e.outOfDate).map((e) => e.key)).toEqual(["GET api.invoices.[id]"]);
    expect(s.outOfDate).toBe(1);
    const res = await generateSampleData({ root, agent: agent(), endpoints: ["GET api.invoices.[id]"] });
    expect(res.generated).toEqual(["GET api.invoices.[id]"]);
    expect(dataStatus(root).outOfDate).toBe(0);
    expect(readFileSync(path.join(fixturesDirOf(root), "data/GET api.invoices.[id].json"), "utf8")).not.toBe(before);
  });

  it("never overwrites a hand-edited fixture without confirm, and keeps the old file when confirmed", async () => {
    const root = ledgerly();
    await generateSampleData({ root, agent: agent() });
    const file = path.join(fixturesDirOf(root), "data/GET api.invoices.json");
    writeFileSync(file, JSON.stringify([{ id: "mine", customer: "Me", amountCents: 1, due: "2026-12-12", status: "Paid" }]));
    expect(dataStatus(root).endpoints.find((e) => e.key === "GET api.invoices")!.handEdited).toBe(true);
    const asked = await generateSampleData({ root, agent: agent(), endpoints: ["GET api.invoices"] });
    expect(asked.needsConfirm).toMatchObject([{ key: "GET api.invoices", current: [{ id: "mine" }] }]);
    expect(asked.passes).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))[0].id).toBe("mine");
    // Auto mode without endpoints only fills gaps: the existing (edited) file is left alone.
    expect((await generateSampleData({ root, agent: agent() })).passes).toBe(0);
    const yes = await generateSampleData({ root, agent: agent(), endpoints: ["GET api.invoices"], confirm: true });
    expect(yes.generated).toEqual(["GET api.invoices"]);
    expect(yes.replaced).toHaveLength(1);
    expect(yes.replaced[0]!.before).toContain("mine");
    expect(JSON.parse(readFileSync(file, "utf8"))[0].id).not.toBe("mine");
    expect(dataStatus(root).endpoints.find((e) => e.key === "GET api.invoices")!.handEdited).toBe(false);
  });

  it("a fixture a person made (from hand, no manifest entry) is protected too", async () => {
    const root = ledgerly();
    mkdirSync(path.join(fixturesDirOf(root), "data"), { recursive: true });
    writeFileSync(path.join(fixturesDirOf(root), "data/GET api.invoices.json"), "[]");
    const res = await generateSampleData({ root, agent: agent(), endpoints: ["GET api.invoices"] });
    expect(res.needsConfirm).toHaveLength(1);
    expect(res.generated).toEqual([]);
  });
});
