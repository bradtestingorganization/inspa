// Session undo/redo writes files atomically (#298, #280): `git checkout-index -f` unlinks a file,
// creates it empty and then writes it, and the app's Vite dev server could read it in between and
// keep serving an empty module (the "app blank after Undo" e2e failures). Every regular file a
// session move rewrites must go through writeFileAtomic (temp file + rename).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, readlinkSync, writeFileSync, chmodSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const writes = vi.hoisted(() => [] as string[]);
vi.mock("../atomic-write.js", async (orig) => {
  const real = await orig<typeof import("../atomic-write.js")>();
  return {
    writeFileAtomic: async (...args: Parameters<typeof real.writeFileAtomic>) => {
      writes.push(args[0]);
      return real.writeFileAtomic(...args);
    },
  };
});

import { checkpoint, createSession, redo, undo } from "./session.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const isWindows = process.platform === "win32";

let repo: string;

beforeEach(() => {
  writes.length = 0;
  repo = realpathSync(mkdtempSync(join(tmpdir(), "inspa-session-atomic-")));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "config", "core.autocrlf", "false");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "Table.tsx"), "export const Table = () => <table />;\n");
  writeFileSync(join(repo, "run.sh"), "#!/bin/sh\necho 1\n");
  if (!isWindows) chmodSync(join(repo, "run.sh"), 0o755);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("session moves write files atomically", () => {
  it("undo and redo rewrite each changed file with one rename, keeping content and the executable bit", async () => {
    const s = await createSession(repo, { name: "atomic" });
    const table = join(repo, "src", "Table.tsx");
    const script = join(repo, "run.sh");
    writeFileSync(table, 'export const Table = () => <table data-inspa-edit="a" />;\n');
    writeFileSync(script, "#!/bin/sh\necho 2\n");
    mkdirSync(join(repo, "src", "new dir"));
    writeFileSync(join(repo, "src", "new dir", "Extra.tsx"), "export {};\n");
    await checkpoint(s, { kind: "prompt", prompt: "edit" });

    expect(await undo(s)).toBe(true);
    expect(readFileSync(table, "utf8")).toBe("export const Table = () => <table />;\n");
    expect(readFileSync(script, "utf8")).toBe("#!/bin/sh\necho 1\n");
    expect(writes.sort()).toEqual([script, table].sort());
    if (!isWindows) expect(statSync(script).mode & 0o111).toBe(0o111);

    writes.length = 0;
    expect(await redo(s)).toBe(true);
    expect(readFileSync(table, "utf8")).toContain('data-inspa-edit="a"');
    // A file the step added comes back (and its new directory with it), also by rename.
    expect(readFileSync(join(repo, "src", "new dir", "Extra.tsx"), "utf8")).toBe("export {};\n");
    expect(writes).toContain(join(repo, "src", "new dir", "Extra.tsx"));
    expect(writes).toContain(table);
    if (!isWindows) expect(statSync(script).mode & 0o111).toBe(0o111);
    // No temp files left behind.
    expect(git(repo, "status", "--porcelain", "--untracked-files=all")).not.toMatch(/\.tmp/);
  });

  it.skipIf(isWindows)("symlinks still come back through checkout-index", async () => {
    symlinkSync("src/Table.tsx", join(repo, "link"));
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "link");
    const s = await createSession(repo, { name: "links" });
    rmSync(join(repo, "link"));
    symlinkSync("run.sh", join(repo, "link"));
    await checkpoint(s, { kind: "manual" });
    await undo(s);
    expect(readlinkSync(join(repo, "link"))).toBe("src/Table.tsx");
    expect(writes).toEqual([]);
  });
});
