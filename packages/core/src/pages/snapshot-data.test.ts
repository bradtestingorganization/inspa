import { describe, expect, it } from "vitest";
import { assembleSnapshot } from "./snapshot.js";

const frames = [{ name: "Invoices", route: "/invoices" }];
const app = [
  { path: "index.html", data: '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>' },
  { path: "assets/index.js", data: "console.log(1)" },
];
const data = { fixtures: 2, fixturesJson: '{"entries":[]}', worker: "/* worker */" };
const text = (files: { path: string; data: string | Buffer }[], p: string) => String(files.find((f) => f.path === p)!.data);

describe("assembleSnapshot with sample data (DA-8)", () => {
  it("without data the output is exactly what it was", () => {
    const plain = assembleSnapshot({ frames, app });
    expect(assembleSnapshot({ frames, app, data: { ...data, fixtures: 0 } })).toEqual(plain);
    expect(plain.files.some((f) => f.path.includes("inspa-data"))).toBe(false);
    expect(text(plain.files, "app/index.html")).not.toContain("data-inspa-data");
  });

  it("ships the worker and fixtures under app/, registers them relative to the page", () => {
    const { files } = assembleSnapshot({ frames, app, data });
    const paths = files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["app/inspa-data/fixtures.json", "app/inspa-data-sw.js"]));
    const html = text(files, "app/index.html");
    expect(html).toContain('"inspa-data-sw.js?static=inspa-data/fixtures.json"');
    expect(html).toContain('new URL("./",u0)');
    expect(html).not.toMatch(/register\(["']\//); // never root-absolute: a link lives in a folder
  });

  it("a nested page registers the app's root, not its own folder", () => {
    const page = "<html><head></head></html>";
    const { files } = assembleSnapshot({
      kind: "pages",
      frames: [{ name: "About", route: "/docs/about.html" }],
      app: [
        { path: "index.html", data: page },
        { path: "docs/about.html", data: page },
      ],
      data,
    });
    expect(text(files, "app/docs/about.html")).toContain('new URL("../",u0)');
  });
});
