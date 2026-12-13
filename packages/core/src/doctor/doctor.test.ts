import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLAUDE_SDK,
  CODEX_SDK,
  CURSOR_INSTALL_HINT,
  CURSOR_SIGN_IN_FIX,
  cursorSignInStatus,
  OPENAI_SDK,
  OPENAI_SIGN_IN_FIX,
  openaiSignInStatus,
  checkAgent,
  checkAgents,
  checkScreenshotBrowser,
  checkSignIn,
  claudeSignInStatus,
  SIGN_IN_FIX,
  checkGh,
  checkGit,
  checkNode,
  checkVitePlugin,
  hasHardFailure,
  nodeDoctorDeps,
  nodeVersionOk,
  runChecks,
  type DoctorDeps,
  type ExecResult,
} from "../index.js";

const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr = "nope"): ExecResult => ({ code: 1, stdout: "", stderr });

const CONFIG = `import react from "@vitejs/plugin-react";
import inspa from "@inspa/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), inspa()],
});
`;

interface FakeOpts {
  node?: string;
  platform?: string;
  env?: Record<string, string | undefined>;
  commands?: Record<string, ExecResult | null>;
  files?: Record<string, string>;
  packages?: Record<string, string[]>;
}

function fakeDeps(o: FakeOpts = {}) {
  const calls: { cmd: string; args: string[]; cwd: string }[] = [];
  const reads: string[] = [];
  const resolves: string[] = [];
  const commands: Record<string, ExecResult | null> = {
    "git rev-parse --show-toplevel": ok("/work/app\n"),
    "gh --version": ok("gh version 2.60.0"),
    "gh auth token": ok(),
    ...o.commands,
  };
  const deps: DoctorDeps = {
    nodeVersion: o.node ?? "22.12.0",
    ...(o.platform ? { platform: o.platform } : {}),
    env: o.env ?? {},
    exec(cmd, args, cwd) {
      calls.push({ cmd, args, cwd });
      const key = [cmd, ...args].join(" ");
      return key in commands ? (commands[key] ?? null) : null;
    },
    readFile(path) {
      reads.push(path);
      return o.files?.[path];
    },
    resolvePackage(name, fromDir) {
      resolves.push(fromDir);
      return (o.packages?.[fromDir] ?? []).includes(name);
    },
  };
  return { deps, calls, reads, resolves };
}

describe("nodeVersionOk / checkNode", () => {
  it.each([
    ["20.19.0", true],
    ["v20.19.5", true],
    ["20.18.3", false],
    ["21.7.0", false],
    ["22.11.0", false],
    ["22.12.0", true],
    ["24.1.0", true],
    ["18.20.0", false],
    ["garbage", false],
  ])("%s → %s", (v, expected) => {
    expect(nodeVersionOk(v)).toBe(expected);
  });

  it("passes on a supported Node", () => {
    expect(checkNode(fakeDeps({ node: "22.12.0" }).deps)).toEqual({ id: "node", ok: true, message: "Node 22.12.0" });
  });

  it("hard-fails on an old Node with a fix", () => {
    const r = checkNode(fakeDeps({ node: "v18.19.0" }).deps);
    expect(r).toMatchObject({ id: "node", ok: false, severity: "error" });
    expect(r.message).toContain("18.19.0");
    expect(r.fix).toContain("nodejs.org");
  });
});

describe("checkGit", () => {
  it("passes inside a repo and runs git in cwd", () => {
    const f = fakeDeps();
    expect(checkGit("/work/app", f.deps)).toEqual({ id: "git", ok: true, message: "git repository at /work/app" });
    expect(f.calls).toEqual([{ cmd: "git", args: ["rev-parse", "--show-toplevel"], cwd: "/work/app" }]);
  });

  it("fails outside a repo", () => {
    const r = checkGit("/tmp", fakeDeps({ commands: { "git rev-parse --show-toplevel": fail("not a git repository") } }).deps);
    expect(r).toMatchObject({ ok: false, severity: "error" });
    expect(r.message).toContain("not inside a git repository");
    expect(r.fix).toContain("git init");
  });

  it("fails when git is not installed", () => {
    const r = checkGit("/work/app", fakeDeps({ commands: { "git rev-parse --show-toplevel": null } }).deps);
    expect(r).toMatchObject({ ok: false, severity: "error" });
    expect(r.message).toContain("git is not installed");
  });
});

