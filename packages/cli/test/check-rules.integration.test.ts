/** House rules (#1380): `.inspa/rules.md` in `inspa check` and in the `check` hook, in an app folder inside a repo. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { checkBranch, defaultRunner, describeChanges, runEdit, type AgentAdapter } from "@inspa/core";
import { checkEdited, decideHook } from "../src/agent-hooks.js";
import { run, type CheckReport, type CliIO } from "../src/index.js";
import { createIntentionalApi } from "../src/intentional-api.js";
import { findWorkspace, nodeWorkspaceFs } from "../src/workspace/index.js";

let root: string;
let app: string;

function git(...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8" });
}
function write(p: string, text: string) {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
}
async function check(...args: string[]) {
  const log = { out: "", err: "" };
  const sink: CliIO = { out: (t) => (log.out += t), err: (t) => (log.err += t) };
  const code = await run(["check", ...args], sink, app);
  return { code, ...log };
}

const CARD_CSS = ".card {\n  color: var(--color-accent);\n}\n";
const EDITED = ".card {\n  color: #ff0000;\n  margin-top: 1px;\n  padding: 13px;\n}\n";

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "inspa-check-rules-")));
  app = join(root, "app");
  git("init", "-q", "-b", "main");
  write("app/src/tokens.css", ":root {\n  --color-accent: #2b59ff;\n  --color-danger: #d92d20;\n  --space-2: 8px;\n  --space-4: 16px;\n}\n");
  write("app/src/Card.css", CARD_CSS);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  write("app/src/Card.css", EDITED);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("inspa check with house rules", () => {
  it("without rules everything is flagged and the report has no rules field", async () => {
    const report = JSON.parse((await check("--format", "json")).out) as CheckReport;
    expect(report.findings.map((f) => f.value)).toEqual(["#ff0000", "1px", "13px"]);
    expect(report).not.toHaveProperty("rules");
  });

  it("drops the values the rules allow, and says how many", async () => {
    write("app/.inspa/rules.md", "# House rules\n\n- Allow `1px` for hairline offsets.\n- Allow `13PX` in cards.\n- Never use red for totals.\n");
    const report = JSON.parse((await check("--format", "json")).out) as CheckReport;
    expect(report.findings.map((f) => f.value)).toEqual(["#ff0000"]);
    expect(report.summary).toEqual({ findings: 1, errors: 1, warnings: 0 });
    expect(report.rules).toEqual({ file: ".inspa/rules.md", allowed: 2 });

    const text = await check();
    expect(text.out).toContain("1 finding (1 error, 0 warnings) in added lines vs main");
    expect(text.out).toContain(" 2 more allowed by .inspa/rules.md.");
    expect((await check("--format", "markdown")).out).toContain("2 more allowed by .inspa/rules.md.");
  });

  it("rules that allow nothing change nothing but are reported as read", async () => {
    write("app/.inspa/rules.md", "- Cards never get a shadow.\n");
    const report = JSON.parse((await check("--format", "json")).out) as CheckReport;
    expect(report.findings).toHaveLength(3);
    expect(report.rules).toEqual({ file: ".inspa/rules.md", allowed: 0 });
    expect((await check()).out).not.toContain("allowed by");
  });

  it("--fail-on counts only what is left", async () => {
    write("app/.inspa/rules.md", "- Allow `#ff0000`, `1px` and `13px`.\n");
    const r = await check("--fail-on", "warn");
    expect(r.code).toBe(0);
    expect(r.out).toContain("No off-system values in added lines");
    expect(r.out).toContain("3 more allowed by .inspa/rules.md.");
  });
});

describe("the check hook in an app folder inside a repo", () => {
  it("compares with the last commit and applies the app's house rules", () => {
    write("app/.inspa/rules.md", "- Allow `1px` for hairline offsets.\n");
    const answer = decideHook("check", "claude", { cwd: app, tool_name: "Write", tool_input: { file_path: "src/Card.css" } }, app);
    expect(answer.code).toBe(2);
    expect(answer.stderr).toContain("2 findings on the lines you just changed");
    expect(answer.stderr).toContain("- src/Card.css:2  error  off-palette colour #ff0000  → use var(--color-danger)");
    expect(answer.stderr).toContain("- src/Card.css:4  warn   off-scale spacing 13px");
    expect(answer.stderr).not.toContain("1px\n");
    expect(answer.stderr).toContain("House rules (.inspa/rules.md):\n- Allow `1px` for hairline offsets.");
  });
});

/**
 * Team rules (#1496): one fixture project and one rules file, run through every design check.
 * The rules live at the workspace root; the app has a config of its own without a `check` key.
 * Each path must keep, re-level and silence the same findings.
 */
