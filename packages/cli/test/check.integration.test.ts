import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHECK_HELP,
  HELP,
  parseCheckArgs,
  run,
  runCheckReport,
  type CheckReport,
  type CliIO,
} from "../src/index.js";
import { commentTargetFromEnv, runCheck, suggestLine } from "../src/check.js";
import { DESIGN_CHECK_MARKER, type CommentClient, type IssueComment } from "@inspa/core";

const TOKENS_CSS = `:root {
  --color-accent: #2b59ff;
  --color-danger: #d92d20;
  --space-2: 8px;
  --space-4: 16px;
}
`;

const BASE_CSS = `.card {
  color: var(--color-accent);
  padding: var(--space-4);
}
`;

const BASE_TSX = `export function Badge() {
  return <span style={{ color: "var(--color-accent)" }}>Paid</span>;
}
`;

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf8",
  });
}

/** A git repo with `app/` holding tokens + a CSS and TSX file, committed on `main`. */
function makeRepo(files: Record<string, string> = {}, { tokens = true } = {}): { root: string; app: string } {
  const root = mkdtempSync(join(tmpdir(), "inspa-check-"));
  dirs.push(root);
  git(root, "init", "-q", "-b", "main");
  const all: Record<string, string> = {
    "app/src/Card.css": BASE_CSS,
    "app/src/Badge.tsx": BASE_TSX,
    ...(tokens ? { "app/src/tokens.css": TOKENS_CSS } : {}),
    ...files,
  };
  for (const [p, text] of Object.entries(all)) write(root, p, text);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return { root, app: join(root, "app") };
}

function write(root: string, p: string, text: string) {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
}

function io() {
  const log = { out: "", err: "" };
  const sink: CliIO = { out: (t) => (log.out += t), err: (t) => (log.err += t) };
  return { log, sink };
}

async function check(cwd: string, ...args: string[]) {
  const { log, sink } = io();
  const code = await run(["check", ...args], sink, cwd);
  return { code, ...log };
}

describe("parseCheckArgs", () => {
  it("defaults to text, fail-on never, no base", () => {
    expect(parseCheckArgs([])).toEqual({ help: false, format: "text", failOn: "never", comment: false });
  });
  it("parses every option, inline or spaced", () => {
    expect(parseCheckArgs(["--base", "origin/main", "--format=json", "--fail-on", "warn"])).toEqual({
      help: false,
      base: "origin/main",
      format: "json",
      failOn: "warn",
      comment: false,
    });
    expect(parseCheckArgs(["--comment"]).comment).toBe(true);
  });
  it("rejects bad values", () => {
    expect(() => parseCheckArgs(["--format", "xml"])).toThrow(/--format/);
    expect(() => parseCheckArgs(["--fail-on", "always"])).toThrow(/--fail-on/);
    expect(() => parseCheckArgs(["--base"])).toThrow(/needs a value/);
    expect(() => parseCheckArgs(["--nope"])).toThrow(/Unknown option/);
    expect(() => parseCheckArgs(["--comment=yes"])).toThrow(/takes no value/);
  });
});

