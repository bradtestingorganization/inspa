/**
 * "Send to engineers" for an HTML/CSS project (the HTML/CSS workflow docs page). Nothing is hosted: the
 * package lives in git (the designer's design repository, or the engineers' repository through a fork),
 * and GitHub is the only service spoken to, through the designer's own `gh`.
 *
 * 1. **The package** (`buildHandoffPackage`): `handoffs/<date>-<slug>/` in the design folder, with
 *    - `site/`: the pages, styles, partials and assets as they are now (engineers open it with `inspa`);
 *    - `screenshots/<page>-before.png` / `-after.png`: each page at the last hand-off (or the first commit)
 *      and now, served by the built-in static server without live reload;
 *    - `tokens.json` (W3C design tokens) and `tailwind.tokens.js`: `styles/tokens.css` for engineers' stacks;
 *    - `components.json`: each partial in `components/` → a suggested component name and props;
 *    - `HANDOFF.md`: the spec: notes, per-page notes and shots, the token diff table, the component
 *      inventory, the files that changed, and how to open it.
 * 2. **Commit** it in the design repository (with the design itself), and push when there is a GitHub remote.
 * 3. **Tell the engineers**, in the repository chosen once (`inspa-handoff.json`):
 *    - `issue` (default): `gh issue create` in their repository, linking the design commit, with the shots
 *      (pinned to that commit) and the spec inline. Needs the design repository on GitHub.
 *    - `draft-pr`: fork their repository (`gh repo fork`), add the package under
 *      `design/handoffs/<date>-<slug>/` on a new branch of the fork, and open a draft pull request. Their
 *      source is never touched.
 *
 * Every command runs through a `CommandRunner` (tests record `gh` and `git push` and never reach GitHub),
 * and screenshots through a `Screenshotter`.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  cssToDtcgColor,
  cssToDtcgDimension,
  githubRepoUrl,
  htmlComponentName,
  playwrightScreenshotter,
  type CommandRunner,
  type ScreenshotRequest,
  type Screenshotter,
} from "@inspa/core";
import { githubRunner } from "../github-runner.js";
import { projectSlug } from "../launcher/starter.js";
import { startStaticServer } from "./server.js";

export const CONFIG_FILE = "inspa-handoff.json";
export const HANDOFFS_DIR = "handoffs";
/** The subject line of a hand-off commit: the next hand-off's "before" is the last one of these. */
export const COMMIT_PREFIX = "inspa handoff: ";
export const TOKENS_FILE = "styles/tokens.css";

export type HandoffMode = "issue" | "draft-pr";

export interface HandoffConfig {
  /** The engineers' repository, `owner/name`. */
  engineersRepo?: string;
  mode?: HandoffMode;
}

/** Folders that are never part of the design: git's, Inspa's own, earlier hand-offs. */
const NOT_DESIGN = new Set([".git", ".inspa", HANDOFFS_DIR, "node_modules", CONFIG_FILE]);

export const isRepoName = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(v) && !v.includes("..");

export function readHandoffConfig(root: string): HandoffConfig {
  try {
    const raw = JSON.parse(readFileSync(path.join(root, CONFIG_FILE), "utf8")) as Record<string, unknown>;
    return {
      ...(isRepoName(raw.engineersRepo) ? { engineersRepo: raw.engineersRepo } : {}),
      ...(raw.mode === "issue" || raw.mode === "draft-pr" ? { mode: raw.mode } : {}),
    };
  } catch {
    return {};
  }
}

export function writeHandoffConfig(root: string, config: HandoffConfig): void {
  writeFileSync(path.join(root, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

// ---------------------------------------------------------------- tokens

export type Tokens = Map<string, string>;

/** Every custom property declared in `css` (`--name: value;`), the last declaration of a name winning. Comments ignored. */
export function parseTokens(css: string): Tokens {
  const tokens: Tokens = new Map();
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of text.matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+?)\s*(?:;|(?=}))/g)) tokens.set(m[1]!, m[2]!.replace(/\s+/g, " "));
  return tokens;
}

export interface TokenChange {
  name: string;
  kind: "added" | "changed" | "removed";
  before?: string;
  after?: string;
}

