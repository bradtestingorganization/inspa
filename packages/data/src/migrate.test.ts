import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type Fixture, type Har, harToFixtures, REDACTED, serializeFixturesFile } from "@inspa/core";
import { createFixtureSet, matchRequest } from "./index.js";
import { fixturesDirOf, migrateFixtures, planMigration, readFixtureDir } from "./node.js";

const ORIGIN = "https://staging.ledgerly.test";
/** Built at run time: a credential-shaped literal is never committed. */
const token = () => ["sk", "live", "A1b2C3d4E5f6G7h8I9j0K1l2"].join("_");
const entry = (url: string, text: string, status = 200) => ({
  startedDateTime: "2026-11-28T10:00:00.000Z",
  _resourceType: "fetch",
  request: { method: "GET", url },
  response: { status, headers: [{ name: "Content-Type", value: "application/json" }], content: { mimeType: "application/json", text } },
});
const har = (): Har => ({
  log: {
    entries: [
      entry(`${ORIGIN}/api/invoices?status=open&page=1`, JSON.stringify({ invoices: [{ id: "inv_1", total: 120 }], total: 1 })),
      entry(`${ORIGIN}/api/invoices?page=2`, JSON.stringify({ invoices: [{ id: "inv_2", total: 5 }], total: 1 })),
      entry(`${ORIGIN}/api/me`, JSON.stringify({ name: "Ada", note: token() })),
      entry(`${ORIGIN}/api/invoices/inv_1`, JSON.stringify({ id: "inv_1" })),
      entry(`${ORIGIN}/api/users/${token()}/profile`, JSON.stringify({ ok: true })),
    ],
  },
});

function project(files: Record<string, Fixture[]>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-data-"));
  mkdirSync(path.join(root, "inspa/fixtures"), { recursive: true });
  for (const [name, fx] of Object.entries(files)) writeFileSync(path.join(root, `inspa/fixtures/${name}.json`), serializeFixturesFile(name, fx));
  return root;
}

describe("planMigration", () => {
  const recorded = harToFixtures(har());
  const plan = planMigration([{ name: "default", fixtures: recorded }]);

  it("puts recordings in data/ and derives empty/ and error/", () => {
    const names = (s: string) =>
      plan.files
        .filter((f) => f.state === s)
        .map((f) => f.name)
        .sort();
    expect(names("data")).toContain("GET api.me.json");
    expect(names("data")).toContain("GET api.invoices.json");
    expect(names("empty")).toEqual(names("data"));
    expect(names("error")).toEqual(names("data"));
    expect(plan.manifest.endpoints["GET api.me"]).toEqual({ from: "recording" });
  });

  it("round-trips: every old answer is answered the same from the new layout", () => {
    const set = createFixtureSet(plan.files, plan.manifest);
    for (const f of recorded) {
      if (f.urlPattern.includes("redacted")) continue;
      const r = matchRequest(set, { method: f.method, url: f.urlPattern });
      expect(r.kind === "answer" && [r.answer.status, r.answer.body], f.urlPattern).toEqual([f.status, f.body]);
    }
    // states: empty lists emptied and counts zeroed, error is a 500
    const empty = matchRequest(set, { method: "GET", url: "/api/invoices?page=2", state: "empty" });
    expect(empty.kind === "answer" && empty.answer.body).toEqual({ invoices: [], total: 0 });
    const err = matchRequest(set, { method: "GET", url: "/api/me", state: "error" });
    expect(err.kind === "answer" && [err.answer.status, err.answer.body]).toEqual([500, "Internal Server Error"]);
  });

  it("keeps the query in the name only when one path has several, and redacted values stay redacted", () => {
    const names = plan.files.filter((f) => f.state === "data").map((f) => f.name);
    expect(names).toContain("GET api.invoices~page=2.json");
    expect(names).toContain("GET api.invoices~page=1&status=open.json");
    const set = createFixtureSet(plan.files, plan.manifest);
    expect(matchRequest(set, { method: "GET", url: "/api/invoices?page=2&x=1" }).kind === "answer").toBe(true);
    const me = matchRequest(set, { method: "GET", url: "/api/me" });
    expect(JSON.stringify(me.kind === "answer" && me.answer.body)).toContain(REDACTED);
    expect(JSON.stringify(plan.files)).not.toContain(token());
    // the redacted path segment answers any token
    expect(matchRequest(set, { method: "GET", url: "/api/users/whatever/profile" }).kind).toBe("answer");
  });

  it("sends empty/error-kind files to their folders, sample.json to data/ flagged Sample", () => {
    const [inv] = harToFixtures(har());
    const p = planMigration([
      { name: "default", fixtures: [{ ...inv!, urlPattern: "/api/a" }] },
      {
        name: "sample",
        fixtures: [
          { ...inv!, urlPattern: "/api/a", from: "synthetic", body: { sample: 1 } },
          { ...inv!, urlPattern: "/api/b", from: "synthetic" },
        ],
      },
      { name: "gone", fixtures: [{ ...inv!, urlPattern: "/api/c", body: [] }] },
      { name: "broken", fixtures: [{ ...inv!, urlPattern: "/api/c", status: 503 }] },
    ]);
    expect(p.files.filter((f) => f.state === "empty").map((f) => f.name)).toContain("GET api.c.json");
    expect(p.files.find((f) => f.state === "error" && f.name === "GET api.c.json")?.content).toMatchObject({ status: 503 });
    expect(p.manifest.endpoints["GET api.b"]).toEqual({ from: "synthetic", sample: true });
    expect(p.manifest.endpoints["GET api.a"]).toEqual({ from: "recording" });
    expect(p.files.find((f) => f.state === "data" && f.name === "GET api.a.json")?.content).toMatchObject({ body: inv!.body });
    expect(p.clashes).toContain("data/GET api.a");
  });
});

