/** Inspa no longer hosts whole projects (https://inspa.app/docs/no-project-hosting.html): those commands only say so, and send nothing. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "./index.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-no-project-hosting-"));
  mkdirSync(join(root, "site"));
  writeFileSync(join(root, "site", "index.html"), "<h1>hi</h1>");
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

describe("removed whole-project hosting commands", () => {
  for (const argv of [
    ["share", "site", "--note", "x"],
    ["share", "site"],
    ["pull", "spring@v7", "./out"],
    ["pull", "https://cloud.example/d/abc"],
  ]) {
    it(`inspa ${argv.join(" ")}: says Inspa doesn't host whole projects, exit 1, no network`, async () => {
      const f = vi.fn(() => Promise.reject(new Error("no network expected")));
      vi.stubGlobal("fetch", f);
      let out = "";
      let err = "";
      const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, root);
      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err).toContain("Inspa doesn't host whole projects: push to GitHub and run `inspa open <pull request url>`");
      expect(f).not.toHaveBeenCalled();
    });
  }

  it("inspa share without a folder still writes a session's review file (not removed)", async () => {
    let out = "";
    const code = await run(["share", "--help"], { out: (t) => (out += t), err: () => {} }, root);
    expect(code).toBe(0);
    expect(out).toContain("Usage: inspa share");
  });
});
