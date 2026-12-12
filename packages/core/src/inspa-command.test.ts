import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isOnPath, resolveInspaLauncher } from "./inspa-command.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-cmd-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("resolveInspaLauncher (#1609, ON-7)", () => {
  it("uses inspa on PATH (the desktop shim or npm) when it is there", () => {
    const bin = join(dir, "shim");
    mkdirSync(bin);
    writeFileSync(join(bin, "inspa"), "#!/bin/sh\n");
    chmodSync(join(bin, "inspa"), 0o755);
    expect(isOnPath("inspa", bin, "linux")).toBe(true);
    expect(resolveInspaLauncher({ envPath: bin, bin: "/x/bin/inspa.js", platform: "linux" })).toEqual({ kind: "path" });
  });

  it("skips node_modules/.bin, which npm puts on PATH for its scripts only", () => {
    const bin = join(dir, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "inspa"), "#!/bin/sh\n");
    chmodSync(join(bin, "inspa"), 0o755);
    expect(isOnPath("inspa", bin, "linux")).toBe(false);
  });

  it("ignores a file that isn't executable, then falls back to this Node and the CLI's bin", () => {
    writeFileSync(join(dir, "inspa"), "not a program");
    expect(isOnPath("inspa", dir, "linux")).toBe(false);
    expect(resolveInspaLauncher({ envPath: dir, bin: "/x/bin/inspa.js", node: "/n/node", platform: "linux" })).toEqual({
      kind: "node",
      node: "/n/node",
      bin: "/x/bin/inspa.js",
    });
    expect(resolveInspaLauncher({ envPath: dir, bin: "/x/bin/inspa.js", platform: "linux" })).toMatchObject({ kind: "node", node: process.execPath });
  });
});