describe("checkVitePlugin", () => {
  it("passes when vite.config.ts imports and calls the plugin", () => {
    const f = fakeDeps({ files: { "/work/app/vite.config.ts": CONFIG } });
    expect(checkVitePlugin("/work/app", f.deps)).toEqual({
      id: "vite-plugin",
      ok: true,
      message: "vite.config.ts uses the Inspa plugin",
    });
  });

  it("finds a .mjs config, trying the other names first", () => {
    const f = fakeDeps({ files: { "/work/app/vite.config.mjs": CONFIG } });
    expect(checkVitePlugin("/work/app", f.deps).ok).toBe(true);
    expect(f.reads).toEqual(["/work/app/vite.config.ts", "/work/app/vite.config.mts", "/work/app/vite.config.js", "/work/app/vite.config.mjs"]);
  });

  it("accepts a renamed default import", () => {
    const src = `import stamp from '@inspa/vite-plugin'\nexport default { plugins: [stamp({})] }`;
    expect(checkVitePlugin("/a", fakeDeps({ files: { "/a/vite.config.js": src } }).deps).ok).toBe(true);
  });

  it("fails when the plugin is imported but never called", () => {
    const src = `import inspa from "@inspa/vite-plugin";\nexport default { plugins: [] };`;
    const r = checkVitePlugin("/a", fakeDeps({ files: { "/a/vite.config.ts": src } }).deps);
    expect(r).toMatchObject({ ok: false, severity: "error" });
  });

  it("fails with the one-line fix when the config lacks the plugin", () => {
    const src = `import react from "@vitejs/plugin-react";\nexport default { plugins: [react()] };`;
    const r = checkVitePlugin("/a", fakeDeps({ files: { "/a/vite.config.ts": src } }).deps);
    expect(r).toMatchObject({ id: "vite-plugin", ok: false, severity: "error" });
    expect(r.message).toContain("vite.config.ts does not use the Inspa Vite plugin");
    expect(r.fix).toContain('import inspa from "@inspa/vite-plugin"');
    expect(r.fix).toContain("inspa()");
  });

  it("uses the injected plugin install command in the fix, defaulting to the npm name (#684)", () => {
    const src = `export default { plugins: [] };`;
    const files = { "/a/vite.config.ts": src };
    expect(checkVitePlugin("/a", fakeDeps({ files }).deps).fix).toMatch(/^npm install -D @inspa\/vite-plugin, then/);
    const local = { ...fakeDeps({ files }).deps, pluginInstallCommand: "npm install -D /src/inspa/packages/vite-plugin" };
    const fix = checkVitePlugin("/a", local).fix ?? "";
    expect(fix).toMatch(/^npm install -D \/src\/inspa\/packages\/vite-plugin, then/);
    expect(fix).not.toContain("npm install -D @inspa/vite-plugin");
  });

  it("fails when there is no vite config", () => {
    const r = checkVitePlugin("/tmp", fakeDeps().deps);
    expect(r).toMatchObject({ ok: false, severity: "error" });
    expect(r.message).toContain("No vite.config or next.config file in /tmp");
  });

  describe("in a Next.js app (#1172)", () => {
    const NEXT_MJS = `import withInspa from "@inspa/next";\nexport default withInspa({ reactStrictMode: true });\n`;

    it("passes when next.config.mjs wraps its config in withInspa", () => {
      const f = fakeDeps({ files: { "/a/next.config.mjs": NEXT_MJS } });
      expect(checkVitePlugin("/a", f.deps)).toEqual({ id: "vite-plugin", ok: true, message: "next.config.mjs uses withInspa" });
    });

    it("passes when next.config.ts requires @inspa/next and calls it", () => {
      const src = `const withInspa = require("@inspa/next");\nmodule.exports = withInspa({});\n`;
      expect(checkVitePlugin("/a", fakeDeps({ files: { "/a/next.config.ts": src } }).deps)).toMatchObject({
        ok: true,
        message: "next.config.ts uses withInspa",
      });
    });

    it("accepts an inline require and a renamed import", () => {
      const inline = `module.exports = require('@inspa/next')({ images: {} });`;
      expect(checkVitePlugin("/a", fakeDeps({ files: { "/a/next.config.js": inline } }).deps).ok).toBe(true);
      const renamed = `import stamp from '@inspa/next'\nexport default stamp((phase) => ({}))`;
      expect(checkVitePlugin("/a", fakeDeps({ files: { "/a/next.config.cjs": renamed } }).deps).ok).toBe(true);
    });

    it("fails when withInspa is required but never called", () => {
      const src = `const withInspa = require("@inspa/next");\nmodule.exports = {};\n`;
      expect(checkVitePlugin("/a", fakeDeps({ files: { "/a/next.config.js": src } }).deps)).toMatchObject({ ok: false, severity: "error" });
    });

    it("fails with the 3-line setup as the fix when next.config does not use withInspa", () => {
      const src = `/** @type {import('next').NextConfig} */\nexport default { reactStrictMode: true };\n`;
      const r = checkVitePlugin("/a", fakeDeps({ files: { "/a/next.config.mjs": src } }).deps);
      expect(r).toMatchObject({ id: "vite-plugin", ok: false, severity: "error" });
      expect(r.message).toContain("next.config.mjs does not use withInspa from @inspa/next");
      expect(r.message).not.toContain("vite.config");
      expect(r.fix).toContain("inspa init");
      expect(r.fix).toContain("npm install -D @inspa/next");
      expect(r.fix).toContain('import withInspa from "@inspa/next"');
      expect(r.fix).toContain("export default withInspa({");
    });

    it("checks the vite.config when both exist (Vite wins, as in detectFramework)", () => {
      const lacking = `export default { plugins: [] };`;
      const f = fakeDeps({ files: { "/a/vite.config.ts": lacking, "/a/next.config.mjs": NEXT_MJS } });
      const r = checkVitePlugin("/a", f.deps);
      expect(r).toMatchObject({ ok: false });
      expect(r.message).toContain("vite.config.ts does not use the Inspa Vite plugin");
      expect(f.reads.some((p) => p.includes("next.config"))).toBe(false);
    });

    it("tries the Next config names in detectFramework's order after all vite names", () => {
      const f = fakeDeps({ files: { "/a/next.config.ts": NEXT_MJS } });
      checkVitePlugin("/a", f.deps);
      expect(f.reads.slice(-3)).toEqual(["/a/next.config.js", "/a/next.config.mjs", "/a/next.config.ts"]);
    });

    it("names both frameworks when neither config exists", () => {
      const r = checkVitePlugin("/a", fakeDeps().deps);
      expect(r.message).toBe("No vite.config or next.config file in /a. Inspa works with React apps built with Vite or Next.js.");
      expect(r.fix).toContain("vite.config.ts or next.config.mjs");
    });
  });

  it("uses Windows paths on win32", () => {
    const f = fakeDeps({ platform: "win32", files: { "C:\\Users\\dee\\app\\vite.config.ts": CONFIG } });
    expect(checkVitePlugin("C:\\Users\\dee\\app", f.deps).ok).toBe(true);
    expect(f.reads).toEqual(["C:\\Users\\dee\\app\\vite.config.ts"]);
  });

  it("reports a missing config in a Windows folder", () => {
    const r = checkVitePlugin("C:\\Users\\dee\\Desktop", fakeDeps({ platform: "win32" }).deps);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("C:\\Users\\dee\\Desktop");
  });
});

