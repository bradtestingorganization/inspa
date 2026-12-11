import { execFileSync } from "node:child_process";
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
  frameSrc,
  isSyntheticFixture,
  newSnapshotId,
  publishSnapshot,
  type SnapshotRecord,
  SnapshotRefusedError,
  withBootScript,
} from "./snapshot.js";
import { classifyPagesSupport } from "./support.js";

const fixture = (from: string): Fixture => ({
  method: "GET",
  urlPattern: "/api/invoices",
  status: 200,
  headers: { "content-type": "application/json" },
  body: [{ id: "INV-1" }],
  recordedAt: "2026-11-29T00:00:00.000Z",
  from,
});
const record: SnapshotRecord = {
  id: "abcd2345",
  title: "Invoices <review>",
  createdAt: "2026-11-29T04:00:00.000Z",
  frames: [
    { name: "Invoices · Data", route: "/invoices" },
    { name: "Invoices · Empty", route: "/invoices", search: "?state=empty", width: 390, height: 844 },
  ],
};
const app = [
  {
    path: "index.html",
    data: '<!doctype html><html><head><meta charset="utf-8"><script type="module" src="./assets/index.js"></script></head><body></body></html>',
  },
  { path: "assets/index.js", data: "console.log(1)" },
];

const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, n]);
const optionShots = [
  { id: "dense-pill-a", name: "Option A · Dense <pill>", png: png(1), width: 1280, height: 800 },
  { id: "dense-pill-b", name: "Option B", png: png(2), width: 1280, height: 800 },
];