export function diffTokens(before: Tokens, after: Tokens): TokenChange[] {
  const out: TokenChange[] = [];
  for (const [name, value] of after) {
    const was = before.get(name);
    if (was === undefined) out.push({ name, kind: "added", after: value });
    else if (was !== value) out.push({ name, kind: "changed", before: was, after: value });
  }
  for (const [name, value] of before) if (!after.has(name)) out.push({ name, kind: "removed", before: value });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const cell = (v: string | undefined) => (v === undefined ? "—" : `\`${v.replace(/\|/g, "\\|").replace(/`/g, "'")}\``);

export function tokenDiffTable(changes: readonly TokenChange[]): string {
  if (!changes.length) return "No design token changed.";
  return [
    "| Token | Before | After | Change |",
    "| --- | --- | --- | --- |",
    ...changes.map((c) => `| \`${c.name}\` | ${cell(c.before)} | ${cell(c.after)} | ${c.kind} |`),
  ].join("\n");
}

/** Which Tailwind theme key and which DTCG `$type` a token belongs to, by its name. */
function tokenGroup(name: string): { group: string; key: string; tailwind?: string; type?: string } {
  const bare = name.replace(/^--/, "");
  const [group, ...rest] = bare.split("-");
  const key = rest.join("-") || group!;
  const map: Record<string, { tailwind: string; type: string }> = {
    color: { tailwind: "colors", type: "color" },
    space: { tailwind: "spacing", type: "dimension" },
    spacing: { tailwind: "spacing", type: "dimension" },
    radius: { tailwind: "borderRadius", type: "dimension" },
    text: { tailwind: "fontSize", type: "dimension" },
    font: { tailwind: "fontFamily", type: "fontFamily" },
    shadow: { tailwind: "boxShadow", type: "shadow" },
  };
  const known = map[group!];
  return { group: group!, key, ...(known ? { tailwind: known.tailwind, type: known.type } : {}) };
}

/** A DTCG token as the handoff writes it. */
export interface DtcgToken {
  $value: unknown;
  $type?: string;
}

/**
 * One token's DTCG 2025.10 `$value` (#1694): a colour or dimension object through the engine's
 * converter, a `{a.b}` alias for `var(--a-b)`, else the CSS text. `type` is dropped when the value
 * can't be written in that type's 2025.10 shape (a `clamp()` dimension, a shadow string), so the
 * file never claims a type its value doesn't have.
 */
function dtcgToken(value: string, type: string | undefined): DtcgToken {
  const alias = /^var\(\s*--([A-Za-z0-9_-]+)\s*\)$/.exec(value.trim());
  if (alias) {
    const { group, key } = tokenGroup(`--${alias[1]}`);
    return { $value: `{${group}.${key}}`, ...(type ? { $type: type } : {}) };
  }
  if (type === "color") {
    const c = cssToDtcgColor(value);
    if (c) return { $value: c, $type: type };
  } else if (type === "dimension") {
    const d = cssToDtcgDimension(value);
    if (d) return { $value: d, $type: type };
  } else if (type === "fontFamily") {
    return { $value: value, $type: type };
  }
  return { $value: value };
}

/** The tokens as W3C Design Tokens (DTCG 2025.10) JSON: `{ color: { accent: { $value: { colorSpace, … }, $type } } }`. */
export function tokensToDtcg(tokens: Tokens): Record<string, Record<string, DtcgToken>> {
  const out: Record<string, Record<string, DtcgToken>> = {};
  for (const [name, value] of tokens) {
    const { group, key, type } = tokenGroup(name);
    (out[group] ??= {})[key] = dtcgToken(value, type);
  }
  return out;
}

/** The tokens as a Tailwind `theme.extend` (ESM), values as they are in tokens.css. */
export function tokensToTailwind(tokens: Tokens): string {
  const extend: Record<string, Record<string, string>> = {};
  for (const [name, value] of tokens) {
    const { key, tailwind } = tokenGroup(name);
    if (tailwind) (extend[tailwind] ??= {})[key] = value;
  }
  return `// From styles/tokens.css by inspa. Spread into your tailwind.config: theme: { extend: tokens }.\nexport default ${JSON.stringify(extend, null, 2)};\n`;
}

// ---------------------------------------------------------------- pages and components

/** The pages: `.html` files at the top of the folder and in `pages/`, index first. */
export function listPages(root: string): string[] {
  const at = (dir: string) =>
    existsSync(path.join(root, dir))
      ? readdirSync(path.join(root, dir))
          .filter((f) => /\.html?$/i.test(f))
          .map((f) => (dir ? `${dir}/${f}` : f))
      : [];
  return [...at(""), ...at("pages")].sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));
}

