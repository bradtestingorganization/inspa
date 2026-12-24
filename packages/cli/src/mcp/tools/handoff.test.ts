import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultRunner, PR_FOOTER, writeAgentControls, type CommandRunner, type Screenshotter } from "@inspa/core";
import { lockedRefusal } from "../locks.js";
import { writeServerInfo } from "../../selection-api.js";
import { createHandoffTool, NOTHING_TO_HAND_OFF, routeUrl, tool } from "./handoff.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Real git; `gh` mocked (records the PR body). `missing`: gh not on PATH. */
function mockRunner(gh: "ok" | "missing" | "unauthed" = "ok") {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  let prBody = "";
  const run: CommandRunner = async (cmd, args, opts) => {
    calls.push({ cmd, args });
    if (cmd === "gh") {
      if (gh === "missing") return { code: 127, stdout: "", stderr: "spawn gh ENOENT" };
      if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
      if (args[0] === "auth") return gh === "unauthed" ? { code: 1, stdout: "", stderr: "not logged in" } : { code: 0, stdout: "", stderr: "" };
      if (args[0] === "repo") return { code: 0, stdout: "WRITE\n", stderr: "" };
      if (args[0] === "pr") {
        prBody = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
        return { code: 0, stdout: "https://github.com/acme/app/pull/7\n", stderr: "" };
      }
    }
    return defaultRunner(cmd, args, opts);
  };
  return { run, calls, body: () => prBody };
}

let dir: string;
let root: string;
let bare: string;
/** What App.tsx said when each screenshot URL was taken. */
let seen: Array<{ file: string; url: string; app: string }>;

const stubShots: Screenshotter = async (reqs) => {
  const out: string[] = [];
  for (const r of reqs) {
    seen.push({ file: path.basename(r.pageFile), url: r.url, app: readFileSync(path.join(root, "App.tsx"), "utf8") });
    writeFileSync(r.pageFile, PNG);
    out.push(r.pageFile);
  }
  return out;
};

