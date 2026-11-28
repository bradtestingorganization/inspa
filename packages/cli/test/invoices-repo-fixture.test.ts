// The shared invoices template copy retries transient errors instead of failing a test (#629).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyTreeWithRetry } from "./fixtures/invoices-repo.js";

const errno = (code: string) => Object.assign(new Error(`${code}: fake`), { code });
let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe("copyTreeWithRetry (#629)", () => {
  it("copies a tree", () => {
    root = mkdtempSync(join(tmpdir(), "inspa-copy-retry-"));
    mkdirSync(join(root, "src/.git/objects"), { recursive: true });
    writeFileSync(join(root, "src/.git/objects/a"), "x");
    copyTreeWithRetry(join(root, "src"), join(root, "dest"));
    expect(readFileSync(join(root, "dest/.git/objects/a"), "utf8")).toBe("x");
  });

  it("clears a partial copy and retries after ENOENT", () => {
    root = mkdtempSync(join(tmpdir(), "inspa-copy-retry-"));
    const dest = join(root, "dest");
    let calls = 0;
    copyTreeWithRetry("src", dest, 3, (_s, d) => {
      calls++;
      expect(existsSync(join(d, "partial"))).toBe(false);
      if (calls < 3) {
        mkdirSync(d, { recursive: true });
        writeFileSync(join(d, "partial"), "");
        throw errno("ENOENT");
      }
    });
    expect(calls).toBe(3);
  });

  it("gives up after the last attempt, naming the paths", () => {
    let calls = 0;
    expect(() => copyTreeWithRetry("from-x", join(tmpdir(), "inspa-copy-retry-none"), 2, () => {
      calls++;
      throw errno("ENOENT");
    })).toThrow(/from-x .* failed after 2 attempt\(s\)/);
    expect(calls).toBe(2);
  });

  it("does not retry other errors", () => {
    let calls = 0;
    expect(() => copyTreeWithRetry("a", join(tmpdir(), "inspa-copy-retry-none"), 3, () => {
      calls++;
      throw errno("EACCES");
    })).toThrow(/after 1 attempt/);
    expect(calls).toBe(1);
  });
});