describe("inspa check", () => {
  it("is documented in --help", async () => {
    expect(HELP).toContain("inspa check");
    const { code, out } = await check(tmpdir(), "--help");
    expect(code).toBe(0);
    expect(out).toBe(CHECK_HELP);
    for (const flag of ["--base", "--format", "--fail-on"]) expect(CHECK_HELP).toContain(flag);
  });

  it("on-token change: no findings, exit 0 even with --fail-on warn", async () => {
    const { app, root } = makeRepo();
    write(root, "app/src/Card.css", BASE_CSS.replace("}\n", "  margin: var(--space-2);\n  border-color: var(--color-danger);\n}\n"));
    const { code, out } = await check(app, "--base", "HEAD", "--fail-on", "warn");
    expect(code).toBe(0);
    expect(out).toMatch(/No off-system values in added lines vs HEAD/);
  });

  it("inline exceptions (#1376): a value under `inspa-ignore-next-line` or beside `inspa-ignore-line` is not a finding", async () => {
    const { app, root } = makeRepo();
    write(
      root,
      "app/src/Badge.tsx",
      [
        "export function Badge() {",
        "  return (",
        "    <span>",
        "      {/* inspa-ignore-next-line spacing */}",
        '      <b style={{ padding: 13, color: "#ff0000" }}>Paid</b>',
        "      <i style={{ padding: 13 }}>late</i>",
        "    </span>",
        "  );",
        "}",
        "",
      ].join("\n"),
    );
    write(root, "app/src/Card.css", BASE_CSS.replace("}\n", "  margin: 7px; /* inspa-ignore-line */\n}\n"));
    const { report } = runCheckReport(app, "HEAD");
    expect(report.findings.map((f) => `${f.file}:${f.line} ${f.kind} ${f.value}`)).toEqual(["app/src/Badge.tsx:5 color #ff0000", "app/src/Badge.tsx:6 spacing 13"]);
    expect(report.summary).toEqual({ findings: 2, errors: 1, warnings: 1, intentional: 2 });
    const text = await check(app, "--base", "HEAD");
    expect(text.out).toMatch(/2 findings \(1 error, 1 warning\) in added lines vs HEAD \(\w+\)\. 2 marked as intentional \(inspa-ignore\) are not counted\./);
    // Nothing marked: the summary has no `intentional` key (schemaVersion 1 stays as it was).
    write(root, "app/src/Card.css", BASE_CSS);
    write(root, "app/src/Badge.tsx", BASE_TSX);
    expect(runCheckReport(app, "HEAD").report.summary).toEqual({ findings: 0, errors: 0, warnings: 0 });
  });

  it("rebuilt component (#753): a raw <button> where src/components/Button wraps one is a warning", async () => {
    const button = "export function Button(p: Props) {\n  return <button className=\"btn\" {...p} />;\n}\n";
    const { app, root } = makeRepo({ "app/src/components/Button.tsx": button });
    write(root, "app/src/Badge.tsx", BASE_TSX + "export const Pay = () => <button>Pay</button>;\n");
    const { report } = runCheckReport(app, "HEAD");
    expect(report.findings).toEqual([
      {
        file: "app/src/Badge.tsx",
        line: 4,
        kind: "rebuilt-component",
        severity: "warn",
        value: "<button>",
        suggestion: "<Button> (app/src/components/Button.tsx)",
      },
    ]);
    const text = await check(app, "--base", "HEAD", "--fail-on", "warn");
    expect(text.code).toBe(1);
    expect(text.out).toContain("app/src/Badge.tsx:4  warn   rebuilt component <button>  → use <Button> (app/src/components/Button.tsx)");
    expect((await check(app, "--base", "HEAD", "--fail-on", "error")).code).toBe(0);
    const md = (await check(app, "--base", "HEAD", "--format", "markdown")).out;
    expect(md).toContain("| warn | `app/src/Badge.tsx:4` | rebuilt-component | `<button>` | `<Button> (app/src/components/Button.tsx)` |");
    expect(md).not.toContain("```suggestion");
  });

  it("off-palette colour: an error with the nearest token, only on the added line", async () => {
    const { app, root } = makeRepo({ "app/src/Legacy.css": ".old { color: #123456; }\n" });
    write(root, "app/src/Card.css", BASE_CSS.replace("var(--color-accent)", "#ff0000"));
    const { report } = runCheckReport(app, "HEAD");
    // The pre-existing #123456 in Legacy.css is not on an added line: not flagged.
    expect(report.findings).toEqual([
      { file: "app/src/Card.css", line: 2, kind: "color", severity: "error", value: "#ff0000", suggestion: "--color-danger" },
    ]);
    expect((await check(app, "--base", "HEAD", "--fail-on", "error")).code).toBe(1);
    expect((await check(app, "--base", "HEAD")).code).toBe(0); // default --fail-on never
  });

  it("off-scale spacing: a warning; --fail-on error passes, --fail-on warn fails", async () => {
    const { app, root } = makeRepo();
    write(root, "app/src/Badge.tsx", BASE_TSX.replace('color: "var(--color-accent)"', 'color: "var(--color-accent)", padding: "13px"'));
    const { report } = runCheckReport(app, "HEAD");
    expect(report.findings).toEqual([
      { file: "app/src/Badge.tsx", line: 2, kind: "spacing", severity: "warn", value: "13px", suggestion: null },
    ]);
    expect((await check(app, "--base", "HEAD", "--fail-on", "error")).code).toBe(0);
    expect((await check(app, "--base", "HEAD", "--fail-on", "warn")).code).toBe(1);
  });

  it("off-scale font size and radius (#752): warnings named in text, json and markdown", async () => {
    const tokens = TOKENS_CSS.replace("}", "  --font-size-sm: 13px;\n  --font-size-md: 0.875rem;\n  --radius-md: 8px;\n}");
    const { app, root } = makeRepo({ "app/src/tokens.css": tokens });
    write(root, "app/src/Card.css", BASE_CSS.replace("}", "  font-size: 15px;\n  border-radius: 6px;\n  font-size: 14px;\n}"));
    write(root, "app/src/Badge.tsx", BASE_TSX.replace('color: "var(--color-accent)"', 'color: "var(--color-accent)", fontSize: 12'));
    const { report } = runCheckReport(app, "HEAD");
    expect(report.schemaVersion).toBe(1);
    expect(report.findings).toEqual([
      { file: "app/src/Badge.tsx", line: 2, kind: "font-size", severity: "warn", value: "12", suggestion: "--font-size-sm" },
      { file: "app/src/Card.css", line: 4, kind: "font-size", severity: "warn", value: "15px", suggestion: "--font-size-md" },
      { file: "app/src/Card.css", line: 5, kind: "radius", severity: "warn", value: "6px", suggestion: "--radius-md" },
    ]);
    expect(report.summary).toEqual({ findings: 3, errors: 0, warnings: 3 });
    const text = await check(app, "--base", "HEAD", "--fail-on", "error");
    expect(text.code).toBe(0);
    expect(text.out).toContain("app/src/Card.css:4  warn   off-scale font size 15px  → use var(--font-size-md)");
    expect(text.out).toContain("app/src/Card.css:5  warn   off-scale radius 6px  → use var(--radius-md)");
    const md = (await check(app, "--base", "HEAD", "--format", "markdown")).out;
    expect(md).toContain("| warn | `app/src/Card.css:4` | font-size | `15px` | `var(--font-size-md)` |");
    expect(md).toContain("| warn | `app/src/Card.css:5` | radius | `6px` | `var(--radius-md)` |");
    expect(md).toContain("```suggestion\n  border-radius: var(--radius-md);\n```");
    // React unitless `fontSize: 12` would need quoting: no suggestion block.
    expect(md).not.toContain("fontSize: var(");
  });

  it("CRLF line endings: only the really added line is flagged", async () => {
    const crlf = (s: string) => s.replace(/\n/g, "\r\n");
    const { app, root } = makeRepo({ "app/src/Win.css": crlf(BASE_CSS) });
    write(root, "app/src/Win.css", crlf(BASE_CSS.replace("}\n", "  gap: 16px;\n}\n")));
    const { report } = runCheckReport(app, "HEAD");
    expect(report.findings.map((f) => [f.file, f.line, f.value, f.suggestion])).toEqual([
      ["app/src/Win.css", 4, "16px", "--space-4"],
    ]);
  });

  it("renamed file: unchanged lines are not re-flagged, edited ones are", async () => {
    const old = ".x {\n  color: #abcdef;\n  margin: 4px;\n}\n";
    const { app, root } = makeRepo({ "app/src/Old.css": old });
    git(root, "mv", "app/src/Old.css", "app/src/New.css");
    write(root, "app/src/New.css", old.replace("margin: 4px", "margin: 16px"));
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "rename");
    const { report } = runCheckReport(app, "HEAD~1");
    expect(report.files).toContain("app/src/New.css");
    expect(report.findings.map((f) => [f.file, f.line, f.value])).toEqual([["app/src/New.css", 3, "16px"]]);
  });

  it("untracked new files are checked in full", async () => {
    const { app, root } = makeRepo();
    write(root, "app/src/Fresh.tsx", 'export const F = () => <b style={{ color: "#2b59ff" }} />;\n');
    const { report } = runCheckReport(app, "HEAD");
    expect(report.findings.map((f) => [f.file, f.value, f.suggestion])).toEqual([["app/src/Fresh.tsx", "#2b59ff", "--color-accent"]]);
  });

  it("no tokens found: a clear message and exit 0, even with --fail-on warn", async () => {
    const { app, root } = makeRepo({}, { tokens: false });
    write(root, "app/src/Card.css", BASE_CSS.replace("var(--color-accent)", "#ff0000"));
    const { code, out } = await check(app, "--base", "HEAD", "--fail-on", "warn");
    expect(code).toBe(0);
    expect(out).toMatch(/No design tokens found/);
    const json = JSON.parse((await check(app, "--base", "HEAD", "--format", "json")).out) as CheckReport;
    expect(json.tokens.count).toBe(0);
    expect(json.findings).toEqual([]);
    expect(json.message).toMatch(/No design tokens found/);
  });

  it("defaults --base to the merge-base with main", async () => {
    const { app, root } = makeRepo();
    git(root, "checkout", "-q", "-b", "feature");
    write(root, "app/src/Card.css", BASE_CSS.replace("var(--color-accent)", "#ff0000"));
    git(root, "commit", "-q", "-am", "red");
    const { report } = runCheckReport(app);
    expect(report.base.ref).toBe("main");
    expect(report.findings).toHaveLength(1);
  });

  it("--format json is the documented, stable schema", async () => {
    const { app, root } = makeRepo();
    write(root, "app/src/Card.css", BASE_CSS.replace("var(--space-4)", "16px"));
    const { code, out } = await check(app, "--base", "HEAD", "--format", "json");
    expect(code).toBe(0);
    const json = JSON.parse(out) as CheckReport;
    expect(Object.keys(json).sort()).toEqual(["base", "files", "findings", "schemaVersion", "summary", "tokens"]);
    expect(json.schemaVersion).toBe(1);
    expect(json.base.ref).toBe("HEAD");
    expect(json.base.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(json.tokens).toEqual({ files: ["src/tokens.css"], count: 4 });
    expect(json.findings).toEqual([
      { file: "app/src/Card.css", line: 3, kind: "spacing", severity: "warn", value: "16px", suggestion: "--space-4" },
    ]);
    expect(json.summary).toEqual({ findings: 1, errors: 0, warnings: 1 });
  });

  it("--format markdown has a table and GitHub suggestion blocks", async () => {
    const { app, root } = makeRepo();
    write(root, "app/src/Card.css", BASE_CSS.replace("var(--color-accent)", "#d92d21").replace("var(--space-4)", "16px 13px"));
    const { out } = await check(app, "--base", "HEAD", "--format", "markdown");
    expect(out).toContain("### Inspa Design Check");
    expect(out).toContain("| error | `app/src/Card.css:2` | color | `#d92d21` | `var(--color-danger)` |");
    expect(out).toContain("| warn | `app/src/Card.css:3` | spacing | `13px` | — |");
    expect(out).toContain("```suggestion\n  color: var(--color-danger);\n```");
    expect(out).toContain("```suggestion\n  padding: var(--space-4) 13px;\n```");
  });

  it("errors clearly outside git or with an unknown --base (exit 2)", async () => {
    const plain = mkdtempSync(join(tmpdir(), "inspa-nogit-"));
    dirs.push(plain);
    const a = await check(plain, "--base", "HEAD");
    expect(a.code).toBe(2);
    expect(a.err).toMatch(/Not inside a git repository/);
    const { app } = makeRepo();
    const b = await check(app, "--base", "no-such-ref");
    expect(b.code).toBe(2);
    expect(b.err).toMatch(/Unknown --base ref: no-such-ref/);
    const c = await check(app, "--format", "xml");
    expect(c.code).toBe(2);
  });
});

