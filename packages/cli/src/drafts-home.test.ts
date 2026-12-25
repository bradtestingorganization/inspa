import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { draftHomeName } from "./drafts-home.js";

let root = "";
beforeEach(() => void (root = mkdtempSync(path.join(tmpdir(), "inspa-drafts-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("reads the name a draft was given (#1258)", () => {
  expect(draftHomeName(undefined)).toBeUndefined();
  expect(draftHomeName(root)).toBeUndefined();
  mkdirSync(path.join(root, "inspa"));
  writeFileSync(path.join(root, "inspa", "draft.json"), '{"name":" Welcome "}');
  expect(draftHomeName(root)).toBe("Welcome");
});
