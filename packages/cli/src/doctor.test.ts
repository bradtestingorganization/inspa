import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { nodeDoctorDeps, type DoctorDeps, type ExecResult } from "@inspa/core";
import { describe, expect, it } from "vitest";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DevServerStartError } from "./attach/index.js";
import type { ConnectDeps } from "./attach/connect.js";
import type { DetectedProject } from "./detect/index.js";
import { memoryProjectFiles } from "./diagnose/index.js";
import { doctor as runDoctor, doctorExitCode, DOCTOR_BUDGET_MS, formatResults, type DoctorReport } from "./doctor.js";
import { DOCTOR_HELP, parseArgs, run, UsageError } from "./index.js";

const CONFIG = `import inspa from "@inspa/vite-plugin";\nexport default { plugins: [inspa()] };\n`;

function deps(over: { commands?: Record<string, ExecResult | null>; files?: Record<string, string>; env?: Record<string, string> } = {}): DoctorDeps {
  const commands: Record<string, ExecResult | null> = {
    "git rev-parse --show-toplevel": { code: 0, stdout: "/app\n", stderr: "" },
    "gh --version": { code: 0, stdout: "gh version 2", stderr: "" },
    "gh auth token": { code: 0, stdout: "", stderr: "" },
    ...over.commands,
  };
  return {
    nodeVersion: "22.12.0",
    env: over.env ?? { INSPA_AGENT: "fake" },
    exec: (cmd, args) => commands[[cmd, ...args].join(" ")] ?? null,
    readFile: (p) => (over.files ?? { "/app/vite.config.ts": CONFIG })[p],
    resolvePackage: () => false,
  };
}

const READY = async () => ({ state: "ready" as const, browser: "Microsoft Edge" });

/** The machine-level lines only: the project checks (doctor-project.test.ts) and the command line (where.test.ts) have their own tests. */
async function doctor(d: DoctorDeps, color?: boolean, argv: string[] = []) {
  let out = "";
  let err = "";
  const io = { out: (t: string) => (out += t), err: (t: string) => (err += t), ...(color === undefined ? {} : { color }) };
  const code = await run(["doctor", ...argv], io, "/app", { doctor: { deps: d, project: false, command: false, devServer: false, findBrowser: READY } });
  return { code, out, err };
}

