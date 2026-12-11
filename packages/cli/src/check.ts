/**
 * `inspa check`: the Design Check. Diffs the working tree against a base ref and
 * flags hard-coded colours, px spacing, font sizes and border radii on *added lines
 * only* (`.ts/.tsx/.css`), against the project's discovered design tokens (MISSION
 * principle 2), and raw `<button>`/`<a>`/`<input>`… where a shared component wraps
 * that element (#753). It also checks the draft import boundary across the whole project
 * (#819, master doc › drafts stay out of the app until made real): an app file importing
 * `inspa/drafts/…`, or a draft importing what the app couldn't, fails the check.
 *
 * The engine is `checkDiff` in @inspa/core; this module only gathers the
 * before/after contents from git and formats the result.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  applyRules,
  checkDiff,
  checkRebuilt,
  checkRulesError,
  checkRulesFor,
  componentsWithSource,
  discoverTokens,
  githubCommentClient,
  loadCheckRules,
  loadConfig,
  readHouseRules,
  applyHouseRules,
  checkDraftImports,
  formatDraftImportFinding,
  renderComment,
  severityFor,
  sortFindings,
  suggestLine,
  upsertComment,
  type CommentClient,
  type DraftImportFinding,
  type Finding,
} from "@inspa/core";

export { suggestLine };

export type CheckFormat = "text" | "json" | "markdown";
export type FailOn = "error" | "warn" | "never";
export type Severity = "error" | "warn";

export interface CheckOptions {
  help: boolean;
  /** Base ref to diff against. Default: merge-base of HEAD with the default branch. */
  base?: string;
  format: CheckFormat;
  failOn: FailOn;
  /** Also create/update the sticky Design Check comment on the GitHub PR (#174). */
  comment: boolean;
}

/** One finding in `--format json` (schemaVersion 1). */
export interface CheckFinding {
  /** Path relative to the git repository root (forward slashes). */
  file: string;
  /** 1-based line in the working-tree file. */
  line: number;
  kind: Finding["kind"];
  /**
   * `error` for colours (off-palette), `warn` for spacing, font sizes and radii (off-scale) and rebuilt
   * components, unless `"check": { "rules" }` in `inspa.config.json` sets another level for the kind (#1496).
   */
  severity: Severity;
  /** The hard-coded value as written, e.g. `#ff0000` or `12px`. */
  value: string;
  /**
   * Suggested token (`--color-accent`), or null when none is known. For `rebuilt-component`,
   * the component to use: `<Button> (src/components/Button.tsx)`.
   */
  suggestion: string | null;
}

/** The stable `--format json` document. Bump `schemaVersion` on any breaking change. */
export interface CheckReport {
  schemaVersion: 1;
  base: { ref: string; sha: string };
  tokens: { files: string[]; count: number };
  /** Changed files that were checked (`.ts/.tsx/.css`, repo-relative). */
  files: string[];
  findings: CheckFinding[];
  /**
   * `intentional`: added values an inline `inspa-ignore-*` comment marks as on purpose (not findings).
   * `silenced`: added values the team rules in `inspa.config.json` silence (not findings; `config` says why).
   * Both are only present when there are any.
   */
  summary: { findings: number; errors: number; warnings: number; intentional?: number; silenced?: number };
  /** Set when the check could not judge anything (e.g. no tokens found). */
  message?: string;
  /**
   * House rules (#1380): present when the project has `.inspa/rules.md`. `allowed` is how many
   * findings were dropped because the rules allow their value ("- Allow `1px`").
   */
  rules?: { file: string; allowed: number };
  /**
   * Team rules (#1496): present when an `inspa.config.json` with a `check` key applies. `file` is
   * relative to the folder the check ran in; `silenced` counts the findings dropped because their
   * file matches `ignore`, their kind is `"off"`, or their value is on the `allow` list.
   */
  config?: TeamRulesReport;
  /**
   * The draft import boundary (#819): every import across it in the whole project (not only the
   * diff), as core's `checkDraftImports` finds them. Present only when there are any; any at all
   * fails the check (exit 1) whatever `--fail-on` says.
   */
  draftImports?: DraftImportFinding[];
}