export interface ComponentEntry {
  file: string;
  name: string;
  description: string;
  props: string[];
  usedIn: string[];
}

/** Each partial in `components/`: its name (`@component Name: what it is`, else from the file name), props (`{{prop}}`), and the pages that include it. */
export function componentInventory(root: string): ComponentEntry[] {
  const dir = path.join(root, "components");
  if (!existsSync(dir)) return [];
  const pages = listPages(root).map((p) => ({ page: p, text: readFileSync(path.join(root, p), "utf8") }));
  return readdirSync(dir)
    .filter((f) => /\.html?$/i.test(f))
    .sort()
    .map((f) => {
      const file = `components/${f}`;
      const text = readFileSync(path.join(dir, f), "utf8");
      const head = /<!--\s*@component\s+([A-Za-z][\w]*)\s*:?\s*([\s\S]*?)-->/.exec(text);
      const props = [...new Set([...text.matchAll(/\{\{\s*([\w-]+)\s*\}\}/g)].map((m) => m[1]!))];
      const usedIn = pages.filter((p) => p.text.includes(`"${file}"`) || p.text.includes(`'${file}'`)).map((p) => p.page);
      return { file, name: head?.[1] ?? htmlComponentName(file), description: head?.[2]?.trim() ?? "", props, usedIn };
    });
}

const pageTitle = (html: string) => /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? "";
const shotName = (page: string) => page.replace(/\.html?$/i, "").replace(/[^A-Za-z0-9-]+/g, "-");

// ---------------------------------------------------------------- HANDOFF.md

export interface HandoffPage {
  file: string;
  title: string;
  note: string;
  changed: boolean;
  before?: string;
  after?: string;
}

export interface HandoffSpecInput {
  title: string;
  notes: string;
  date: string;
  pages: HandoffPage[];
  tokenChanges: TokenChange[];
  components: ComponentEntry[];
  changedFiles: string[];
  /** The design repository's web address and the commit, when it is on GitHub. */
  designRepo?: string;
  base?: string;
  /** Turns a path inside the package into the link the spec uses (relative in HANDOFF.md, pinned URLs in an issue). */
  link?: (rel: string) => string;
}