beforeEach(() => {
  seen = [];
  dir = mkdtempSync(path.join(tmpdir(), "inspa-mcp-handoff-"));
  bare = path.join(dir, "remote.git");
  root = path.join(dir, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", bare]);
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "test@example.com");
  sh(root, "config", "user.name", "Test");
  sh(root, "config", "commit.gpgsign", "false");
  writeFileSync(path.join(root, "tokens.css"), ":root { --color-primary: #2b59ff; }\n");
  writeFileSync(path.join(root, "App.tsx"), "export const App = () => <h1>Hi</h1>;\n");
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  // A github-looking remote URL makes the body render images; push to the local bare repo instead.
  sh(root, "remote", "add", "origin", "https://github.com/acme/app.git");
  sh(root, "config", "remote.origin.pushurl", bare);
  execFileSync("git", ["push", "--quiet", bare, "main"], { cwd: root });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const textOf = (r: { content: Array<{ type: string; text?: string }> }, i = 0) => (r.content[i] as { text: string }).text;

describe("mcp tool: handoff", () => {
  it("has the contract shape", () => {
    expect(tool.name).toBe("handoff");
    expect(tool.inputSchema).toMatchObject({ type: "object", required: ["title"], properties: { title: { type: "string" }, routes: { type: "array" } } });
  });

  it("commits the changes on inspa/<slug>, screenshots before/after per route, opens a draft PR", async () => {
    writeFileSync(path.join(root, "App.tsx"), 'export const App = () => <h1 style={{ color: "#ff0000" }}>Hi</h1>;\n');
    writeFileSync(path.join(root, "New.css"), ".x { color: var(--color-primary); }\n");
    const m = mockRunner();
    const t = createHandoffTool({ run: m.run, screenshot: stubShots });
    const res = await t.run(
      { title: "Make the header red", notes: "Check the hover state.", url: "http://localhost:5173", routes: ["/", "/pricing"] },
      { root },
    );
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(JSON.parse(textOf(res))).toEqual({ prUrl: "https://github.com/acme/app/pull/7", branch: "inspa/make-the-header-red", base: "main" });

    // Branch: one commit on top of main with every change; main untouched; we stay on the branch.
    expect(sh(root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("inspa/make-the-header-red");
    expect(sh(root, "status", "--porcelain")).toBe("");
    expect(sh(root, "rev-parse", "inspa/make-the-header-red~1")).toBe(sh(root, "rev-parse", "main"));
    expect(sh(root, "diff", "--name-only", "main", "inspa/make-the-header-red").split("\n").sort()).toEqual(["App.tsx", "New.css"]);
    expect(sh(bare, "rev-parse", "main")).toBe(sh(root, "rev-parse", "main"));
    expect(sh(bare, "for-each-ref", "--format=%(refname)").split("\n").sort()).toEqual([
      "refs/heads/inspa/make-the-header-red",
      "refs/heads/main",
      "refs/inspa/screenshots/make-the-header-red",
    ]);

    // Screenshots: after with the change, before with the base checked out, for each route.
    const byFile = Object.fromEntries(seen.map((s) => [s.file, s]));
    expect(Object.keys(byFile).sort()).toEqual(["after-2.png", "after.png", "before-2.png", "before.png"]);
    expect(byFile["before.png"]!.app).toContain("<h1>Hi</h1>");
    expect(byFile["after.png"]!.app).toContain("#ff0000");
    expect(byFile["before-2.png"]!.url).toBe("http://localhost:5173/pricing");

    // gh: draft PR against main, never a merge, never a push of main.
    const prCall = m.calls.find((c) => c.cmd === "gh" && c.args[0] === "pr")!;
    expect(prCall.args).toEqual(expect.arrayContaining(["create", "--draft", "--base", "main", "--head", "inspa/make-the-header-red"]));
    expect(m.calls.some((c) => c.args.includes("merge"))).toBe(false);
    expect(m.calls.filter((c) => c.cmd === "git" && c.args[0] === "push").some((c) => c.args.includes("main"))).toBe(false);

    // Body: screenshots section (both routes), design check (flags the red), footer.
    const body = m.body();
    expect(body).toContain("## Design handoff from Inspa");
    expect(body).toContain("Check the hover state.");
    expect(body).toContain("## Before / after");
    expect(body).toMatch(/\| Page `\/` \| !\[before\]\(https:\/\/github\.com\/acme\/app\/blob\/[0-9a-f]{40}\/before\.png\?raw=true\)/);
    expect(body).toContain("| Page `/pricing` | ![before /pricing](");
    expect(body).toContain("## Design-system check");
    expect(body).toContain("`App.tsx:1` color `#ff0000`");
    expect(body.trimEnd().endsWith(PR_FOOTER)).toBe(true);
    // Visual only (#239): a style and a stylesheet change is visual, so no flag.
    expect(body).not.toContain("Behaviour change");
    expect(textOf(res, 1)).not.toContain("Behaviour change");
  });

  it("flags a logic change: the PR body leads with **Behaviour change** and the answer says so (#239)", async () => {
    writeFileSync(
      path.join(root, "App.tsx"),
      [
        'import { sortBy } from "./sort";',
        "const invoices = [{ overdue: true }];",
        "export const App = () => {",
        "  const rows = sortBy(invoices, (i) => !i.overdue);",
        "  return <h1>Hi {rows.length}</h1>;",
        "};",
        "",
      ].join("\n"),
    );
    const m = mockRunner();
    const res = await createHandoffTool({ run: m.run, screenshot: stubShots }).run({ title: "Overdue first" }, { root });
    expect(res.isError, textOf(res)).toBeFalsy();
    const body = m.body();
    const flag = body.indexOf("**Behaviour change**: App.tsx: ");
    expect(flag).toBeGreaterThan(0);
    expect(flag).toBeLessThan(body.indexOf("**Prompt**"));
    expect(body).toContain("Review it as code");
    expect(textOf(res, 1)).toMatch(/^Behaviour change \(flagged in the PR\): App\.tsx: /m);
    expect(JSON.parse(textOf(res))).toEqual({ prUrl: "https://github.com/acme/app/pull/7", branch: "inspa/overdue-first", base: "main" });
  });

  it("flags a new dependency in package.json (#239)", async () => {
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app", dependencies: { "left-pad": "1.3.0" } }, null, 2));
    const m = mockRunner();
    const res = await createHandoffTool({ run: m.run, screenshot: stubShots }).run({ title: "Pad" }, { root });
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(m.body()).toMatch(/\*\*Behaviour change\*\*: package\.json: .*left-pad/);
  });

  it("takes the pictures of the pages it is given on the running Inspa's app when no url is given", async () => {
    const drop = await writeServerInfo(root, { url: "http://127.0.0.1:4100", appUrl: "http://127.0.0.1:4200", pid: process.pid });
    sh(root, "config", "core.excludesFile", path.join(dir, "ignore"));
    writeFileSync(path.join(dir, "ignore"), ".inspa\n");
    writeFileSync(path.join(root, "App.tsx"), "export const App = () => <h2>Hi</h2>;\n");
    const t = createHandoffTool({ run: mockRunner().run, screenshot: stubShots });
    expect(textOf(await t.run({ title: "Away", routes: ["//evil.example/"] }, { root }))).toMatch(/Refusing route/);
    const res = await t.run({ title: "Tweak", routes: ["/pricing"] }, { root });
    drop();
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(seen.map((s) => [s.file, s.url])).toEqual([
      ["after.png", "http://127.0.0.1:4200/pricing"],
      ["before.png", "http://127.0.0.1:4200/pricing"],
    ]);
  });

  it("skips screenshots with a note when no url is given, and picks a free branch name", async () => {
    sh(root, "branch", "inspa/tweak");
    writeFileSync(path.join(root, "App.tsx"), "export const App = () => <h2>Hi</h2>;\n");
    const m = mockRunner();
    const res = await createHandoffTool({ run: m.run, screenshot: stubShots }).run({ title: "Tweak" }, { root });
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(JSON.parse(textOf(res)).branch).toBe("inspa/tweak-2");
    expect(seen).toEqual([]);
    expect(m.body()).toContain("Screenshots were skipped: no dev server `url` was given");
    expect(m.body()).toContain("## Design-system check");
    expect(m.body().trimEnd().endsWith(PR_FOOTER)).toBe(true);
  });

  it("returns isError when there is nothing to hand off", async () => {
    const m = mockRunner();
    const res = await createHandoffTool({ run: m.run, screenshot: stubShots }).run({ title: "Nothing" }, { root });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toBe(NOTHING_TO_HAND_OFF);
    expect(textOf(res)).toMatch(/^Nothing to hand off/);
  });

  it("returns isError naming `gh auth login` when gh is missing, and touches nothing", async () => {
    writeFileSync(path.join(root, "App.tsx"), "export const App = () => <h2>Hi</h2>;\n");
    const m = mockRunner("missing");
    const res = await createHandoffTool({ run: m.run, screenshot: stubShots }).run({ title: "Tweak" }, { root });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("gh auth login");
    expect(sh(root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(sh(root, "status", "--porcelain")).toBe("M App.tsx");
  });

  it("returns isError for bad input", async () => {
    const t = createHandoffTool({ run: mockRunner().run, screenshot: stubShots });
    expect((await t.run({}, { root })).isError).toBe(true);
    expect((await t.run({ title: "x", routes: "/" }, { root })).isError).toBe(true);
    expect((await t.run({ title: "x", url: "localhost" }, { root })).isError).toBe(true);
    expect((await t.run({ title: "x", draft: false }, { root })).isError).toBe(true);
  });

  it("builds route URLs", () => {
    expect(routeUrl("http://localhost:5173", "/pricing")).toBe("http://localhost:5173/pricing");
    expect(routeUrl("http://localhost:5173/", "/")).toBe("http://localhost:5173/");
  });

  it("guardrails: refuses edits that change a locked element, before anything is committed or pushed (#143)", async () => {
    writeAgentControls(root, { lock: "App.tsx:1" });
    writeFileSync(path.join(root, "App.tsx"), "export const App = () => <h1>Hello</h1>;\n");
    const m = mockRunner();
    const res = await createHandoffTool({ run: m.run, screenshot: stubShots }).run({ title: "Say hello" }, { root });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toBe(
      `The edits change a locked element (App.tsx:1). ${lockedRefusal("App.tsx:1")} Nothing was committed or pushed: put it back as it was, then call handoff again.`,
    );
    expect(sh(root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(m.calls.some((c) => c.cmd === "git" && (c.args[0] === "commit" || c.args[0] === "push"))).toBe(false);
    expect(m.calls.some((c) => c.cmd === "gh" && c.args[0] === "pr")).toBe(false);

    // A lock on an element the edits leave alone doesn't stop it.
    writeAgentControls(root, { unlock: "App.tsx:1" });
    writeAgentControls(root, { lock: "tokens.css:1" });
    const ok = await createHandoffTool({ run: m.run, screenshot: stubShots }).run({ title: "Say hello" }, { root });
    expect(ok.isError, textOf(ok)).toBeFalsy();
  });
});