export interface TeamRulesReport {
  file: string;
  silenced: { ignore: number; off: number; allow: number };
}

export const CHECK_HELP = `Usage: inspa check [--base <ref>] [--format text|json|markdown] [--fail-on error|warn|never] [--comment]

Design Check: flag hard-coded colours, px spacing, font sizes and border radii on the lines you ADDED
(in .ts, .tsx and .css files) that bypass your project's design tokens, and raw
<button>/<a>/<input>/<select>/<textarea>/<table>/<dialog> where one of your shared
components (src/components, or "components" in inspa.config.json) wraps it.
Team rules: "check": { "rules", "ignore", "allow" } in inspa.config.json (the app's,
else the workspace root's) set a level per kind, skip folders and allow values.
Diffs the working tree (committed + uncommitted + untracked changes) against the base.
Run it from your app's folder; tokens are discovered there (tokens.css, *.tokens.css,
theme.css, tokens.json, or "tokens" in inspa.config.json).
Drafts: across the whole project, an app file that imports from inspa/drafts/, or a draft
that imports something the app couldn't (an undeclared package, a path outside the project),
is a finding that always fails the check: drafts stay out of the app until made real.

Options:
      --base <ref>      Compare against this ref (default: merge-base of HEAD with the
                        default branch: origin/HEAD, main or master)
      --format <fmt>    text (default), json (stable schema), or markdown (for a PR comment,
                        with GitHub suggestion blocks where a token replacement is known)
      --fail-on <lvl>   Exit 1 when there are findings at this level: error (colours, and
                        any kind the team rules set to "error"), warn (any finding) or
                        never (default)
      --comment         In GitHub Actions on a pull_request: also create or update ONE
                        sticky "Inspa Design Check" comment on the PR (needs GITHUB_TOKEN
                        with pull-requests: write; unchanged results are not re-posted)
  -h, --help            Show this help

Exit codes: 0 ok, 1 findings at the --fail-on level or any draft import finding, 2 the check couldn't run
(not a git repo, unknown --base, invalid token file, invalid "check" in inspa.config.json).
`;

export class CheckUsageError extends Error {}

/** Parse the arguments after `check`. Throws CheckUsageError on bad input. */
export function parseCheckArgs(argv: readonly string[]): CheckOptions {
  const opts: CheckOptions = { help: false, format: "text", failOn: "never", comment: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.indexOf("=");
    const name = raw.startsWith("--") && eq > 0 ? raw.slice(0, eq) : raw;
    const inline = raw.startsWith("--") && eq > 0 ? raw.slice(eq + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) return inline;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) throw new CheckUsageError(`Option ${name} needs a value`);
      i++;
      return next;
    };
    switch (name) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--base":
        opts.base = value();
        break;
      case "--comment":
        if (inline !== undefined) throw new CheckUsageError("--comment takes no value");
        opts.comment = true;
        break;
      case "--format": {
        const v = value();
        if (v !== "text" && v !== "json" && v !== "markdown") {
          throw new CheckUsageError(`--format must be text, json or markdown (got "${v}")`);
        }
        opts.format = v;
        break;
      }
      case "--fail-on": {
        const v = value();
        if (v !== "error" && v !== "warn" && v !== "never") {
          throw new CheckUsageError(`--fail-on must be error, warn or never (got "${v}")`);
        }
        opts.failOn = v;
        break;
      }
      default:
        throw new CheckUsageError(name.startsWith("-") ? `Unknown option: ${name}` : `Unexpected argument: ${name}`);
    }
  }
  return opts;
}

export class CheckError extends Error {}

function git(cwd: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (r.error) throw new CheckError(`Could not run git: ${r.error.message}`);
  return { ok: r.status === 0, out: r.stdout ?? "", err: (r.stderr ?? "").trim() };
}

function verifyCommit(cwd: string, ref: string): string | undefined {
  const r = git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.ok ? r.out.trim() : undefined;
}