describe("checkGh", () => {
  it("passes when gh is installed and logged in", () => {
    expect(checkGh("/a", fakeDeps().deps)).toEqual({ id: "gh", ok: true, message: "GitHub CLI (gh) is logged in" });
  });

  it("warns (not fails) when gh is missing", () => {
    const r = checkGh("/a", fakeDeps({ commands: { "gh --version": null } }).deps);
    expect(r).toMatchObject({ id: "gh", ok: false, severity: "warning" });
    expect(r.message).toContain("not installed");
    expect(r.fix).toContain("cli.github.com");
    // The words match what hand-off does without gh (#1454): push with git, open the new-PR page.
    expect(r.message).toContain("pushes the branch with git");
    expect(r.message).toContain("page for a new pull request");
  });

  it("warns when gh is not logged in", () => {
    const r = checkGh("/a", fakeDeps({ commands: { "gh auth token": fail("You are not logged into any GitHub hosts") } }).deps);
    expect(r).toMatchObject({ ok: false, severity: "warning" });
    expect(r.fix).toBe("Run `gh auth login`.");
  });
});

describe("checkAgent", () => {
  it("defaults to claude and passes when the SDK resolves from cwd", () => {
    const f = fakeDeps({ packages: { "/a": [CLAUDE_SDK] } });
    expect(checkAgent("/a", f.deps)).toMatchObject({ id: "agent", ok: true });
    expect(checkAgent("/a", f.deps).message).toContain("claude");
  });

  it("also looks in extra module dirs (where Inspa is installed)", () => {
    const f = fakeDeps({ packages: { "/global/inspa": [CLAUDE_SDK] } });
    expect(checkAgent("/a", f.deps, ["/global/inspa"]).ok).toBe(true);
  });

  it("finds the SDK from a Windows path", () => {
    const f = fakeDeps({ platform: "win32", packages: { "C:\\work\\app": [CLAUDE_SDK] } });
    expect(checkAgent("C:\\work\\app", f.deps).ok).toBe(true);
  });

  it("fails for claude when the SDK is missing", () => {
    const r = checkAgent("/a", fakeDeps({ env: { INSPA_AGENT: " Claude " } }).deps);
    expect(r).toMatchObject({ ok: false, severity: "error" });
    expect(r.message).toContain("ships with Inspa");
    expect(r.fix).toContain("Reinstall Inspa");
    expect(r.fix).not.toMatch(/npm ci/); // #1390
  });

  it("passes for the fake agent without looking for the SDK", () => {
    const f = fakeDeps({ env: { INSPA_AGENT: "fake" } });
    expect(checkAgent("/a", f.deps)).toMatchObject({ ok: true });
    expect(f.resolves).toEqual([]);
  });

  it("checks the Codex SDK for the openai agent (#530)", () => {
    expect(CODEX_SDK).toBe(OPENAI_SDK);
    const okr = checkAgent("/a", fakeDeps({ env: { INSPA_AGENT: "openai" }, packages: { "/a": [CODEX_SDK] } }).deps);
    expect(okr).toMatchObject({ ok: true });
    expect(okr.message).toContain("OpenAI Codex");
    const missing = checkAgent("/a", fakeDeps({ env: { INSPA_AGENT: "openai" }, packages: { "/a": [CLAUDE_SDK] } }).deps);
    expect(missing).toMatchObject({ ok: false, severity: "error" });
    expect(missing.message).toContain(CODEX_SDK);
  });

  it("fails on an unknown agent name", () => {
    const r = checkAgent("/a", fakeDeps({ env: { INSPA_AGENT: "gpt" } }).deps);
    expect(r).toMatchObject({ ok: false, severity: "error" });
    expect(r.message).toContain('"gpt"');
    expect(r.fix).toContain("claude, fake");
    expect(r.fix).toContain("cursor");
  });

  it("finds the Cursor CLI on PATH for the cursor agent, without looking for an SDK (#884)", () => {
    const f = fakeDeps({ env: { INSPA_AGENT: "cursor" }, commands: { "cursor-agent --version": ok("2026.10.01") } });
    const r = checkAgent("/a", f.deps);
    expect(r).toMatchObject({ id: "agent", ok: true });
    expect(r.message).toContain("cursor-agent");
    expect(f.resolves).toEqual([]);
  });

  it("falls back to the `agent` binary, and honours INSPA_CURSOR_BIN (#884)", () => {
    const f = fakeDeps({ env: { INSPA_AGENT: "cursor" }, commands: { "agent --version": ok("1.0") } });
    expect(checkAgent("/a", f.deps).message).toContain("`agent`");
    expect(f.calls.map((c) => c.cmd)).toEqual(["cursor-agent", "agent"]);
    const custom = fakeDeps({
      env: { INSPA_AGENT: "cursor", INSPA_CURSOR_BIN: "/opt/cursor/bin/ca" },
      commands: { "cursor-agent --version": ok(), "/opt/cursor/bin/ca --version": ok() },
    });
    expect(checkAgent("/a", custom.deps).message).toContain("/opt/cursor/bin/ca");
    expect(custom.calls.map((c) => c.cmd)).toEqual(["/opt/cursor/bin/ca"]);
  });

  it("fails with the install hint when the Cursor CLI is missing (#884)", () => {
    const r = checkAgent("/a", fakeDeps({ env: { INSPA_AGENT: "Cursor" } }).deps);
    expect(r).toMatchObject({ ok: false, severity: "error", fix: CURSOR_INSTALL_HINT });
    expect(r.message).toContain("cursor-agent or agent");
  });
});

