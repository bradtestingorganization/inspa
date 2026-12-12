import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeCredentialUrl, fakeSecret } from "../test-secrets.js";
import { createRedactor } from "./diagnose/redact.js";
import {
  buildFeedback,
  feedbackRedactor,
  feedbackReport,
  homeRedactor,
  installCrashCapture,
  issueUrl,
  MAX_ISSUE_URL,
  recordCrash,
  takeCrashToOffer,
} from "./feedback.js";

// Credential-shaped values are built at run time (CLAUDE.md): never a literal.
const ghToken = () => fakeSecret("github-pat", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8");
const HOME = "/Users/ana";

function redactorWith(env: Record<string, string>) {
  return feedbackRedactor(createRedactor({ env }), HOME);
}

describe("homeRedactor", () => {
  it("replaces the home folder with ~ in paths, file URLs and encoded forms", () => {
    const r = homeRedactor(HOME);
    expect(r("at /Users/ana/work/app/src/App.tsx:3")).toBe("at ~/work/app/src/App.tsx:3");
    expect(r("file:///Users/ana/work")).toBe("file://~/work");
    expect(r("cwd=%2FUsers%2Fana%2Fwork")).toBe("cwd=~%2Fwork");
    expect(r("home is /Users/ana")).toBe("home is ~");
  });
  it("handles Windows homes", () => {
    const r = homeRedactor("C:\\Users\\ana");
    expect(r("at C:\\Users\\ana\\app\\x.ts")).toBe("at ~\\app\\x.ts");
  });
  it("takes the user name out where it stands as a word, not inside other words", () => {
    const r = homeRedactor("/home/bob");
    expect(r("ssh bob@host, /tmp/bob-1, bobcat")).toBe("ssh <user>@host, /tmp/<user>-1, bobcat");
  });
  it("keeps an account name that is an ordinary word, but not its home path", () => {
    expect(homeRedactor("/home/user")("the user opened /home/user/app")).toBe("the user opened ~/app");
  });
  it("leaves another user's similar folder alone", () => {
    expect(homeRedactor(HOME)("/Users/anabel/x")).toBe("/Users/anabel/x");
  });
});

describe("buildFeedback", () => {
  const env = { OPENAI_API_KEY: "zq9WxvP3kLm7Rt2YbN", DATABASE_URL: fakeCredentialUrl("postgres", "app", "hunter2secret", "db:5432/x") };
  const doctor = [
    "Inspa doctor",
    "",
    "✓ Node 22.3.0",
    `✗ Project at /Users/ana/work/ledgerly: dev server failed: token ${ghToken()} rejected`,
    "    from its output:",
    `      key=${env.OPENAI_API_KEY} url=${env.DATABASE_URL}`,
  ].join("\n");

  it("has version, OS, framework and doctor output, with no home path, token or env value", () => {
    const { title, body } = buildFeedback(
      {
        kind: "feedback",
        doing: "Dragging a frame in /Users/ana/work/ledgerly",
        version: "0.4.1",
        os: "Darwin 24.1.0 arm64",
        framework: "Next.js 15 + React",
        doctor,
      },
      redactorWith(env),
    );
    expect(title).toBe("Feedback: Dragging a frame in ~/work/ledgerly");
    expect(body).toContain("- inspa: 0.4.1");
    expect(body).toContain("- OS: Darwin 24.1.0 arm64");
    expect(body).toContain("- Framework: Next.js 15 + React");
    expect(body).toContain("### inspa doctor");
    expect(body).toContain("✓ Node 22.3.0");
    expect(body).toContain("~/work/ledgerly");
    for (const leak of ["/Users/ana", ghToken(), env.OPENAI_API_KEY, "hunter2secret"]) expect(body).not.toContain(leak);
    const url = issueUrl(title, body);
    for (const leak of ["/Users/ana", "%2FUsers%2Fana", ghToken(), env.OPENAI_API_KEY, "hunter2secret"]) expect(url).not.toContain(leak);
  });

  it("asks for what happened when the person has not said yet", () => {
    const { title, body } = buildFeedback({ kind: "feedback", version: "1", os: "Linux", framework: null }, (s) => s);
    expect(title).toMatch(/^Feedback: </);
    expect(body).toContain("- Framework: none found");
    expect(body).not.toContain("### inspa doctor");
  });

  it("a crash report carries the redacted stack and names where it happened", () => {
    const stack = `TypeError: x is undefined\n    at boot (/Users/ana/.npm/_npx/inspa/dist/index.js:10:5)\n    at token ${ghToken()}`;
    const { title, body } = buildFeedback({ kind: "crash", where: "daemon", stack, version: "1", os: "Linux", framework: null }, redactorWith({}));
    expect(title).toBe("Crash (daemon): TypeError: x is undefined");
    expect(body).toContain("### Stack trace (daemon)");
    expect(body).toContain("~/.npm/_npx/inspa/dist/index.js:10:5");
    expect(body).not.toContain(ghToken());
    expect(body).not.toContain("/Users/ana");
  });

  it("fences text that itself holds backticks", () => {
    const { body } = buildFeedback({ kind: "feedback", version: "1", os: "x", framework: null, doctor: "run ```npm i```" }, (s) => s);
    expect(body).toContain("````\nrun ```npm i```\n````");
  });
});

describe("issueUrl", () => {
  it("pre-fills title, body and the feedback label on the public repo's new-issue form", () => {
    const url = new URL(issueUrl("Feedback: hi", "body text", "https://github.com/o/r"));
    expect(url.origin + url.pathname).toBe("https://github.com/o/r/issues/new");
    expect(url.searchParams.get("title")).toBe("Feedback: hi");
    expect(url.searchParams.get("body")).toBe("body text");
    expect(url.searchParams.get("labels")).toBe("feedback");
  });
  it("cuts a long body to fit and says so", () => {
    const url = issueUrl("t", "line\n".repeat(5000));
    expect(url.length).toBeLessThanOrEqual(MAX_ISSUE_URL);
    expect(new URL(url).searchParams.get("body")).toMatch(/cut to fit a link/);
  });
});

describe("crash records", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("records a crash redacted and offers it once", () => {
    dir = mkdtempSync(join(tmpdir(), "inspa-crash-"));
    const err = new Error(`boom with ${ghToken()} in /Users/ana/app`);
    expect(recordCrash(dir, err, redactorWith({}))).not.toBeNull();
    const saved = readFileSync(join(dir, ".inspa", "last-crash.json"), "utf8");
    expect(saved).not.toContain(ghToken());
    expect(saved).not.toContain("/Users/ana");
    const first = takeCrashToOffer(dir);
    expect(first?.stack).toMatch(/boom with \*\*\* in ~\/app/);
    expect(takeCrashToOffer(dir)).toBeNull();
  });

  it("offers nothing when there was no crash or the file is broken", () => {
    dir = mkdtempSync(join(tmpdir(), "inspa-crash-"));
    expect(takeCrashToOffer(dir)).toBeNull();
    recordCrash(dir, "x", (s) => s);
    writeFileSync(join(dir, ".inspa", "last-crash.json"), "{not json");
    expect(takeCrashToOffer(dir)).toBeNull();
  });

  it("installCrashCapture records an uncaught error, says nothing was sent, exits 1, and makes no network call", () => {
    dir = mkdtempSync(join(tmpdir(), "inspa-crash-"));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let handler: ((e: unknown) => void) | undefined;
    const stderr: string[] = [];
    const proc = {
      on: (_e: "uncaughtException", l: (e: unknown) => void) => void (handler = l),
      off: vi.fn(),
      exit: vi.fn() as unknown as (code: number) => never,
      stderr: { write: (t: string) => stderr.push(t) },
    };
    const off = installCrashCapture(dir, redactorWith({}), proc);
    handler!(new Error("forced daemon crash at /Users/ana/app"));
    expect(proc.exit).toHaveBeenCalledWith(1);
    expect(stderr.join("")).toMatch(/Nothing was sent/);
    expect(stderr.join("")).not.toContain("/Users/ana");
    const report = feedbackReport({ kind: "crash", stack: takeCrashToOffer(dir)!.stack, version: "1", os: "x", framework: null }, (s) => s);
    expect(report.body).toContain("forced daemon crash at ~/app");
    expect(takeCrashToOffer(dir)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    off();
    expect(proc.off).toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
