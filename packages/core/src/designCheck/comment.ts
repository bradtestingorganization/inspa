/**
 * Design Check sticky PR comment (#174): ONE comment per pull request, found by a hidden
 * marker and updated in place on every push, so front-end engineers see design-system
 * findings without installing anything.
 *
 * - `renderComment(findings, meta)` turns findings (the `inspa check --format json`
 *   shape, or any `{ file, line, kind, value }`) into Markdown. Unknown `kind`s render
 *   generically, so new guardrails show up without changes here.
 * - `upsertComment(client, …)` creates the comment, updates it, or does nothing when the
 *   body is unchanged (no notification spam). `client` is a tiny interface:
 *   `githubCommentClient()` implements it over the GitHub REST API with `fetch`; tests
 *   pass a mock.
 */

import { inspaCommand } from "@inspa/protocol";

/** Hidden marker that identifies the sticky comment among a PR's comments. */
export const DESIGN_CHECK_MARKER = "<!-- inspa-design-check -->";

/** One finding to show. Matches a `findings[]` entry of `inspa check --format json`. */
export interface CommentFinding {
  /** Repo-relative path (forward slashes). */
  file: string;
  /** 1-based line. */
  line: number;
  /** `color`, `spacing`, or any newer guardrail kind (rendered generically). */
  kind: string;
  /** `error` or `warn`; anything else counts as a warning. Default: `warn`. */
  severity?: string;
  /** The offending value as written, e.g. `#ff0000` or `12px`. */
  value: string;
  /** Token to use instead (`--color-accent`), when one is known. */
  suggestion?: string | null;
  /** Optional free-text explanation for kinds that need one. */
  message?: string;
}

export interface CommentMeta {
  /** The ref the change was compared against (shown in the summary). */
  base?: { ref: string; sha?: string };
  /** Where the tokens came from. */
  tokens?: { files: readonly string[]; count: number };
  /** How many changed files were checked (for the all-clear line). */
  filesChecked?: number;
  /** Set when nothing could be checked (e.g. no tokens found): rendered instead of results. */
  message?: string;
  /** File → contents after the change, to render suggested replacements. */
  sources?: Readonly<Record<string, string>>;
  /** Maximum table rows before "…and N more" (default 50; keeps the body far below GitHub's 65,536-char limit). */
  maxRows?: number;
}

const KIND_LABELS: Record<string, string> = {
  color: "Off-palette colour",
  spacing: "Off-scale spacing",
};

/** Human label for a finding kind; unknown kinds become `font-size` → "Font size". */
export function kindLabel(kind: string): string {
  const known = KIND_LABELS[kind];
  if (known) return known;
  const words = kind
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Finding";
}

const isError = (f: CommentFinding) => f.severity === "error";
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const cssVar = (name: string) => `var(${name.startsWith("--") ? name : `--${name}`})`;

/** A Markdown code span that survives pipes, newlines and backticks inside a table cell. */
function code(text: string): string {
  const flat = text.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
  const ticks = flat.match(/`+/g)?.reduce((m, t) => Math.max(m, t.length), 0) ?? 0;
  const fence = "`".repeat(ticks + 1);
  const pad = ticks > 0 || flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return `${fence}${pad}${flat}${pad}${fence}`;
}

const cell = (text: string) => text.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");

/**
 * The line with every known token replacement applied, or undefined when nothing can be
 * replaced safely (e.g. React unitless `padding: 12`, which would need quoting).
 */
export function suggestLine(text: string, findings: readonly Pick<CommentFinding, "kind" | "value" | "suggestion">[]): string | undefined {
  let out = "";
  let cursor = 0;
  let changed = false;
  for (const f of findings) {
    // A rebuilt component (#753) suggests a component, not a value to substitute in the line.
    if (!f.suggestion || f.kind === "rebuilt-component") continue;
    // React unitless `padding: 12` / `fontSize: 13` needs quoting, not a plain swap (#752).
    if (f.kind !== "color" && /^-?[\d.]+$/.test(f.value)) continue;
    const at = text.indexOf(f.value, cursor);
    if (at === -1) continue;
    out += text.slice(cursor, at) + cssVar(f.suggestion);
    cursor = at + f.value.length;
    changed = true;
  }
  return changed ? out + text.slice(cursor) : undefined;
}

/** Render the sticky comment body (always starts with `DESIGN_CHECK_MARKER`). */
export function renderComment(findings: readonly CommentFinding[], meta: CommentMeta = {}): string {
  const out: string[] = [DESIGN_CHECK_MARKER, "### Inspa Design Check", ""];
  const vs = meta.base ? ` vs \`${meta.base.ref}\`` : "";
  if (meta.message) {
    out.push(`ℹ️ ${meta.message}`, "");
    return out.join("\n");
  }
  if (findings.length === 0) {
    const checked = meta.filesChecked === undefined ? "" : ` (${plural(meta.filesChecked, "file")} checked)`;
    out.push(`✅ All clear: no off-system values in the lines this PR adds${vs}${checked}.`, "");
    return out.join("\n");
  }

  const errors = findings.filter(isError).length;
  const warnings = findings.length - errors;
  const from = meta.tokens
    ? ` Checked against ${plural(meta.tokens.count, "token")}${meta.tokens.files.length ? ` from ${meta.tokens.files.map(code).join(", ")}` : ""}.`
    : "";
  out.push(
    `${errors ? "❌" : "⚠️"} **${plural(findings.length, "finding")}** (${plural(errors, "error")}, ${plural(warnings, "warning")}) in the lines this PR adds${vs}.${from}`,
    "",
    "| Severity | Location | Finding | Value | Use instead |",
    "| --- | --- | --- | --- | --- |",
  );
  const maxRows = Math.max(1, meta.maxRows ?? 50);
  // Errors first, then by file and line, so the cut-off drops the least important rows.
  const sorted = [...findings].sort((a, b) => Number(isError(b)) - Number(isError(a)) || a.file.localeCompare(b.file) || a.line - b.line);
  for (const f of sorted.slice(0, maxRows)) {
    const label = cell(kindLabel(f.kind) + (f.message ? `: ${f.message}` : ""));
    const use = f.suggestion ? code(f.kind === "rebuilt-component" ? f.suggestion : cssVar(f.suggestion)) : "—";
    out.push(`| ${isError(f) ? "error" : "warn"} | ${code(`${f.file}:${f.line}`)} | ${label} | ${code(f.value)} | ${use} |`);
  }
  if (sorted.length > maxRows) out.push("", `…and ${sorted.length - maxRows} more. Run \`${inspaCommand("check")}\` locally for the full list.`);

  // Suggested replacements, one block per line that has a safe token swap.
  const byLine = new Map<string, CommentFinding[]>();
  for (const f of sorted.slice(0, maxRows)) {
    const key = `${f.file}:${f.line}`;
    byLine.set(key, [...(byLine.get(key) ?? []), f]);
  }
  const blocks: string[] = [];
  for (const [key, fs] of [...byLine].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))) {
    const text = meta.sources?.[fs[0]!.file]?.split(/\r?\n/)[fs[0]!.line - 1];
    if (text === undefined) continue;
    const suggested = suggestLine(text, fs);
    if (suggested === undefined) continue;
    blocks.push(code(key), "```diff", `- ${text.trim()}`, `+ ${suggested.trim()}`, "```", "");
  }
  if (blocks.length) out.push("", "<details><summary>Suggested replacements</summary>", "", ...blocks, "</details>");
  out.push("", "<sub>Updated on every push by `inspa check`. Values already in the base branch are never flagged.</sub>", "");
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------
// Upsert