describe("runChecks", () => {
  it("returns every check in order, all passing in a healthy project", () => {
    const f = fakeDeps({
      env: { ANTHROPIC_API_KEY: "sk-test" },
      files: { "/work/app/vite.config.ts": CONFIG },
      packages: { "/work/app": [CLAUDE_SDK] },
    });
    const results = runChecks("/work/app", f.deps);
    expect(results.map((r) => r.id)).toEqual(["node", "git", "vite-plugin", "gh", "agent", "signin"]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(hasHardFailure(results)).toBe(false);
  });

  it("treats gh problems as warnings only", () => {
    const f = fakeDeps({
      env: { INSPA_AGENT: "fake" },
      files: { "/work/app/vite.config.ts": CONFIG },
      commands: { "gh --version": null },
    });
    const results = runChecks("/work/app", f.deps);
    expect(results.filter((r) => !r.ok).map((r) => r.id)).toEqual(["gh"]);
    expect(hasHardFailure(results)).toBe(false);
  });

  it("reports hard failures outside a repo", () => {
    const f = fakeDeps({ env: { INSPA_AGENT: "fake" }, commands: { "git rev-parse --show-toplevel": fail() } });
    const results = runChecks("/tmp", f.deps);
    expect(results.filter((r) => !r.ok).map((r) => r.id)).toEqual(["git", "vite-plugin"]);
    expect(hasHardFailure(results)).toBe(true);
  });
});

describe("nodeDoctorDeps (filesystem only)", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("reads files and finds packages by walking up node_modules", async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-doctor-"));
    const nested = join(dir, "a", "b");
    await mkdir(nested, { recursive: true });
    await mkdir(join(dir, "node_modules", "@scope", "pkg"), { recursive: true });
    await writeFile(join(dir, "node_modules", "@scope", "pkg", "package.json"), "{}");
    await writeFile(join(dir, "vite.config.ts"), CONFIG);
    const deps = nodeDoctorDeps();
    expect(deps.readFile(join(dir, "vite.config.ts"))).toBe(CONFIG);
    expect(deps.readFile(join(dir, "missing.ts"))).toBeUndefined();
    expect(deps.resolvePackage("@scope/pkg", nested)).toBe(true);
    expect(deps.resolvePackage("@scope/other", nested)).toBe(false);
  });

  it("returns null for a command that does not exist", () => {
    expect(nodeDoctorDeps().exec("inspa-no-such-command-xyz", [], tmpdir())).toBeNull();
  });
});

