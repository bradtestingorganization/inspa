/**
 * Handoff: turn a picked design change into a reviewable branch + draft PR.
 *
 * Steps: screenshot the "before" and "after" previews with Playwright, store the
 * screenshots, check that a PR can be opened, push the branch, and open a **draft** PR
 * with `gh`. It is all or nothing (#192): if the PR can't be opened nothing is pushed and
 * the exact manual steps are returned; if `gh pr create` fails after the push, the pushed
 * refs are deleted again (or a loud `warning` says they couldn't be). Inspa never merges
 * (principle 3).
 *
 * Without `gh` (not installed, or not signed in) the branch is still pushed, with plain git
 * (#1454): only opening the PR needs `gh`. The result then carries `compareUrl`, the Git
 * host's "new pull request" page for the branch with the title and body prefilled where the
 * URL allows, so the designer opens the draft PR with one click. If that push fails, the
 * manual steps are returned as before.
 *
 * Screenshots are **not** committed to the handoff branch by default, so merging a
 * handoff adds no PNGs to the team's history. `gh` has no API for uploading PR
 * attachments, so instead they go in a parentless commit on a side ref,
 * `refs/inspa/screenshots/<slug>`, which is pushed next to the branch; the PR body
 * embeds them from that commit (`/blob/<sha>/before.png?raw=true`). That ref is
 * never part of any branch and can be deleted any time after review:
 * `git push origin :refs/inspa/screenshots/<slug>`. The old behaviour (commit
 * under `.inspa/handoffs/<slug>/` on the branch) is behind `commitScreenshots: true`.
 *
 * All `git` / `gh` calls go through an injectable {@link CommandRunner}, and the
 * screenshots through an injectable {@link Screenshotter}, so tests run against a
 * temp repo with a local bare remote and a mocked `gh`, with no network.
 */
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { formatSourceLabel, type SourceLocation } from "./index.js";
import { discoverTokens, loadConfig } from "./context.js";
import { contrastFindingText, type ContrastFinding } from "./guardrails/contrast.js";
import { checkContrastDiff } from "./guardrails/contrastDiff.js";
import { checkNextClientBoundary, type ClientBoundaryFinding } from "./guardrails/nextClientBoundary.js";
import { CHECKED_EXTENSIONS, checkDiff, type Finding, type TokenInput } from "./guardrails/offSystem.js";
import { checkRebuilt, componentsWithSource, sortFindings } from "./guardrails/rebuilt.js";
import { applyRules, checkRulesFor } from "./guardrails/rules.js";
import { classifyChanges, type BehaviourChange, type FileChange } from "./guardrails/visual-only.js";
import { MAX_DIFF_FILE_BYTES } from "./edit/diff.js";
import { handoffTitle } from "./naming.js";
import { capPrBody, clipText, safeText } from "./pr-body.js";
import { applyHouseRules, readHouseRules } from "./rules.js";
import { sharedScreenshotBrowser, shortError, ScreenshotsUnavailableError } from "./screenshot-browser.js";
import { docsLink } from "./docs-url.js";

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs `cmd args…` in `cwd` without a shell. Never throws for a non-zero exit. `onError`: what it prints to stderr, as it
 * comes. `env` is added to this process's environment.
 */
export type CommandRunner = (
  cmd: string,
  args: string[],
  opts: { cwd: string; onError?: (text: string) => void; env?: Readonly<Record<string, string>> },
) => Promise<CommandResult>;

export interface ScreenshotRequest {
  url: string;
  /** Absolute path of the whole-page PNG to write. */
  pageFile: string;
  /** CSS selector of the selected element, if any. */
  selector?: string;
  /** Absolute path of the element PNG to write (only when `selector` is set). */
  elementFile?: string;
  /** Skip the whole-page shot (another request already took this page); `pageFile` is then not written. */
  elementOnly?: boolean;
  /**
   * Step shots (#1369), honoured by the step shooter (session/step-shooter.ts) and ignored by the
   * handoff's screenshotter: the viewport to render at, the theme to force, how many px of context
   * to keep around the element's box, and whether to load the page again first (the after side).
   */
  viewport?: { width: number; height: number };
  theme?: string;
  pad?: number;
  fresh?: boolean;
}

/** Takes screenshots and returns the absolute paths of the files it actually wrote. `onShot`: after each request, how many are done. */
export type Screenshotter = (requests: ScreenshotRequest[], onShot?: (done: number) => void) => Promise<string[]>;

export interface HandoffOptions {
  /** Working tree of the repository (where `branch` is, or can be, checked out). */
  root: string;
  /** The handoff branch, e.g. `inspa/blue-header-a`. Must already exist locally. */
  branch: string;
  /** Branch the PR targets, e.g. `main` (an `origin/` prefix is stripped). */
  baseRef: string;
  /** Preview of the app before the change. */
  beforeUrl: string;
  /** Preview of the app with the change. */
  afterUrl: string;
  /** CSS selector of the selected element; adds element close-up screenshots. */
  selector?: string;
  /** The designer's prompt. */
  prompt: string;
  /** The designer's notes for the reviewing engineer. */
  notes?: string;
  /** Source location of the selected element, if known. */
  source?: SourceLocation;
  /**
   * Directory `source.file` is relative to (the app root, where the dev server runs). The PR
   * body shows it relative to the git root instead, like the design-check findings (#193).
   * Default: `root`.
   */
  sourceRoot?: string;
  /** The agent's summary of the edit; goes in the PR body under "What changed" (#193). */
  summary?: string;
  /** Variant letter (`b`) when the handoff is one of several options: `… (Inspa handoff, option B)`. */
  option?: string;
  /**
   * Visual only (#239): the change touches logic, as `guardrails/visual-only.ts` read the option's diff. The PR body
   * says "**Behaviour change**" with the reasons first, so the reviewer reads it as code.
   */
  behaviourChange?: BehaviourChange;
  /** `false` never uses `gh`; `true` / undefined uses it when it's on PATH. */
  gh?: boolean;
  /** Git remote to push to. Default `origin`. */
  remote?: string;
  /**
   * Commit the screenshots onto the handoff branch under `.inspa/handoffs/<slug>/`
   * (legacy behaviour; bloats history once merged). Default `false`: they go on the
   * side ref {@link screenshotsRef} instead.
   */
  commitScreenshots?: boolean;
  /** Injectable command runner (default: real child processes). */
  run?: CommandRunner;
  /** Injectable screenshotter (default: Playwright Chromium). */
  screenshot?: Screenshotter;
  /** Tokens for the design-system check (default: discovered in `root`, as the edit context does). */
  tokens?: TokenInput;
}

