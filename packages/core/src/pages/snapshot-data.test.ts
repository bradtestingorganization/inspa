import { describe, expect, it } from "vitest";
import { assembleSnapshot, type SnapshotRecord } from "./snapshot.js";

const record: SnapshotRecord = { id: "abcd2345", title: "T", createdAt: "2026-11-30T00:00:00.000Z", frames: [{ name: "Invoices", route: "/invoices" }] };
const app = [
  { path: "index.html", data: '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>' },
  { path: "assets/index.js", data: "console.log(1)" },
];
const data = { fixtures: 2, states: { data: 1, empty: 1 }, fixturesJson: '{"entries":[]}', worker: "/* worker */" };
const text = (files: { path: string; data: string | Buffer }[], p: string) => String(files.find((f) => f.path === p)!.data);

describe("assembleSnapshot with sample data (DA-8)", () => {
  it("without data the output is exactly what it was", () => {
    const plain = assembleSnapshot({ record, app });
    expect(assembleSnapshot({ record, app, data: { ...data, fixtures: 0, states: {} } })).toEqual(plain);
    expect(plain.some((f) => f.path.includes("inspa-data"))).toBe(false);
    expect(text(plain, "app/index.html")).not.toContain("data-inspa-data");
  });

  it("ships the worker and fixtures under app/, registers them relative to the page, records the counts", () => {
    const files = assembleSnapshot({ record, app, data });
    const paths = files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["app/inspa-data/fixtures.json", "app/inspa-data-sw.js"]));
    const html = text(files, "app/index.html");
    expect(html).toContain('"inspa-data-sw.js?static=inspa-data/fixtures.json"');
    expect(html).toContain('new URL("./",u0)');
    expect(html).not.toMatch(/register\(["']\//); // never root-absolute: a Pages subpath must work
    expect(JSON.parse(text(files, "snapshot.json")).data).toEqual({ fixtures: 2, states: { data: 1, empty: 1 } });
  });

  it("a nested page registers the app's root, not its own folder", () => {
    const page = "<html><head></head></html>";
    const files = assembleSnapshot({
      record: { ...record, kind: "pages", frames: [{ name: "About", route: "/docs/about.html" }] },
      app: [
        { path: "index.html", data: page },
        { path: "docs/about.html", data: page },
      ],
      data,
    });
    expect(text(files, "app/docs/about.html")).toContain('new URL("../",u0)');
  });
});
