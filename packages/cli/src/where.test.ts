import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspaCommand } from "@inspa/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { checkInspaCommand } from "./doctor.js";
import { commandFor, ownBin, runWhere, whereInspa, type WhereDeps } from "./where.js";

/** A fake file system: `files` are the executables that exist; `links` maps a path to its real path. */
function deps(
  over: Partial<WhereDeps> & {
    files?: string[];
    links?: Record<string, string>;
  } = {},
): WhereDeps {
  const files = new Set(over.files ?? []);
  return {
    env: over.env ?? { PATH: "/usr/bin:/bin" },
    platform: over.platform ?? "linux",
    cwd: over.cwd ?? "/work/app",
    isExecutable: (f) => files.has(f),
    realpath: (f) => over.links?.[f] ?? f,
  };
}

function capture(argv: string[], d: WhereDeps) {
  let out = "";
  let err = "";
  const code = runWhere(argv, { out: (t) => (out += t), err: (t) => (err += t) }, d.cwd, d);
  return { code, out, err };
}

describe("inspa where (ON-7b, #1671)", () => {
  it("shim: inspa on PATH (the desktop app's symlink) answers shim with its real target", () => {
    const d = deps({
      env: { PATH: "/usr/bin:/usr/local/bin" },
      files: ["/usr/local/bin/inspa", "/work/app/node_modules/.bin/inspa"],
      links: {
        "/usr/local/bin/inspa": "/Applications/inspa.app/Contents/Resources/cli/bin/inspa.js",
      },
    });
    expect(whereInspa(d)).toEqual({
      how: "shim",
      path: "/usr/local/bin/inspa",
      target: "/Applications/inspa.app/Contents/Resources/cli/bin/inspa.js",
    });
    const r = capture([], d);
    expect(r.code).toBe(0);
    expect(r.out).toBe("shim /usr/local/bin/inspa -> /Applications/inspa.app/Contents/Resources/cli/bin/inspa.js\nRun it as: inspa\n");
    const json = JSON.parse(capture(["--json"], d).out);
    expect(json).toMatchObject({
      how: "shim",
      path: "/usr/local/bin/inspa",
      command: "inspa",
    });
  });

  it("shim on Windows: a .cmd in a PATH folder, found through PATHEXT", () => {
    const d = deps({
      platform: "win32",
      cwd: "C:\\work\\app",
      env: {
        Path: "C:\\Windows;C:\\Users\\me\\AppData\\Local\\inspa\\bin",
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
      },
      files: ["C:\\Users\\me\\AppData\\Local\\inspa\\bin\\inspa.cmd"],
    });
    expect(whereInspa(d)).toMatchObject({
      how: "shim",
      path: "C:\\Users\\me\\AppData\\Local\\inspa\\bin\\inspa.cmd",
    });
  });

  it("npx: not on PATH, but in the project's node_modules/.bin (a parent folder's counts too)", () => {
    const d = deps({
      cwd: "/work/app/src",
      files: ["/work/app/node_modules/.bin/inspa"],
    });
    expect(whereInspa(d)).toEqual({
      how: "npx",
      path: "/work/app/node_modules/.bin/inspa",
      target: "/work/app/node_modules/.bin/inspa",
    });
    const r = capture([], d);
    expect(r.code).toBe(0);
    // npx only works inside this project, so the line to run is the one that works from any folder.
    expect(r.out).toContain(`npx /work/app/node_modules/.bin/inspa\nRun it as: ${commandFor({ how: "none" })}\n`);
    expect(commandFor(whereInspa(d), "mcp")).toBe(`${commandFor({ how: "none" })} mcp`);
  });

  it("a node_modules/.bin on PATH (npm run) is not a shim", () => {
    const d = deps({
      env: { PATH: "/work/app/node_modules/.bin:/usr/bin" },
      files: ["/work/app/node_modules/.bin/inspa"],
    });
    expect(whereInspa(d).how).toBe("npx");
  });

  it("none: says so, exits 1, and gives the line that runs this CLI and how to install the command", () => {
    const d = deps();
    expect(whereInspa(d)).toEqual({ how: "none" });
    const r = capture([], d);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^none\n/);
    expect(r.out).toContain(`Run it as: ${commandFor({ how: "none" })}`);
    expect(r.out).toContain("Install the inspa command");
    expect(JSON.parse(capture(["--json"], d).out)).toEqual({
      how: "none",
      command: commandFor({ how: "none" }),
    });
  });

  it("rejects unknown options and prints help", () => {
    expect(capture(["--nope"], deps()).code).toBe(1);
    const h = capture(["--help"], deps());
    expect(h.code).toBe(0);
    expect(h.out).toContain("Usage: inspa where [--json]");
  });

  it("commandFor quotes a Node or bin path with spaces", () => {
    expect(commandFor({ how: "none" }, "mcp", "/Applications/inspa app/bin/inspa.js", "/usr/bin/node")).toBe(
      '/usr/bin/node "/Applications/inspa app/bin/inspa.js" mcp',
    );
    expect(commandFor({ how: "shim", path: "/x/inspa", target: "/x/inspa" }, "mcp")).toBe("inspa mcp");
  });

  it("commandFor is the ON-7 helper's line (#1609): the same text .mcp.json and Settings › Connections get", () => {
    const bin = "/opt/inspa/bin/inspa.js";
    expect(commandFor({ how: "shim", path: "/x/inspa", target: bin }, "check --base HEAD")).toBe(inspaCommand("check --base HEAD"));
    expect(commandFor({ how: "none" }, "mcp", bin, "/usr/bin/node")).toBe(inspaCommand("mcp", { kind: "node", node: "/usr/bin/node", bin }));
  });
});