export function handoffMarkdown(input: HandoffSpecInput): string {
  const link = input.link ?? ((rel: string) => rel);
  const lines: string[] = [`# ${input.title}`, ""];
  if (input.notes.trim()) lines.push(input.notes.trim(), "");
  lines.push(
    `_Design hand-off of ${input.date}${input.base ? `, compared with ${input.base.slice(0, 7)}` : ""}. Made with inspa: plain HTML and CSS, nothing hosted._`,
    "",
  );
  lines.push("## Pages", "");
  for (const p of input.pages) {
    lines.push(`### ${p.title ? `${p.title} (\`${p.file}\`)` : `\`${p.file}\``}${p.changed ? "" : " — unchanged"}`, "");
    if (p.note.trim()) lines.push(p.note.trim(), "");
    if (p.before && p.after) lines.push("| Before | After |", "| --- | --- |", `| ![Before](${link(p.before)}) | ![After](${link(p.after)}) |`, "");
    else if (p.after) lines.push(`![${p.file}](${link(p.after)})`, "");
    lines.push(`Source: [\`site/${p.file}\`](${link(`site/${p.file}`)})`, "");
  }
  lines.push("## Design tokens", "", `What changed in \`${TOKENS_FILE}\`:`, "", tokenDiffTable(input.tokenChanges), "");
  lines.push(
    `The whole set: [\`tokens.json\`](${link("tokens.json")}) (W3C design tokens) and [\`tailwind.tokens.js\`](${link("tailwind.tokens.js")}) (Tailwind \`theme.extend\`).`,
    "",
  );
  lines.push("## Components", "");
  if (!input.components.length) lines.push("No partials in `components/`.", "");
  else {
    lines.push(
      "Each partial is one component. Its styles are its block in `styles/components.css`.",
      "",
      "| Partial | Suggested component | Props | Used on | What it is |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const c of input.components) {
      lines.push(
        `| \`${c.file}\` | \`${c.name}\` | ${c.props.length ? c.props.map((p) => `\`${p}\``).join(", ") : "—"} | ${c.usedIn.join(", ") || "—"} | ${c.description.replace(/\|/g, "\\|") || "—"} |`,
      );
    }
    lines.push("", `Machine-readable: [\`components.json\`](${link("components.json")}).`, "");
  }
  lines.push("## Files that changed", "");
  lines.push(...(input.changedFiles.length ? input.changedFiles.map((f) => `- \`${f}\``) : ["- None since the last hand-off."]), "");
  lines.push("## Open it", "");
  lines.push(
    input.designRepo
      ? `Clone ${input.designRepo} and run \`inspa\` in this hand-off's \`site/\` folder (or in the repository) to see every page on the canvas, select elements and read their source.`
      : "Run `inspa` in this hand-off's `site/` folder to see every page on the canvas, select elements and read their source.",
  );
  lines.push("Any static server works too (`npx serve site`): there is no build step.", "");
  return lines.join("\n");
}

// ---------------------------------------------------------------- building the package

export interface BuildOptions {
  title: string;
  notes?: string;
  /** Per-page notes, by page file (`index.html`). */
  pageNotes?: Record<string, string>;
  /** `YYYY-MM-DD`. Default: today. */
  date?: string;
  run?: CommandRunner;
  /** Default: the shared headless browser. `null`: no screenshots. */
  screenshot?: Screenshotter | null;
}

export interface HandoffPackage {
  /** Absolute folder of the package. */
  dir: string;
  /** The package's path inside the project, POSIX (`handoffs/2026-11-23-new-pricing`). */
  rel: string;
  slug: string;
  date: string;
  base?: string;
  pages: HandoffPage[];
  tokenChanges: TokenChange[];
  components: ComponentEntry[];
  changedFiles: string[];
  /** Why there are no screenshots, when there are none. */
  screenshotsSkipped?: string;
  spec: HandoffSpecInput;
}

async function gitOut(run: CommandRunner, cwd: string, args: string[]): Promise<string | null> {
  const r = await run("git", args, { cwd });
  return r.code === 0 ? r.stdout.trim() : null;
}

/** The commit the hand-off compares with: the last hand-off commit, else the repository's first commit. */
export async function handoffBase(run: CommandRunner, root: string): Promise<string | undefined> {
  if ((await gitOut(run, root, ["rev-parse", "--is-inside-work-tree"])) !== "true") return undefined;
  const last = await gitOut(run, root, ["log", "-1", "--format=%H", "--fixed-strings", `--grep=${COMMIT_PREFIX}`]);
  if (last) return last;
  const first = await gitOut(run, root, ["rev-list", "--max-parents=0", "HEAD"]);
  return first?.split("\n")[0] || undefined;
}

function copyDesign(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    if (NOT_DESIGN.has(entry) || entry.startsWith(".")) continue;
    cpSync(path.join(from, entry), path.join(to, entry), { recursive: true });
  }
}