describe("migrateFixtures on disk", () => {
  it("dry-run changes nothing; --write writes the layout and moves the old files, deleting nothing", () => {
    const root = project({ default: harToFixtures(har()) });
    const dir = fixturesDirOf(root);
    const dry = migrateFixtures(root);
    expect(dry.written).toBe(false);
    expect(dry.plan.files.length).toBeGreaterThan(0);
    expect(readdirSync(dir)).toEqual(["default.json"]);

    const done = migrateFixtures(root, { write: true });
    expect(done.written && done.moved).toEqual([".inspa/recovered/fixtures/default.json"]);
    expect(existsSync(path.join(root, ".inspa/recovered/fixtures/default.json"))).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(["_manifest.json", "data", "empty", "error"]);
    const set = readFixtureDir(dir);
    expect(set.problems).toEqual([]);
    expect(matchRequest(set, { method: "GET", url: "/api/me" }).kind).toBe("answer");
    expect(migrateFixtures(root, { write: true }).plan.sources).toEqual([]);
  });
});

describe("examples/ledgerly, without touching the app", () => {
  const seed = path.resolve(__dirname, "../../../examples/ledgerly");
  // The seeded invoices, read from the app's source text (no import across packages).
  const invoices = [
    ...readFileSync(path.join(seed, "src/data/invoices.ts"), "utf8").matchAll(
      /\{ id: "([^"]+)", customer: "([^"]+)", amountCents: ([\d_]+), due: "([^"]+)", status: "(\w+)" \}/g,
    ),
  ].map((m) => ({
    id: m[1],
    customer: m[2],
    amountCents: Number((m[3] as string).replaceAll("_", "")),
    due: m[4],
    status: m[5],
  }));
  it("reads the 12 seeded invoices", () => expect(invoices).toHaveLength(12));
  const scratch = (): string => {
    const root = mkdtempSync(path.join(tmpdir(), "ledgerly-"));
    cpSync(seed, root, { recursive: true, filter: (src) => !/node_modules|[\\/]dist$/.test(src) });
    return root;
  };
  const ask = (set: ReturnType<typeof readFixtureDir>, state: string) => matchRequest(set, { method: "GET", url: "/api/invoices?page=2", state });

  it("hand-written data/empty/error answer GET /api/invoices?page=2", () => {
    const root = scratch();
    const dir = fixturesDirOf(root);
    const put = (state: string, content: unknown) => {
      mkdirSync(path.join(dir, state), { recursive: true });
      writeFileSync(path.join(dir, state, "GET api.invoices.json"), JSON.stringify(content));
    };
    put("data", invoices);
    put("empty", []);
    put("error", { status: 500, body: { message: "Invoices are unavailable" }, delay: 100 });
    const set = readFixtureDir(dir);
    expect(set.problems).toEqual([]);
    const data = ask(set, "data");
    expect(data.kind === "answer" && (data.answer.body as unknown[]).length).toBe(invoices.length);
    expect(ask(set, "empty")).toMatchObject({ answer: { status: 200, body: [] } });
    expect(ask(set, "error")).toMatchObject({ answer: { status: 500, delayMs: 100, body: { message: "Invoices are unavailable" } } });
    expect(ask(set, "loading").kind).toBe("held");
  });

  it("an old flat recording migrates to the same answers", () => {
    const root = scratch();
    const old: Fixture = {
      method: "GET",
      urlPattern: "/api/invoices",
      status: 200,
      headers: { "content-type": "application/json" },
      body: invoices,
      recordedAt: "2026-11-30T00:00:00Z",
      from: "http://localhost:5173",
    };
    mkdirSync(path.join(root, "inspa/fixtures"), { recursive: true });
    writeFileSync(path.join(root, "inspa/fixtures/default.json"), serializeFixturesFile("default", [old]));
    migrateFixtures(root, { write: true });
    const set = readFixtureDir(fixturesDirOf(root));
    expect(ask(set, "data")).toMatchObject({ answer: { status: 200, body: invoices } });
    expect(ask(set, "empty")).toMatchObject({ answer: { status: 200, body: [] } });
    expect(ask(set, "error")).toMatchObject({ answer: { status: 500 } });
    expect(readFileSync(path.join(root, "src/data/invoices.ts"), "utf8")).toBe(readFileSync(path.join(seed, "src/data/invoices.ts"), "utf8"));
  });
});