describe("inspa check: the draft import boundary (#819)", () => {
  const PACKAGE_JSON = JSON.stringify({ name: "app", private: true, dependencies: { react: "^19.0.0" } });
  const DRAFT = `import { useState } from "react";
import "../../../src/tokens.css";
import { Badge } from "../../../src/Badge";
export default function A() {
  const [n] = useState(0);
  return <Badge />;
}
`;

  /** A repo whose app has a declared package, one draft that only imports what the app could, and the app's files. */
  function draftRepo(extra: Record<string, string> = {}) {
    return makeRepo({ "app/package.json": PACKAGE_JSON, "app/inspa/drafts/welcome/A.tsx": DRAFT, ...extra });
  }

  it("a clean project with a draft passes and prints nothing extra, in every format", async () => {
    const { app } = draftRepo();
    const text = await check(app, "--base", "HEAD");
    expect(text.code).toBe(0);
    expect(text.out).toMatch(/^No off-system values in added lines vs HEAD \([0-9a-f]{7}\) \(0 files checked\)\.\n$/);
    expect(text.out).not.toMatch(/draft/i);
    const json = JSON.parse((await check(app, "--base", "HEAD", "--format", "json")).out) as CheckReport;
    expect(json.draftImports).toBeUndefined();
    expect((await check(app, "--base", "HEAD", "--format", "markdown")).out).not.toMatch(/draft/i);
  });

  it("an app file importing inspa/drafts/... fails, even with --fail-on never", async () => {
    const { app, root } = draftRepo();
    write(root, "app/src/Home.tsx", `import A from "../inspa/drafts/welcome/A";\nexport const Home = A;\n`);
    const { code, out } = await check(app, "--base", "HEAD", "--fail-on", "never");
    expect(code).toBe(1);
    expect(out).toContain(
      "src/Home.tsx:1 ../inspa/drafts/welcome/A (app-imports-draft: the app never imports a draft)",
    );
    expect(out).toContain("1 draft import finding: drafts stay out of the app until made real.");
  });

  it("a draft importing an undeclared package fails; text, json and markdown all name it", async () => {
    const { app, root } = draftRepo();
    write(root, "app/inspa/drafts/welcome/B.tsx", `import pad from "left-pad";\nexport default () => pad("a", 2);\n`);
    const line = "inspa/drafts/welcome/B.tsx:1 left-pad (draft-imports-outside: a draft imports only what the app could: its own files and declared packages)";
    const text = await check(app, "--base", "HEAD");
    expect(text.code).toBe(1);
    expect(text.out.split("\n")).toContain(line);
    const json = await check(app, "--base", "HEAD", "--format", "json");
    expect(json.code).toBe(1);
    expect((JSON.parse(json.out) as CheckReport).draftImports).toEqual([
      { file: "inspa/drafts/welcome/B.tsx", line: 1, specifier: "left-pad", rule: "draft-imports-outside" },
    ]);
    const md = await check(app, "--base", "HEAD", "--format", "markdown");
    expect(md.code).toBe(1);
    expect(md.out).toContain("- `" + line + "`");
  });

  it("draft findings still print and fail when the project has no tokens to check against", async () => {
    const { app, root } = makeRepo({ "app/package.json": PACKAGE_JSON, "app/inspa/drafts/welcome/A.tsx": DRAFT }, { tokens: false });
    write(root, "app/src/Home.tsx", `import A from "../inspa/drafts/welcome/A";\nexport const Home = A;\n`);
    const { code, out } = await check(app, "--base", "HEAD");
    expect(code).toBe(1);
    expect(out).toMatch(/No design tokens found/);
    expect(out).toContain("src/Home.tsx:1 ../inspa/drafts/welcome/A (app-imports-draft");
  });
});

