/** `inspa export --zip`: Export → Zip from a terminal in an HTML/CSS project (#381). */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readZip } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../index.js";
import { parseExportArgs } from "./export-cli.js";
import { createStaticProject } from "./project.js";

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-export-cli-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function cli(argv: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(["export", ...argv], { out: (t) => out.push(t), err: (t) => err.push(t) }, cwd);
  return { code, out: out.join(""), err: err.join("") };
}

const entries = (file: string) => readZip(readFileSync(file)).map((e) => e.path);

describe("inspa export", () => {
  it("writes the zip next to the project folder by default, so the next export doesn't hold the last one", async () => {
    const project = createStaticProject(root, "Acme").path;
    const first = await cli(["--zip"], project);
    expect(first).toMatchObject({ code: 0, err: "" });
    const zip = path.join(root, "acme.zip");
    expect(first.out).toContain(`Wrote ${zip} (5 files`);
    expect(entries(zip)).toEqual(["index.html", "pricing.html", "styles/base.css", "styles/components.css", "styles/tokens.css"]);
    expect((await cli(["--zip"], project)).code).toBe(0);
    expect(entries(zip)).not.toContain("acme.zip");
  });

  it("writes to the named file, adds web components on request, and warns when the file would ship next time", async () => {
    const project = createStaticProject(root, "Acme").path;
    const outside = await cli(["--zip", path.join(root, "site.zip"), "--web-components"], project);
    expect(outside.code).toBe(0);
    expect(outside.out).not.toMatch(/inside the project/);
    expect(entries(path.join(root, "site.zip"))).toEqual(expect.arrayContaining(["index.html", "components/site-header.js"]));
    const inside = await cli(["--zip", "out.zip"], project);
    expect(inside.code).toBe(0);
    expect(existsSync(path.join(project, "out.zip"))).toBe(true);
    expect(inside.out).toMatch(/inside the project, so the next export will include it/);
    expect((await cli(["--zip", ".inspa-out.zip"], project)).out).not.toMatch(/inside the project/);
  });

  it("refuses a folder that is not HTML/CSS and asks for a format", async () => {
    expect(await cli(["--zip"], root)).toMatchObject({ code: 1, err: expect.stringMatching(/not an HTML\/CSS project/) });
    const project = createStaticProject(root, "Acme").path;
    expect(await cli([], project)).toMatchObject({ code: 1, err: expect.stringMatching(/--zip/) });
    expect((await cli(["--help"], project)).out).toMatch(/^Usage: inspa export --zip/);
    expect(() => parseExportArgs(["--zip", "a.zip", "b.zip"])).toThrow(/one output file/);
    expect(() => parseExportArgs(["--zip", "--shopify"])).toThrow(/Unknown option --shopify/);
  });
});