describe("assembleSnapshot: draft frames (DX-3, #1197)", () => {
  const draftShots = [
    { id: "explore-dense-a", name: "Option A", png: png(3), width: 640, height: 480 },
    { id: "explore-dense-b", name: "Option B <bold>", png: png(4), width: 640, height: 480 },
    { id: "explore-dense-c", name: "Option C", png: png(5), width: 640, height: 480 },
  ];

  it("writes each draft's picture to drafts/<id>.png and shows the set side by side at a lo-fi look", () => {
    const files = assembleSnapshot({ record, app, drafts: draftShots });
    expect(files.map((f) => f.path)).toEqual([
      "index.html",
      "snapshot.json",
      "drafts/explore-dense-a.png",
      "drafts/explore-dense-b.png",
      "drafts/explore-dense-c.png",
      "app/index.html",
      "app/assets/index.js",
    ]);
    expect(files[3]!.data).toEqual(png(4));
    const viewer = String(files[0]!.data);
    expect(viewer).toContain('<h2 id="drafts">Drafts</h2>\n<div class="side">');
    expect(viewer.match(/<figure class="lofi" data-draft="/g)).toHaveLength(3);
    expect(viewer).toContain(
      '<figure class="lofi" data-draft="explore-dense-b"><figcaption>Option B &lt;bold&gt; <span class="tag">Draft</span></figcaption><div class="shot"><img src="drafts/explore-dense-b.png"',
    );
    expect(viewer).toMatch(/\.lofi img\{filter:grayscale\(1\)/);
    // Draft words only (SY-3): nothing about hosts or git in what a guest reads.
    expect(viewer).not.toMatch(/GitHub|Pages|branch|commit|repo/i);
    expect(viewer).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(JSON.parse(String(files[1]!.data)).drafts).toEqual(
      draftShots.map(({ id, name, width, height }) => ({ id, name, image: `drafts/${id}.png`, width, height })),
    );
  });

  it("Include my notes: the designer's notes are read-only pins on the draft's picture and a list under it", () => {
    const notes = [
      { n: 3, text: "  Label reads as a link <b>?</b>  ", x: 320, y: 120 },
      { n: 1, text: "Keep this spacing", x: 9_000, y: -5 },
      { n: 2, text: "   ", x: 0, y: 0 },
    ];
    const files = assembleSnapshot({ record, app, drafts: [draftShots[0]!, { ...draftShots[1]!, notes }] });
    const viewer = String(files[0]!.data);
    // Pins in % of the picture, so they stay on their element as it scales; the off-picture one kept inside.
    expect(viewer).toContain('<div class="shot"><img src="drafts/explore-dense-b.png"');
    expect(viewer).toContain('<span class="pin" data-note="1" style="left:99.84%;top:0%" aria-hidden="true">1</span>');
    expect(viewer).toContain('<span class="pin" data-note="3" style="left:50%;top:25%" aria-hidden="true">3</span>');
    expect(viewer).not.toContain('data-note="2"');
    expect(viewer).toContain(
      '<div class="notes"><h3>Notes from the designer</h3><ol><li value="1">Keep this spacing</li><li value="3">Label reads as a link &lt;b&gt;?&lt;/b&gt;</li></ol></div>',
    );
    // Read-only: no comment box, no form, nothing to post to.
    expect(viewer).not.toMatch(/<(form|textarea|input|button)\b/);
    expect(viewer.match(/class="pin"/g)).toHaveLength(2);
    // The record keeps them with the picture (the Cloud overlay can read where each pin sits); the draft without notes has none.
    const drafts = JSON.parse(String(files[1]!.data)).drafts;
    expect(drafts[0].notes).toBeUndefined();
    expect(drafts[1].notes).toEqual([
      { n: 1, text: "Keep this spacing", x: 639, y: 0 },
      { n: 3, text: "Label reads as a link <b>?</b>", x: 320, y: 120 },
    ]);
  });

  it("an explore set alone (no routed frame) is a snapshot; nothing at all is still refused", () => {
    const files = assembleSnapshot({ record: { ...record, frames: [] }, app, drafts: draftShots });
    expect(String(files[0]!.data)).toContain('id="drafts"');
    expect(() => assembleSnapshot({ record: { ...record, frames: [] }, app })).toThrow(SnapshotRefusedError);
  });

  it("no drafts: no section and no drafts key; a draft id that could leave its folder is refused", () => {
    const files = assembleSnapshot({ record, app });
    expect(String(files[0]!.data)).not.toContain('id="drafts"');
    expect(JSON.parse(String(files[1]!.data)).drafts).toBeUndefined();
    expect(() => assembleSnapshot({ record, app, drafts: [{ ...draftShots[0]!, id: "../x" }] })).toThrow(/Not a draft id/);
  });
});

describe("assembleSnapshot: options (#633)", () => {
  it("writes each option's picture to options/<id>.png, lists it in the record and shows it in the viewer", () => {
    const files = assembleSnapshot({ record, app, options: optionShots });
    expect(files.map((f) => f.path)).toEqual([
      "index.html",
      "snapshot.json",
      "options/dense-pill-a.png",
      "options/dense-pill-b.png",
      "app/index.html",
      "app/assets/index.js",
    ]);
    expect(files[2]!.data).toEqual(png(1));
    const viewer = String(files[0]!.data);
    expect(viewer).toContain('<h2 id="options">Options</h2>');
    expect(viewer).toContain(
      '<figcaption>Option A · Dense &lt;pill&gt;</figcaption><img src="options/dense-pill-a.png" width="1280" height="800" alt="Option A · Dense &lt;pill&gt;"',
    );
    expect(viewer).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(JSON.parse(String(files[1]!.data)).options).toEqual([
      { id: "dense-pill-a", name: "Option A · Dense <pill>", image: "options/dense-pill-a.png", width: 1280, height: 800 },
      { id: "dense-pill-b", name: "Option B", image: "options/dense-pill-b.png", width: 1280, height: 800 },
    ]);
  });

  it("no options: no section and no options key", () => {
    const files = assembleSnapshot({ record, app, options: [] });
    expect(String(files[0]!.data)).not.toContain("Options</h2>");
    expect(JSON.parse(String(files[1]!.data))).not.toHaveProperty("options");
  });

  it("an HTML/CSS project's snapshot carries them too", () => {
    const files = assembleSnapshot({ record: { ...record, kind: "pages", frames: [{ name: "Home", route: "/" }] }, app, options: [optionShots[0]!] });
    expect(files.map((f) => f.path)).toContain("options/dense-pill-a.png");
    expect(String(files[0]!.data)).toContain('src="options/dense-pill-a.png"');
  });

  it("refuses an id that could leave the options folder, or the same id twice", () => {
    expect(() => assembleSnapshot({ record, app, options: [{ ...optionShots[0]!, id: "../index" }] })).toThrow(SnapshotRefusedError);
    expect(() => assembleSnapshot({ record, app, options: [optionShots[0]!, optionShots[0]!] })).toThrow(/option id/);
  });
});

describe("assembleSnapshot", () => {
  it("lays out viewer, record and app, with the boot script first in the app's head", () => {
    const files = assembleSnapshot({ record, app, fixtures: [fixture("synthetic:ledgerly")] });
    expect(files.map((f) => f.path)).toEqual(["index.html", "snapshot.json", "app/index.html", "app/assets/index.js"]);
    const viewer = String(files[0]!.data);
    expect(viewer).toContain("<title>Invoices &lt;review&gt;</title>");
    expect(viewer).toContain('src="app/index.html?inspa-route=%2Finvoices"');
    expect(viewer).toContain('src="app/index.html?state=empty&amp;inspa-route=%2Finvoices" width="390" height="844"');
    expect(viewer).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    const appIndex = String(files[2]!.data);
    expect(appIndex.indexOf("data-inspa-snapshot")).toBeLessThan(appIndex.indexOf('src="./assets/index.js"'));
    expect(appIndex).toContain('"k":"GET /api/invoices"');
    expect(JSON.parse(String(files[1]!.data))).toEqual(record);
  });

  it("refuses fixtures recorded from a real API", () => {
    expect(isSyntheticFixture(fixture("synthetic"))).toBe(true);
    expect(isSyntheticFixture(fixture("http://localhost:5173"))).toBe(false);
    expect(isSyntheticFixture(fixture("har:staging.har"))).toBe(false);
    expect(() => assembleSnapshot({ record, app, fixtures: [fixture("synthetic"), fixture("https://api.ledgerly.test")] })).toThrow(SnapshotRefusedError);
    expect(() => assembleSnapshot({ record, app, fixtures: [fixture("har:staging.har")] })).toThrow(
      /never data recorded from a real API: GET \/api\/invoices \(from har:staging.har\)/,
    );
  });

  it("refuses no frames and routes that aren't root paths", () => {
    expect(() => assembleSnapshot({ record: { ...record, frames: [] }, app })).toThrow(/at least one frame/);
    expect(() => assembleSnapshot({ record: { ...record, frames: [{ name: "x", route: "//evil.test" }] }, app })).toThrow(/route/);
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

describe("publishSnapshot (fake build, local bare remote)", () => {
  let tmp: string;
  let project: string;
  let remote: string;
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "inspa-snapshot-test-"));
    remote = path.join(tmp, "remote.git");
    project = path.join(tmp, "app");
    git(tmp, "init", "-q", "--bare", remote);
    mkdirSync(project);
    git(project, "init", "-q", "-b", "main");
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  const fakeBuild = (js: string) => async (outDir: string) => {
    mkdirSync(path.join(outDir, "assets"), { recursive: true });
    writeFileSync(path.join(outDir, "index.html"), app[0]!.data);
    writeFileSync(path.join(outDir, "assets/index.js"), js);
  };
  const support = classifyPagesSupport({
    owner: "acme",
    repo: "ledgerly",
    private: false,
    plan: "free",
    pages: { buildType: "legacy", source: { branch: "inspa-pages", path: "/" }, htmlUrl: null },
  });

  it("publishes a clean build and returns its Pages URL", async () => {
    const r = await publishSnapshot({
      root: project,
      remote,
      title: "T",
      frames: record.frames,
      publicAcknowledged: true,
      support,
      build: fakeBuild("ok()"),
      env: new Map(),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.url).toBe(`https://acme.github.io/ledgerly/s/${r.id}/`);
    expect(git(remote, "ls-tree", "-r", "--name-only", "inspa-pages")).toContain(`s/${r.id}/app/assets/index.js`);
  });

  it("Pages off: publishes anyway so the branch exists for the admin to select, and says what's left", async () => {
    const off = classifyPagesSupport({ owner: "acme", repo: "ledgerly", private: false, plan: "free", pages: null });
    expect(git(remote, "branch", "--list")).toBe("");
    const r = await publishSnapshot({
      root: project,
      remote,
      title: "T",
      frames: record.frames,
      publicAcknowledged: true,
      support: off,
      build: fakeBuild("ok()"),
      env: new Map(),
    });
    if (!r.ok) throw new Error(`expected a publish: ${r.message}`);
    expect(r.url).toBeNull();
    expect(r.pagesSetup?.message).toBe(
      'Published to "inspa-pages". GitHub Pages isn\'t on yet, so the link works once a repo admin turns it on for "inspa-pages".',
    );
    // The first step (publish once) is done; the admin's three are left.
    expect(r.pagesSetup?.steps).toHaveLength(3);
    expect(r.pagesSetup?.url).toBe(`https://acme.github.io/ledgerly/s/${r.id}/`);
    expect(r.pagesSetup?.steps[0]).toContain("https://github.com/acme/ledgerly/settings/pages");
    expect(git(remote, "ls-tree", "-r", "--name-only", "inspa-pages")).toContain(`s/${r.id}/app/assets/index.js`);
  });

  it("Pages on: no setup steps", async () => {
    const r = await publishSnapshot({
      root: project,
      remote,
      title: "T",
      frames: record.frames,
      publicAcknowledged: true,
      support,
      build: fakeBuild("ok()"),
      env: new Map(),
    });
    expect(r.ok && r.pagesSetup).toBeUndefined();
  });

  it("a planted VITE_ key blocks the publish with file and line; nothing is pushed", async () => {
    const key = fakeSecret("stripe-live", "plantedKey123");
    writeFileSync(path.join(project, ".env.local"), `VITE_PAYMENTS_KEY=${key}\n`);
    const r = await publishSnapshot({
      root: project,
      remote,
      title: "T",
      frames: record.frames,
      publicAcknowledged: true,
      support,
      build: fakeBuild(`a();\nconst k="${key}";`),
    });
    expect(r.ok).toBe(false);
    if (r.ok || r.reason !== "scan") throw new Error("expected a scan block");
    expect(r.findings.map((f) => [f.file, f.line, f.what])).toEqual([
      ["app/assets/index.js", 2, "Stripe API key"],
      ["app/assets/index.js", 2, "built env value VITE_PAYMENTS_KEY"],
    ]);
    expect(r.message).toContain("app/assets/index.js:2:10: built env value VITE_PAYMENTS_KEY");
    expect(r.message).not.toContain(key);
    expect(git(remote, "branch", "--list")).toBe("");
  });

  it("pushes the option pictures with the snapshot (#633)", async () => {
    const r = await publishSnapshot({
      root: project,
      remote,
      title: "T",
      frames: record.frames,
      options: optionShots,
      publicAcknowledged: true,
      support,
      build: fakeBuild("ok()"),
      env: new Map(),
    });
    if (!r.ok) throw new Error(`expected a publish: ${r.message}`);
    const tree = git(remote, "ls-tree", "-r", "--name-only", "inspa-pages");
    expect(tree).toContain(`s/${r.id}/options/dense-pill-a.png`);
    expect(tree).toContain(`s/${r.id}/options/dense-pill-b.png`);
  });

  it("an option passes the same credential scan: a key in its label blocks the publish (#633)", async () => {
    const key = fakeSecret("stripe-live", "plantedOptionKey");
    const r = await publishSnapshot({
      root: project,
      remote,
      title: "T",
      frames: record.frames,
      options: [{ ...optionShots[0]!, name: `Option A ${key}` }],
      publicAcknowledged: true,
      support,
      build: fakeBuild("ok()"),
      env: new Map(),
    });
    if (r.ok || r.reason !== "scan") throw new Error("expected a scan block");
    expect(r.findings.map((f) => f.file)).toContain("snapshot.json");
    expect(r.message).not.toContain(key);
    expect(git(remote, "branch", "--list")).toBe("");
  });

  it("asks for the public notice first, and builds nothing where Pages can't serve", async () => {
    let built = 0;
    const build = async (outDir: string) => {
      built++;
      await fakeBuild("ok()")(outDir);
    };
    const notAck = await publishSnapshot({ root: project, remote, title: "T", frames: record.frames, publicAcknowledged: false, support, build });
    expect(notAck).toMatchObject({ ok: false, reason: "public-unacknowledged" });
    const off = classifyPagesSupport({ owner: "acme", repo: "ledgerly", private: true, plan: "free", pages: null });
    const blocked = await publishSnapshot({ root: project, remote, title: "T", frames: record.frames, publicAcknowledged: true, support: off, build });
    expect(blocked).toMatchObject({ ok: false, reason: "unsupported", support: { reason: "private-free", fallbacks: ["live", "private"] } });
    expect(built).toBe(0);
  });
});
