import { describe, expect, it } from "vitest";
import { findCommand, type HttpMethod } from "./index.js";

/** The answers below are shaped as cli `launcher/routes/install.ts`, `env.ts`, `git.ts` and `github.ts` send them. */
const cmd = (method: HttpMethod, path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

const folder = "/Users/dana/Inspa/acme/site";

describe("launcher set-up step commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("POST", "/api/launcher/install/check")?.name).toBe("launcher.installCheck");
    expect(findCommand("GET", "/api/launcher/install/status")?.name).toBe("launcher.installStatus");
    expect(findCommand("POST", "/api/launcher/env/save")?.name).toBe("launcher.envSave");
    expect(findCommand("POST", "/api/launcher/git/identity")?.name).toBe("launcher.gitIdentity");
    expect(findCommand("POST", "/api/launcher/github/login")?.name).toBe("launcher.githubSignIn");
    expect(findCommand("GET", "/api/launcher/github/login")?.name).toBe("launcher.githubSignInStatus");
    expect(findCommand("DELETE", "/api/launcher/github/login")?.name).toBe("launcher.githubCancelSignIn");
    expect(findCommand("GET", "/api/launcher/env/status")).toBeUndefined();
  });

  it("take a project folder only as a full path", () => {
    const { request } = cmd("POST", "/api/launcher/install/check");
    expect(request.safeParse({ path: folder }).success).toBe(true);
    expect(request.safeParse({ path: "C:\\Users\\dana\\site" }).success).toBe(true);
    expect(request.safeParse({ path: "acme/site" }).success).toBe(false);
    expect(request.safeParse({ path: "  " }).success).toBe(false);
    expect(request.safeParse({}).success).toBe(false);
  });

  it("check an install's state and its log", () => {
    const { response } = cmd("GET", "/api/launcher/install/status");
    const none = { status: "none", manager: null, phase: null, text: "", logStart: 0, logLength: 0, log: [] };
    expect(response.safeParse(none).success).toBe(true);
    const running = {
      status: "running",
      manager: "pnpm",
      phase: "downloading",
      text: "Getting 412 packages",
      done: 128,
      total: 412,
      note: "pnpm is the tool this project installs its packages with, and it is not on this computer yet.",
      toolchain: { node: "22.11.0", nodeSource: "yours", manager: "pnpm", managerVersion: "9.12.0", note: null },
      logStart: 2,
      logLength: 3,
      log: ["Progress: resolved 412"],
    };
    expect(response.safeParse(running).success).toBe(true);
    const failed = {
      ...none,
      status: "failed",
      manager: "npm",
      phase: "failed",
      text: "The install was stopped.",
      failure: { kind: "cancelled", what: "The install was stopped.", fix: "Start it again when you are ready." },
    };
    expect(response.safeParse(failed).success).toBe(true);
    expect(response.safeParse({ ...running, phase: "unpacking" }).success).toBe(false);
    expect(response.safeParse({ ...none, status: "queued" }).success).toBe(false);
    expect(cmd("GET", "/api/launcher/install/status").request.safeParse({ path: folder, since: "3" }).success).toBe(true);
    expect(cmd("GET", "/api/launcher/install/status").request.safeParse({ path: folder, since: "-1" }).success).toBe(false);
    expect(cmd("POST", "/api/launcher/install/check").response.safeParse({ needed: false, reason: "installed-above" }).success).toBe(true);
    expect(cmd("POST", "/api/launcher/install/check").response.safeParse({ needed: true, reason: "because" }).success).toBe(false);
  });

  it("check env writes: written keys, or a refusal answered with 200, never a value", () => {
    const save = cmd("POST", "/api/launcher/env/save");
    expect(save.request.safeParse({ path: folder, values: { STRIPE_KEY: "x" }, defaults: true }).success).toBe(true);
    expect(save.request.safeParse({ path: folder, values: { PORT: 3000 } }).success, "every value is text").toBe(false);
    expect(save.request.safeParse({ path: folder, values: ["x"] }).success).toBe(false);
    expect(save.request.safeParse({ path: folder, values: {}, defaults: "yes" }).success).toBe(false);
    expect(
      save.response.safeParse({ ok: true, file: ".env.local", written: ["STRIPE_KEY"], skipped: [], rejected: [], missing: ["DATABASE_URL"] }).success,
    ).toBe(true);
    const refusal = { ok: false, reason: "not-ignored", message: "Git would commit .env.local.", ignoreLine: ".env.local", missing: [] };
    expect(save.response.safeParse(refusal).success).toBe(true);
    expect(save.response.safeParse({ ...refusal, reason: "nope" }).success).toBe(false);

    const imported = cmd("POST", "/api/launcher/env/import");
    expect(imported.request.safeParse({ path: folder, text: "A=1\nB=2", include: ["B"] }).success).toBe(true);
    expect(imported.request.safeParse({ path: folder, text: "A=1", include: "B" }).success).toBe(false);
    expect(
      imported.response.safeParse({ ok: true, file: ".env.local", set: ["A"], skipped: [], unknown: ["B"], empty: [], rejected: [], missing: [] }).success,
    ).toBe(true);

    const status = cmd("POST", "/api/launcher/env/status").response;
    expect(
      status.safeParse({
        status: "missing",
        file: ".env.local",
        exampleFiles: [".env.example"],
        keys: [{ key: "STRIPE_KEY", comment: "The payments key", hasDefault: false, set: false }],
        missing: ["STRIPE_KEY"],
        openable: ".env.local",
      }).success,
    ).toBe(true);
  });

  it("check the git step", () => {
    const check = cmd("POST", "/api/launcher/git/check").response;
    const fine = {
      ok: true,
      platform: "linux",
      git: { state: "ok", version: "2.43.0", minVersion: "2.23" },
      identity: { state: "ok", name: "Dana", email: "dana@example.com", inRepo: true },
      problem: null,
    };
    expect(check.safeParse(fine).success).toBe(true);
    const noGit = {
      ...fine,
      ok: false,
      platform: "mac",
      git: { state: "apple-tools", version: null, minVersion: "2.23" },
      identity: { state: "skipped", name: null, email: null, inRepo: false },
      problem: {
        code: "apple-tools",
        title: "Git needs Apple's developer tools.",
        message: "Install them.",
        action: { kind: "apple-install", label: "Install" },
        blocking: true,
      },
    };
    expect(check.safeParse(noGit).success).toBe(true);
    expect(check.safeParse({ ...noGit, problem: { ...noGit.problem, action: { kind: "link", label: "Get git" } } }).success, "a link has its url").toBe(false);
    expect(check.safeParse({ ...noGit, problem: { ...noGit.problem, code: "ok" } }).success).toBe(false);

    const identity = cmd("POST", "/api/launcher/git/identity").request;
    expect(identity.safeParse({ path: folder, name: "Dana Designer", email: "dana@example.com", scope: "project" }).success).toBe(true);
    expect(identity.safeParse({ path: folder, name: "Dana", email: "dana@example.com" }).success, "no default scope").toBe(false);
    expect(identity.safeParse({ path: folder, name: "Dana", email: "not-an-email", scope: "computer" }).success).toBe(false);
    expect(identity.safeParse({ path: folder, name: "--global", email: "dana@example.com", scope: "computer" }).success).toBe(false);
    expect(identity.safeParse({ path: folder, name: "Dana <x>", email: "dana@example.com", scope: "computer" }).success).toBe(false);
    expect(cmd("POST", "/api/launcher/git/apple-tools").response.safeParse({ started: true, message: "Apple's installer is open." }).success).toBe(true);
  });

  it("check the GitHub sign-in, which never carries the token", () => {
    expect(
      cmd("POST", "/api/launcher/github/login").response.safeParse({
        userCode: "WDJB-MJHT",
        verificationUri: "https://github.com/login/device",
        expiresIn: 900,
        interval: 5,
      }).success,
    ).toBe(true);
    const status = cmd("GET", "/api/launcher/github/login").response;
    expect(status.safeParse({ signedIn: true, login: "dana", avatarUrl: "https://avatars.example/dana", pending: false }).success).toBe(true);
    expect(
      status.safeParse({ signedIn: false, login: null, avatarUrl: null, pending: true, error: "slow-down", message: "GitHub asked Inspa to check less often." })
        .success,
    ).toBe(true);
    expect(status.safeParse({ signedIn: false, login: null, avatarUrl: null, pending: false, error: "kaput" }).success).toBe(false);
    expect(cmd("POST", "/api/launcher/github/logout").response.safeParse({ signedIn: false, login: null, avatarUrl: null, pending: false }).success).toBe(true);
  });
});