describe("suggestLine", () => {
  const f = (value: string, suggestion: string | null, kind: "color" | "spacing" | "font-size" | "radius" = "color") => ({
    file: "a.tsx", line: 1, kind, severity: "error" as const, value, suggestion,
  });
  it("replaces known values in order and leaves the rest", () => {
    expect(suggestLine("a: #fff; b: #fff;", [f("#fff", "--c1"), f("#fff", "--c2")])).toBe("a: var(--c1); b: var(--c2);");
  });
  it("skips React unitless spacing (it would need quoting) and lines with no known token", () => {
    expect(suggestLine("padding: 16,", [f("16", "--space-4", "spacing")])).toBeUndefined();
    expect(suggestLine("fontSize: 13,", [f("13", "--font-size-sm", "font-size")])).toBeUndefined();
    expect(suggestLine("font-size: 0.8rem;", [f("0.8rem", "--font-size-sm", "font-size")])).toBe("font-size: var(--font-size-sm);");
    expect(suggestLine("color: #fff", [f("#fff", null)])).toBeUndefined();
  });
});

describe("inspa check --comment (mocked GitHub)", () => {
  function mockGitHub(initial: IssueComment[] = []) {
    const comments = [...initial];
    const calls: string[] = [];
    const client: CommentClient = {
      async listComments(a) {
        calls.push(`list ${a.owner}/${a.repo}#${a.issue}`);
        return comments.map((c) => ({ ...c }));
      },
      async createComment(a) {
        calls.push("create");
        const c = { id: 99, body: a.body };
        comments.push(c);
        return c;
      },
      async updateComment(a) {
        calls.push(`update ${a.commentId}`);
        comments.find((c) => c.id === a.commentId)!.body = a.body;
        return { id: a.commentId, body: a.body };
      },
    };
    return { client, comments, calls };
  }

  function eventFile(number: number): string {
    const dir = mkdtempSync(join(tmpdir(), "inspa-event-"));
    dirs.push(dir);
    const p = join(dir, "event.json");
    writeFileSync(p, JSON.stringify({ action: "synchronize", pull_request: { number } }));
    return p;
  }

  it("prints the JSON report and creates, updates, then leaves the sticky comment alone", async () => {
    const { app, root } = makeRepo();
    write(root, "app/src/Card.css", BASE_CSS.replace("}\n", "  color: #2b59fe;\n}\n"));
    const env = { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "acme/web", GITHUB_EVENT_PATH: eventFile(12) };
    const gh = mockGitHub([{ id: 1, body: "unrelated" }]);
    const run1 = io();
    const code = await runCheck(["--base", "HEAD", "--format", "json", "--comment"], run1.sink, app, { env, commentClient: gh.client });
    expect(code).toBe(0);
    expect((JSON.parse(run1.log.out) as CheckReport).summary.errors).toBe(1);
    expect(run1.log.err).toContain("Design Check comment created on acme/web#12");
    expect(gh.comments[1]!.body).toContain(DESIGN_CHECK_MARKER);
    expect(gh.comments[1]!.body).toContain("`#2b59fe` | `var(--color-accent)`");
    expect(gh.comments[1]!.body).toContain("- color: #2b59fe;\n+ color: var(--color-accent);");

    // Same result again: no write.
    const run2 = io();
    await runCheck(["--base", "HEAD", "--comment"], run2.sink, app, { env, commentClient: gh.client });
    expect(run2.log.err).toContain("comment unchanged");

    // Fixed: the same comment flips to all clear.
    write(root, "app/src/Card.css", BASE_CSS.replace("}\n", "  color: var(--color-accent);\n}\n"));
    const run3 = io();
    await runCheck(["--base", "HEAD", "--comment"], run3.sink, app, { env, commentClient: gh.client });
    expect(run3.log.err).toContain("comment updated");
    expect(gh.calls.filter((c) => c === "create")).toHaveLength(1);
    expect(gh.comments).toHaveLength(2);
    expect(gh.comments[1]!.body).toContain("All clear");
  });

  it("a failed post is a warning, not a failed build", async () => {
    const { app } = makeRepo();
    const failing: CommentClient = {
      listComments: async () => {
        throw new Error("GitHub API GET ... failed: HTTP 403");
      },
      createComment: async () => ({ id: 0 }),
      updateComment: async () => ({ id: 0 }),
    };
    const { log, sink } = io();
    const env = { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "acme/web", INSPA_PR: "3" };
    expect(await runCheck(["--base", "HEAD", "--comment"], sink, app, { env, commentClient: failing })).toBe(0);
    expect(log.err).toMatch(/warning: couldn't post the Design Check comment: .*403/);
  });

  it("missing GitHub env is a usage error (exit 2) before anything runs", async () => {
    const { app } = makeRepo();
    const { log, sink } = io();
    expect(await runCheck(["--comment"], sink, app, { env: {} })).toBe(2);
    expect(log.err).toMatch(/GITHUB_TOKEN/);
    expect(() => commentTargetFromEnv({ GITHUB_TOKEN: "t" })).toThrow(/GITHUB_REPOSITORY/);
    expect(() => commentTargetFromEnv({ GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "a/b" })).toThrow(/pull request number/);
    expect(commentTargetFromEnv({ GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "a/b", INSPA_PR: "7", GITHUB_API_URL: "https://ghe/api" })).toEqual({
      owner: "a",
      repo: "b",
      pr: 7,
      token: "t",
      apiUrl: "https://ghe/api",
    });
  });
});
