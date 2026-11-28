// Projects and machines set up under an earlier name (#1641: Inplace; #1674: the interim name, INTERIM_STATE;
// #1797: Inseam, INSEAM_STATE). (inspa-rename: keep)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./index.js";
import { checkpoint, createSession, INSEAM_STATE, INTERIM_STATE, listSessions, loadSession } from "@inspa/core"; // inspa-rename: keep
import { findLegacySetup, migrateLegacyConfigDir, migrateLegacyProject, rewriteLegacyPointers } from "./legacy-project.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-legacy-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

describe("migrateLegacyProject", () => {
  it("moves .inplace/ to .inspa/ and refs/inplace/* to refs/inspa/*, once", () => {
    mkdirSync(join(dir, ".inplace", "sessions"), { recursive: true });
    writeFileSync(join(dir, ".inplace", "rules.md"), "house rules\n");
    git("init", "-q");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
    const head = git("rev-parse", "HEAD");
    git("update-ref", "refs/inplace/sessions/s1", head);
    const notes = migrateLegacyProject(dir);
    expect(notes.join(" ")).toContain("moved .inplace/ to .inspa/");
    expect(notes.join(" ")).toContain("moved 1 git ref");
    expect(readFileSync(join(dir, ".inspa", "rules.md"), "utf8")).toBe("house rules\n");
    expect(existsSync(join(dir, ".inplace"))).toBe(false);
    expect(git("for-each-ref", "--format=%(refname)")).toContain("refs/inspa/sessions/s1");
    expect(git("for-each-ref", "--format=%(refname)", "refs/inplace/")).toBe("");
    expect(migrateLegacyProject(dir)).toEqual([]);
  });

  it("leaves .inplace/ alone when .inspa/ exists", () => {
    mkdirSync(join(dir, ".inplace"));
    mkdirSync(join(dir, ".inspa"));
    expect(migrateLegacyProject(dir).join(" ")).toContain("left alone");
    expect(existsSync(join(dir, ".inplace"))).toBe(true);
  });
});

/** A project as the old CLI left it: two sessions with checkpoints, under .inplace/ and refs/inplace/ (or another earlier name's). */
async function oldProject(dotDir = ".inplace", refPrefix = "refs/inplace/") {
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "1\n");
  git("add", "-A");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "x");
  for (const name of ["first", "second"]) {
    const s = await createSession(dir, { name });
    writeFileSync(join(dir, "a.txt"), `${name}\n`);
    await checkpoint(s, { summary: `edit ${name}` });
  }
  const before = (await listSessions(dir)).map((s) => ({ id: s.id, name: s.name, steps: s.checkpoints.length }));
  // What the old CLI wrote: the old folder, the old refs, the old ref names in each session file.
  for (const line of git("for-each-ref", "--format=%(objectname) %(refname)", "refs/inspa/").split("\n")) {
    const [sha, ref] = line.split(" ") as [string, string];
    git("update-ref", ref.replace("refs/inspa/", refPrefix), sha);
    git("update-ref", "-d", ref);
  }
  renameSync(join(dir, ".inspa"), join(dir, dotDir));
  for (const n of readdirSync(join(dir, dotDir, "sessions"))) {
    const f = join(dir, dotDir, "sessions", n);
    writeFileSync(f, readFileSync(f, "utf8").split('"refs/inspa/').join(`"${refPrefix}`));
  }
  return before;
}