export interface HandoffResult {
  branch: string;
  prUrl: string | null;
  /**
   * Screenshot paths (forward slashes): file names inside {@link HandoffResult.screenshotsRef}'s
   * commit by default, or paths relative to the repo root when `commitScreenshots` is set.
   */
  screenshots: string[];
  /** The side ref holding the screenshots (default mode), e.g. `refs/inspa/screenshots/blue-header-a`. */
  screenshotsRef?: string;
  /**
   * Exact manual steps, when the PR could not be opened: they lead with the numbered steps
   * (push, compare URL, title, body to paste). Why is in {@link HandoffResult.manualReason}.
   */
  manualSteps?: string;
  /** One plain sentence saying why the PR wasn't opened and what was (not) pushed. Set with `manualSteps`. */
  manualReason?: string;
  /** The kind of reason, for words of one's own. */
  problem?: HandoffProblem;
  /**
   * Set when `gh` could not be used but the branch was pushed with git (#1454): the Git host's
   * "new pull request" page for the branch (GitHub `compare/base...branch?expand=1`, GitLab's new
   * merge request, Bitbucket's new pull request), with the title and body prefilled where the URL
   * allows. `prUrl` stays null: the PR exists once the designer confirms it on that page.
   */
  compareUrl?: string;
  /** The PR title, set with `compareUrl`. */
  prTitle?: string;
  /** The PR body (Markdown), set with `compareUrl`, to copy when it didn't fit in the URL. */
  prBody?: string;
  /** Raw git/gh output behind `manualReason`, for a collapsed "Details" section. Never in the PR body. */
  manualDetails?: string;
  /** The project is on GitHub, but `gh` is missing or signed out: nothing was pushed, and connecting it is the way on. */
  needsGithub?: "install" | "sign-in";
  /** The changes were pushed onto this existing pull request's branch (#1668); `prUrl` is that PR. */
  addedToPr?: string;
  /**
   * The branch is on the remote and no PR was opened: a push-only delivery (#1067, `Delivery.push`), a host `gh` can't
   * open PRs on, or a PR that couldn't be opened on a branch that was there before. The PR is one click away on {@link HandoffResult.compareUrl}, with {@link HandoffResult.prTitle} and `prBody` to paste.
   */
  pushed?: true;
  /**
   * Set when the branch was pushed, the PR could not be opened, and deleting the pushed branch
   * failed too: says so loudly, with the delete command (#192).
   */
  warning?: string;
  /**
   * Set when the handoff completed without screenshots, saying why in plain words
   * (e.g. offline, so the screenshot browser couldn't be downloaded). The PR body says so too.
   */
  screenshotsSkipped?: string;
  /**
   * The raw (shortened) error behind {@link screenshotsSkipped} when the browser failed in an
   * unexpected way. Shown on the board/CLI, never in the PR body (#288).
   */
  screenshotsSkippedDetails?: string;
  /** Design-system check of the branch diff, as written into the PR body. */
  designCheck: DesignCheck;
}

/**
 * Guardrail result for a handoff: off-system findings on the branch diff (plus, only when
 * there are any, text/background pairs that fail WCAG AA: #466), or why the check couldn't run.
 */
export type DesignCheck = { findings: Finding[]; contrast?: ContrastFinding[]; clientBoundary?: ClientBoundaryFinding[] } | { error: string };

export class HandoffError extends Error {
  override name = "HandoffError";
}

/** A git step nobody expected to fail: plain words, with what git said in `cause`. */
export const gitFailed = (args: string[], r: CommandResult) =>
  new HandoffError("Inspa couldn't get your changes ready. Nothing was sent. Try again.", {
    cause: new Error(`git ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`),
  });

/** Why nothing was sent, or why no pull request was opened. */
export type HandoffProblem =
  | "no-remote"
  | "no-base"
  | "no-access"
  | "not-allowed"
  | "sign-in"
  | "behind"
  | "own-checks"
  | "refused"
  | "offline"
  | "not-opened"
  | "failed";

/** The {@link HandoffProblem} behind what git or `gh` printed. */
export function handoffProblem(output: string): HandoffProblem {
  if (/non-fast-forward|fetch first|stale info/i.test(output)) return "behind";
  if (
    /Could not resolve host|Failed to connect|Couldn't connect|Connection (timed out|refused|reset)|Network is unreachable|error connecting to|no such host/i.test(
      output,
    )
  )
    return "offline";
  // An organization can keep apps out until an owner approves them; GitHub says so with a 403.
  if (/OAuth App access restrictions/i.test(output)) return "not-allowed";
  if (/could not read (Username|Password)|Authentication failed|terminal prompts disabled|Bad credentials|HTTP 401/i.test(output)) return "sign-in";
  if (
    /Permission denied|Permission to .* denied|Repository not found|returned error: 40[34]|HTTP 40[34]|Could not resolve to a Repository|Resource not accessible/i.test(
      output,
    )
  )
    return "no-access";
  if (/Base (ref|sha|branch)/i.test(output)) return "no-base";
  if (/remote rejected|protected branch|hook declined|GH0\d\d/i.test(output)) return "refused";
  if (/husky|pre-push/i.test(output) || (/failed to push some refs/.test(output) && !/rejected|remote:|fatal:/.test(output))) return "own-checks";
  return "failed";
}

/** Default runner: `execFile` (no shell), collecting output. */
export const defaultRunner: CommandRunner = (cmd, args, { cwd, onError, env }) =>
  new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { cwd, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } },
      (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === "string") {
          // Spawn failure, e.g. ENOENT when the binary isn't on PATH.
          resolve({
            code: 127,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? "") || error.message,
          });
          return;
        }
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
    if (onError) child.stderr?.on("data", (chunk) => onError(String(chunk)));
  });

/**
 * Default screenshotter: one headless browser for all shots, found by
 * {@link sharedScreenshotBrowser} (Edge → Chrome → Playwright's Chromium → one-time download).
 * Throws {@link ScreenshotsUnavailableError} when no browser can be had.
 */
export const playwrightScreenshotter: Screenshotter = (...args) => screenshotterWith(() => sharedScreenshotBrowser().launch())(...args);

/**
 * A screenshotter on the browser `launch` opens (closed after the shots). Tests pass Playwright's
 * Chromium here (#1185): the shared browser tries Edge and Chrome first, and on a CI runner that
 * has them a cold system-browser launch alone can take most of a minute.
 */
export function screenshotterWith(launch: () => Promise<import("playwright-core").Browser>): Screenshotter {
  return async (requests, onShot) => {
    const browser = await launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      return await shootRequests(page, requests, onShot);
    } finally {
      await browser.close();
    }
  };
}

/** The slice of a Playwright `Page` that {@link shootRequests} uses (stubbed in tests). */
export interface ShotPage {
  goto(url: string, opts: { waitUntil: "load"; timeout: number }): Promise<{ status(): number } | null>;
  waitForLoadState(state: "networkidle", opts: { timeout: number }): Promise<unknown>;
  screenshot(opts: { path: string; fullPage: boolean }): Promise<unknown>;
  locator(selector: string): {
    first(): {
      count(): Promise<number>;
      isVisible(): Promise<boolean>;
      screenshot(opts: { path: string; timeout: number }): Promise<unknown>;
    };
  };
}

/** How long an element that is on the page and visible may take to become screenshot-able. */
export const ELEMENT_SHOT_TIMEOUT_MS = 5000;

/** A dev server compiles a page the first time it is asked for, which takes a real Next.js app more than Playwright's 30 s. */
const PAGE_LOAD_TIMEOUT_MS = 120_000;
/** An app that polls or streams is never idle. */
const PAGE_IDLE_TIMEOUT_MS = 5000;
/** On an app without the build plugin, the overlay names the elements only after the page has loaded. */
const ELEMENTS_NAMED_MS = 10_000;

/** How long a picture run waits, all pages together, for pages that answer with an error. */
const ERROR_PATIENCE_MS = 60_000;

/**
 * Opens `url`. `next dev` answers with an error page now and then while it compiles the app's other pages, so an
 * error is asked for again until `patience` is used up.
 */
async function openPage(page: ShotPage, url: string, patience: { ms: number }, retryMs: number): Promise<void> {
  for (let missing = 0; ; ) {
    const asked = Date.now();
    const status = (await page.goto(url, { waitUntil: "load", timeout: PAGE_LOAD_TIMEOUT_MS }))?.status() ?? 200;
    // A page that is only being compiled can say 404 too. A page that is really not there is soon believed.
    if (status < 500 && (status !== 404 || missing++ === 2)) break;
    if (status !== 404 && patience.ms <= 0) throw new Error(`${url} answered with an error (${status})`);
    await new Promise((r) => setTimeout(r, retryMs));
    patience.ms -= Date.now() - asked;
  }
  await page.waitForLoadState("networkidle", { timeout: PAGE_IDLE_TIMEOUT_MS }).catch(() => undefined);
}