describe("claudeSignInStatus / checkSignIn (#184)", () => {
  const home = "/home/d";
  const signIn = (env: Record<string, string>, files: Record<string, string> = {}, platform?: string) =>
    fakeDeps({ env, files, ...(platform ? { platform } : {}) }).deps;

  it("accepts API keys, OAuth tokens and cloud providers from the env", () => {
    expect(claudeSignInStatus(signIn({ ANTHROPIC_API_KEY: "sk" }))).toEqual({ signedIn: true, via: "ANTHROPIC_API_KEY" });
    expect(claudeSignInStatus(signIn({ CLAUDE_CODE_OAUTH_TOKEN: "t" })).signedIn).toBe(true);
    expect(claudeSignInStatus(signIn({ CLAUDE_CODE_USE_BEDROCK: "1" })).signedIn).toBe(true);
    expect(claudeSignInStatus(signIn({ ANTHROPIC_API_KEY: "  " })).signedIn).toBe(false);
  });

  it("finds the Claude Code credentials file (Linux / Windows)", () => {
    const d = signIn({ HOME: home }, { [`${home}/.claude/.credentials.json`]: '{"claudeAiOauth":{"accessToken":"x"}}' });
    expect(claudeSignInStatus(d)).toEqual({ signedIn: true, via: "Claude Code login" });
    const w = signIn({ USERPROFILE: "C:\\Users\\d" }, { "C:\\Users\\d\\.claude\\.credentials.json": '{"accessToken":"x"}' }, "win32");
    expect(claudeSignInStatus(w).signedIn).toBe(true);
  });

  it("finds the account in ~/.claude.json (macOS keeps the token in the Keychain)", () => {
    const d = signIn({ HOME: home }, { [`${home}/.claude.json`]: '{"oauthAccount":{"emailAddress":"d@x"}}' });
    expect(claudeSignInStatus(d).signedIn).toBe(true);
    expect(claudeSignInStatus(signIn({ HOME: home }, { [`${home}/.claude.json`]: '{"numStartups":3}' })).signedIn).toBe(false);
    expect(claudeSignInStatus(signIn({ HOME: home }, { [`${home}/.claude.json`]: "not json" })).signedIn).toBe(false);
  });

  it("honours CLAUDE_CONFIG_DIR", () => {
    const d = signIn({ HOME: home, CLAUDE_CONFIG_DIR: "/cfg" }, { "/cfg/.credentials.json": '{"accessToken":"x"}' });
    expect(claudeSignInStatus(d).signedIn).toBe(true);
  });

  it("is a warning with the exact fix when not signed in, and skipped for the fake agent", () => {
    const r = checkSignIn(signIn({ HOME: home }));
    expect(r).toMatchObject({ id: "signin", ok: false, severity: "warning", fix: SIGN_IN_FIX });
    // #1806 (ON-7): the in-app Sign in to Claude, not a terminal command.
    expect(r.fix).toContain("Sign in to Claude");
    expect(r.fix).not.toContain("`claude`");
    expect(checkSignIn(signIn({ HOME: home, INSPA_AGENT: "fake" }))).toMatchObject({ ok: true });
    expect(hasHardFailure([r])).toBe(false);
  });
});

