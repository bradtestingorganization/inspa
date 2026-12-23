import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { draftHomeName, isDraft } from "./drafts-home.js";

let root = "";
beforeEach(() => void (root = mkdtempSync(path.join(tmpdir(), "inspa-drafts-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("a draft is a folder under the projects folder without a remote, and nothing outside it (#1182)", () => {
  for (const name of ["plain", "local", "pushed"]) mkdirSync(path.join(root, name));
  for (const name of ["local", "pushed"]) execFileSync("git", ["init", "-q"], { cwd: path.join(root, name) });
  execFileSync("git", ["remote", "add", "origin", "https://example.test/x.git"], { cwd: path.join(root, "pushed") });
  expect(["plain", "local", "pushed", "gone", "..", ".", "", `..${path.sep}x`].map((id) => isDraft(id, root))).toEqual([
    true,
    true,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
});

it("reads the name a draft was given (#1258)", () => {
  expect(draftHomeName(undefined)).toBeUndefined();
  expect(draftHomeName(root)).toBeUndefined();
  mkdirSync(path.join(root, "inspa"));
  writeFileSync(path.join(root, "inspa", "draft.json"), '{"name":" Welcome "}');
  expect(draftHomeName(root)).toBe("Welcome");
});