export interface IssueComment {
  id: number;
  body?: string | null;
}

/** The three GitHub calls the upsert needs. `issue` is the PR number (PRs are issues). */
export interface CommentClient {
  listComments(args: { owner: string; repo: string; issue: number }): Promise<IssueComment[]>;
  createComment(args: { owner: string; repo: string; issue: number; body: string }): Promise<IssueComment>;
  updateComment(args: { owner: string; repo: string; commentId: number; body: string }): Promise<IssueComment>;
}

export interface UpsertResult {
  action: "created" | "updated" | "unchanged";
  id: number;
}

const normalize = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();

/**
 * Create or update the PR's sticky comment. The body gets `marker` prepended if missing.
 * The first comment carrying the marker is the sticky one; when its body already equals
 * the new body, nothing is written.
 */
export async function upsertComment(
  client: CommentClient,
  args: { owner: string; repo: string; pr: number; body: string; marker?: string },
): Promise<UpsertResult> {
  const marker = args.marker ?? DESIGN_CHECK_MARKER;
  const body = args.body.includes(marker) ? args.body : `${marker}\n${args.body}`;
  const comments = await client.listComments({ owner: args.owner, repo: args.repo, issue: args.pr });
  const existing = comments.find((c) => (c.body ?? "").includes(marker));
  if (!existing) {
    const created = await client.createComment({ owner: args.owner, repo: args.repo, issue: args.pr, body });
    return { action: "created", id: created.id };
  }
  if (normalize(existing.body ?? "") === normalize(body)) return { action: "unchanged", id: existing.id };
  await client.updateComment({ owner: args.owner, repo: args.repo, commentId: existing.id, body });
  return { action: "updated", id: existing.id };
}

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

/** `CommentClient` over the GitHub REST API (`GITHUB_TOKEN` needs `pull-requests: write`). */
export function githubCommentClient(opts: {
  token: string;
  /** Default `https://api.github.com` (GitHub Enterprise: `GITHUB_API_URL`). */
  apiUrl?: string;
  fetch?: FetchLike;
}): CommentClient {
  const api = (opts.apiUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const doFetch: FetchLike = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const res = await doFetch(`${api}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${opts.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "inspa-design-check",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      throw new Error(`GitHub API ${method} ${path} failed: HTTP ${res.status}${detail ? ` ${detail}` : ""}`);
    }
    return res.json();
  };
  const seg = encodeURIComponent;
  return {
    async listComments({ owner, repo, issue }) {
      const all: IssueComment[] = [];
      for (let page = 1; page <= 50; page++) {
        const batch = (await call("GET", `/repos/${seg(owner)}/${seg(repo)}/issues/${issue}/comments?per_page=100&page=${page}`)) as IssueComment[];
        all.push(...batch);
        if (batch.length < 100) break;
      }
      return all;
    },
    async createComment({ owner, repo, issue, body }) {
      return (await call("POST", `/repos/${seg(owner)}/${seg(repo)}/issues/${issue}/comments`, { body })) as IssueComment;
    },
    async updateComment({ owner, repo, commentId, body }) {
      return (await call("PATCH", `/repos/${seg(owner)}/${seg(repo)}/issues/comments/${commentId}`, { body })) as IssueComment;
    },
  };
}
