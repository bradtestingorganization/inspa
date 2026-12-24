/**
 * "Send to engineers" for HTML/CSS projects: the package's contents, the token diff and exports, the component
 * inventory, and the gh commands. git runs for real in a temporary repository; `gh` and `git push` are recorded,
 * never run: no test reaches GitHub.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultRunner, parseJsonTokens, type CommandRunner, type Screenshotter } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseHandoffArgs, runHandoff } from "./handoff-cli.js";
import {
  componentInventory,
  diffTokens,
  ghDraftPrArgs,
  ghIssueArgs,
  parseTokens,
  readHandoffConfig,
  sendToEngineers,
  tokenDiffTable,
  tokensToDtcg,
  tokensToTailwind,
} from "./handoff.js";
import { createStaticProject } from "./project.js";

let root = "";
let project = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-handoff-"));
  project = createStaticProject(root, "Acme").path;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const git = (args: string[], cwd = project) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** Real git, except `push`; `gh` answers from `answers` (by its first two words). Every call is recorded. */
function recorder(answers: Record<string, string> = {}) {
  const calls: { cmd: string; args: string[]; cwd: string; body?: string }[] = [];
  const run: CommandRunner = async (cmd, args, { cwd }) => {
    const bodyAt = args.indexOf("--body-file");
    calls.push({ cmd, args, cwd, ...(bodyAt >= 0 ? { body: readFileSync(args[bodyAt + 1]!, "utf8") } : {}) });
    if (cmd === "git" && args[0] === "push") return { code: 0, stdout: "", stderr: "" };
    if (cmd === "gh") {
      if (args[0] === "repo" && args[1] === "clone") {
        execFileSync("git", ["init", "-q", "-b", "main", args[3]!]);
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: answers[`${args[0]} ${args[1]}`] ?? "", stderr: "" };
    }
    return defaultRunner(cmd, args, { cwd });
  };
  return { run, calls };
}

/** Writes a tiny file for each shot, like the real browser would write a PNG. */
const fakeShots: Screenshotter = async (requests) => {
  for (const r of requests) writeFileSync(r.pageFile, "png");
  return requests.map((r) => r.pageFile);
};

function changeDesign() {
  const tokens = path.join(project, "styles", "tokens.css");
  writeFileSync(
    tokens,
    readFileSync(tokens, "utf8")
      .replace("--color-accent: #0f6e66;", "--color-accent: #5b3df5;")
      .replace("--radius-lg: 12px;", "--radius-lg: 12px;\n  --radius-xl: 20px;"),
  );
  writeFileSync(
    path.join(project, "pricing.html"),
    readFileSync(path.join(project, "pricing.html"), "utf8").replace("One plan to start with.", "Three plans."),
  );
}

describe("tokens", () => {
  it("diffs tokens.css as a table and exports it as DTCG JSON and Tailwind", () => {
    const before = parseTokens(":root {\n  /* --ignored: 1px; */\n  --color-accent: #0f6e66;\n  --space-2: 8px;\n  --old: 1px }");
    const after = parseTokens(":root { --color-accent: #5b3df5; --space-2: 8px; --radius-xl: 20px; }");
    const changes = diffTokens(before, after);
    expect(changes).toEqual([
      { name: "--color-accent", kind: "changed", before: "#0f6e66", after: "#5b3df5" },
      { name: "--old", kind: "removed", before: "1px" },
      { name: "--radius-xl", kind: "added", after: "20px" },
    ]);
    expect(tokenDiffTable(changes)).toContain("| `--color-accent` | `#0f6e66` | `#5b3df5` | changed |");
    expect(tokensToDtcg(after)).toEqual({
      color: { accent: { $value: { colorSpace: "srgb", components: [0.3569, 0.2392, 0.9608], hex: "#5b3df5" }, $type: "color" } },
      space: { "2": { $value: { value: 8, unit: "px" }, $type: "dimension" } },
      radius: { xl: { $value: { value: 20, unit: "px" }, $type: "dimension" } },
    });
    expect(tokensToTailwind(after)).toContain(`"colors": {\n    "accent": "#5b3df5"`);
  });
});

