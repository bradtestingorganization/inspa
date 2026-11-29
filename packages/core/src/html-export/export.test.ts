/** Export → Zip of an HTML/CSS project (#301): the zip and the `POST /api/static/export` response. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runExportCli } from "./export-cli.js";
import { exportFileName, exportSiteZip, staticExportResponse } from "./export.js";
import { readZip } from "./zip.js";

const TEMPLATE = fileURLToPath(new URL("../../../../templates/html-css", import.meta.url));

let tmp: string;
let dir: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-export-"));
  dir = path.join(tmp, "Spring Campaign");
  cpSync(TEMPLATE, dir, { recursive: true });
  mkdirSync(path.join(dir, ".inspa"));
  writeFileSync(path.join(dir, ".inspa", "lock"), "1");
  mkdirSync(path.join(dir, "inspa"));
  writeFileSync(path.join(dir, "inspa", "canvas.json"), "{}");
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("exportSiteZip", () => {
  it("zips the collected site", () => {
    const { zip, files, warnings } = exportSiteZip(dir);
    expect(warnings).toEqual([]);
    const entries = readZip(zip);
    expect(entries.map((e) => e.path)).toEqual(files.map((f) => f.path));
    expect(entries.map((e) => e.path)).toEqual(["index.html", "pricing.html", "styles/base.css", "styles/components.css", "styles/tokens.css"]);
    expect(entries[0]!.data.equals(files[0]!.data)).toBe(true);
  });

  it("is byte-identical across exports, whatever the files' mtimes", () => {
    const first = exportSiteZip(dir).zip;
    utimesSync(path.join(dir, "index.html"), new Date(2001, 1, 1), new Date(2001, 1, 1));
    writeFileSync(path.join(dir, ".inspa", "lock"), "2");
    expect(exportSiteZip(dir).zip.equals(first)).toBe(true);
  });
});

describe("staticExportResponse", () => {
  it("returns the zip as an attachment named after the project", () => {
    const res = staticExportResponse(dir, { target: "zip" });
    expect(res.status).toBe(200);
    expect(res.headers["Content-Type"]).toBe("application/zip");
    expect(res.headers["Content-Disposition"]).toBe('attachment; filename="spring-campaign.zip"');
    expect(Number(res.headers["Content-Length"])).toBe((res.body as Buffer).length);
    expect(JSON.parse(decodeURIComponent(res.headers["X-Inspa-Export-Warnings"]!))).toEqual([]);
    expect(readZip(res.body as Buffer).length).toBe(5);
  });

  it("defaults to zip and refuses an unknown target", () => {
    expect(staticExportResponse(dir, {}).status).toBe(200);
    const bad = staticExportResponse(dir, { target: "webflow" });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body as string).error).toMatch(/Unknown export target "webflow"/);
  });

  it("answers 500 for a folder it can't read", () => {
    const res = staticExportResponse(path.join(tmp, "missing"), { target: "zip" });
    expect(res.status).toBe(500);
    expect(JSON.parse(res.body as string).error).toMatch(/Could not export/);
  });

  it("names the download from the folder", () => {
    expect(exportFileName("/x/Juniper Tea")).toBe("juniper-tea.zip");
    expect(exportFileName("/x/...")).toBe("site.zip");
  });
});

describe("runExportCli", () => {
  it("writes the zip and lists what shipped", () => {
    const out = path.join(tmp, "out.zip");
    const lines: string[] = [];
    expect(runExportCli([dir, out], (l) => lines.push(l))).toBe(0);
    expect(readZip(readFileSync(out)).map((e) => e.path)).toEqual(lines.slice(0, 5));
    expect(lines.at(-1)).toMatch(/^wrote .*out\.zip \(5 files, \d+ bytes\)$/);
  });

  it("says how to use it, and fails on a folder it can't read", () => {
    const lines: string[] = [];
    expect(runExportCli([], (l) => lines.push(l))).toBe(2);
    expect(runExportCli([path.join(tmp, "missing"), path.join(tmp, "x.zip")], (l) => lines.push(l))).toBe(1);
    expect(lines).toEqual([expect.stringMatching(/^usage/), expect.stringMatching(/^export failed/)]);
  });
});