export async function buildHandoffPackage(root: string, opts: BuildOptions): Promise<HandoffPackage> {
  const run = opts.run ?? githubRunner;
  const now = new Date();
  const date = opts.date ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const slug = projectSlug(opts.title);
  let rel = `${HANDOFFS_DIR}/${date}-${slug}`;
  for (let i = 2; existsSync(path.join(root, rel)); i++) rel = `${HANDOFFS_DIR}/${date}-${slug}-${i}`;
  const dir = path.join(root, ...rel.split("/"));
  mkdirSync(dir, { recursive: true });

  const base = await handoffBase(run, root);
  const pagesList = listPages(root);
  // What changed since the base: committed, staged, unstaged and new files of the design.
  let changedFiles: string[] = [];
  if (base) {
    const diff = (await gitOut(run, root, ["diff", "--name-only", base, "--", "."])) ?? "";
    const added = (await gitOut(run, root, ["ls-files", "--others", "--exclude-standard"])) ?? "";
    changedFiles = [...new Set([...diff.split("\n"), ...added.split("\n")])].filter((f) => f && !f.startsWith(`${HANDOFFS_DIR}/`) && f !== CONFIG_FILE).sort();
  }

  // Tokens: now, and at the base.
  const nowTokens = existsSync(path.join(root, TOKENS_FILE)) ? parseTokens(readFileSync(path.join(root, TOKENS_FILE), "utf8")) : new Map<string, string>();
  const baseTokens = base ? parseTokens((await gitOut(run, root, ["show", `${base}:${TOKENS_FILE}`])) ?? "") : new Map<string, string>();
  const tokenChanges = base ? diffTokens(baseTokens, nowTokens) : [];

  // The design as it is now, for the engineers to open.
  copyDesign(root, path.join(dir, "site"));
  writeFileSync(path.join(dir, "tokens.json"), `${JSON.stringify(tokensToDtcg(nowTokens), null, 2)}\n`);
  writeFileSync(path.join(dir, "tailwind.tokens.js"), tokensToTailwind(nowTokens));
  const components = componentInventory(root);
  writeFileSync(path.join(dir, "components.json"), `${JSON.stringify(components, null, 2)}\n`);

  // Screenshots: each page now, and at the base (from a temporary worktree of that commit).
  const pages: HandoffPage[] = pagesList.map((file) => ({
    file,
    title: pageTitle(readFileSync(path.join(root, file), "utf8")),
    note: opts.pageNotes?.[file] ?? "",
    // A page changed when its file did, or anything every page draws with (styles, partials, scripts, assets).
    changed: !base || changedFiles.includes(file) || changedFiles.some((f) => !pagesList.includes(f)),
  }));
  let screenshotsSkipped: string | undefined;
  const shoot = opts.screenshot === undefined ? playwrightScreenshotter : opts.screenshot;
  if (!shoot) screenshotsSkipped = "screenshots were turned off";
  else if (pages.length) {
    const shots = path.join(dir, "screenshots");
    mkdirSync(shots, { recursive: true });
    const now = await startStaticServer({ root, liveReload: false });
    let baseDir: string | null = null;
    let then: Awaited<ReturnType<typeof startStaticServer>> | null = null;
    try {
      if (base) {
        baseDir = mkdtempSync(path.join(tmpdir(), "inspa-handoff-base-"));
        rmSync(baseDir, { recursive: true, force: true });
        const added = await run("git", ["worktree", "add", "--detach", baseDir, base], { cwd: root });
        if (added.code === 0) then = await startStaticServer({ root: baseDir, liveReload: false });
        else baseDir = null;
      }
      const requests: ScreenshotRequest[] = [];
      for (const p of pages) {
        const name = shotName(p.file);
        requests.push({ url: new URL(p.file, now.url).href, pageFile: path.join(shots, `${name}-after.png`) });
        if (then && baseDir && existsSync(path.join(baseDir, p.file)))
          requests.push({ url: new URL(p.file, then.url).href, pageFile: path.join(shots, `${name}-before.png`) });
      }
      const written = new Set((await shoot(requests)).map((f) => path.resolve(f)));
      for (const p of pages) {
        const name = shotName(p.file);
        if (written.has(path.join(shots, `${name}-after.png`))) p.after = `screenshots/${name}-after.png`;
        if (written.has(path.join(shots, `${name}-before.png`))) p.before = `screenshots/${name}-before.png`;
      }
    } catch (e) {
      screenshotsSkipped = `no browser for screenshots (${(e as Error).message.split("\n")[0]})`;
    } finally {
      await now.close();
      await then?.close();
      if (baseDir) await run("git", ["worktree", "remove", "--force", baseDir], { cwd: root });
    }
  }

  const spec: HandoffSpecInput = { title: opts.title, notes: opts.notes ?? "", date, pages, tokenChanges, components, changedFiles, ...(base ? { base } : {}) };
  writeFileSync(path.join(dir, "HANDOFF.md"), handoffMarkdown(spec) + (screenshotsSkipped ? `\n_No screenshots: ${screenshotsSkipped}._\n` : ""));
  return {
    dir,
    rel,
    slug,
    date,
    ...(base ? { base } : {}),
    pages,
    tokenChanges,
    components,
    changedFiles,
    ...(screenshotsSkipped ? { screenshotsSkipped } : {}),
    spec,
  };
}

// ---------------------------------------------------------------- telling the engineers

/** `gh issue create` in the engineers' repository, the body from a file (no shell, no length limit on the command line). */
export function ghIssueArgs(repo: string, title: string, bodyFile: string): string[] {
  return ["issue", "create", "--repo", repo, "--title", title, "--body-file", bodyFile];
}

/** `gh pr create --draft` from the fork's branch into the engineers' default branch. */
export function ghDraftPrArgs(repo: string, forkOwner: string, branch: string, title: string, bodyFile: string): string[] {
  return ["pr", "create", "--repo", repo, "--draft", "--head", `${forkOwner}:${branch}`, "--title", title, "--body-file", bodyFile];
}