/** The default base: merge-base of HEAD with origin/HEAD, main or master (whichever exists first). */
function defaultBase(cwd: string): { ref: string; sha: string } {
  const candidates: string[] = [];
  const head = git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (head.ok && head.out.trim()) candidates.push(head.out.trim());
  candidates.push("origin/main", "main", "origin/master", "master");
  for (const ref of candidates) {
    if (!verifyCommit(cwd, ref)) continue;
    const mb = git(cwd, ["merge-base", "HEAD", ref]);
    if (mb.ok && mb.out.trim()) return { ref, sha: mb.out.trim() };
  }
  throw new CheckError("Couldn't find the default branch (origin/HEAD, main or master). Pass --base <ref>.");
}

export interface DiffFiles {
  /** Repo-relative path → contents at the base (renamed files keyed by their new path). */
  before: Record<string, string>;
  /** Repo-relative path → working-tree contents. */
  after: Record<string, string>;
}

/** Collect before/after contents of every changed (incl. untracked) file under `cwd`. */
export function collectDiff(cwd: string, top: string, sha: string): DiffFiles {
  const before: Record<string, string> = {};
  const after: Record<string, string> = {};
  const diff = git(cwd, ["-c", "core.quotepath=off", "diff", "--name-status", "-z", "-M", "--no-ext-diff", sha, "--", "."]);
  if (!diff.ok) throw new CheckError(`git diff failed: ${diff.err}`);
  const parts = diff.out.split("\0").filter((p) => p !== "");
  const changed: { path: string; oldPath?: string }[] = [];
  for (let i = 0; i < parts.length; ) {
    const status = parts[i++]!;
    if (status.startsWith("R") || status.startsWith("C")) {
      const oldPath = parts[i++]!;
      changed.push({ path: parts[i++]!, oldPath });
    } else if (status.startsWith("D")) {
      i++;
    } else if (status.startsWith("A")) {
      changed.push({ path: parts[i++]! });
    } else {
      const p = parts[i++]!;
      changed.push({ path: p, oldPath: p });
    }
  }
  const untracked = git(cwd, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z", "--", "."]);
  if (untracked.ok) {
    for (const p of untracked.out.split("\0")) if (p) changed.push({ path: p });
  }
  for (const { path, oldPath } of changed) {
    const abs = join(top, path);
    if (!existsSync(abs)) continue;
    after[path] = readFileSync(abs, "utf8");
    if (oldPath !== undefined) {
      const show = spawnSync("git", ["show", `${sha}:${oldPath}`], { cwd: top, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
      if (show.status === 0) before[path] = show.stdout;
    }
  }
  return { before, after };
}

/** How a finding of each kind is named in text output and agent messages. */
export const KIND_LABEL: Record<Finding["kind"], string> = {
  color: "off-palette colour",
  spacing: "off-scale spacing",
  "font-size": "off-scale font size",
  radius: "off-scale radius",
  "rebuilt-component": "rebuilt component",
  "client-boundary": "client-only code in a Server Component",
};

/** The level of a kind when no team rules say otherwise (core's `severityFor` is the one that reads them). */
export function severityOf(kind: Finding["kind"]): Severity {
  return severityFor(undefined, kind);
}

/** The report plus the working-tree sources it was built from (for suggestion blocks). */
export interface CheckResult {
  report: CheckReport;
  sources: Readonly<Record<string, string>>;
}

/** Run the check and build the report (no output, no exit code). */
export function runCheckReport(cwd: string, base?: string): CheckResult {
  const topRes = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!topRes.ok) throw new CheckError(`Not inside a git repository: ${cwd}`);
  const top = topRes.out.trim();

  let baseInfo: { ref: string; sha: string };
  if (base !== undefined) {
    const sha = verifyCommit(cwd, base);
    if (!sha) throw new CheckError(`Unknown --base ref: ${base}`);
    baseInfo = { ref: base, sha };
  } else {
    baseInfo = defaultBase(cwd);
  }

  const { before, after } = collectDiff(cwd, top, baseInfo.sha);
  const files = Object.keys(after)
    .filter((f) => /\.(tsx?|jsx|css)$/.test(f))
    .sort();
  // Component paths as repo-relative paths, like the keys of `after`.
  // Ask git rather than `relative(top, cwd)`: on macOS tmpdir is /var -> /private/var, so `top`
  // (a real path) and `cwd` (maybe via a symlink) share no prefix and the path came out as ../..
  const prefixRes = git(cwd, ["rev-parse", "--show-prefix"]);
  const prefix = prefixRes.ok ? prefixRes.out.trim().replace(/\/+$/, "") : relative(top, cwd).replace(/\\/g, "/");
  const checked = checkContents(cwd, { before, after }, prefix, { strictRules: true });
  const report: CheckReport = {
    schemaVersion: 1,
    base: baseInfo,
    tokens: checked.tokens,
    files,
    findings: checked.findings,
    summary: {
      ...summarize(checked.findings),
      ...(checked.intentional ? { intentional: checked.intentional } : {}),
      ...(checked.silenced ? { silenced: checked.silenced } : {}),
    },
    ...(checked.message ? { message: checked.message } : {}),
    ...(checked.rules ? { rules: checked.rules } : {}),
    ...(checked.config ? { config: checked.config } : {}),
  };
  // The draft boundary is project-wide, not diff-only: a draft can break it without being in this diff.
  const draftImports = checkDraftImports(cwd);
  if (draftImports.length) report.draftImports = draftImports;
  return { report, sources: after };
}

const NO_TOKENS =
  'No design tokens found (looked for tokens.css, *.tokens.css, theme.css, tokens.json, or "tokens" in inspa.config.json). Nothing to check against.';

function summarize(findings: readonly CheckFinding[]): CheckReport["summary"] {
  return {
    findings: findings.length,
    errors: findings.filter((f) => f.severity === "error").length,
    warnings: findings.filter((f) => f.severity === "warn").length,
  };
}

/** What `checkContents` found in a set of before/after file contents. */
export interface ContentsCheck {
  tokens: { files: string[]; count: number };
  findings: CheckFinding[];
  /** Set when the check could not judge anything (no tokens found). */
  message?: string;
  /** House rules (#1380), when the project has `.inspa/rules.md`. */
  rules?: { file: string; allowed: number };
  /** The rules' text, for callers that hand findings to an agent (`inspa hook`). */
  rulesText?: string;
  /** Added values an `inspa-ignore` comment marks as intentional (#1376); not in `findings`. */
  intentional?: number;
  /** Team rules (#1496), when an `inspa.config.json` with a `check` key applies. */
  config?: TeamRulesReport;
  /** Added values the team rules silence; not in `findings`. */
  silenced?: number;
}

export interface CheckContentsOptions {
  /**
   * What a broken `"check"` key does. True (`inspa check`): throw CheckError naming the key.
   * False (the default: the hook, anything inside an edit): report it once and use the defaults.
   */
  strictRules?: boolean;
}

/**
 * The Design Check engine over file contents: off-system values and rebuilt components on the
 * lines added between `before` and `after`, minus what the house rules allow (#1380). Shared by
 * `inspa check` (a git diff) and `inspa hook post-edit` (the file an agent just edited).
 * Keys of `before` / `after` are paths relative to the repository root; `prefix` is `cwd`'s path
 * inside it ("" when `cwd` is the root). Throws CheckError on an invalid token file or config.
 */
export function checkContents(cwd: string, { before, after }: DiffFiles, prefix = "", opts: CheckContentsOptions = {}): ContentsCheck {
  let tokenSet;
  let config;
  try {
    config = loadConfig(cwd);
    tokenSet = discoverTokens(cwd, config);
  } catch (e) {
    throw new CheckError((e as Error).message);
  }
  // Team rules (#1496): the one reader in core. Checked before anything else, so a broken file is
  // exit code 2 in `inspa check` even when there is nothing to check yet.
  const teamRules = opts.strictRules ? loadCheckRules(cwd) : checkRulesFor(cwd);
  const broken = opts.strictRules ? checkRulesError(teamRules) : undefined;
  if (broken) throw new CheckError(broken);
  const out: ContentsCheck = { tokens: { files: tokenSet.files, count: tokenSet.tokens.length }, findings: [] };
  const houseRules = readHouseRules(cwd);
  if (houseRules) {
    out.rules = { file: houseRules.file, allowed: 0 };
    out.rulesText = houseRules.text;
  }
  if (tokenSet.tokens.length === 0) {
    out.message = NO_TOKENS;
    return out;
  }
  const tokens = tokenSet.tokens.map((t) => ({ name: t.name, value: t.value }));
  let rebuilt: Finding[] = [];
  try {
    rebuilt = checkRebuilt({ before, after, components: componentsWithSource(cwd, config, prefix) });
  } catch {
    // an unreadable components folder never hides the token findings
  }
  const all = sortFindings([...checkDiff({ before, after, tokens }), ...rebuilt]);
  const allowed = applyHouseRules(all, houseRules);
  // Inline exceptions (`inspa-ignore-next-line`, `inspa-ignore-line`) are not findings (#1376).
  // Then the team rules. Finding paths are relative to the repository root: `prefix` levels above `cwd`.
  const base = resolve(
    cwd,
    ...prefix
      .split("/")
      .filter(Boolean)
      .map(() => ".."),
  );
  const ruled = applyRules(allowed, { contents: after, rules: teamRules, base });
  if (out.rules) out.rules.allowed = all.length - allowed.length;
  if (ruled.intentional.length) out.intentional = ruled.intentional.length;
  if (teamRules.file && !teamRules.errors.length) {
    out.config = { file: relative(cwd, teamRules.file).replace(/\\/g, "/"), silenced: ruled.silencedBy };
    if (ruled.silenced.length) out.silenced = ruled.silenced.length;
  }
  out.findings = ruled.findings.map((f) => ({
    file: f.file,
    line: f.line,
    kind: f.kind,
    severity: f.severity ?? severityOf(f.kind),
    value: f.value,
    suggestion: f.suggestion ?? null,
  }));
  return out;
}

const cssVar = (name: string) => `var(${name.startsWith("--") ? name : `--${name}`})`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function summaryLine(r: CheckReport): string {
  const { findings, errors, warnings } = r.summary;
  const base = `${r.base.ref === r.base.sha ? r.base.sha.slice(0, 7) : `${r.base.ref} (${r.base.sha.slice(0, 7)})`}`;
  const marked = r.summary.intentional
    ? ` ${r.summary.intentional} marked as intentional (inspa-ignore) ${r.summary.intentional === 1 ? "is" : "are"} not counted.`
    : "";
  if (findings === 0) return `No off-system values in added lines vs ${base} (${plural(r.files.length, "file")} checked).${marked}`;
  return `${plural(findings, "finding")} (${plural(errors, "error")}, ${plural(warnings, "warning")}) in added lines vs ${base}.${marked}`;
}

/** One finding as a line of text: `src/Card.tsx:12  error  off-palette colour #f00  → use var(--color-danger)`. */
export function findingLine(f: CheckFinding): string {
  if (f.kind === "rebuilt-component") {
    return `${f.file}:${f.line}  ${f.severity === "error" ? "error" : "warn "}  rebuilt component ${f.value}${f.suggestion ? `  → use ${f.suggestion}` : ""}`;
  }
  const hint = f.suggestion ? `  → use ${cssVar(f.suggestion)}` : "";
  const what = KIND_LABEL[f.kind] ?? `off-system ${f.kind}`;
  return `${f.file}:${f.line}  ${f.severity === "error" ? "error" : "warn "}  ${what} ${f.value}${hint}`;
}

/**
 * " 2 more allowed by .inspa/rules.md." when the house rules dropped findings (#1380), and
 * " 3 silenced by inspa.config.json." when the team rules did (#1496).
 */
function rulesNote(r: CheckReport): string {
  const house = r.rules?.allowed ? ` ${r.rules.allowed} more allowed by ${r.rules.file}.` : "";
  return house + (r.summary.silenced && r.config ? ` ${r.summary.silenced} silenced by ${r.config.file}.` : "");
}

/** The draft boundary findings as text: one `formatDraftImportFinding` line each, then a count. "" when clean. */
function draftImportsText(r: CheckReport): string {
  const found = r.draftImports ?? [];
  if (!found.length) return "";
  const lines = found.map(formatDraftImportFinding);
  return `\n${lines.join("\n")}\n\n${plural(found.length, "draft import finding")}: drafts stay out of the app until made real.\n`;
}

export function formatText(r: CheckReport): string {
  if (r.message) return `inspa check: ${r.message}\n` + draftImportsText(r);
  const lines = r.findings.map(findingLine);
  return [...lines, (lines.length ? "\n" : "") + summaryLine(r) + rulesNote(r)].join("\n") + "\n" + draftImportsText(r);
}

export function formatJson(r: CheckReport): string {
  return JSON.stringify(r, null, 2) + "\n";
}

/** The draft boundary findings as a markdown section; [] when clean. */
function draftImportsMarkdown(r: CheckReport): string[] {
  const found = r.draftImports ?? [];
  if (!found.length) return [];
  return [
    `❌ ${plural(found.length, "draft import finding")}: drafts stay out of the app until made real.`,
    "",
    ...found.map((f) => `- \`${formatDraftImportFinding(f)}\``),
    "",
  ];
}

export function formatMarkdown(r: CheckReport, sources: Readonly<Record<string, string>> = {}): string {
  const out: string[] = ["### Inspa Design Check", ""];
  if (r.message) {
    out.push(`ℹ️ ${r.message}`, "", ...draftImportsMarkdown(r));
    return out.join("\n");
  }
  if (r.findings.length === 0) {
    out.push(`✅ ${summaryLine(r)}${rulesNote(r)}`, "", ...draftImportsMarkdown(r));
    return out.join("\n");
  }
  out.push(
    `⚠️ ${summaryLine(r)}${rulesNote(r)} Checked against ${plural(r.tokens.count, "token")} from ${r.tokens.files.map((f) => `\`${f}\``).join(", ")}.`,
    "",
    "| Severity | Location | Kind | Value | Use instead |",
    "| --- | --- | --- | --- | --- |",
  );
  const esc = (s: string) => s.replace(/\|/g, "\\|");
  for (const f of r.findings) {
    out.push(
      `| ${f.severity} | \`${esc(f.file)}:${f.line}\` | ${f.kind} | \`${esc(f.value)}\` | ${f.suggestion ? `\`${esc(f.kind === "rebuilt-component" ? f.suggestion : cssVar(f.suggestion))}\`` : "—"} |`,
    );
  }
  const byLine = new Map<string, CheckFinding[]>();
  for (const f of r.findings) {
    const key = `${f.file}:${f.line}`;
    byLine.set(key, [...(byLine.get(key) ?? []), f]);
  }
  const blocks: string[] = [];
  for (const [key, fs] of byLine) {
    const text = sources[fs[0]!.file]?.split(/\r?\n/)[fs[0]!.line - 1];
    if (text === undefined) continue;
    const suggested = suggestLine(text, fs);
    if (suggested === undefined) continue;
    blocks.push(`\`${key}\``, "```suggestion", suggested, "```", "");
  }
  if (blocks.length) out.push("", "<details><summary>Suggested replacements</summary>", "", ...blocks, "</details>");
  out.push("", ...draftImportsMarkdown(r));
  return out.join("\n");
}