/**
 * The DTCG 2025.10 format rules the handoff's tokens.json must meet (#1694): every token has a
 * `$value`; a typed token's value is an alias or that type's 2025.10 shape (colour: colorSpace +
 * 3 components [+ alpha, 6-digit hex]; dimension: number value + px/rem; fontFamily: string or
 * string array); an untyped token's value is an alias (else its type is unknown).
 */
function dtcg2025Errors(doc: unknown): string[] {
  const errors: string[] = [];
  const isAlias = (v: unknown) => typeof v === "string" && /^\{[^{}]+\}$/.test(v);
  const visit = (node: Record<string, unknown>, at: string, inherited?: string) => {
    const type = typeof node.$type === "string" ? node.$type : inherited;
    if ("$value" in node) {
      const v = node.$value as Record<string, unknown>;
      if (isAlias(v)) return;
      if (type === "color") {
        const ok =
          typeof v?.colorSpace === "string" &&
          Array.isArray(v.components) &&
          v.components.length === 3 &&
          v.components.every((c) => typeof c === "number" || c === "none") &&
          (v.alpha === undefined || (typeof v.alpha === "number" && v.alpha >= 0 && v.alpha <= 1)) &&
          (v.hex === undefined || /^#[0-9a-fA-F]{6}$/.test(String(v.hex)));
        if (!ok) errors.push(`${at}: not a 2025.10 colour`);
      } else if (type === "dimension") {
        if (typeof v?.value !== "number" || !["px", "rem"].includes(String(v.unit))) errors.push(`${at}: not a 2025.10 dimension`);
      } else if (type === "fontFamily") {
        if (typeof v !== "string" && !(Array.isArray(v) && v.every((x) => typeof x === "string"))) errors.push(`${at}: not a fontFamily`);
      } else if (type === undefined) errors.push(`${at}: no $type`);
      return;
    }
    for (const [k, v] of Object.entries(node)) if (!k.startsWith("$") && v && typeof v === "object") visit(v as Record<string, unknown>, `${at}.${k}`, type);
  };
  visit(doc as Record<string, unknown>, "$");
  return errors;
}

describe("the handoff tokens.json (DTCG 2025.10)", () => {
  it("validates against the 2025.10 format and re-imports to the same tokens", () => {
    const tokens = parseTokens(
      ":root { --color-accent: #5b3df5; --color-ink: oklch(0.3 0.02 260); --color-link: var(--color-accent); --space-2: 8px; --radius-xl: 1.25rem; --font-body: Inter, sans-serif; }",
    );
    const doc = tokensToDtcg(tokens);
    expect(dtcg2025Errors(JSON.parse(JSON.stringify(doc)))).toEqual([]);
    expect(doc.color!.ink).toEqual({ $value: { colorSpace: "oklch", components: [0.3, 0.02, 260] }, $type: "color" });
    const back = new Map(parseJsonTokens(JSON.parse(JSON.stringify(doc))).map((t) => [t.name, t.value]));
    expect(back).toEqual(
      new Map([
        ["--color-accent", "#5b3df5"],
        ["--color-ink", "oklch(0.3 0.02 260)"],
        ["--color-link", "{color.accent}"],
        ["--space-2", "8px"],
        ["--radius-xl", "1.25rem"],
        ["--font-body", "Inter, sans-serif"],
      ]),
    );
  });

  it("drops the type of a value 2025.10 can't hold in that type, instead of claiming it", () => {
    expect(tokensToDtcg(parseTokens(":root { --space-fluid: clamp(1rem, 2vw, 2rem); }"))).toEqual({ space: { fluid: { $value: "clamp(1rem, 2vw, 2rem)" } } });
  });
});

describe("the component inventory", () => {
  it("names each partial, lists its props and the pages that use it", () => {
    const inventory = componentInventory(project);
    const card = inventory.find((c) => c.file === "components/feature-card.html")!;
    expect(card).toEqual({
      file: "components/feature-card.html",
      name: "FeatureCard",
      description: "a titled card with one short paragraph.",
      props: ["title", "body"],
      usedIn: ["index.html", "pricing.html"],
    });
    expect(inventory.map((c) => c.name)).toEqual(["Button", "FeatureCard", "SiteFooter", "SiteHeader"]);
  });
});

describe("sendToEngineers", () => {
  it("writes the package (site, before/after shots, token diff, inventory, HANDOFF.md), commits it, and opens an issue linking the design commit", async () => {
    git(["remote", "add", "origin", "https://github.com/designer/acme-design.git"]);
    changeDesign();
    const { run, calls } = recorder({ "issue create": "https://github.com/acme/web/issues/7" });
    const result = await sendToEngineers(project, {
      title: "New pricing",
      notes: "Three plans now.",
      pageNotes: { "pricing.html": "The table is new." },
      to: "acme/web",
      date: "2026-11-23",
      run,
      screenshot: fakeShots,
    });

    const pkg = path.join(project, "handoffs", "2026-11-23-new-pricing");
    expect(result.pkg.dir).toBe(pkg);
    for (const f of [
      "HANDOFF.md",
      "tokens.json",
      "tailwind.tokens.js",
      "components.json",
      "site/index.html",
      "site/styles/tokens.css",
      "site/components/button.html",
      "screenshots/index-after.png",
      "screenshots/pricing-before.png",
      "screenshots/pricing-after.png",
    ]) {
      expect(existsSync(path.join(pkg, f)), f).toBe(true);
    }
    expect(existsSync(path.join(pkg, "site", ".git"))).toBe(false);
    const spec = readFileSync(path.join(pkg, "HANDOFF.md"), "utf8");
    expect(spec).toContain("# New pricing");
    expect(spec).toContain("Three plans now.");
    expect(spec).toContain("The table is new.");
    expect(spec).toContain("| `--color-accent` | `#0f6e66` | `#5b3df5` | changed |");
    expect(spec).toContain("| `--radius-xl` | — | `20px` | added |");
    expect(spec).toContain("| `components/feature-card.html` | `FeatureCard` | `title`, `body` | index.html, pricing.html |");
    expect(spec).toContain("![Before](screenshots/pricing-before.png)");
    // tokens.css changed, so every page did.
    expect(spec).toContain("### Acme (`index.html`)\n");
    expect(spec).toContain("- `pricing.html`");

    // Committed with the design, pushed to the design repository, then the issue.
    expect(git(["log", "-1", "--format=%s"])).toBe("inspa handoff: New pricing");
    expect(git(["status", "--porcelain"])).toBe("");
    expect(result.commit).toBe(git(["rev-parse", "HEAD"]));
    expect(calls.some((c) => c.cmd === "git" && c.args.join(" ") === "push origin HEAD")).toBe(true);
    expect(calls.filter((c) => c.cmd === "gh")[0]!.args).toEqual(["auth", "status"]);
    const issue = calls.filter((c) => c.cmd === "gh")[1]!;
    expect(issue.args.slice(0, 6)).toEqual(["issue", "create", "--repo", "acme/web", "--title", "Design hand-off: New pricing"]);
    expect(issue.args[6]).toBe("--body-file");
    expect(issue.body).toContain(`https://github.com/designer/acme-design/commit/${result.commit}`);
    expect(issue.body).toContain(
      `https://github.com/designer/acme-design/blob/${result.commit}/handoffs/2026-11-23-new-pricing/screenshots/pricing-after.png?raw=true`,
    );
    expect(issue.body).toContain("| `--color-accent` |");
    expect(result.url).toBe("https://github.com/acme/web/issues/7");
    // The repository is remembered.
    expect(readHandoffConfig(project)).toEqual({ engineersRepo: "acme/web", mode: "issue" });
  });

  it("the next hand-off compares with the last one", async () => {
    const { run } = recorder();
    await sendToEngineers(project, { title: "First", noSend: true, date: "2026-11-23", run, screenshot: null });
    changeDesign();
    const second = await sendToEngineers(project, { title: "Second", noSend: true, date: "2026-11-24", run, screenshot: null });
    expect(second.pkg.base).toBe(git(["rev-parse", "HEAD~1"]));
    expect(second.pkg.changedFiles).toEqual(["pricing.html", "styles/tokens.css"]);
    expect(second.pkg.tokenChanges.map((c) => c.name)).toEqual(["--color-accent", "--radius-xl"]);
  });

  it("refuses an issue for a design folder that is not on GitHub, and says what to do", async () => {
    const { run, calls } = recorder();
    await expect(sendToEngineers(project, { title: "x", to: "acme/web", run, screenshot: null })).rejects.toThrow(/not on GitHub.*--draft-pr/);
    expect(calls.filter((c) => c.cmd === "gh").map((c) => c.args.join(" "))).toEqual(["auth status"]);
  });

  it("as a draft pull request: forks, adds the package under design/handoffs/ on a branch, and opens a draft PR", async () => {
    const { run, calls } = recorder({ "api user": "designer", "pr create": "https://github.com/acme/web/pull/12" });
    const result = await sendToEngineers(project, { title: "New pricing", to: "acme/web", mode: "draft-pr", date: "2026-11-23", run, screenshot: null });
    const gh = calls.filter((c) => c.cmd === "gh").map((c) => c.args.slice(0, 4).join(" "));
    expect(gh).toEqual([
      "auth status",
      "api user --jq .login",
      "repo fork acme/web --clone=false",
      expect.stringMatching(/^repo clone designer\/web /),
      "pr create --repo acme/web",
    ]);
    const pr = calls.find((c) => c.cmd === "gh" && c.args[0] === "pr")!;
    expect(pr.args).toEqual(
      ghDraftPrArgs("acme/web", "designer", "inspa/handoff-2026-11-23-new-pricing", "Design hand-off: New pricing", pr.args[pr.args.length - 1]!),
    );
    expect(pr.body).toContain("adds `design/handoffs/2026-11-23-new-pricing/` only");
    const add = calls.find((c) => c.cmd === "git" && c.args[0] === "add" && c.args.includes("--"))!;
    expect(add.args).toEqual(["add", "--", "design/handoffs/2026-11-23-new-pricing"]);
    expect(calls.some((c) => c.cmd === "git" && c.args.join(" ") === "push -u origin inspa/handoff-2026-11-23-new-pricing")).toBe(true);
    expect(result.url).toBe("https://github.com/acme/web/pull/12");
  });

  it("asks for the engineers' repository once", async () => {
    const { run } = recorder();
    await expect(sendToEngineers(project, { title: "x", run, screenshot: null })).rejects.toThrow(/--to acme\/web/);
    await expect(sendToEngineers(project, { title: "x", to: "not a repo", run, screenshot: null })).rejects.toThrow(/owner\/name/);
  });
});

describe("inspa handoff", () => {
  it("builds the issue command", () => {
    expect(ghIssueArgs("acme/web", "T", "/tmp/b.md")).toEqual(["issue", "create", "--repo", "acme/web", "--title", "T", "--body-file", "/tmp/b.md"]);
  });

  it("parses its options", () => {
    expect(parseHandoffArgs(["New", "pricing", "--to", "acme/web", "--draft-pr", "--note", "index.html=Hero is new", "--dry-run"])).toMatchObject({
      title: "New pricing",
      to: "acme/web",
      mode: "draft-pr",
      pageNotes: { "index.html": "Hero is new" },
      dryRun: true,
    });
  });

  it("sends and writes nothing when GitHub isn't connected", async () => {
    const run: CommandRunner = async (cmd, args, o) => (cmd === "gh" ? { code: 4, stdout: "", stderr: "gh auth login" } : defaultRunner(cmd, args, o));
    await expect(sendToEngineers(project, { title: "Hello", to: "acme/web", run, screenshot: null })).rejects.toThrow(
      /GitHub isn't connected, so nothing was sent/,
    );
    expect(existsSync(path.join(project, "handoffs"))).toBe(false);
  });

  it("--dry-run prints the gh command and pushes nothing", async () => {
    git(["remote", "add", "origin", "https://github.com/designer/acme-design.git"]);
    const { run, calls } = recorder();
    const out: string[] = [];
    const code = await runHandoff(
      ["Hello", "--to", "acme/web", "--dry-run", "--no-screenshots"],
      { out: (t) => out.push(t), err: (t) => out.push(t) },
      project,
      { run, date: "2026-11-23" },
    );
    expect(code).toBe(0);
    expect(out.join("")).toMatch(/Would run: gh issue create --repo acme\/web --title Design hand-off: Hello --body-file/);
    expect(calls.filter((c) => c.cmd === "gh" || c.args[0] === "push")).toEqual([]);
  });
});