/** A file's address on GitHub at one commit, as an image or a link (`?raw=true` serves the bytes). */
export const blobUrl = (repoUrl: string, sha: string, file: string, raw = false) =>
  `${repoUrl}/blob/${sha}/${file.split("/").map(encodeURIComponent).join("/")}${raw ? "?raw=true" : ""}`;

export interface SendOptions extends BuildOptions {
  /** The engineers' repository; saved in inspa-handoff.json for next time. Default: the saved one. */
  to?: string;
  mode?: HandoffMode;
  /** Build and commit the package only: nobody is told. */
  noSend?: boolean;
  /** Print what would run; GitHub is not spoken to and nothing is pushed. The package is still written. */
  dryRun?: boolean;
  out?: (line: string) => void;
}

export interface SendResult {
  pkg: HandoffPackage;
  commit?: string;
  pushed: boolean;
  /** The issue's or the draft pull request's address. */
  url?: string;
  /** The `gh` commands it ran (or, with dryRun, would run). */
  commands: string[][];
}

export class HandoffSendError extends Error {
  override name = "HandoffSendError";
}

async function must(run: CommandRunner, cmd: string, args: string[], cwd: string, what: string): Promise<string> {
  const r = await run(cmd, args, { cwd });
  if (r.code !== 0) throw new HandoffSendError(`${what} failed: ${(r.stderr || r.stdout).trim().split("\n")[0] || `${cmd} exited with ${r.code}`}`);
  return r.stdout.trim();
}

