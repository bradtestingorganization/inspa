// Windows refuses to rename over a file while another program (the dev server) is reading it: the write tries again.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const refusals = vi.hoisted(() => ({ left: 0 }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const renameSync: typeof fs.renameSync = (from, to) => {
    if (refusals.left-- > 0) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    fs.renameSync(from, to);
  };
  return { ...fs, renameSync, default: { ...fs, renameSync } };
});

let root: string;
let source: typeof import("./source-resolve.js");
beforeEach(async () => {
  // Loaded afresh, on the file system above: the worker may already hold it from another test file.
  vi.resetModules();
  source = await import("./source-resolve.js");
  root = mkdtempSync(path.join(tmpdir(), "inspa-busy-"));
  writeFileSync(path.join(root, "A.tsx"), "export const A = () => <p>one</p>;\n");
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});
const commit = (platform: string) => {
  vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
  const at = source.resolveSource(root, "A.tsx:1:24");
  source.commitSource(at, at.code.replace("one", "two"));
};

it("is written once the other program lets go", () => {
  refusals.left = 3;
  commit("win32");
  expect(readFileSync(path.join(root, "A.tsx"), "utf8")).toContain("two");
});

it("fails, with the file as it was and nothing left behind, when it never does, or at once elsewhere", () => {
  for (const platform of ["win32", "linux"]) {
    refusals.left = 1000;
    expect(() => commit(platform)).toThrow("EPERM");
    if (platform === "linux") expect(refusals.left).toBe(999);
    refusals.left = 0;
  }
  expect(readFileSync(path.join(root, "A.tsx"), "utf8")).toContain("one");
  expect(readdirSync(root)).toEqual(["A.tsx"]);
});