describe("sessions saved before the rename", () => {
  const listed = async () => (await listSessions(dir)).map((s) => ({ id: s.id, name: s.name, steps: s.checkpoints.length }));

  it("lists and loads them after the migration, the same as before, and a second run changes nothing", async () => {
    const before = await oldProject();
    expect(before).toHaveLength(2);
    migrateLegacyProject(dir);
    expect(await listed()).toEqual(before);
    for (const { id } of before) expect((await loadSession(dir, id)).ref).toBe(`refs/inspa/sessions/${id}`);
    expect(readdirSync(join(dir, ".inspa", "sessions")).map((n) => readFileSync(join(dir, ".inspa", "sessions", n), "utf8")).join("")).not.toContain("refs/inplace/");
    expect(migrateLegacyProject(dir)).toEqual([]);
    expect(await listed()).toEqual(before);
  });

  it("still loads them when a migration stopped halfway, and the next run finishes it", async () => {
    const before = await oldProject();
    // Stopped after moving the folder, before the refs: files and refs both say refs/inplace/.
    renameSync(join(dir, ".inplace"), join(dir, ".inspa"));
    expect(await listed()).toEqual(before);
    // Stopped after moving the refs, before rewriting the files: files say refs/inplace/, refs are refs/inspa/.
    migrateLegacyProject(dir);
    for (const n of readdirSync(join(dir, ".inspa", "sessions"))) {
      const f = join(dir, ".inspa", "sessions", n);
      writeFileSync(f, readFileSync(f, "utf8").split('"refs/inspa/').join('"refs/inplace/'));
    }
    expect(await listed()).toEqual(before);
    expect(rewriteLegacyPointers(join(dir, ".inspa", "sessions"))).toBe(2);
    expect(await listed()).toEqual(before);
    expect(migrateLegacyProject(dir)).toEqual([]);
  });
});