describe("team rules in inspa.config.json: every check agrees", () => {
  const BASE = (name: string) => `export function ${name}() {\n  return (\n    <div>\n    </div>\n  );\n}\n`;
  const CARD = [
    "export function Card() {",
    "  return (",
    "    <div>",
    '      <p style={{ color: "#ff0000" }}>kept, and a warning by the rules</p>', // 4
    "      <p style={{ padding: 13 }}>kept, and an error by the rules</p>", // 5
    "      <p style={{ borderRadius: 5 }}>radius is off</p>", // 6
    '      <p style={{ background: "#ffff00" }}>allowed value</p>', // 7
    "      {/* inspa-ignore-next-line spacing */}",
    "      <p style={{ margin: 3 }}>inline exception</p>", // 9
    "    </div>",
    "  );",
    "}",
    "",
  ].join("\n");
  const OLD = ["export function Old() {", "  return (", "    <div>", '      <p style={{ color: "#00ff00" }}>ignored folder</p>', "    </div>", "  );", "}", ""].join("\n");
  const RULES = {
    rules: { color: "warn", spacing: "error", radius: "off" },
    ignore: ["app/src/legacy/**"],
    allow: [{ kind: "color", value: "#ff0", note: "brand yellow, not a token yet" }],
  };
  /** What must be left, in every path: `file:line kind` → level. */
  const KEPT = { "src/Card.tsx:4 color": "warn", "src/Card.tsx:5 spacing": "error" };

  const keyed = (findings: readonly { file: string; line: number; kind: string; severity?: string }[]) =>
    Object.fromEntries(findings.map((f) => [`${f.file.replace(/^app\//, "")}:${f.line} ${f.kind}`, f.severity]));
  const edit = () => {
    write("app/src/Card.tsx", CARD);
    write("app/src/legacy/Old.tsx", OLD);
  };

  beforeEach(() => {
    write("package.json", JSON.stringify({ name: "repo", private: true, workspaces: ["app"] }));
    write("app/package.json", JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" }, scripts: { dev: "vite" } }));
    write("inspa.config.json", JSON.stringify({ check: RULES }, null, 2));
    write("app/inspa.config.json", JSON.stringify({ tokens: ["src/tokens.css"] }));
    write("app/src/tokens.css", ":root {\n  --color-accent: #2b59ff;\n  --color-danger: #d92d20;\n  --space-2: 8px;\n  --space-4: 16px;\n  --radius-2: 8px;\n}\n");
    write("app/src/Card.css", CARD_CSS);
    write("app/src/Card.tsx", BASE("Card"));
    write("app/src/legacy/Old.tsx", BASE("Old"));
    git("add", "-A");
    git("commit", "-q", "-m", "fixture");
  });

  it("the fixture has five findings and one inline exception when there are no rules", async () => {
    rmSync(join(root, "inspa.config.json"));
    edit();
    const report = JSON.parse((await check("--format", "json")).out) as CheckReport;
    expect(keyed(report.findings)).toEqual({
      "src/Card.tsx:4 color": "error",
      "src/Card.tsx:5 spacing": "warn",
      "src/Card.tsx:6 radius": "warn",
      "src/Card.tsx:7 color": "error",
      "src/legacy/Old.tsx:4 color": "error",
    });
    expect(report.summary.intentional).toBe(1);
    expect(report).not.toHaveProperty("config");
  });

  it("the rules are read from the folder the workspace module calls the root", () => {
    expect(findWorkspace(app, nodeWorkspaceFs).root).toBe(root);
  });

  it("inspa check: keeps two, at the configured levels, and counts what the config silenced", async () => {
    edit();
    const report = JSON.parse((await check("--format", "json")).out) as CheckReport;
    expect(keyed(report.findings)).toEqual(KEPT);
    expect(report.summary).toEqual({ findings: 2, errors: 1, warnings: 1, intentional: 1, silenced: 3 });
    expect(report.config).toEqual({ file: "../inspa.config.json", silenced: { ignore: 1, off: 1, allow: 1 } });
    const text = (await check()).out;
    expect(text).toContain("app/src/Card.tsx:4  warn   off-palette colour #ff0000");
    expect(text).toContain("app/src/Card.tsx:5  error  off-scale spacing 13");
    expect(text).toContain(" 3 silenced by ../inspa.config.json.");
  });

  it("--fail-on follows the configured levels", async () => {
    edit();
    // Spacing is an error by the rules: --fail-on error fails though the only colour left is a warning.
    expect((await check("--fail-on", "error")).code).toBe(1);
    write("inspa.config.json", JSON.stringify({ check: { ...RULES, rules: { color: "warn", spacing: "warn", radius: "off" } } }));
    expect((await check("--fail-on", "error")).code).toBe(0);
    expect((await check("--fail-on", "warn")).code).toBe(1);
    write("inspa.config.json", JSON.stringify({ check: { ...RULES, rules: { color: "off", spacing: "off", radius: "off" } } }));
    const none = await check("--fail-on", "warn");
    expect(none.code).toBe(0);
    expect(none.out).toContain("No off-system values in added lines");
  });

  it("inspa check: a bad config is exit code 2 with the key named", async () => {
    edit();
    write("inspa.config.json", JSON.stringify({ check: { rules: { spacing: "loud" } } }));
    const r = await check("--fail-on", "warn");
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toBe('inspa check: Invalid ../inspa.config.json: "check.rules.spacing" must be "off", "warn", "error" (got "loud")\n');
  });

  it("the check hook: the same two, and a bad config falls back to the defaults instead of stopping the agent", () => {
    edit();
    const files = [join(app, "src/Card.tsx"), join(app, "src/legacy/Old.tsx")];
    expect(keyed(checkEdited(app, files).findings)).toEqual(KEPT);
    const answer = decideHook("check", "claude", { cwd: app, tool_name: "Write", tool_input: { file_path: "src/Card.tsx" } }, app);
    expect(answer.code).toBe(2);
    expect(answer.stderr).toContain("2 findings on the lines you just changed");
    expect(answer.stderr).toContain("- src/Card.tsx:4  warn   off-palette colour #ff0000");
    expect(answer.stderr).toContain("- src/Card.tsx:5  error  off-scale spacing 13");

    write("inspa.config.json", JSON.stringify({ check: { rules: { spacng: "off" } } }));
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (m: string) => void said.push(m);
    try {
      expect(checkEdited(app, files).findings).toHaveLength(5);
      checkEdited(app, files);
    } finally {
      console.warn = warn;
    }
    expect(said.filter((m) => m.includes('"check.rules.spacng"'))).toHaveLength(1);
  });

  it("the check on each change (an edit's guardrail): the same two", async () => {
    const agent: AgentAdapter = {
      name: "writes-the-fixture",
      async run() {
        edit();
        return { summary: "ok" };
      },
    };
    const done = await runEdit({ root: app, selection: { src: "src/Card.tsx:3:5", component: "Card" }, prompt: "fill the card", agent }).result;
    expect(done.type).toBe("done");
    expect(keyed((done.type === "done" && done.findings) || [])).toEqual(KEPT);
  });

  it("the check on an option (variants): the same two", async () => {
    edit();
    const tokens = [
      { name: "--color-accent", value: "#2b59ff" },
      { name: "--color-danger", value: "#d92d20" },
      { name: "--space-2", value: "8px" },
      { name: "--space-4", value: "16px" },
      { name: "--radius-2", value: "8px" },
    ];
    const report = await describeChanges(app, ["src/Card.tsx", "src/legacy/Old.tsx"], { prompt: "x", context: { target: { file: "src/Card.tsx", line: 3 }, tokens } } as Parameters<typeof describeChanges>[2]);
    expect(keyed(report.findings ?? [])).toEqual(KEPT);
  });

  it("the hand-off check (a branch against its base): the same two", async () => {
    git("checkout", "-q", "-b", "feature");
    edit();
    git("add", "-A");
    git("commit", "-q", "-m", "edit");
    const checked = await checkBranch({ root: app, branch: "feature", baseRef: "main", base: "main", remote: "origin", run: defaultRunner });
    expect(checked).not.toHaveProperty("error");
    expect(keyed(("findings" in checked && checked.findings) || [])).toEqual(KEPT);
  });

  it("the live screen check (POST /api/intentional/list): the same two are left, at the same levels", async () => {
    edit();
    // What the page check finds on screen: one value per element, as the browser computes it.
    const page = [
      { src: "src/Card.tsx:4:7", kind: "color", value: "rgb(255, 0, 0)" },
      { src: "src/Card.tsx:5:7", kind: "spacing", value: "13px" },
      { src: "src/Card.tsx:6:7", kind: "radius", value: "5px" },
      { src: "src/Card.tsx:7:7", kind: "color", value: "rgb(255, 255, 0)" },
      { src: "src/Card.tsx:9:7", kind: "spacing", value: "3px" },
      { src: "src/legacy/Old.tsx:4:7", kind: "color", value: "rgb(0, 255, 0)" },
    ];
    const api = createIntentionalApi({ root: app });
    const server = createServer((req, res) => void (api(req, res, new URL(req.url ?? "/", "http://x").pathname) || res.writeHead(404).end()));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    let body: { intentional: Record<string, string[]>; rules?: { file: string; levels: Record<string, string> } };
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/intentional/list`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ srcs: page.map((v) => v.src), values: page }),
      });
      body = (await res.json()) as typeof body;
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
    // The editor's lookup (designCheckModel.isIntentional): `*`, the kind, or this very value.
    const hidden = (v: (typeof page)[number]) => {
      const kinds = body.intentional[v.src] ?? [];
      return kinds.includes("*") || kinds.includes(v.kind) || kinds.includes(`${v.kind}=${v.value}`);
    };
    const left = page.filter((v) => !hidden(v)).map((v) => ({ file: v.src.replace(/:\d+$/, "").replace(/:\d+$/, ""), line: Number(v.src.split(":")[1]), kind: v.kind, severity: body.rules?.levels[v.kind] }));
    expect(keyed(left)).toEqual(KEPT);
    expect(body.rules?.file).toBe("../inspa.config.json");
    expect(body.intentional["src/legacy/Old.tsx:4:7"]).toEqual(["*"]);
    expect(body.intentional["src/Card.tsx:7:7"]).toContain("color=rgb(255, 255, 0)");
  });
});