/**
 * Takes `requests` on one page, each address opened once. An element close-up whose selector matches
 * only a hidden element is skipped at once (#915); one that matches nothing is waited for at most
 * `waits.named` ms per page. The whole-page shot still shows the page either way. A page that can't be
 * opened or shot loses its own pictures only; when there is none at all, the first error is thrown.
 */
export async function shootRequests(
  page: ShotPage,
  requests: ScreenshotRequest[],
  onShot?: (done: number) => void,
  waits = { named: ELEMENTS_NAMED_MS, error: ERROR_PATIENCE_MS, retry: 2000 },
): Promise<string[]> {
  const written = new Set<string>();
  const errors: unknown[] = [];
  const patience = { ms: waits.error };
  let before = 0;
  for (const url of new Set(requests.map((r) => r.url))) {
    const here = requests.filter((r) => r.url === url);
    let done = before;
    before += here.length;
    try {
      await openPage(page, url, patience, waits.retry);
      const until = Date.now() + waits.named;
      for (const req of here) {
        if (!req.elementOnly) {
          await page.screenshot({ path: req.pageFile, fullPage: true });
          written.add(req.pageFile);
        }
        if (req.selector && req.elementFile) {
          const el = page.locator(req.selector).first();
          try {
            while ((await el.count()) === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
            if ((await el.count()) > 0 && (await el.isVisible())) {
              await el.screenshot({ path: req.elementFile, timeout: ELEMENT_SHOT_TIMEOUT_MS });
              written.add(req.elementFile);
            }
          } catch {
            // The element may not exist in one of the versions; the full page still shows it.
          }
        }
        onShot?.(++done);
      }
    } catch (e) {
      errors.push(e);
      onShot?.(before);
    }
  }
  if (!written.size && errors.length) throw errors[0];
  return requests.flatMap((r) => [r.pageFile, r.elementFile]).filter((f): f is string => !!f && written.has(f));
}

/** `inspa/Blue Header-a` → `blue-header-a`. */
export function handoffSlug(branch: string): string {
  const slug = branch
    .replace(/^inspa\//, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "handoff";
}

/**
 * PR title from the designer's prompt: first line without the "give me 3 options" ask,
 * capitalized, at most 72 chars, cut at a word; `option` adds `(Inspa handoff, option B)` (#193).
 */
export function prTitle(prompt: string, option?: string): string {
  return handoffTitle(prompt, option);
}

/** Where receiving engineers read how to review a handoff PR (linked from every PR body footer); "" while there is no public docs site. */
export const REVIEW_GUIDE_URL = docsLink("reviewing-handoffs.html") ?? "";

/** Last line of every handoff PR body. The review guide link is left out while there is no public docs site. */
export const PR_FOOTER =
  "_Opened as a draft by Inspa. An engineer reviews, finishes and merges; Inspa never merges." +
  (REVIEW_GUIDE_URL ? ` [How to review an Inspa handoff](${REVIEW_GUIDE_URL})` : "") +
  "_";

/** Side ref that holds a handoff's screenshots: `refs/inspa/screenshots/<slug>`. */
export function screenshotsRef(branch: string): string {
  return `refs/inspa/screenshots/${handoffSlug(branch)}`;
}

/** `https://github.com/o/r` for a GitHub remote URL (https or ssh), else null. */
export function githubRepoUrl(remoteUrl: string): string | null {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(remoteUrl.trim());
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

/** A Git host Inspa can build a "new pull request" link for. */
export type GitHost = "github" | "gitlab" | "bitbucket";

/**
 * The web address of a remote on a known Git host (https or ssh form): `github.com`,
 * `gitlab.com` (groups may nest) and `bitbucket.org`. Null for anything else, including
 * self-hosted servers, whose web address a remote URL doesn't tell.
 */
export function remoteWebUrl(remoteUrl: string): { host: GitHost; url: string } | null {
  const github = githubRepoUrl(remoteUrl);
  if (github) return { host: "github", url: github };
  const m = /(?:^|[@/])(gitlab\.com|bitbucket\.org)[:/]((?:[^/\s:]+\/)+[^/\s]+?)(?:\.git)?\/?$/.exec(remoteUrl.trim());
  if (!m) return null;
  const repoPath = m[2]!;
  if (m[1] === "bitbucket.org") {
    return repoPath.split("/").length === 2 ? { host: "bitbucket", url: `https://bitbucket.org/${repoPath}` } : null;
  }
  return { host: "gitlab", url: `https://gitlab.com/${repoPath}` };
}

/**
 * Longest "new pull request" URL Inspa builds. GitHub answers 414 a little above 8,000
 * characters, and browsers and proxies cut in the same range.
 */
export const MAX_COMPARE_URL_CHARS = 8000;

export interface CompareUrlInput {
  /** The remote's URL as git has it (https or ssh). */
  remoteUrl: string;
  /** Branch the PR targets. */
  base: string;
  branch: string;
  title?: string;
  body?: string;
}

/**
 * The Git host's "new pull request" page for `branch` → `base`, or null for an unknown host.
 * The title and body are prefilled where the host takes them from the URL (GitHub, GitLab) and
 * the URL stays within {@link MAX_COMPARE_URL_CHARS}: a body that doesn't fit is left out (the
 * title is kept), and so is a title that doesn't fit. Bitbucket takes only the two branches.
 */
export function compareUrl(input: CompareUrlInput): string | null {
  const web = remoteWebUrl(input.remoteUrl);
  if (!web) return null;
  const enc = encodeURIComponent;
  const title = input.title?.trim();
  const body = input.body?.trim();
  let bare: string;
  let titleKey: string;
  let bodyKey: string;
  if (web.host === "github") {
    bare = `${web.url}/compare/${encodeURI(input.base)}...${encodeURI(input.branch)}?expand=1`;
    titleKey = "title";
    bodyKey = "body";
  } else if (web.host === "gitlab") {
    bare =
      `${web.url}/-/merge_requests/new?${enc("merge_request[source_branch]")}=${enc(input.branch)}` +
      `&${enc("merge_request[target_branch]")}=${enc(input.base)}`;
    titleKey = enc("merge_request[title]");
    bodyKey = enc("merge_request[description]");
  } else {
    return `${web.url}/pull-requests/new?source=${enc(input.branch)}&dest=${enc(input.base)}`;
  }
  const withTitle = title ? `${bare}&${titleKey}=${enc(title)}` : bare;
  if (withTitle.length > MAX_COMPARE_URL_CHARS) return bare;
  const full = body ? `${withTitle}&${bodyKey}=${enc(body)}` : withTitle;
  return full.length > MAX_COMPARE_URL_CHARS ? withTitle : full;
}

export interface PrBodyInput {
  prompt: string;
  notes?: string;
  source?: SourceLocation;
  /** The agent's summary of the edit: a "What changed" section. */
  summary?: string;
  /** Visual only (#239): the change touches logic; a "**Behaviour change**" line goes first. */
  behaviourChange?: BehaviourChange;
  branch: string;
  /** Screenshot paths inside `rev` (default: the branch). */
  screenshots: string[];
  /** `https://github.com/o/r` when known, to render the images inline. */
  repoUrl?: string | null;
  /** Commit (or ref) the screenshots live in. Default: the branch itself (legacy committed mode). */
  rev?: string;
  /** Where the screenshots are stored, as a sentence; replaces the default "committed on the branch" note. */
  storage?: string;
  /** Design-system check of the branch diff; adds a "Design-system check" section. */
  designCheck?: DesignCheck;
  /** Why there are no screenshots; replaces the before/after table with a note. */
  screenshotsSkipped?: string;
  /**
   * The local ref holding screenshots that could not be uploaded: replaces the before/after table
   * (whose images would not load) with one plain line (#192).
   */
  screenshotsNotUploaded?: string;
}

/** The PR-body / board note for a handoff whose screenshots were skipped. */
export function skippedScreenshotsNote(reason: string): string {
  return `Screenshots were skipped: ${reason}. Open the branch's preview to see the change.`;
}

/** The PR-body line for screenshots that were taken but could not be uploaded. */
export function notUploadedNote(ref: string): string {
  return `Screenshots are on the designer's machine in \`${ref}\`; re-run the handoff to attach them.`;
}

/** Most findings listed in the PR body; the rest are counted. */
export const MAX_LISTED_FINDINGS = 50;

/** Markdown lines of the "Design-system check" section. */
export function designCheckSection(check: DesignCheck): string[] {
  const lines = ["## Design-system check", ""];
  if ("error" in check) {
    lines.push(`_The check could not run: ${check.error.replace(/\s+/g, " ").trim()}_`);
    return lines;
  }
  const all = check.findings;
  const findings = all.filter((f) => f.kind !== "rebuilt-component");
  const rebuilt = all.filter((f) => f.kind === "rebuilt-component");
  if (findings.length === 0) {
    lines.push("No off-system values found.");
  } else {
    lines.push(`${findings.length} hard-coded value${findings.length === 1 ? "" : "s"} added instead of design tokens:`, "");
    for (const f of findings.slice(0, MAX_LISTED_FINDINGS)) {
      const fix = f.suggestion ? ` → use \`${f.suggestion}\`` : " (no matching token)";
      lines.push(`- \`${f.file}:${f.line}\` ${f.kind} \`${f.value}\`${fix}`);
    }
    if (findings.length > MAX_LISTED_FINDINGS) {
      lines.push(`- …and ${findings.length - MAX_LISTED_FINDINGS} more`);
    }
  }
  if (rebuilt.length) {
    lines.push("", `${rebuilt.length} raw element${rebuilt.length === 1 ? "" : "s"} added where a shared component exists:`, "");
    for (const f of rebuilt.slice(0, MAX_LISTED_FINDINGS)) {
      lines.push(`- \`${f.file}:${f.line}\` rebuilt component \`${f.value}\` → use \`${f.suggestion ?? ""}\``);
    }
    if (rebuilt.length > MAX_LISTED_FINDINGS) lines.push(`- …and ${rebuilt.length - MAX_LISTED_FINDINGS} more`);
  }
  const contrast = check.contrast ?? [];
  if (contrast.length) {
    lines.push("", `${contrast.length} text/background pair${contrast.length === 1 ? "" : "s"} below WCAG AA contrast:`, "");
    for (const f of contrast.slice(0, MAX_LISTED_FINDINGS)) lines.push(`- \`${f.file}:${f.line}\` ${contrastFindingText(f)}`);
    if (contrast.length > MAX_LISTED_FINDINGS) lines.push(`- …and ${contrast.length - MAX_LISTED_FINDINGS} more`);
    lines.push(
      "",
      "_Contrast is only checked where the changed code sets both colours and they resolve statically; rendered contrast is in Inspa's Accessibility and Audit panels._",
    );
  }
  const client = check.clientBoundary ?? [];
  if (client.length) {
    lines.push("", `${client.length} Next.js Server Component${client.length === 1 ? "" : "s"} using client-only code:`, "");
    for (const f of client.slice(0, MAX_LISTED_FINDINGS)) lines.push(`- \`${f.file}:${f.line}\` ${f.message}`);
    if (client.length > MAX_LISTED_FINDINGS) lines.push(`- …and ${client.length - MAX_LISTED_FINDINGS} more`);
  }
  return lines;
}

/** Longest reason text after "**Behaviour change**:" (#239). */
const MAX_BEHAVIOUR_CHARS = 600;

/**
 * "**Behaviour change**: <reasons>" for a change that touches logic (#239), shared by the single-prompt body and the
 * session body's step lines. The reasons go on one line, joined, clipped and made safe for markdown.
 */
export function behaviourChangeText(change: BehaviourChange): string {
  const reasons = change.reasons.map((r) => r.replace(/\s+/g, " ").trim()).filter(Boolean);
  return `**Behaviour change**: ${reasons.length ? safeText(clipText(reasons.join("; "), MAX_BEHAVIOUR_CHARS)) : "changes logic, not only how it looks"}`;
}

/** Markdown PR body: prompt, notes, source location, before/after screenshots. */
export function prBody(input: PrBodyInput): string {
  return capPrBody([prBodyLines(input)]);
}

/** Longest designer prompt / notes / agent summary pasted into a PR body (#1294). */
export const MAX_PROMPT_CHARS = 20_000;
export const MAX_NOTES_CHARS = 10_000;

function prBodyLines(input: PrBodyInput): string[] {
  const lines: string[] = ["## Design handoff from Inspa", ""];
  // Visual only (#239): said first, so the reviewer reads the change as code.
  if (input.behaviourChange) lines.push(`${behaviourChangeText(input.behaviourChange)}. Review it as code, not only how it looks.`, "");
  lines.push("**Prompt**", "", quote(safeText(clipText(input.prompt.trim(), MAX_PROMPT_CHARS))), "");
  lines.push("**Designer's notes**", "", input.notes?.trim() ? safeText(clipText(input.notes.trim(), MAX_NOTES_CHARS)) : "_None._", "");
  if (input.summary?.trim()) lines.push("## What changed", "", clipText(input.summary.trim(), MAX_NOTES_CHARS), "");
  if (input.source) lines.push(`**Source:** \`${formatSourceLabel(input.source)}\``, "");
  if (input.designCheck) lines.push(...designCheckSection(input.designCheck), "");
  lines.push("## Before / after", "");
  if (input.screenshotsSkipped !== undefined) {
    lines.push(`_${skippedScreenshotsNote(input.screenshotsSkipped)}_`);
    lines.push("", PR_FOOTER);
    return lines;
  }
  if (input.screenshotsNotUploaded !== undefined) {
    lines.push(`_${notUploadedNote(input.screenshotsNotUploaded)}_`);
    lines.push("", PR_FOOTER);
    return lines;
  }
  const byName = new Map(input.screenshots.map((p) => [path.posix.basename(p, ".png"), p]));
  // The element close-up first, then the screen (#1369): the reviewer sees what changed before where.
  const rows: Array<[string, string, string]> = [
    ["Element", "before-element", "after-element"],
    ["Page", "before", "after"],
  ];
  const link = (p: string, alt: string) =>
    input.repoUrl ? `![${alt}](${input.repoUrl}/blob/${encodeURI(input.rev ?? input.branch)}/${encodeURI(p)}?raw=true)` : `\`${p}\``;
  lines.push("| | Before | After |", "| --- | --- | --- |");
  for (const [label, b, a] of rows) {
    const bp = byName.get(b);
    const ap = byName.get(a);
    if (!bp && !ap) continue;
    lines.push(`| ${label} | ${bp ? link(bp, b) : "—"} | ${ap ? link(ap, a) : "—"} |`);
  }
  lines.push("", input.storage ?? `Screenshots are committed on \`${input.branch}\`:`, "");
  for (const p of input.screenshots) lines.push(`- \`${p}\``);
  lines.push("", PR_FOOTER);
  return lines;
}

function quote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join("\n");
}

/**
 * Hand off `branch`: screenshots → commit → push → draft PR (or manual steps).
 * Never merges anything.
 */
export async function handoff(opts: HandoffOptions): Promise<HandoffResult> {
  const run = opts.run ?? defaultRunner;
  const shoot = opts.screenshot ?? playwrightScreenshotter;
  const remote = opts.remote ?? "origin";
  const root = path.resolve(opts.root);
  const { branch } = opts;
  const base = opts.baseRef.replace(new RegExp(`^(refs/remotes/)?${escapeRe(remote)}/`), "");

  const git = async (...args: string[]) => {
    const r = await run("git", args, { cwd: root });
    if (r.code !== 0) {
      throw gitFailed(args, r);
    }
    return r.stdout.trim();
  };

  // 1. Preconditions.
  if (!branch.trim()) throw new HandoffError("handoff: branch is required");
  if (!opts.prompt.trim()) throw new HandoffError("handoff: prompt is required");
  const exists = await run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: root });
  if (exists.code !== 0) {
    throw new HandoffError(`Branch "${branch}" does not exist in ${root}. Create the variant branch first.`);
  }
  const status = await git("status", "--porcelain", "--untracked-files=normal");
  if (status) {
    throw new HandoffError(`The working tree at ${root} has uncommitted changes; commit or stash them before handing off:\n${status}`);
  }

  // The guardrail is advice: a failure is reported in the PR body, never fails the handoff.
  const designCheck = await checkBranch({
    root,
    branch,
    baseRef: opts.baseRef,
    base,
    remote,
    run,
    tokens: opts.tokens,
  });

  const title = prTitle(opts.prompt, opts.option);
  const source = opts.source ? await repoRelativeSource(root, opts.sourceRoot ?? root, opts.source, run) : undefined;
  return deliver({
    root,
    branch,
    base,
    remote,
    run,
    shoot,
    gh: opts.gh,
    commitMode: opts.commitScreenshots === true,
    title,
    designCheck,
    requests: (shot) => {
      const requests: ScreenshotRequest[] = [
        { url: opts.beforeUrl, pageFile: shot("before") },
        { url: opts.afterUrl, pageFile: shot("after") },
      ];
      if (opts.selector) {
        requests[0]!.selector = requests[1]!.selector = opts.selector;
        requests[0]!.elementFile = shot("before-element");
        requests[1]!.elementFile = shot("after-element");
      }
      return requests;
    },
    body: (parts) =>
      prBody({
        prompt: opts.prompt,
        notes: opts.notes,
        source,
        summary: opts.summary,
        ...(opts.behaviourChange ? { behaviourChange: opts.behaviourChange } : {}),
        branch,
        ...parts,
      }),
  });
}