describe("inspa doctor: the command line (ON-7b)", () => {
  it("✓ when on PATH", () => {
    const line = checkInspaCommand(deps({ files: ["/usr/bin/inspa"] }));
    expect(line).toMatchObject({
      id: "command",
      ok: true,
      message: "The inspa command is on PATH (/usr/bin/inspa).",
    });
  });

  it("a warning with the install step and today's line when it isn't", () => {
    const line = checkInspaCommand(deps());
    expect(line).toMatchObject({
      id: "command",
      ok: false,
      severity: "warning",
      message: "The inspa command isn't on PATH.",
    });
    expect(line.fix).toContain("Install the inspa command");
    expect(line.fix).toContain(commandFor({ how: "none" }));
    expect(checkInspaCommand(deps({ files: ["/work/app/node_modules/.bin/inspa"] })).message).toContain("through npx in this project only");
  });
});

// The CLI e2e: the bundled entry run through a symlink, from a temp folder, as the desktop shim runs it.
describe.skipIf(process.platform === "win32")("the bin through a symlink (the shim's target)", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "inspa-shim-")));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const bin = ownBin();
  const built = existsSync(fileURLToPath(new URL("../dist/index.js", import.meta.url)));

  it.skipIf(!built)("runs from any folder, finds its own files by real path, and `where` answers shim", () => {
    const shimDir = join(dir, "bin");
    const cwd = join(dir, "somewhere", "else");
    mkdirSync(shimDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    symlinkSync(bin, join(shimDir, "inspa"));
    // A second hop, like /usr/local/bin/inspa -> ~/.local/share/... -> the app's bin.
    const hop = join(dir, "hop");
    symlinkSync(join(shimDir, "inspa"), hop);
    const env = {
      ...process.env,
      PATH: `${shimDir}:${process.env.PATH ?? ""}`,
      NO_COLOR: "1",
    };
    for (const flags of [[], ["--preserve-symlinks-main"]]) {
      const v = spawnSync(process.execPath, [...flags, hop, "--version"], {
        cwd,
        env,
        encoding: "utf8",
      });
      expect(v.stderr).not.toContain("not built yet");
      expect(v.status).toBe(0);
      expect(v.stdout).toMatch(/^\d+\.\d+\.\d+/);
    }
    const w = spawnSync(process.execPath, [join(shimDir, "inspa"), "where", "--json"], { cwd, env, encoding: "utf8" });
    expect(w.status).toBe(0);
    expect(JSON.parse(w.stdout)).toEqual({
      how: "shim",
      path: join(shimDir, "inspa"),
      target: bin,
      command: "inspa",
    });
  });

  it.skipIf(!built)("runs as an executable symlink on PATH, the way a shell starts it", () => {
    const shimDir = join(dir, "bin2");
    mkdirSync(shimDir, { recursive: true });
    symlinkSync(bin, join(shimDir, "inspa"));
    chmodSync(bin, 0o755);
    const script = join(dir, "run.sh");
    writeFileSync(script, "#!/bin/sh\ncd /\nexec inspa where\n");
    const r = spawnSync("/bin/sh", [script], {
      env: { ...process.env, PATH: `${shimDir}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`shim ${join(shimDir, "inspa")} -> ${bin}`);
  });
});
