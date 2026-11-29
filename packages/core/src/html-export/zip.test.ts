/** The export's zip writer (#301): standard, deterministic, no dependency. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readZip, writeZip } from "./zip.js";

const hasUnzip = spawnSync("unzip", ["-v"], { stdio: "ignore" }).status === 0;

describe("writeZip", () => {
  it("writes the entries in path order, deflated when that is smaller, with the 1980 timestamp", () => {
    const big = "body { color: red; }\n".repeat(200);
    const zip = writeZip([
      { path: "styles/base.css", data: big },
      { path: "index.html", data: "<!doctype html><html></html>" },
      { path: "assets/dot.bin", data: Buffer.from([1, 2, 3]) },
    ]);
    const entries = readZip(zip);
    expect(entries.map((e) => e.path)).toEqual(["assets/dot.bin", "index.html", "styles/base.css"]);
    expect(entries[2]!.data.toString("utf8")).toBe(big);
    expect(entries[2]!.method).toBe(8);
    expect(entries[0]!.method).toBe(0); // three bytes don't deflate smaller
    expect(entries[0]!.data).toEqual(Buffer.from([1, 2, 3]));
    for (const e of entries) expect([e.date, e.time]).toEqual([(1 << 5) | 1, 0]);
  });

  it("is byte-identical for the same entries in any order", () => {
    const a = writeZip([
      { path: "b.html", data: "b" },
      { path: "a.html", data: "a" },
    ]);
    const b = writeZip([
      { path: "a.html", data: "a" },
      { path: "b.html", data: "b" },
    ]);
    expect(a.equals(b)).toBe(true);
  });

  it("writes an empty archive", () => {
    expect(readZip(writeZip([]))).toEqual([]);
    expect(writeZip([]).length).toBe(22);
  });

  it("refuses duplicate and unsafe paths", () => {
    expect(() => writeZip([{ path: "a", data: "" }, { path: "a", data: "" }])).toThrow(/Duplicate/);
    for (const bad of ["", "/abs", "../up", "a/../b", "a//b", "a\\b", "./a"]) {
      expect(() => writeZip([{ path: bad, data: "" }]), bad).toThrow(/Not a zip entry path/);
    }
  });

  it("keeps UTF-8 names", () => {
    expect(readZip(writeZip([{ path: "assets/café.svg", data: "<svg/>" }]))[0]!.path).toBe("assets/café.svg");
  });

  it.skipIf(!hasUnzip)("is a zip that unzip tests clean and extracts", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-zip-"));
    try {
      const file = path.join(dir, "site.zip");
      writeFileSync(file, writeZip([
        { path: "index.html", data: "<p>hi</p>\n".repeat(50) },
        { path: "styles/base.css", data: "a{}" },
      ]));
      expect(execFileSync("unzip", ["-tq", file]).toString()).toMatch(/No errors detected/);
      execFileSync("unzip", ["-q", file, "-d", path.join(dir, "out")]);
      expect(readFileSync(path.join(dir, "out", "index.html"), "utf8")).toBe("<p>hi</p>\n".repeat(50));
      expect(readFileSync(path.join(dir, "out", "styles", "base.css"), "utf8")).toBe("a{}");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
