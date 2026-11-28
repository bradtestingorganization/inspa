// The launcher's git check (#1473). Two kinds of proof:
//   - a scripted machine (platform, PATH, what each command answers): Windows, Linux and the Mac's /usr/bin stub,
//     which must never be run;
//   - fake `git` and `xcode-select` programs on a real PATH, run for real: missing, too old, the stub's exit
//     behaviour, no identity, and writing the identity for this project only.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findOnPath, gitPreflight, GitPreflightError, machineDeps, MIN_GIT_VERSION, parseGitVersion, setIdentity, startAppleInstall, type ExecResult, type PreflightDeps } from "./git-preflight.js";
import { discoverRoutes } from "./server.js";

const answer = (code: number, stdout = "", stderr = ""): ExecResult => ({ code, stdout, stderr, notFound: false });

/** A machine that exists only here: `files` are on disk, `run` answers each command line. Every command run is in `ran`. */
function machine(platform: NodeJS.Platform, PATH: string, files: string[], run: (line: string) => ExecResult | undefined) {
  const ran: string[] = [];
  const deps: PreflightDeps = {
    platform,
    env: { PATH },
    isFile: (file) => files.includes(file),
    exec: async (file, args) => {
      const line = [file, ...args].join(" ");
      ran.push(line);
      return run(line) ?? { code: null, stdout: "", stderr: "", notFound: true };
    },
  };
  return { deps, ran };
}

describe("reading the machine", () => {
  it("reads git's version line, with Apple's and Windows' suffixes", () => {
    expect(parseGitVersion("git version 2.39.5 (Apple Git-154)\n")).toMatchObject({ major: 2, minor: 39, text: "2.39.5" });
    expect(parseGitVersion("git version 2.47.0.windows.1")).toMatchObject({ major: 2, minor: 47 });
    expect(parseGitVersion("xcode-select: note: No developer tools were found")).toBeNull();
  });

  it("finds a command on PATH the way each system does", () => {
    const isFile = (f: string) => ["/opt/bin/git", "C:\\Git\\cmd\\git.EXE"].includes(f);
    expect(findOnPath("git", { platform: "linux", env: { PATH: "/usr/local/bin:/opt/bin" }, isFile })).toBe("/opt/bin/git");
    expect(findOnPath("git", { platform: "win32", env: { Path: "C:\\Windows;C:\\Git\\cmd", PATHEXT: ".COM;.EXE" }, isFile })).toBe("C:\\Git\\cmd\\git.EXE");
    expect(findOnPath("git", { platform: "linux", env: { PATH: "/bin" }, isFile })).toBeNull();
    expect(findOnPath("/opt/bin/git", { platform: "linux", env: {}, isFile })).toBe("/opt/bin/git");
  });

  it("asks for the git that hand-off needs (git switch)", () => {
    expect(MIN_GIT_VERSION).toBe("2.23");
  });
});