describe("openaiSignInStatus / checkSignIn for openai (#530)", () => {
  const home = "/home/d";
  const deps = (env: Record<string, string>, files: Record<string, string> = {}) => fakeDeps({ env: { INSPA_AGENT: "openai", ...env }, files }).deps;

  it("accepts OPENAI_API_KEY / CODEX_API_KEY", () => {
    expect(openaiSignInStatus(deps({ OPENAI_API_KEY: "sk" }))).toEqual({ signedIn: true, via: "OPENAI_API_KEY" });
    expect(openaiSignInStatus(deps({ CODEX_API_KEY: "sk" })).signedIn).toBe(true);
    expect(openaiSignInStatus(deps({ OPENAI_API_KEY: " " })).signedIn).toBe(false);
  });

  it("reads Codex's auth.json (ChatGPT login or stored key), honouring CODEX_HOME", () => {
    const login = deps({ HOME: home }, { [`${home}/.codex/auth.json`]: '{"OPENAI_API_KEY":null,"tokens":{"access_token":"x"}}' });
    expect(openaiSignInStatus(login)).toEqual({ signedIn: true, via: "Codex ChatGPT login" });
    const key = deps({ HOME: home }, { [`${home}/.codex/auth.json`]: '{"OPENAI_API_KEY":"sk-x","tokens":null}' });
    expect(openaiSignInStatus(key).signedIn).toBe(true);
    expect(openaiSignInStatus(deps({ HOME: home, CODEX_HOME: "/cx" }, { "/cx/auth.json": '{"tokens":{}}' })).signedIn).toBe(true);
    expect(openaiSignInStatus(deps({ HOME: home }, { [`${home}/.codex/auth.json`]: "nope" })).signedIn).toBe(false);
  });

  it("is a warning with the exact fix when not signed in", () => {
    const r = checkSignIn(deps({ HOME: home }));
    expect(r).toMatchObject({ id: "signin", ok: false, severity: "warning", fix: OPENAI_SIGN_IN_FIX });
    expect(r.fix).toContain("codex login");
    expect(checkSignIn(deps({ OPENAI_API_KEY: "sk" }))).toMatchObject({ ok: true });
  });
});