export function exitCodeFor(r: CheckReport, failOn: FailOn): number {
  // A draft crossing the import boundary always fails: it is a hard rule, not a design preference.
  if (r.draftImports?.length) return 1;
  if (failOn === "never" || r.message) return 0;
  if (failOn === "error") return r.summary.errors > 0 ? 1 : 0;
  return r.summary.findings > 0 ? 1 : 0;
}

/** Where `--comment` posts: read from the GitHub Actions environment. */
export interface CommentTarget {
  owner: string;
  repo: string;
  pr: number;
  token: string;
  apiUrl?: string;
}

/**
 * The PR to comment on, from GitHub Actions' env: GITHUB_TOKEN, GITHUB_REPOSITORY
 * (`owner/repo`), and the PR number from INSPA_PR or the GITHUB_EVENT_PATH payload.
 * Throws CheckError naming what is missing.
 */
export function commentTargetFromEnv(env: Readonly<Record<string, string | undefined>>): CommentTarget {
  const token = env.GITHUB_TOKEN;
  if (!token) throw new CheckError("--comment needs GITHUB_TOKEN (in the workflow: env: GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}).");
  const [owner, repo, extra] = (env.GITHUB_REPOSITORY ?? "").split("/");
  if (!owner || !repo || extra !== undefined) throw new CheckError("--comment needs GITHUB_REPOSITORY=owner/repo (set by GitHub Actions).");
  let pr = Number(env.INSPA_PR);
  if (!env.INSPA_PR && env.GITHUB_EVENT_PATH) {
    try {
      const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) as { pull_request?: { number?: number }; number?: number };
      pr = Number(event.pull_request?.number ?? event.number);
    } catch (e) {
      throw new CheckError(`--comment couldn't read GITHUB_EVENT_PATH: ${(e as Error).message}`);
    }
  }
  if (!Number.isInteger(pr) || pr <= 0) {
    throw new CheckError("--comment couldn't find the pull request number: run it on a pull_request event, or set INSPA_PR.");
  }
  return { owner, repo, pr, token, apiUrl: env.GITHUB_API_URL };
}

