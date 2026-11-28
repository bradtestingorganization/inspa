import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeFileAtomic } from "./atomic-write.js";

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

describe("writeFileAtomic (#298)", () => {
  it("replaces the file's content and leaves no temp file behind", async () => {
    dir = mkdtempSync(join(tmpdir(), "inspa-atomic-"));
    const file = join(dir, "App.tsx");
    writeFileSync(file, "old");
    await writeFileAtomic(file, "new", "utf8");
    expect(readFileSync(file, "utf8")).toBe("new");
    expect(readdirSync(dir)).toEqual(["App.tsx"]);
  });

  it("creates a missing file and keeps an existing file's mode", async () => {
    dir = mkdtempSync(join(tmpdir(), "inspa-atomic-"));
    await writeFileAtomic(join(dir, "new.txt"), "hi");
    expect(readFileSync(join(dir, "new.txt"), "utf8")).toBe("hi");
    if (process.platform !== "win32") {
      const script = join(dir, "run.sh");
      writeFileSync(script, "#!/bin/sh\n");
      chmodSync(script, 0o755);
      await writeFileAtomic(script, "#!/bin/sh\necho hi\n");
      expect(statSync(script).mode & 0o777).toBe(0o755);
    }
  });

  it("cleans up its temp file when the write fails", async () => {
    dir = mkdtempSync(join(tmpdir(), "inspa-atomic-"));
    await expect(writeFileAtomic(join(dir, "missing-dir", "x.txt"), "x")).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
});