/**
 * `source` with its file relative to the git root (forward slashes), as `git diff` and the
 * design-check findings name files (#193). Unchanged if the git root can't be found.
 */
export async function repoRelativeSource(
  root: string,
  sourceRoot: string,
  source: SourceLocation,
  run: CommandRunner = defaultRunner,
): Promise<SourceLocation> {
  const top = await run("git", ["rev-parse", "--show-toplevel"], { cwd: root });
  if (top.code !== 0 || !top.stdout.trim()) return source;
  // git prints the resolved toplevel; resolve symlinks on our side too (macOS /var -> /private/var).
  const resolvedRoot = await realpath(sourceRoot).catch(() => sourceRoot);
  const abs = path.resolve(resolvedRoot, source.file);
  const rel = path.relative(path.resolve(top.stdout.trim()), abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return source;
  return { ...source, file: rel.split(path.sep).join("/") };
}

/** What a PR body needs from the delivery step (screenshot storage, repo URL, design check). */
export interface PrBodyParts {
  screenshots: string[];
  repoUrl: string | null;
  rev?: string;
  storage?: string;
  screenshotsSkipped?: string;
  screenshotsNotUploaded?: string;
  designCheck: DesignCheck;
}

/** Input of {@link deliver}: an existing local branch, ready to be screenshotted, pushed and PR'd. */
export interface Delivery {
  root: string;
  branch: string;
  /** PR base branch (remote prefix stripped). */
  base: string;
  remote: string;
  run: CommandRunner;
  shoot: Screenshotter;
  gh?: boolean;
  /** Commit the screenshots on the branch (legacy) instead of the side ref. */
  commitMode: boolean;
  title: string;
  designCheck: DesignCheck;
  /** The screenshots to take; `shot(name)` is the temp path for `<name>.png`. */
  requests: (shot: (name: string) => string) => ScreenshotRequest[];
  body: (parts: PrBodyParts) => string;
  /**
   * The session was opened from a pull request (#1668): push the branch onto that PR's own branch
   * (a fast-forward, never forced) instead of opening a new draft PR. `pushTo` is a remote name or an
   * https address (a fork whose owner lets maintainers push).
   */
  existingPr?: ExistingPr;
  /**
   * Push only (#1067, "I ship code" Push): push the branch (and its screenshots ref) with git and open no PR; the
   * result carries `pushed: true` and the host's "new pull request" page. `gh` is never used. A plain push, never
   * forced: a branch with commits Inspa didn't make is left as it is.
   */
  push?: boolean;
  /** Open the PR as a draft. Default true. */
  draft?: boolean;
  /** The branch was on the remote before this delivery: a PR that can't be opened leaves it there. */
  pushedBefore?: boolean;
  onProgress?: (p: DeliveryProgress) => void;
}

/** Where a delivery is: `done` of `total` pictures, or git's last line while it pushes. */
export type DeliveryProgress = { step: "pictures"; done: number; total: number } | { step: "push"; output?: string } | { step: "open" };

/** A pull request a hand-off adds to instead of opening a new one (#1668). */
export interface ExistingPr {
  /** The PR's page. */
  url: string;
  /** `origin`, or the https address of the fork the PR's branch is in. */
  pushTo: string;
  /** The PR's branch there. */
  branch: string;
}

/**
 * Shared tail of {@link handoff} and the session handoff: screenshots → store them →
 * preflight → push → draft PR, all or nothing (#192).
 */
export async function deliver(d: Delivery): Promise<HandoffResult> {
  const { root, branch, base, remote, run, shoot, title, designCheck } = d;
  const git = async (...args: string[]) => {
    const r = await run("git", args, { cwd: root });
    if (r.code !== 0) {
      throw gitFailed(args, r);
    }
    return r.stdout.trim();
  };
  // 2. Screenshots (before touching git, since a dev server may be serving `root`).
  const slug = handoffSlug(branch);
  const commitMode = d.commitMode;
  const ref = screenshotsRef(branch);
  const tmp = await mkdtemp(path.join(tmpdir(), "inspa-handoff-"));
  try {
    const shot = (name: string) => path.join(tmp, `${name}.png`);
    const requests = d.requests(shot);
    // Screenshots are nice-to-have: if none can be taken (no browser, offline download),
    // the handoff still completes and the PR body says why (#184).
    let written: string[] = [];
    let screenshotsSkipped: string | undefined;
    let screenshotsSkippedDetails: string | undefined;
    try {
      if (requests.length) d.onProgress?.({ step: "pictures", done: 0, total: requests.length });
      written = await shoot(requests, (done) => d.onProgress?.({ step: "pictures", done, total: requests.length }));
      if (written.length === 0) screenshotsSkipped = "no screenshots were taken";
    } catch (e) {
      if (e instanceof ScreenshotsUnavailableError) {
        screenshotsSkipped = e.message;
      } else {
        // Reviewers read the PR body: keep it to one plain line, raw error goes to the board/CLI (#288).
        screenshotsSkipped = "the browser couldn't take them";
        screenshotsSkippedDetails = shortError(e);
      }
    }
    const hasShots = screenshotsSkipped === undefined;

    // 3. Store them: on a side ref (default) or committed on the branch (legacy flag).
    const screenshots = !hasShots
      ? []
      : commitMode
        ? await commitOnBranch(root, branch, slug, written, title, git, run)
        : await storeOnSideRef(root, ref, tmp, written, title, git, run);
    const sideRef = hasShots && !commitMode;
    const shotsSha = sideRef ? await git("rev-parse", ref) : null;

    // 4. All-or-nothing: check a PR can be opened, then push, then open a draft PR (#192).
    //    If the PR can't be opened we push nothing; if it fails after the push, we delete
    //    what we pushed (or say loudly that we couldn't).
    const remoteUrlRes = await run("git", ["remote", "get-url", remote], { cwd: root });
    const remoteUrl = remoteUrlRes.code === 0 ? remoteUrlRes.stdout.trim() : null;
    const repoUrl = remoteUrl ? githubRepoUrl(remoteUrl) : null;
    const shotsFields = sideRef
      ? { screenshotsRef: ref }
      : hasShots
        ? {}
        : {
            screenshotsSkipped: screenshotsSkipped!,
            ...(screenshotsSkippedDetails ? { screenshotsSkippedDetails } : {}),
          };
    const firstShot = screenshots[0] ?? "before.png";
    const fetchHint = `\`git fetch ${remote} ${ref} && git show FETCH_HEAD:${firstShot} > ${firstShot}\``;
    const sideRefNote = sideRef
      ? `Screenshots are not on this branch (merging adds no images to history). ` +
        `They are in commit \`${shotsSha!.slice(0, 12)}\` on the ref \`${ref}\`; view one with ${fetchHint}. ` +
        `Delete the ref after review with \`git push ${remote} :${ref}\`.`
      : undefined;
    const makeBody = (shotsUploaded: boolean) =>
      d.body({
        screenshots,
        repoUrl,
        ...(sideRef ? { rev: shotsSha!, storage: sideRefNote! } : {}),
        ...(hasShots ? {} : { screenshotsSkipped }),
        ...(sideRef && !shotsUploaded ? { screenshotsNotUploaded: ref } : {}),
        designCheck,
      });

    const pushCmd = `git push -u ${remote} ${branch}`;
    const manual = (reason: string, pushed: boolean, problem: HandoffProblem, details?: string, warning?: string): HandoffResult => {
      // The plain page, without the title and body: both are spelled out in the steps below.
      const compare = (remoteUrl ? compareUrl({ remoteUrl, base, branch }) : null) ?? `your Git host's "new pull request" page for ${branch} → ${base}`;
      const steps: string[] = [];
      let n = 1;
      if (!pushed) steps.push(`${n++}. Push the branch:  ${pushCmd}`);
      if (!pushed && sideRef) steps.push(`   and its screenshots:  git push ${remote} +${ref}:${ref}`);
      steps.push(`${n++}. Open a draft PR:  ${compare}`);
      steps.push(`   Title: ${title}`);
      // The body links the screenshots; they load once step 1 pushed the ref (or, when the branch
      // is already up, if the ref made it too).
      steps.push(`${n}. Paste this as the PR body:`, "", makeBody(!pushed || !sideRef ? true : shotsPushed));
      const detailsText = details?.trim();
      return {
        branch,
        prUrl: null,
        screenshots,
        ...shotsFields,
        designCheck,
        manualSteps: steps.join("\n"),
        manualReason: reason,
        problem,
        ...(problem === "sign-in" && repoUrl ? { needsGithub: "sign-in" as const } : {}),
        ...(detailsText ? { manualDetails: detailsText } : {}),
        ...(warning ? { warning } : {}),
      };
    };
    const out = (r: CommandResult) => (r.stderr || r.stdout).trim();
    let shotsPushed = false;
    const showPush = (output: string | undefined) => output && d.onProgress?.({ step: "push", output });
    /** On GitHub only `gh` can open the pull request: nothing is pushed until it is connected. */
    const notConnected = (needsGithub: "install" | "sign-in", details: string): HandoffResult => ({
      ...manual("GitHub isn't connected, so nothing was pushed.", false, "sign-in", details),
      needsGithub,
    });

    const deleteRemote = async (refs: string[]) => {
      const failed: string[] = [];
      for (const r of refs) {
        const del = await run("git", ["push", "--quiet", remote, "--delete", r], { cwd: root });
        if (del.code !== 0) failed.push(r);
      }
      return failed;
    };
    /** Push the screenshots ref, then the branch. A failed branch push takes the screenshots ref back. */
    const pushBranch = async (): Promise<CommandResult> => {
      d.onProgress?.({ step: "push" });
      if (sideRef) {
        const pushShots = await run("git", ["push", "--quiet", remote, `+${ref}:${ref}`], { cwd: root });
        shotsPushed = pushShots.code === 0;
      }
      const push = await run("git", ["push", "-u", ...(d.onProgress ? ["--progress"] : []), remote, branch], {
        cwd: root,
        ...(d.onProgress
          ? {
              onError: (text) =>
                showPush(
                  text
                    .trim()
                    .split(/[\r\n]+/)
                    .pop(),
                ),
            }
          : {}),
      });
      if (push.code !== 0 && shotsPushed) {
        await deleteRemote([ref]);
        shotsPushed = false;
      }
      return push;
    };
    /**
     * No usable `gh` (#1454): git alone can push, only opening the PR needs `gh`. Push, then hand
     * back the host's "new pull request" page with the title and body prefilled. `why` is the
     * start of the sentence (no full stop), `fix` what gets PRs opened automatically again.
     */
    const pushWithoutGh = async (why: string, fix: string, ghDetails: string): Promise<HandoffResult> => {
      const push = await pushBranch();
      if (push.code !== 0) {
        return manual(
          `${why}, and pushing the branch with git failed, so nothing was pushed. ${fix}`,
          false,
          handoffProblem(out(push)),
          [out(push), ghDetails].filter(Boolean).join("\n\n"),
        );
      }
      const body = makeBody(shotsPushed);
      const url = compareUrl({ remoteUrl: remoteUrl ?? "", base, branch, title, body });
      const result = manual(
        url
          ? `${why}, so Inspa pushed the branch with git and left the last click to you: open the draft PR on its page. ${fix}`
          : `${why}, so Inspa pushed the branch with git. Open the pull request on your Git host. ${fix}`,
        true,
        "not-opened",
        ghDetails,
      );
      return { ...result, pushed: true, ...(url ? { compareUrl: url, prTitle: title, prBody: body } : {}) };
    };

    // 4-pr. A session opened from a pull request (#1668): add to that PR. git alone does it; nothing new is opened.
    if (d.existingPr) {
      const target = d.existingPr;
      const pushed = await run("git", ["push", "--porcelain", target.pushTo, `${branch}:refs/heads/${target.branch}`], { cwd: root });
      if (pushed.code !== 0) {
        const behind = /non-fast-forward|fetch first|rejected/i.test(out(pushed));
        const steps = [
          `1. Push the changes onto the pull request's branch:  git push ${target.pushTo} ${branch}:${target.branch}`,
          `2. They then show on ${target.url}`,
        ].join("\n");
        return {
          branch,
          prUrl: null,
          screenshots,
          ...shotsFields,
          designCheck,
          manualSteps: steps,
          manualReason: behind
            ? `The pull request's branch ${target.branch} has new commits since this session started, so nothing was pushed. Your changes are on the branch ${branch} on this computer: open the pull request again in Inspa to start from its newest commit, or hand off as a new branch.`
            : `Inspa could not push to the pull request's branch ${target.branch}, so nothing was pushed. Your changes are on the branch ${branch} on this computer.`,
          manualDetails: out(pushed),
          problem: behind ? "behind" : handoffProblem(out(pushed)),
        };
      }
      if (sideRef) shotsPushed = (await run("git", ["push", "--quiet", target.pushTo, `+${ref}:${ref}`], { cwd: root })).code === 0;
      return { branch, prUrl: target.url, screenshots, ...shotsFields, designCheck, addedToPr: target.url, ...(d.push ? { pushed: true as const } : {}) };
    }

    d.onProgress?.({ step: "push" });
    // 4a. Preflight: nothing is pushed unless a PR can be opened (or, without gh, its page).
    if (!remoteUrl) return manual(`No "${remote}" remote is configured, so nothing was pushed.`, false, "no-remote");

    // 4-push. Push only (#1067): git pushes the branch, no PR is opened; the PR is one click away on its page.
    if (d.push) {
      const push = await pushBranch();
      if (push.code !== 0) {
        const behind = /non-fast-forward|fetch first/i.test(out(push));
        return manual(
          behind
            ? `The branch ${branch} on ${remote} has commits Inspa didn't make since it last pushed it, so nothing was pushed.`
            : "Pushing the branch failed, so nothing was pushed.",
          false,
          handoffProblem(out(push)),
          out(push),
        );
      }
      const body = makeBody(shotsPushed);
      const url = compareUrl({ remoteUrl, base, branch, title, body });
      return { branch, prUrl: null, screenshots, ...shotsFields, designCheck, pushed: true, prTitle: title, prBody: body, ...(url ? { compareUrl: url } : {}) };
    }
    if (d.gh === false) return manual("Opening PRs with gh is turned off, so nothing was pushed.", false, "failed");
    const ghVersion = await run("gh", ["--version"], { cwd: root });
    if (ghVersion.code !== 0) {
      if (repoUrl) return notConnected("install", out(ghVersion));
      return pushWithoutGh("The GitHub CLI (gh) isn't installed", "Install it and run `gh auth login` to get PRs opened for you.", out(ghVersion));
    }
    const auth = await run("gh", ["auth", "status"], { cwd: root });
    if (auth.code !== 0) {
      if (repoUrl) return notConnected("sign-in", out(auth));
      return pushWithoutGh("gh isn't signed in", "Run `gh auth login` to get PRs opened for you.", out(auth));
    }
    if (repoUrl) {
      const nwo = repoUrl.replace(/^https:\/\/github\.com\//, "");
      const perm = await run("gh", ["repo", "view", nwo, "--json", "viewerPermission", "--jq", ".viewerPermission"], {
        cwd: root,
      });
      const level = perm.stdout.trim().toUpperCase();
      if (perm.code !== 0) {
        return manual(`Inspa couldn't check your access to ${nwo}, so nothing was pushed.`, false, handoffProblem(out(perm)), out(perm));
      }
      if (!["ADMIN", "MAINTAIN", "WRITE"].includes(level)) {
        return manual(`Your GitHub account can't push to ${nwo} (access: ${level ? level.toLowerCase() : "none"}), so nothing was pushed.`, false, "no-access");
      }
    }

    // 4b. Push the screenshots ref, then the branch.
    const push = await pushBranch();
    if (push.code !== 0) return manual("Pushing the branch failed, so no PR was opened.", false, handoffProblem(out(push)), out(push));

    // 4c. Open the PR.
    d.onProgress?.({ step: "open" });
    const bodyFile = path.join(tmp, "pr-body.md");
    await writeFile(bodyFile, makeBody(shotsPushed), "utf8");
    const create = (draft: boolean) =>
      run("gh", ["pr", "create", ...(draft ? ["--draft"] : []), "--base", base, "--head", branch, "--title", title, "--body-file", bodyFile], { cwd: root });
    let pr = await create(d.draft !== false);
    // Free private repositories have no draft pull requests.
    if (pr.code !== 0 && d.draft !== false && /draft pull requests are not supported/i.test(out(pr))) pr = await create(false);
    // One is open for this branch already: the push above put the changes in it.
    const open = pr.code !== 0 && /already exists/i.test(out(pr)) ? out(pr).match(/https?:\/\/\S+\/pull\/\d+/)?.[0] : undefined;
    if (open) return { branch, prUrl: open, screenshots, ...shotsFields, designCheck, addedToPr: open };
    if (pr.code !== 0) {
      if (d.pushedBefore) {
        const url = compareUrl({ remoteUrl, base, branch, title, body: makeBody(shotsPushed) });
        return {
          ...manual("GitHub didn't open the pull request. The branch is pushed.", true, "not-opened", out(pr)),
          pushed: true,
          ...(url ? { compareUrl: url } : {}),
        };
      }
      // Take back what we pushed, so a failed handoff leaves no stray branch on the team's remote.
      const failed = await deleteRemote([branch, ...(shotsPushed ? [ref] : [])]);
      if (!failed.includes(branch)) {
        return manual("gh couldn't open the PR, so Inspa removed the branch it had pushed.", false, handoffProblem(out(pr)), out(pr));
      }
      const warning =
        `Branch \`${branch}\` was pushed but NO PR was opened. ` +
        `Delete it with \`git push ${remote} --delete ${branch}\`` +
        (failed.includes(ref) ? ` and \`git push ${remote} --delete ${ref}\`` : "") +
        `, or open the PR by hand below.`;
      return manual("gh couldn't open the PR.", true, "not-opened", out(pr), warning);
    }
    const prUrl = pr.stdout.match(/https?:\/\/\S+/g)?.pop() ?? null;
    return { branch, prUrl, screenshots, ...shotsFields, designCheck };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

type Git = (...args: string[]) => Promise<string>;

/**
 * Default storage: a parentless commit holding just the PNGs, built in a throwaway repo
 * (so the user's index and working tree are never touched) and fetched into `ref`.
 * Re-running with identical screenshots keeps the existing commit.
 */
async function storeOnSideRef(root: string, ref: string, tmp: string, written: string[], title: string, git: Git, run: CommandRunner): Promise<string[]> {
  const repo = path.join(tmp, "screenshots");
  await mkdir(repo, { recursive: true });
  const names: string[] = [];
  for (const file of written) {
    const name = path.basename(file);
    await writeFile(path.join(repo, name), await readFile(file));
    names.push(name);
  }
  const inTmp = async (...args: string[]) => {
    const r = await run("git", args, { cwd: repo });
    if (r.code !== 0) throw gitFailed(args, r);
    return r.stdout.trim();
  };
  const cfg = async (key: string, fallback: string) => {
    const r = await run("git", ["config", key], { cwd: root });
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : fallback;
  };
  const name = await cfg("user.name", "Inspa");
  const email = await cfg("user.email", "inspa@localhost");
  await inTmp("init", "--quiet");
  await inTmp("add", "--", ...names);
  await inTmp(
    "-c",
    `user.name=${name}`,
    "-c",
    `user.email=${email}`,
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--no-verify",
    "-m",
    `Inspa handoff screenshots: ${title}`,
  );
  const tree = await inTmp("rev-parse", "HEAD^{tree}");
  const existing = await run("git", ["rev-parse", "--verify", "--quiet", `${ref}^{tree}`], { cwd: root });
  if (existing.code !== 0 || existing.stdout.trim() !== tree) {
    await git("fetch", "--quiet", "--no-tags", repo, `+HEAD:${ref}`);
  }
  return names;
}

/** Legacy storage (`commitScreenshots: true`): commit under `.inspa/handoffs/<slug>/` on the branch. */
async function commitOnBranch(root: string, branch: string, slug: string, written: string[], title: string, git: Git, run: CommandRunner): Promise<string[]> {
  const relDir = path.posix.join(".inspa", "handoffs", slug);
  const current = await git("rev-parse", "--abbrev-ref", "HEAD");
  const switched = current !== branch;
  if (switched) await git("switch", "--quiet", branch);
  const screenshots: string[] = [];
  try {
    const absDir = path.join(root, ...relDir.split("/"));
    await mkdir(absDir, { recursive: true });
    for (const file of written) {
      const name = path.basename(file);
      await writeFile(path.join(absDir, name), await readFile(file));
      screenshots.push(path.posix.join(relDir, name));
    }
    // -f: `.inspa/` is git-ignored, but in this mode the screenshots must be committed.
    await git("add", "-f", "--", ...screenshots);
    // Skip the commit when the screenshots are identical to what the branch already has
    // (e.g. retrying after `gh pr create` failed); push and PR still run.
    const diff = await run("git", ["diff", "--cached", "--quiet", "--", ...screenshots], { cwd: root });
    if (diff.code !== 0 && diff.code !== 1) {
      throw new HandoffError(`git diff --cached --quiet failed: ${(diff.stderr || diff.stdout).trim()}`);
    }
    if (diff.code === 1) {
      await git("commit", "--quiet", "-m", `Inspa handoff: ${title}`, "--", ...screenshots);
    }
  } finally {
    if (switched) await git("switch", "--quiet", current);
  }
  return screenshots;
}

interface CheckBranchInput {
  root: string;
  branch: string;
  /** Base as the caller gave it (e.g. `origin/main` or a sha). */
  baseRef: string;
  /** Base with any remote prefix stripped. */
  base: string;
  remote: string;
  run: CommandRunner;
  tokens?: TokenInput | undefined;
}

/**
 * Run the off-system guardrail over what `branch` changed since it forked from the base:
 * the merge-base's version of each checked file vs the branch's version.
 */
export async function checkBranch(input: CheckBranchInput): Promise<DesignCheck> {
  const { root, branch, run } = input;
  try {
    const git = async (...args: string[]) => {
      const r = await run("git", args, { cwd: root });
      return r.code === 0 ? r.stdout : undefined;
    };
    const candidates = [...new Set([input.baseRef, input.base, `${input.remote}/${input.base}`])];
    let mergeBase: string | undefined;
    for (const ref of candidates) {
      mergeBase = (await git("merge-base", ref, branch))?.trim();
      if (mergeBase) break;
    }
    if (!mergeBase)
      return {
        error: `could not find where ${branch} forked from ${input.baseRef}.`,
      };
    const names = await git("diff", "--name-only", "--no-renames", "--diff-filter=d", "-z", mergeBase, branch, "--");
    if (names === undefined) return { error: `git diff ${mergeBase} ${branch} failed.` };
    const files = names.split("\0").filter((f) => f && (CHECKED_EXTENSIONS.some((ext) => f.endsWith(ext)) || f.endsWith(".jsx")));
    const before: Record<string, string> = {};
    const after: Record<string, string> = {};
    for (const f of files) {
      const was = await git("show", `${mergeBase}:${f}`);
      if (was !== undefined) before[f] = was;
      const now = await git("show", `${branch}:${f}`);
      if (now === undefined) return { error: `could not read ${f} on ${branch}.` };
      after[f] = now;
    }
    const tokens = input.tokens ?? discoverTokens(root, loadConfig(root)).tokens;
    const contrast = checkContrastDiff({ before, after, tokens });
    let rebuilt: Finding[] = [];
    try {
      rebuilt = checkRebuilt({ before, after, components: componentsWithSource(root, loadConfig(root)) });
    } catch {
      // the component scan is advice on top of the token check; never lose the token findings
    }
    // House rules (#1380), inline `inspa-ignore-*` exceptions (#1376) and what the team rules silence (#1496) are not findings.
    const { findings } = applyRules(applyHouseRules(sortFindings([...checkDiff({ before, after, tokens }), ...rebuilt]), readHouseRules(root)), {
      contents: after,
      rules: checkRulesFor(root),
      // `git diff --name-only` names files from the repository top, which is above `root` for an app in a monorepo.
      base: (await git("rev-parse", "--show-toplevel"))?.trim() || root,
    });
    // Next App Router (#1174): paths relative to root, read from the branch, not the working tree.
    const clientBoundary = await checkNextClientBoundary({
      root,
      files: ((await git("diff", "--name-only", "--relative", "--no-renames", "--diff-filter=d", "-z", mergeBase, branch, "--")) ?? "").split("\0"),
      read: (f) => git("show", `${branch}:./${f}`),
    }).catch(() => []);
    return {
      findings,
      ...(contrast.length ? { contrast } : {}),
      ...(clientBoundary.length ? { clientBoundary } : {}),
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export interface ClassifyBranchInput {
  /** The repository's top directory: `git diff` names files from there, and `git show rev:path` reads them from there. */
  root: string;
  branch: string;
  /** The commit (or ref) the branch started from. */
  baseRef: string;
  run: CommandRunner;
}

/**
 * Visual only (#239): what `branch` changed since `baseRef`, classified as the edit runner classifies a step. Every
 * changed file counts (`package.json`, lockfiles and unknown kinds are what make a change behaviour), not only the
 * files the design check reads. A file too large to read, or one `git` cannot read, is judged by its path alone; a
 * deleted file was removed. Undefined when the change is visual.
 *
 * For a hand-off made outside Inspa's runner (the MCP `handoff` tool), where the PR body is the only place the flag
 * can show: when the check itself fails, the change is flagged "could not check" rather than passed as visual. It
 * never throws.
 */
export async function classifyBranch(input: ClassifyBranchInput): Promise<BehaviourChange | undefined> {
  const { root, branch, baseRef, run } = input;
  const git = async (...args: string[]) => {
    const r = await run("git", args, { cwd: root });
    return r.code === 0 ? r.stdout : undefined;
  };
  /** A file's text at `rev`, or `undefined` when it is too large or cannot be read. */
  const read = async (rev: string, file: string): Promise<string | undefined> => {
    const size = Number((await git("cat-file", "-s", `${rev}:${file}`))?.trim());
    if (!Number.isFinite(size) || size > MAX_DIFF_FILE_BYTES) return undefined;
    return git("show", `${rev}:${file}`);
  };
  try {
    const listed = await git("diff", "--name-status", "--no-renames", "-z", baseRef, branch, "--");
    if (listed === undefined) throw new Error(`git diff ${baseRef} ${branch} failed`);
    const fields = listed.split("\0");
    const changes: FileChange[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const status = fields[i]!.trim().charAt(0);
      const file = fields[i + 1]!;
      if (!status || !file) continue;
      if (status === "D") {
        changes.push({ file, before: "", after: null });
        continue;
      }
      const after = await read(branch, file);
      const before = status === "A" ? null : await read(baseRef, file);
      if (after === undefined || before === undefined) changes.push({ file, before: null, after: null, unread: true });
      else changes.push({ file, before, after });
    }
    const verdict = classifyChanges(changes);
    return verdict.kind === "behaviour" ? { reasons: verdict.reasons } : undefined;
  } catch (err) {
    return { reasons: [`could not check the change: ${err instanceof Error ? err.message : String(err)}`] };
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