export async function sendToEngineers(root: string, opts: SendOptions): Promise<SendResult> {
  const run = opts.run ?? githubRunner;
  const say = opts.out ?? (() => undefined);
  const saved = readHandoffConfig(root);
  const repo = opts.to ?? saved.engineersRepo;
  const mode = opts.mode ?? saved.mode ?? "issue";
  if (opts.to !== undefined && !isRepoName(opts.to)) throw new HandoffSendError(`"${opts.to}" is not a GitHub repository: write it as owner/name.`);
  if (!opts.noSend && !repo)
    throw new HandoffSendError(
      "Which repository do your engineers work in? Pass it once as owner/name (inspa handoff --to acme/web); it is saved in inspa-handoff.json.",
    );
  if (repo && (repo !== saved.engineersRepo || mode !== (saved.mode ?? "issue"))) writeHandoffConfig(root, { engineersRepo: repo, mode });

  if (!opts.noSend && !opts.dryRun && (await run("gh", ["auth", "status"], { cwd: root })).code !== 0)
    throw new HandoffSendError(
      "GitHub isn't connected, so nothing was sent. Open Settings, then LLM connectors and GitHub, and connect it. Then send this again.",
    );

  const pkg = await buildHandoffPackage(root, opts);
  say(`Wrote the hand-off package to ${pkg.rel}\n`);
  const commands: string[][] = [];
  const isRepo = (await gitOut(run, root, ["rev-parse", "--is-inside-work-tree"])) === "true";
  let commit: string | undefined;
  let pushed = false;
  let designRepo: string | null = null;
  if (isRepo) {
    await must(run, "git", ["add", "-A"], root, "Adding the design to git");
    const named = !!(await gitOut(run, root, ["config", "user.email"]));
    const who = named ? [] : ["-c", "user.name=inspa", "-c", "user.email=inspa@localhost"];
    await must(run, "git", [...who, "commit", "-q", "--no-gpg-sign", "-m", `${COMMIT_PREFIX}${opts.title}`], root, "Committing the hand-off");
    commit = (await gitOut(run, root, ["rev-parse", "HEAD"])) ?? undefined;
    const remote = await gitOut(run, root, ["remote", "get-url", "origin"]);
    designRepo = remote ? githubRepoUrl(remote) : null;
    if (designRepo && !opts.dryRun) {
      await must(run, "git", ["push", "origin", "HEAD"], root, "Pushing the design repository");
      pushed = true;
    }
  }
  if (opts.noSend || !repo) return { pkg, ...(commit ? { commit } : {}), pushed, commands };

  const title = `Design hand-off: ${opts.title}`;
  const bodyFile = path.join(mkdtempSync(path.join(tmpdir(), "inspa-handoff-body-")), "body.md");
  try {
    if (mode === "issue") {
      if (!designRepo || !commit) {
        throw new HandoffSendError(
          "This design folder is not on GitHub, so engineers could not open a link to it. Put it there once (gh repo create --private --source . --push), or send it as a draft pull request (--draft-pr).",
        );
      }
      const at = (rel: string, raw = false) => blobUrl(designRepo!, commit!, `${pkg.rel}/${rel}`, raw);
      const body = [
        `From the design repository ${designRepo} at [\`${commit.slice(0, 7)}\`](${designRepo}/commit/${commit}): [the hand-off package](${designRepo}/tree/${commit}/${pkg.rel}).`,
        "",
        handoffMarkdown({ ...pkg.spec, designRepo, link: (rel) => at(rel, /\.png$/i.test(rel)) }).replace(/^# .*\n/, ""),
      ].join("\n");
      writeFileSync(bodyFile, body);
      const args = ghIssueArgs(repo, title, bodyFile);
      commands.push(["gh", ...args]);
      if (opts.dryRun) return { pkg, ...(commit ? { commit } : {}), pushed, commands };
      const url = (await must(run, "gh", args, root, "Opening the issue")).split("\n").pop();
      say(`Opened ${url}\n`);
      return { pkg, commit, pushed, ...(url ? { url } : {}), commands };
    }

    // draft-pr: a fork of the engineers' repository, a branch with the package under design/handoffs/, a draft PR.
    const me = opts.dryRun ? "<you>" : await must(run, "gh", ["api", "user", "--jq", ".login"], root, "Reading your GitHub account");
    const forkArgs = ["repo", "fork", repo, "--clone=false"];
    commands.push(["gh", ...forkArgs]);
    const branch = `inspa/handoff-${pkg.date}-${pkg.slug}`;
    const name = repo.split("/")[1]!;
    const dest = `design/${pkg.rel}`;
    const prBody = (sha: string) => {
      const forkUrl = `https://github.com/${me}/${name}`;
      return [
        `A design hand-off from inspa. It adds \`${dest}/\` only: no source file of this repository is touched.`,
        "",
        handoffMarkdown({ ...pkg.spec, link: (rel) => blobUrl(forkUrl, sha, `${dest}/${rel}`, /\.png$/i.test(rel)) }).replace(/^# .*\n/, ""),
      ].join("\n");
    };
    if (opts.dryRun) {
      writeFileSync(bodyFile, prBody("<commit>"));
      commands.push(["gh", ...ghDraftPrArgs(repo, me, branch, title, bodyFile)]);
      return { pkg, ...(commit ? { commit } : {}), pushed, commands };
    }
    await must(run, "gh", forkArgs, root, "Forking the engineers' repository");
    const clone = mkdtempSync(path.join(tmpdir(), "inspa-handoff-fork-"));
    try {
      commands.push(["gh", "repo", "clone", `${me}/${name}`, clone]);
      await must(run, "gh", ["repo", "clone", `${me}/${name}`, clone, "--", "--depth", "1"], root, "Cloning your fork");
      await must(run, "git", ["checkout", "-q", "-b", branch], clone, "Making the branch");
      cpSync(pkg.dir, path.join(clone, ...dest.split("/")), { recursive: true });
      await must(run, "git", ["add", "--", dest], clone, "Adding the package");
      const forkNamed = !!(await gitOut(run, clone, ["config", "user.email"]));
      const forkWho = forkNamed ? [] : ["-c", "user.name=inspa", "-c", "user.email=inspa@localhost"];
      await must(run, "git", [...forkWho, "commit", "-q", "--no-gpg-sign", "-m", `${COMMIT_PREFIX}${opts.title}`], clone, "Committing to the fork");
      const sha = await must(run, "git", ["rev-parse", "HEAD"], clone, "Reading the commit");
      await must(run, "git", ["push", "-u", "origin", branch], clone, "Pushing to your fork");
      writeFileSync(bodyFile, prBody(sha));
      const args = ghDraftPrArgs(repo, me, branch, title, bodyFile);
      commands.push(["gh", ...args]);
      const url = (await must(run, "gh", args, root, "Opening the draft pull request")).split("\n").pop();
      say(`Opened ${url}\n`);
      return { pkg, ...(commit ? { commit } : {}), pushed, ...(url ? { url } : {}), commands };
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  } finally {
    rmSync(path.dirname(bodyFile), { recursive: true, force: true });
  }
}