describe("inspa doctor", () => {
  it("prints a ✓ checklist and exits 0 when everything is set up", async () => {
    const r = await doctor(deps());
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("✓ Node 22.12.0");
    expect(r.out).toContain("✓ GitHub CLI (gh) is logged in");
    expect(r.out).toContain("✓ Agent: fake");
    expect(r.out).toContain("✓ Agents: ");
    expect(r.out).toContain("All checks passed");
    expect(r.out).toMatch(/Checked in \d+\.\d s, reading files only\. `inspa doctor --deep` also starts/);
  });

  it("exits 0 with only gh warnings, and shows the fix", async () => {
    const r = await doctor(deps({ commands: { "gh auth token": { code: 1, stdout: "", stderr: "not logged in" } } }));
    expect(r.code).toBe(0);
    expect(r.out).toContain("! GitHub CLI (gh) has no saved login.");
    expect(r.out).toContain("    fix: Run `gh auth login`.");
    expect(r.out).toContain("Ready, with 1 warning.");
  });

  it("--fail-on warn fails on a warning, --fail-on never on nothing (#1444)", async () => {
    const warned = deps({ commands: { "gh auth token": { code: 1, stdout: "", stderr: "" } } });
    expect((await doctor(warned, false, ["--fail-on", "warn"])).code).toBe(1);
    expect((await doctor(warned, false, ["--fail-on", "error"])).code).toBe(0);
    const old = { ...deps(), nodeVersion: "18.0.0" };
    expect((await doctor(old)).code).toBe(1);
    expect((await doctor(old, false, ["--fail-on", "never"])).code).toBe(0);
  });

  it("exits 1 on a problem", async () => {
    const r = await doctor({ ...deps(), nodeVersion: "18.0.0" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("✗ Node 18.0.0 is too old");
    expect(r.out).toContain("1 problem to fix");
  });

  it("prints no ANSI codes unless color is on", async () => {
    const failing = { ...deps(), nodeVersion: "18.0.0" };
    expect((await doctor(failing)).out).not.toContain("\x1b[");
    expect((await doctor(failing, false)).out).not.toContain("\x1b[");
    expect((await doctor(failing, true)).out).toContain("\x1b[31m✗\x1b[0m");
  });

  it("--json prints the documented report, with a status per check and the fix (#1444)", async () => {
    const r = await doctor(deps({ commands: { "gh --version": null } }), false, ["--json"]);
    const report = JSON.parse(r.out) as DoctorReport;
    expect(r.code).toBe(0);
    expect(report).toMatchObject({ schemaVersion: 1, status: "warning", deep: false, project: null });
    expect(typeof report.durationMs).toBe("number");
    expect(report.checks).toContainEqual({ id: "node", status: "ok", message: "Node 22.12.0" });
    const gh = report.checks.find((c) => c.id === "gh");
    expect(gh).toMatchObject({ status: "warning" });
    expect(gh?.fix).toContain("cli.github.com");
    expect(gh?.message).toContain("pushes the branch with git");
  });

  it("--json and text never print a secret-named path or an agent binary's private folder (#1444)", async () => {
    const token = ["tk", "e3c9a1f05b7d2468"].join("");
    const bin = `/keys/${token}/cursor-agent`;
    const d = deps({
      env: { INSPA_AGENT: "cursor", INSPA_CURSOR_BIN: bin, DEPLOY_KEY_PATH: `/keys/${token}` },
      commands: { [`${bin} --version`]: { code: 0, stdout: "1.0", stderr: "" }, [`${bin} status`]: { code: 0, stdout: "Logged in as dee", stderr: "" } },
    });
    for (const argv of [[], ["--json"]]) {
      const r = await doctor(d, false, argv);
      expect(r.out).not.toContain(token);
      expect(r.out).toContain("cursor-agent");
    }
  });

  it("is read only by default: no screenshot browser, no dev server; --deep adds both", async () => {
    let browsers = 0;
    let out = "";
    const io = { out: (t: string) => (out += t), err: () => {} };
    const findBrowser = async () => (browsers++, { state: "ready" as const, browser: "Microsoft Edge" });
    await run(["doctor"], io, "/app", { doctor: { deps: deps(), project: false, command: false, devServer: false, findBrowser } });
    expect(browsers).toBe(0);
    expect(out).not.toContain("Screenshot browser");
    await run(["doctor", "--deep"], io, "/app", { doctor: { deps: deps(), project: false, command: false, devServer: false, findBrowser } });
    expect(browsers).toBe(1);
    expect(out).toContain("✓ Screenshot browser: Microsoft Edge");
  });

  it("reports the agent SDK, sign-in and, with --deep, the screenshot browser, each with its fix (#184)", async () => {
    const d = { ...deps({ env: { HOME: "/home/d" } }), resolvePackage: () => true };
    let out = "";
    let progress = false;
    const io = { out: (t: string) => (out += t), err: () => {} };
    const code = await run(["doctor", "--deep"], io, "/app", {
      doctor: {
        deps: d,
        project: false,
        command: false,
        devServer: false,
        findBrowser: async (onProgress) => {
          onProgress("Downloading the screenshot browser, one time, ~100 MB...");
          progress = true;
          return { state: "unavailable", reason: "downloading the screenshot browser failed (offline)" };
        },
      },
    });
    expect(progress).toBe(true);
    expect(code).toBe(0); // both are warnings: Inspa still works
    expect(out).toContain("Downloading the screenshot browser, one time, ~100 MB...");
    expect(out).toContain("✓ Agent: claude (@anthropic-ai/claude-agent-sdk found)");
    expect(out).toContain("! Claude Code is not signed in");
    expect(out).toContain("fix: Run `claude` in a terminal and sign in (once)");
    expect(out).toContain("! No screenshot browser: downloading the screenshot browser failed (offline).");
    expect(out).toContain("fix: Install Microsoft Edge or Google Chrome");
    expect(out).toContain("Ready, with 2 warnings.");

    out = "";
    const signedIn = { ...d, env: { ANTHROPIC_API_KEY: "sk-test" } };
    await run(["doctor", "--deep"], io, "/app", { doctor: { deps: signedIn, project: false, command: false, devServer: false, findBrowser: READY } });
    expect(out).toContain("✓ Claude Code is signed in (ANTHROPIC_API_KEY)");
    expect(out).toContain("✓ Screenshot browser: Microsoft Edge");
    expect(out).toContain("All checks passed");
  });

  it("has its own help", async () => {
    let out = "";
    expect(await run(["doctor", "--help"], { out: (t) => (out += t), err: () => {} })).toBe(0);
    expect(out).toBe(DOCTOR_HELP);
  });

  it("formatResults omits the fix line for passing checks", () => {
    expect(formatResults([{ id: "node", ok: true, message: "Node 22", fix: "x" }])).not.toContain("fix:");
  });

  it("doctorExitCode follows --fail-on", () => {
    const warning = [{ ok: false, severity: "warning" as const }];
    expect(doctorExitCode(warning)).toBe(0);
    expect(doctorExitCode(warning, "warn")).toBe(1);
    expect(doctorExitCode([{ ok: false }], "never")).toBe(0);
  });
});

describe("inspa doctor on a real project folder (#1444)", () => {
  it(`stays read only and within ${DOCTOR_BUDGET_MS} ms on a compat fixture, with the real file system, git and port probe`, async () => {
    const fixture = fileURLToPath(new URL("../../../scripts/compat/test/fixtures/vite-react19", import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), "inspa-doctor-real-"));
    try {
      cpSync(fixture, dir, { recursive: true });
      const real = nodeDoctorDeps();
      // gh and the Cursor CLI may go to the network or be slow on a CI machine: only they are stubbed.
      const exec: DoctorDeps["exec"] = (cmd, args, cwd) => (cmd === "gh" || cmd.includes("cursor") ? null : real.exec(cmd, args, cwd));
      const before = readdirSync(dir).sort();
      let out = "";
      const started = Date.now();
      const code = await runDoctor(
        { out: (t) => (out += t), err: () => {} },
        { cwd: dir, json: true, deps: { ...real, exec, env: { ...real.env, INSPA_AGENT: "fake" } } },
      );
      const elapsed = Date.now() - started;
      const report = JSON.parse(out) as DoctorReport;
      expect(elapsed).toBeLessThan(DOCTOR_BUDGET_MS);
      expect(report.project).toMatchObject({ framework: "vite", variant: "babel", devCommand: "npm run dev", port: 5173 });
      const ids = report.checks.map((c) => c.id);
      for (const id of ["node", "package-manager", "dependencies", "framework", "source", "dev-script", "dev-port", "framing", "git", "gh", "agents"])
        expect(ids).toContain(id);
      // A copy with nothing installed: that is the problem, and the fix is the install.
      expect(report.checks.find((c) => c.id === "dependencies")).toMatchObject({ status: "problem", fix: expect.stringContaining("npm install") });
      expect(code).toBe(1);
      expect(readdirSync(dir).sort()).toEqual(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("parseArgs: doctor command", () => {
  it("parses doctor as the first argument", () => {
    expect(parseArgs(["doctor"]).command).toBe("doctor");
    expect(parseArgs(["doctor", "-h"])).toMatchObject({ command: "doctor", help: true });
    expect(parseArgs([]).command).toBeUndefined();
  });

  it("takes --app, --json, --deep and --fail-on, and only with doctor (#1444)", () => {
    expect(parseArgs(["doctor", "--app", "web", "--json", "--deep", "--fail-on", "warn"])).toMatchObject({
      command: "doctor",
      app: "web",
      json: true,
      deep: true,
      failOn: "warn",
    });
    expect(() => parseArgs(["doctor", "--fail-on", "sometimes"])).toThrow(UsageError);
    expect(() => parseArgs(["--json"])).toThrow(UsageError);
    expect(() => parseArgs(["init", "--deep"])).toThrow(UsageError);
    expect(() => parseArgs(["doctor", "--timings", "--json"])).toThrow(UsageError);
  });

  it("rejects doctor after options, and other commands", async () => {
    expect(() => parseArgs(["--no-open", "doctor"])).toThrow(UsageError);
    let err = "";
    expect(await run(["frobnicate"], { out: () => {}, err: (t) => (err += t) })).toBe(1);
    expect(err).toContain("Unexpected argument: frobnicate");
  });
});

describe("inspa doctor: the dev server check (#1447)", () => {
  const DIR = resolve("/app");
  const project: DetectedProject = {
    dir: DIR,
    framework: "vite",
    reason: null,
    configFile: null,
    next: null,
    vite: { reactPlugin: "babel" },
    reactMajor: 19,
    packageManager: "pnpm",
    packageManagerSource: "lockfile",
    devScript: { name: "dev", command: "vite" },
    port: 5173,
    portSource: "default",
  };
  const nothing = { server: null, reason: "no dev server is running", checked: [] };

  async function check(devServer: ConnectDeps) {
    let out = "";
    const io = { out: (t: string) => (out += t), err: () => {} };
    const code = await run(["doctor", "--deep"], io, "/app", {
      doctor: {
        deps: deps(),
        project: false,
        command: false,
        findBrowser: async () => ({ state: "ready", browser: "Microsoft Edge" }),
        devServer: { detect: () => project, repo: () => null, ...devServer },
      },
    });
    return { code, out };
  }

  it("a dev server that is already running is left alone: nothing is started", async () => {
    let starts = 0;
    const r = await check({
      find: async () => ({
        server: {
          kind: "attached",
          owned: false,
          url: "http://localhost:5173",
          host: "localhost",
          port: 5173,
          pid: 41,
          verifiedBy: "cwd",
          reason: "",
          stop: () => Promise.resolve(),
        },
        reason: "",
        checked: [],
      }),
      start: async () => {
        starts++;
        throw new Error("must not start");
      },
    });
    expect(starts).toBe(0);
    expect(r.out).toContain("✓ Your dev server is running at http://localhost:5173/. Doctor did not start another one.");
    expect(r.out).toContain("All checks passed");
    expect(r.code).toBe(0);
  });

  it("starts the dev server when none is running, and stops it again before it reports", async () => {
    let stops = 0;
    const r = await check({
      find: async () => nothing,
      start: async () => ({
        kind: "started",
        owned: true,
        url: "http://localhost:5173",
        pid: 77,
        readyBy: "banner",
        command: "pnpm run dev",
        child: undefined as never,
        output: () => "",
        stop: async () => {
          stops++;
        },
      }),
    });
    expect(stops).toBe(1);
    expect(r.out).toContain("Starting your dev server (pnpm run dev)...");
    expect(r.out).toContain("✓ Your dev server starts (`pnpm run dev`, at http://localhost:5173/). Doctor stopped it again.");
    expect(r.code).toBe(0);
  });

  it("a start that fails is a problem, with what happened, why, the fix and the output lines", async () => {
    const r = await check({
      find: async () => nothing,
      files: memoryProjectFiles({ "package.json": JSON.stringify({ name: "shop", devDependencies: { vite: "^7" } }), "pnpm-lock.yaml": "" }),
      start: async () => {
        throw new DevServerStartError(
          "`pnpm run dev` exited (code 127) before its dev server was ready.\nsh: vite: command not found",
          "exited",
          "pnpm run dev",
          "> shop dev\n> vite\n\nsh: vite: command not found\n",
          127,
        );
      },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain("✗ Your dev server does not start (`pnpm run dev`): The project's packages are not installed.");
    expect(r.out).toMatch(/\n {4}why: [^\n]*node_modules/);
    expect(r.out).toMatch(/\n {4}fix: [^\n]*`pnpm install`/);
    expect(r.out).toContain("    from its output:\n      sh: vite: command not found");
    expect(r.out).toContain("1 problem to fix before using Inspa.");
  });

  it("a warning that reads like a cause is not stated: the real error is shown", async () => {
    const output =
      "warn: environment variable SENTRY_DSN is not set, error reporting disabled\nTypeError: Cannot read properties of undefined (reading 'map')\n";
    const r = await check({
      find: async () => nothing,
      files: memoryProjectFiles({ "package.json": "{}", "node_modules/vite/package.json": "{}" }),
      start: async () => {
        throw new DevServerStartError("`pnpm run dev` exited (code 1) before its dev server was ready.", "exited", "pnpm run dev", output, 1);
      },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Inspa does not recognise why");
    expect(r.out).not.toContain(".env");
    expect(r.out).toContain("      TypeError: Cannot read properties of undefined (reading 'map')");
  });

  it("a recognised cause shows the last error under its evidence", async () => {
    const output =
      "You are using Node.js 18.20.8. Vite requires Node.js version 20.19+ or 22.12+. Please upgrade your Node.js version.\nTypeError: crypto.hash is not a function\n";
    const r = await check({
      find: async () => nothing,
      files: memoryProjectFiles({ "package.json": "{}" }),
      start: async () => {
        throw new DevServerStartError("`pnpm run dev` exited (code 1) before its dev server was ready.", "exited", "pnpm run dev", output, 1);
      },
    });
    expect(r.out).toContain("    the last error it printed:\n      TypeError: crypto.hash is not a function");
  });

  it("a folder Inspa does not recognise is a warning: nothing is tried", async () => {
    const r = await check({ detect: () => ({ ...project, framework: "unknown", reason: "no package.json in /app", devScript: null, port: null }) });
    expect(r.code).toBe(0);
    expect(r.out).toContain("! Dev server not tried: Inspa can't tell what kind of app is in");
    expect(r.out).toContain("Ready, with 1 warning.");
  });
});