describe("cursorSignInStatus / checkSignIn for cursor (#884)", () => {
  const deps = (env: Record<string, string>, commands: Record<string, ExecResult | null> = {}) =>
    fakeDeps({ env: { INSPA_AGENT: "cursor", ...env }, commands });

  it("accepts CURSOR_API_KEY without running the CLI", () => {
    const f = deps({ CURSOR_API_KEY: "key" });
    expect(cursorSignInStatus(f.deps, "/a")).toEqual({ signedIn: true, via: "CURSOR_API_KEY" });
    expect(f.calls).toEqual([]);
    expect(cursorSignInStatus(deps({ CURSOR_API_KEY: " " }).deps, "/a").signedIn).toBe(false);
  });

  it("reads `cursor-agent status` (falling back to `agent status`)", () => {
    const signed = deps({}, { "cursor-agent status": ok("\x1b[32m✓\x1b[0m Logged in as dee@example.com\n") });
    expect(checkSignIn(signed.deps, "/a")).toEqual({ id: "signin", ok: true, message: "Cursor CLI is signed in (Cursor CLI login)" });
    expect(signed.calls).toEqual([{ cmd: "cursor-agent", args: ["status"], cwd: "/a" }]);
    const viaAgent = deps({}, { "agent status": ok("Logged in as d@x") });
    expect(cursorSignInStatus(viaAgent.deps, "/a").signedIn).toBe(true);
  });

  it("is a warning with the exact fix when not signed in (or the CLI is missing)", () => {
    const out = checkSignIn(deps({}, { "cursor-agent status": ok("Not logged in") }).deps, "/a");
    expect(out).toMatchObject({ id: "signin", ok: false, severity: "warning", fix: CURSOR_SIGN_IN_FIX });
    expect(out.fix).toContain("cursor-agent login");
    expect(hasHardFailure([out])).toBe(false);
    expect(checkSignIn(deps({}, { "cursor-agent status": fail("error") }).deps, "/a").ok).toBe(false);
    expect(checkSignIn(deps({}).deps, "/a").ok).toBe(false);
  });

  it("runChecks passes for cursor when the CLI is installed and signed in", () => {
    const f = fakeDeps({
      env: { INSPA_AGENT: "cursor" },
      files: { "/work/app/vite.config.ts": CONFIG },
      commands: { "cursor-agent --version": ok("1.0"), "cursor-agent status": ok("Logged in as d@x") },
    });
    const results = runChecks("/work/app", f.deps);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(hasHardFailure(results)).toBe(false);
  });
});

describe("checkScreenshotBrowser (#184)", () => {
  it("names the browser found", () => {
    expect(checkScreenshotBrowser({ state: "ready", browser: "Microsoft Edge" })).toMatchObject({
      id: "browser",
      ok: true,
      message: "Screenshot browser: Microsoft Edge",
    });
  });
  it("is a warning with a fix when none could be had", () => {
    const r = checkScreenshotBrowser({ state: "unavailable", reason: "offline" });
    expect(r).toMatchObject({ ok: false, severity: "warning" });
    expect(r.message).toContain("offline");
    expect(r.fix).toContain("Edge or Google Chrome");
  });
});

describe("checkAgents (#1444)", () => {
  const home = { HOME: "/h" };
  it("lists every agent, found and signed in or not, and never prints a key", () => {
    const key = ["sk", "ant", "x".repeat(24)].join("-");
    const f = fakeDeps({
      env: { ...home, ANTHROPIC_API_KEY: key },
      packages: { "/a": [CLAUDE_SDK, CODEX_SDK] },
      commands: { "cursor-agent --version": ok("1.0"), "cursor-agent status": ok("Not logged in") },
    });
    const r = checkAgents("/a", f.deps);
    expect(r).toMatchObject({ id: "agents", ok: true });
    expect(r.message).toContain("Claude Code signed in (ANTHROPIC_API_KEY)");
    expect(r.message).toContain("OpenAI Codex not signed in");
    expect(r.message).toContain("Cursor CLI not signed in");
    expect(r.message).not.toContain(key);
  });

  it("an agent that is not there says so, and does not run its sign-in check", () => {
    const f = fakeDeps({ env: home });
    const r = checkAgents("/a", f.deps);
    expect(r.message).toContain("Claude Code not found");
    expect(r.message).toContain("Cursor CLI not found");
    expect(f.calls.some((c) => c.args[0] === "status")).toBe(false);
  });

  it("is information only: the selected agent's sign-in is the signin line", () => {
    const f = fakeDeps({ env: { ...home, INSPA_AGENT: "openai" }, packages: { "/a": [CLAUDE_SDK, CODEX_SDK] } });
    expect(checkAgents("/a", f.deps)).toMatchObject({ ok: true });
  });
});