/** Render the report as the sticky comment and upsert it. Returns a one-line status. */
export async function postCheckComment(
  result: CheckResult,
  target: CommentTarget,
  client: CommentClient = githubCommentClient({ token: target.token, apiUrl: target.apiUrl }),
): Promise<string> {
  const { report, sources } = result;
  const body = renderComment(report.findings, {
    base: { ref: report.base.ref },
    tokens: report.tokens,
    filesChecked: report.files.length,
    message: report.message,
    sources,
  });
  const res = await upsertComment(client, { owner: target.owner, repo: target.repo, pr: target.pr, body });
  return `inspa check: Design Check comment ${res.action} on ${target.owner}/${target.repo}#${target.pr}\n`;
}

export interface CheckDeps {
  env?: Readonly<Record<string, string | undefined>>;
  /** Tests inject a mocked GitHub client. */
  commentClient?: CommentClient;
}

/** `inspa check ...`: resolves with the exit code. */
export async function runCheck(
  argv: readonly string[],
  io: { out: (t: string) => void; err: (t: string) => void },
  cwd: string,
  deps: CheckDeps = {},
): Promise<number> {
  let opts: CheckOptions;
  try {
    opts = parseCheckArgs(argv);
  } catch (e) {
    if (e instanceof CheckUsageError) {
      io.err(`${e.message}\n\n${CHECK_HELP}`);
      return 2;
    }
    throw e;
  }
  if (opts.help) {
    io.out(CHECK_HELP);
    return 0;
  }
  let target: CommentTarget | undefined;
  let result: CheckResult;
  try {
    if (opts.comment) target = commentTargetFromEnv(deps.env ?? process.env);
    result = runCheckReport(cwd, opts.base);
  } catch (e) {
    if (e instanceof CheckError) {
      io.err(`inspa check: ${e.message}\n`);
      return 2;
    }
    throw e;
  }
  const { report, sources } = result;
  const text = opts.format === "json" ? formatJson(report) : opts.format === "markdown" ? formatMarkdown(report, sources) : formatText(report);
  io.out(text);
  if (target) {
    try {
      io.err(await postCheckComment(result, target, deps.commentClient));
    } catch (e) {
      // Fork PRs get a read-only token: say so, but don't fail the build over the comment.
      io.err(`inspa check: warning: couldn't post the Design Check comment: ${(e as Error).message}\n`);
    }
  }
  return exitCodeFor(report, opts.failOn);
}
