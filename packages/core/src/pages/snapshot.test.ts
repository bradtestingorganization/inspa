import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeSecret } from "../../test-secrets.js";
import type { Fixture } from "../fixtures.js";
import { readBuildDir } from "./build.js";
import {
  assembleSnapshot,
  bootScript,
  buildSnapshot,
  frameSrc,
  isSyntheticFixture,
  newSnapshotId,
  type SnapshotFrame,
  SnapshotRefusedError,
  withBootScript,
} from "./snapshot.js";

const fixture = (from: string): Fixture => ({
  method: "GET",
  urlPattern: "/api/invoices",
  status: 200,
  headers: { "content-type": "application/json" },
  body: [{ id: "INV-1" }],
  recordedAt: "2026-11-29T00:00:00.000Z",
  from,
});
const frames: SnapshotFrame[] = [
  { name: "Invoices · Data", route: "/invoices" },
  { name: "Invoices · Empty", route: "/invoices", search: "?state=empty", width: 390, height: 844 },
];
const app = [
  {
    path: "index.html",
    data: '<!doctype html><html><head><meta charset="utf-8"><script type="module" src="./assets/index.js"></script></head><body></body></html>',
  },
  { path: "assets/index.js", data: "console.log(1)" },
];

describe("assembleSnapshot", () => {
  it("keeps the app's files, with the boot script first in its head, and says where each page opens", () => {
    const { files, pages, leftOut } = assembleSnapshot({ frames, app, fixtures: [fixture("synthetic:ledgerly")] });
    expect(files.map((f) => f.path)).toEqual(["app/index.html", "app/assets/index.js"]);
    expect(pages).toEqual([
      { name: "Invoices · Data", src: "app/index.html?inspa-route=%2Finvoices", width: 1280, height: 800 },
      { name: "Invoices · Empty", src: "app/index.html?state=empty&inspa-route=%2Finvoices", width: 390, height: 844 },
    ]);
    expect(leftOut).toEqual([]);
    const index = String(files[0]!.data);
    expect(index.indexOf("data-inspa-snapshot")).toBeLessThan(index.indexOf('src="./assets/index.js"'));
    expect(index).toContain('"k":"GET /api/invoices"');
  });

  it("leaves out a page the build doesn't have, by name, and keeps the rest", () => {
    const home = [{ path: "index.html", data: "<html><head></head></html>" }];
    const made = assembleSnapshot({
      kind: "next",
      app: home,
      frames: [
        { name: "Home", route: "/" },
        { name: "Invoice", route: "/invoices/42" },
      ],
    });
    expect(made.pages.map((p) => p.src)).toEqual(["app/"]);
    expect(made.leftOut).toEqual(["Invoice"]);
  });

  it("refuses fixtures recorded from a real API", () => {
    expect(isSyntheticFixture(fixture("synthetic"))).toBe(true);
    expect(isSyntheticFixture(fixture("http://localhost:5173"))).toBe(false);
    expect(isSyntheticFixture(fixture("har:staging.har"))).toBe(false);
    expect(() => assembleSnapshot({ frames, app, fixtures: [fixture("synthetic"), fixture("https://api.ledgerly.test")] })).toThrow(SnapshotRefusedError);
    expect(() => assembleSnapshot({ frames, app, fixtures: [fixture("har:staging.har")] })).toThrow(
      /never data recorded from a real API: GET \/api\/invoices \(from har:staging.har\)/,
    );
  });

  it("refuses no pages and routes that aren't root paths", () => {
    expect(() => assembleSnapshot({ frames: [], app })).toThrow(/at least one page/);
    expect(() => assembleSnapshot({ frames: [{ name: "x", route: "//evil.test" }], app })).toThrow(/route/);
  });

  it("keeps fixture JSON from closing the script", () => {
    const f = { ...fixture("synthetic"), body: "</script><script>alert(1)</script>" };
    expect(withBootScript("<html><head></head></html>", [f])).not.toContain("</script><script>alert(1)");
  });

  it("the boot script is one valid script", () => {
    const js = bootScript([fixture("synthetic")])
      .replace(/^<script data-inspa-snapshot>/, "")
      .replace(/<\/script>$/, "");
    expect(() => new Function(js)).not.toThrow();
  });

  it("ids are unguessable and path-safe", () => {
    const ids = new Set(Array.from({ length: 50 }, newSnapshotId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[a-z2-7]{20}$/);
    expect(frameSrc({ name: "x", route: "/a b" })).toBe("app/index.html?inspa-route=%2Fa+b");
  });
});

describe("a big Next app", () => {
  const page = (dir: string) =>
    ["index.html", "index.txt", "__next._tree.txt", "__next.docs/__PAGE__.txt"].map((f) => ({ path: `${dir}${f}`, data: "<html><head></head></html>" }));
  const app = (posts: number) => [
    ...page(""),
    ...page("docs/"),
    ...Array.from({ length: posts }, (_, i) => page(`docs/${i}/`)).flat(),
    { path: "_next/static/a.js", data: "1" },
    { path: "robots.txt", data: "" },
    { path: "photo.png", data: "1" },
  ];
  const paths = (posts: number) =>
    assembleSnapshot({ kind: "next", frames: [{ name: "A post", route: "/docs/7" }], app: app(posts) }).files.map((f) => f.path.slice("app/".length));

  it("keeps the shared pages and the app's other files", () => {
    // The home page's folder is everybody's: what is no page of its own stays.
    expect(paths(100).sort()).toEqual([...page("docs/7/").map((f) => f.path), "_next/static/a.js", "photo.png", "robots.txt"].sort());
  });

  it("keeps every page of a small one", () => {
    expect(paths(10)).toHaveLength(app(10).length);
  });
});

describe("readBuildDir", () => {
  it("drops source maps and the comments pointing at them", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-build-"));
    try {
      mkdirSync(path.join(dir, "assets"));
      writeFileSync(path.join(dir, "index.html"), "<html></html>");
      writeFileSync(path.join(dir, "assets/a.js"), "x();\n//# sourceMappingURL=a.js.map");
      writeFileSync(path.join(dir, "assets/a.js.map"), '{"sourcesContent":["secret source"]}');
      writeFileSync(path.join(dir, "assets/a.css"), "a{}\n/*# sourceMappingURL=a.css.map */");
      expect(readBuildDir(dir).map((f) => [f.path, String(f.data)])).toEqual([
        ["assets/a.css", "a{}"],
        ["assets/a.js", "x();"],
        ["index.html", "<html></html>"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("buildSnapshot (a stand-in build)", () => {
  let project: string;
  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "inspa-snapshot-test-"));
  });
  afterEach(() => rmSync(project, { recursive: true, force: true }));

  const siteUrl = "https://files.invalid/";
  const fakeBuild = (js: string) => async (outDir: string) => {
    mkdirSync(path.join(outDir, "assets"), { recursive: true });
    writeFileSync(path.join(outDir, "index.html"), app[0]!.data);
    writeFileSync(path.join(outDir, "assets/index.js"), js);
  };

  it("returns a clean build's files and pages", async () => {
    const r = await buildSnapshot({ root: project, siteUrl, frames, build: fakeBuild("ok()"), env: new Map() });
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({ kind: "spa", id: expect.stringMatching(/^[a-z2-7]{20}$/) });
    expect(r.files.map((f) => f.path)).toEqual(["app/assets/index.js", "app/index.html"]);
    expect(r.pages).toHaveLength(2);
  });

  it("a planted VITE_ key blocks it with file and line, and the key itself is never repeated", async () => {
    const key = fakeSecret("stripe-live", "plantedKey123");
    writeFileSync(path.join(project, ".env.local"), `VITE_PAYMENTS_KEY=${key}\n`);
    const r = await buildSnapshot({ root: project, siteUrl, frames, build: fakeBuild(`a();\nconst k="${key}";`) });
    if (r.ok) throw new Error("expected a scan block");
    expect(r.findings.map((f) => [f.file, f.line, f.what])).toEqual([
      ["app/assets/index.js", 2, "Stripe API key"],
      ["app/assets/index.js", 2, "built env value VITE_PAYMENTS_KEY"],
    ]);
    expect(r.message).toContain("app/assets/index.js:2:10: built env value VITE_PAYMENTS_KEY");
    expect(r.message).not.toContain(key);
  });
});