describe("sign-in status through a cloud provider (#241)", () => {
  const home = "/home/d";
  const settings = `${home}/.config/inspa/settings.json`;
  const withProvider = (agentProvider: unknown, env: Record<string, string> = {}) =>
    fakeDeps({ env: { HOME: home, ...env }, files: { [settings]: JSON.stringify({ schemaVersion: 1, agentProvider }) } }).deps;
  /** A value standing in for a key, made at run time. */
  const fakeKey = () => ["test", "azure", String(Date.now())].join("-");

  it("names the configured provider: Signed in through Amazon Bedrock (eu-west-1)", () => {
    const d = withProvider({ kind: "bedrock", region: "eu-west-1" });
    expect(claudeSignInStatus(d)).toEqual({ signedIn: true, via: "Amazon Bedrock (eu-west-1)", provider: "Amazon Bedrock (eu-west-1)" });
    expect(checkSignIn(d)).toEqual({ id: "signin", ok: true, message: "Claude Code is signed in through Amazon Bedrock (eu-west-1)" });
    const v = withProvider({ kind: "vertex", projectId: "acme-design-42", region: "us-east5" });
    expect(checkSignIn(v).message).toBe("Claude Code is signed in through Google Vertex AI (acme-design-42, us-east5)");
  });

  it("Vertex with no project id: a fix line naming the missing field, not `run claude`", () => {
    const r = checkSignIn(withProvider({ kind: "vertex", region: "us-east5" }));
    expect(r).toMatchObject({ id: "signin", ok: false, severity: "warning" });
    expect(r.message).toContain('Google Vertex AI needs "projectId"');
    expect(r.fix).toContain('"projectId"');
    expect(r.fix).toContain("Google Cloud project id");
    expect(r.fix).not.toContain("`claude`");
    expect(r.fix).not.toBe(SIGN_IN_FIX);
  });

  it("Azure OpenAI for Codex: signed in when its key variable is set, a plain fix naming it when not", () => {
    const azure = { kind: "azure-openai", endpoint: "https://acme-ai.openai.azure.com", deployment: "gpt-6-sol-prod" };
    const ok = checkSignIn(withProvider(azure, { INSPA_AGENT: "openai", AZURE_OPENAI_API_KEY: fakeKey() }));
    expect(ok).toEqual({ id: "signin", ok: true, message: "OpenAI Codex is signed in through Azure OpenAI (gpt-6-sol-prod at acme-ai.openai.azure.com)" });
    const missing = checkSignIn(withProvider(azure, { INSPA_AGENT: "openai", OPENAI_API_KEY: fakeKey() }));
    expect(missing).toMatchObject({ ok: false, severity: "warning" });
    expect(missing.fix).toMatch(/^Set AZURE_OPENAI_API_KEY to your Azure OpenAI key/);
    expect(missing.fix).not.toContain("codex login");
    // Azure serves Codex only: Claude keeps its own login.
    expect(claudeSignInStatus(withProvider(azure, { ANTHROPIC_API_KEY: fakeKey() }))).toEqual({ signedIn: true, via: "ANTHROPIC_API_KEY" });
  });

  it("checkAgents names the provider too, and a broken settings file is a plain problem", () => {
    const f = fakeDeps({
      env: { HOME: home },
      files: { [settings]: JSON.stringify({ agentProvider: { kind: "bedrock", region: "eu-west-1" } }) },
      packages: { "/a": [CLAUDE_SDK] },
    });
    expect(checkAgents("/a", f.deps).message).toContain("Claude Code signed in through Amazon Bedrock (eu-west-1)");
    const broken = fakeDeps({ env: { HOME: home }, files: { [settings]: "{ nope" } }).deps;
    expect(checkSignIn(broken).fix).toContain(settings);
  });
});