describe("the Mac without Apple's developer tools", () => {
  it("is told apart without ever running /usr/bin/git, and offers Install", async () => {
    const { deps, ran } = machine("darwin", "/usr/bin:/bin", ["/usr/bin/git", "/usr/bin/xcode-select"], (line) =>
      line === "/usr/bin/xcode-select -p" ? answer(2, "", "xcode-select: error: unable to get active developer directory") : undefined,
    );
    const r = await gitPreflight("/work/shop", deps);
    expect(r).toMatchObject({ ok: false, platform: "mac", git: { state: "apple-tools" }, problem: { code: "apple-tools", blocking: true, action: { kind: "apple-install", label: "Install" } } });
    expect(r.problem!.title).toBe("Inspa needs Apple's developer tools (about 1 GB)");
    expect(ran).toEqual(["/usr/bin/xcode-select -p"]);
  });

  it("does not trust a developer folder that has no git in it", async () => {
    const { deps, ran } = machine("darwin", "/usr/bin", ["/usr/bin/git", "/usr/bin/xcode-select"], (line) => (line.endsWith("-p") ? answer(0, "/Library/Developer/CommandLineTools\n") : undefined));
    expect((await gitPreflight("/work/shop", deps)).git.state).toBe("apple-tools");
    expect(ran.some((l) => l.startsWith("/usr/bin/git"))).toBe(false);
  });

  it("runs Apple's git once the tools are there, and a Homebrew git without asking xcode-select", async () => {
    const git = (line: string) => (line.endsWith("--version") ? answer(0, "git version 2.39.5 (Apple Git-154)\n") : line.includes("rev-parse") ? answer(128) : undefined);
    const apple = machine("darwin", "/usr/bin", ["/usr/bin/git", "/usr/bin/xcode-select", "/Library/Developer/CommandLineTools/usr/bin/git"], (line) =>
      line.endsWith("xcode-select -p") ? answer(0, "/Library/Developer/CommandLineTools\n") : git(line),
    );
    expect(await gitPreflight("/work/shop", apple.deps)).toMatchObject({ ok: true, git: { state: "ok", version: "2.39.5" }, identity: { state: "skipped" }, problem: null });
    const brew = machine("darwin", "/opt/homebrew/bin:/usr/bin", ["/opt/homebrew/bin/git", "/usr/bin/git", "/usr/bin/xcode-select"], git);
    expect((await gitPreflight("/work/shop", brew.deps)).ok).toBe(true);
    expect(brew.ran.some((l) => l.includes("xcode-select"))).toBe(false);
  });

  it("says to use Software Update when Apple's own git is too old", async () => {
    const { deps } = machine("darwin", "/usr/bin", ["/usr/bin/git", "/usr/bin/xcode-select", "/Library/Developer/CommandLineTools/usr/bin/git"], (line) =>
      line.endsWith("-p") ? answer(0, "/Library/Developer/CommandLineTools\n") : line.endsWith("--version") ? answer(0, "git version 2.20.1 (Apple Git-117)") : undefined,
    );
    const r = await gitPreflight("/work/shop", deps);
    expect(r).toMatchObject({ git: { state: "too-old", version: "2.20.1" }, problem: { action: { kind: "recheck" } } });
    expect(r.problem!.message).toContain("Software Update");
  });

  it("says the license is waiting when that is why git will not run", async () => {
    const { deps } = machine("darwin", "/opt/bin", ["/opt/bin/git"], (line) => (line.endsWith("--version") ? answer(69, "", "You have not agreed to the Xcode license agreements. Please run 'sudo xcodebuild -license'") : undefined));
    const r = await gitPreflight("/work/shop", deps);
    expect(r).toMatchObject({ git: { state: "broken" }, problem: { code: "broken", action: { kind: "recheck" } } });
    expect(r.problem!.message).toContain("accept the license");
    expect(r.problem!.message).not.toContain("sudo");
  });

  it("starts Apple's installer only on a Mac, and says so when Apple refuses", async () => {
    const mac = machine("darwin", "/usr/bin", ["/usr/bin/xcode-select"], () => answer(0, "", "xcode-select: note: install requested for command line developer tools"));
    expect(await startAppleInstall(mac.deps)).toMatchObject({ started: true });
    expect(mac.ran).toEqual(["/usr/bin/xcode-select --install"]);
    const already = machine("darwin", "/usr/bin", ["/usr/bin/xcode-select"], () => answer(1, "", "xcode-select: error: command line tools are already installed, use \"Software Update\""));
    expect(await startAppleInstall(already.deps)).toMatchObject({ started: false, message: expect.stringContaining("already installed") });
    const failed = machine("darwin", "/usr/bin", [], () => undefined);
    await expect(startAppleInstall(failed.deps)).rejects.toThrow(/installer didn't start/);
    const windows = machine("win32", "C:\\Windows", [], () => undefined);
    await expect(startAppleInstall(windows.deps)).rejects.toMatchObject({ status: 400 });
    expect(windows.ran).toEqual([]);
  });
});

describe("Windows and Linux", () => {
  it("links the Git for Windows installer when there is no git", async () => {
    const { deps, ran } = machine("win32", "C:\\Windows\\system32", [], () => undefined);
    const r = await gitPreflight("C:\\work\\shop", deps);
    expect(r).toMatchObject({ ok: false, platform: "windows", git: { state: "missing" }, problem: { code: "missing", action: { kind: "link", url: "https://git-scm.com/download/win" } } });
    expect(r.problem!.message).toContain("Git for Windows");
    expect(ran).toEqual([]);
  });

  it("passes a working Git for Windows, and links the installer for an old one", async () => {
    const files = ["C:\\Program Files\\Git\\cmd\\git.EXE"];
    const env = "C:\\Windows;C:\\Program Files\\Git\\cmd";
    const fine = machine("win32", env, files, (line) => (line.endsWith("--version") ? answer(0, "git version 2.47.0.windows.1") : answer(128)));
    expect(await gitPreflight("C:\\work\\shop", fine.deps)).toMatchObject({ ok: true, git: { version: "2.47.0" } });
    const old = machine("win32", env, files, (line) => (line.endsWith("--version") ? answer(0, "git version 2.19.1.windows.1") : answer(128)));
    expect(await gitPreflight("C:\\work\\shop", old.deps)).toMatchObject({ git: { state: "too-old" }, problem: { action: { kind: "link", url: "https://git-scm.com/download/win" } } });
  });

  it("points Linux at its package manager", async () => {
    const { deps } = machine("linux", "/usr/bin", [], () => undefined);
    const r = await gitPreflight("/work/shop", deps);
    expect(r).toMatchObject({ platform: "linux", git: { state: "missing" }, problem: { action: { kind: "link" } } });
    expect(r.problem!.message).toContain("package manager");
  });
});

// Real programs on a real PATH. The fakes are shell scripts, so not on Windows.
describe.skipIf(process.platform === "win32")("fake git on PATH, run for real", () => {
  let tmp = "";
  let bin = "";
  let repo = "";
  let plain = "";
  let realGit = "";
  let deps: PreflightDeps;

  const script = (name: string, body: string) => {
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  const noGit = () => rmSync(path.join(bin, "git"), { force: true });
  const healthyGit = () => script("git", `exec "${realGit}" "$@"`);
  const local = (key: string) => {
    try {
      return execFileSync(realGit, ["-C", repo, "config", "--local", "--get", key], { encoding: "utf8", env: deps.env as NodeJS.ProcessEnv }).trim();
    } catch {
      return null;
    }
  };

  beforeAll(() => {
    realGit = findOnPath("git", machineDeps())!;
    tmp = mkdtempSync(path.join(tmpdir(), "inspa-git-preflight-"));
    bin = path.join(tmp, "bin");
    repo = path.join(tmp, "shop");
    plain = path.join(tmp, "notes");
    for (const dir of [bin, repo, plain]) mkdirSync(dir);
    // The only PATH is the fakes' folder, and git's own config files are this test's: nothing of the real user is read or written.
    deps = machineDeps({ PATH: bin, HOME: tmp, GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" }, "darwin");
    execFileSync(realGit, ["init", "-q", repo], { env: deps.env as NodeJS.ProcessEnv });
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it("no git, and no way to get Apple's tools: missing, with the download page", async () => {
    noGit();
    expect(await gitPreflight(repo, deps)).toMatchObject({ ok: false, git: { state: "missing" }, problem: { action: { kind: "link", url: "https://git-scm.com/download/mac" } } });
  });

  it("a git that answers the way Apple's stub does: Install, which runs xcode-select --install and nothing else", async () => {
    script("git", `echo "xcode-select: note: No developer tools were found, requesting install." >&2\nexit 1`);
    script("xcode-select", `if [ "$1" = "--install" ]; then echo asked >> "${tmp}/install-asked"; exit 0; fi\necho "xcode-select: error: unable to get active developer directory" >&2\nexit 2`);
    expect(await gitPreflight(repo, deps)).toMatchObject({ ok: false, git: { state: "apple-tools" }, problem: { action: { kind: "apple-install" } } });
    expect(existsSync(path.join(tmp, "install-asked"))).toBe(false); // checking never starts the installer
    expect(await startAppleInstall(deps)).toMatchObject({ started: true });
    expect(readFileSync(path.join(tmp, "install-asked"), "utf8")).toBe("asked\n");
    // No git at all on this Mac is the same fix.
    noGit();
    expect((await gitPreflight(repo, deps)).git.state).toBe("apple-tools");
    rmSync(path.join(bin, "xcode-select"));
  });

  it("a git that is too old says which version it found", async () => {
    script("git", `echo "git version 2.20.1"`);
    const r = await gitPreflight(repo, deps);
    expect(r).toMatchObject({ ok: false, git: { state: "too-old", version: "2.20.1", minVersion: "2.23" }, problem: { code: "too-old" } });
    expect(r.problem!.title).toContain("2.20.1");
  });

  it("a git that crashes is reported with its own words", async () => {
    script("git", `echo "dyld: Library not loaded" >&2\nexit 134`);
    const r = await gitPreflight(repo, deps);
    expect(r).toMatchObject({ git: { state: "broken" }, problem: { code: "broken" } });
    expect(r.problem!.message).toContain("dyld: Library not loaded");
  });

  it("a healthy git with no name and email offers to set them without blocking, in a repository only", async () => {
    healthyGit();
    // Reported, but it does not stop the project from opening: only a commit needs it.
    expect(await gitPreflight(repo, deps)).toMatchObject({ ok: true, git: { state: "ok" }, identity: { state: "missing", name: null, email: null, inRepo: true }, problem: { code: "identity", blocking: false, action: { kind: "identity" } } });
    expect(await gitPreflight(plain, deps)).toMatchObject({ ok: true, identity: { state: "skipped", inRepo: false }, problem: null });
  });

  it("refuses values git could not keep, and a scope nobody chose", async () => {
    healthyGit();
    const bad = (over: object) => setIdentity({ folder: repo, name: "Dana Lee", email: "dana@example.com", scope: "project", ...over }, deps);
    await expect(bad({ name: "  " })).rejects.toThrow("Type your name.");
    await expect(bad({ email: "dana" })).rejects.toThrow(/doesn't look like an email/);
    await expect(bad({ name: "--global" })).rejects.toBeInstanceOf(GitPreflightError);
    await expect(bad({ scope: undefined })).rejects.toMatchObject({ status: 400 });
    await expect(bad({ folder: plain })).rejects.toMatchObject({ status: 409 });
    expect(local("user.name")).toBeNull();
    expect(existsSync(path.join(tmp, "gitconfig"))).toBe(false);
  });

  it("saves the identity for this project only, and for the computer only when that is the scope", async () => {
    healthyGit();
    const r = await setIdentity({ folder: repo, name: " Dana Lee ", email: "dana@example.com", scope: "project" }, deps);
    expect(r).toMatchObject({ ok: true, identity: { state: "ok", name: "Dana Lee", email: "dana@example.com" }, problem: null });
    expect(local("user.name")).toBe("Dana Lee");
    expect(existsSync(path.join(tmp, "gitconfig"))).toBe(false); // the user's own config was not touched

    await setIdentity({ folder: plain, name: "Dana Lee", email: "dana@example.com", scope: "computer" }, deps);
    expect(readFileSync(path.join(tmp, "gitconfig"), "utf8")).toContain("dana@example.com");
  });
});

describe("the routes", () => {
  it("are found in routes/ by the launcher server", async () => {
    const paths = (await discoverRoutes()).map((r) => `${r.method} ${r.path}`);
    for (const p of ["POST /api/launcher/git/check", "POST /api/launcher/git/identity", "POST /api/launcher/git/apple-tools"]) expect(paths).toContain(p);
  });
});