describe("a project last opened under the interim name (#1674): moved by the same code, silently", () => {
  const { dotDir, refPrefix } = INTERIM_STATE;
  const sessionFiles = () => readdirSync(join(dir, ".inspa", "sessions")).map((n) => readFileSync(join(dir, ".inspa", "sessions", n), "utf8")).join("");
  const listed = async () => (await listSessions(dir)).map((s) => ({ id: s.id, name: s.name, steps: s.checkpoints.length }));

  it("moves the folder, the refs and the session pointers without a word, and a second run changes nothing", async () => {
    const before = await oldProject(dotDir, refPrefix);
    writeFileSync(join(dir, dotDir, "rules.md"), "house rules\n");
    expect(before).toHaveLength(2);
    expect(migrateLegacyProject(dir)).toEqual([]);
    expect(existsSync(join(dir, dotDir))).toBe(false);
    expect(readFileSync(join(dir, ".inspa", "rules.md"), "utf8")).toBe("house rules\n");
    expect(git("for-each-ref", "--format=%(refname)", refPrefix)).toBe("");
    expect(await listed()).toEqual(before);
    for (const { id } of before) expect((await loadSession(dir, id)).ref).toBe(`refs/inspa/sessions/${id}`);
    expect(sessionFiles()).not.toContain(`"${refPrefix}`);
    expect(migrateLegacyProject(dir)).toEqual([]);
    expect(await listed()).toEqual(before);
  });

  it("still loads the sessions when that migration stopped halfway, and the next run finishes it", async () => {
    const before = await oldProject(dotDir, refPrefix);
    // Stopped after moving the folder, before the refs: files and refs both use the interim prefix.
    renameSync(join(dir, dotDir), join(dir, ".inspa"));
    expect(await listed()).toEqual(before);
    for (const { id } of before) expect((await loadSession(dir, id)).ref).toBe(`${refPrefix}sessions/${id}`);
    // Stopped after moving the refs, before rewriting the files: files say the interim prefix, refs are refs/inspa/.
    migrateLegacyProject(dir);
    for (const n of readdirSync(join(dir, ".inspa", "sessions"))) {
      const f = join(dir, ".inspa", "sessions", n);
      writeFileSync(f, readFileSync(f, "utf8").split('"refs/inspa/').join(`"${refPrefix}`));
    }
    expect(await listed()).toEqual(before);
    for (const { id } of before) expect((await loadSession(dir, id)).ref).toBe(`refs/inspa/sessions/${id}`);
    expect(migrateLegacyProject(dir)).toEqual([]);
    expect(sessionFiles()).not.toContain(`"${refPrefix}`);
    expect(await listed()).toEqual(before);
  });

  it("repairs the git worktrees that moved with the folder", () => {
    git("init", "-q", "-b", "main");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
    git("worktree", "add", "-q", "-b", "variant", join(dir, dotDir, "worktrees", "v1"));
    expect(migrateLegacyProject(dir)).toEqual([]);
    const listedTrees = git("worktree", "list", "--porcelain");
    expect(listedTrees).toContain(join(".inspa", "worktrees", "v1"));
    expect(listedTrees).not.toContain("prunable");
    expect(git("-C", join(dir, ".inspa", "worktrees", "v1"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("variant");
  });

  it("a project opened by Inplace, then the interim name: the newer folder wins, the Inplace one is named and left", () => {
    git("init", "-q");
    mkdirSync(join(dir, ".inplace"));
    mkdirSync(join(dir, dotDir));
    writeFileSync(join(dir, dotDir, "rules.md"), "newer\n");
    const notes = migrateLegacyProject(dir);
    expect(readFileSync(join(dir, ".inspa", "rules.md"), "utf8")).toBe("newer\n");
    expect(notes.join(" ")).toContain(".inplace/ is from before the rename and was left alone");
    expect(notes.join(" ")).not.toContain(dotDir);
  });

  it("a project never opened by an earlier version: nothing to do", () => {
    git("init", "-q");
    expect(migrateLegacyProject(dir)).toEqual([]);
    expect(existsSync(join(dir, ".inspa"))).toBe(false);
  });

  it("moves the interim settings folder silently", () => {
    mkdirSync(join(dir, ".config", INTERIM_STATE.configDirName), { recursive: true });
    writeFileSync(join(dir, ".config", INTERIM_STATE.configDirName, "credentials.json"), "{}");
    expect(migrateLegacyConfigDir({}, "darwin", dir)).toEqual([]);
    expect(readFileSync(join(dir, ".config", "inspa", "credentials.json"), "utf8")).toBe("{}");
    expect(existsSync(join(dir, ".config", INTERIM_STATE.configDirName))).toBe(false);
    expect(migrateLegacyConfigDir({}, "darwin", dir)).toEqual([]);
  });
});

describe("a project last opened as Inseam (#1674 to #1797): moved by the same code, silently", () => { // inspa-rename: keep
  const { dotDir, refPrefix, configDirName } = INSEAM_STATE; // inspa-rename: keep
  const listed = async () => (await listSessions(dir)).map((s) => ({ id: s.id, name: s.name, steps: s.checkpoints.length }));

  it("moves .inseam/, refs/inseam/* and the session pointers without a word, and a second run changes nothing", async () => { // inspa-rename: keep
    const before = await oldProject(dotDir, refPrefix);
    expect(before).toHaveLength(2);
    expect(migrateLegacyProject(dir)).toEqual([]);
    expect(existsSync(join(dir, dotDir))).toBe(false);
    expect(git("for-each-ref", "--format=%(refname)", refPrefix)).toBe("");
    expect(await listed()).toEqual(before);
    for (const { id } of before) expect((await loadSession(dir, id)).ref).toBe(`refs/inspa/sessions/${id}`);
    expect(migrateLegacyProject(dir)).toEqual([]);
  });

  it("is the newest earlier name: its folder wins over the interim one and the Inplace one", () => {
    git("init", "-q");
    mkdirSync(join(dir, ".inplace"));
    mkdirSync(join(dir, INTERIM_STATE.dotDir));
    mkdirSync(join(dir, dotDir));
    writeFileSync(join(dir, dotDir, "rules.md"), "newest\n");
    const notes = migrateLegacyProject(dir);
    expect(readFileSync(join(dir, ".inspa", "rules.md"), "utf8")).toBe("newest\n");
    expect(notes.join(" ")).toContain(".inplace/ is from before the rename and was left alone");
  });

  it("moves the Inseam settings folder silently", () => { // inspa-rename: keep
    mkdirSync(join(dir, ".config", configDirName), { recursive: true });
    writeFileSync(join(dir, ".config", configDirName, "credentials.json"), "{}");
    expect(migrateLegacyConfigDir({}, "darwin", dir)).toEqual([]);
    expect(readFileSync(join(dir, ".config", "inspa", "credentials.json"), "utf8")).toBe("{}");
    expect(existsSync(join(dir, ".config", configDirName))).toBe(false);
  });
});

describe("migrateLegacyConfigDir", () => {
  it("moves ~/.config/inplace to ~/.config/inspa when only the old one exists", () => {
    mkdirSync(join(dir, ".config", "inplace"), { recursive: true });
    writeFileSync(join(dir, ".config", "inplace", "credentials.json"), "{}");
    expect(migrateLegacyConfigDir({}, "darwin", dir).join(" ")).toContain("moved your settings");
    expect(readFileSync(join(dir, ".config", "inspa", "credentials.json"), "utf8")).toBe("{}");
    expect(migrateLegacyConfigDir({}, "darwin", dir)).toEqual([]);
  });

  it("uses an explicit INSPA_CONFIG_DIR as it is", () => {
    mkdirSync(join(dir, ".config", "inplace"), { recursive: true });
    expect(migrateLegacyConfigDir({ INSPA_CONFIG_DIR: join(dir, "x") }, "darwin", dir)).toEqual([]);
    expect(existsSync(join(dir, ".config", "inplace"))).toBe(true);
  });
});

describe("a config an older init wrote", () => {
  const OLD_VITE = `import react from "@vitejs/plugin-react";\nimport inplace from "@inplace/vite-plugin";\nexport default { plugins: [react(), inplace()] };\n`;

  it("is named by findLegacySetup, with the fix", () => {
    writeFileSync(join(dir, "vite.config.ts"), OLD_VITE);
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { inplace: { command: "npx", args: ["inplace", "mcp"] } } }));
    const found = findLegacySetup(dir);
    expect(found).toContainEqual(expect.objectContaining({ file: "vite.config.ts", found: "@inplace/vite-plugin" }));
    expect(found.find((f) => f.file === "vite.config.ts")!.fix).toContain("@inspa/vite-plugin");
    expect(found.map((f) => f.file)).toContain(".mcp.json");
  });

  it("makes `inspa init` stop with the message instead of adding a second plugin", async () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(dir, "vite.config.ts"), OLD_VITE);
    let err = "";
    expect(await run(["init", "--yes"], { out: () => {}, err: (t) => (err += t) }, dir)).toBe(1);
    expect(err).toContain("set up before Inplace was renamed Inspa");
    expect(err).toContain("vite.config.ts: @inplace/vite-plugin: import from @inspa/vite-plugin");
    expect(readFileSync(join(dir, "vite.config.ts"), "utf8")).toBe(OLD_VITE);
  });

  it("names the team config under its old name, and says which file wins when both exist", () => {
    writeFileSync(join(dir, "inplace.config.json"), "{}");
    expect(findLegacySetup(dir)).toContainEqual(expect.objectContaining({ file: "inplace.config.json", fix: expect.stringContaining("git mv inplace.config.json inspa.config.json") }));
    writeFileSync(join(dir, "inspa.config.json"), "{}");
    expect(findLegacySetup(dir).find((f) => f.file === "inplace.config.json")!.fix).toContain("inspa.config.json is used and inplace.config.json is ignored");
  });

  it("finds nothing in a project set up with the new names", () => {
    writeFileSync(join(dir, "vite.config.ts"), `import inspa from "@inspa/vite-plugin";\nexport default { plugins: [inspa()] };\n`);
    expect(findLegacySetup(dir)).toEqual([]);
  });
});
