/**
 * MCP tool `handoff`: turn the agent's uncommitted changes into a draft PR with before/after
 * screenshots and the design check, the same handoff the Inspa UI makes (#592).
 *
 * Steps: preflight `gh` → new branch `inspa/<slug>` from HEAD → commit every change on it →
 * screenshots of `routes` on `url` (after = the branch, before = the commit it started from) →
 * design check and Visual only check (a logic change leads the PR body with "**Behaviour change**", #239) →
 * core {@link deliver} (store screenshots, push, `gh pr create --draft`). It never merges and
 * never pushes the default branch: only the new branch (and its screenshots ref) is pushed.
 * The working tree is left on the new branch with the changes in it, so the dev server keeps
 * showing them.
 *
 * `git`/`gh` go through an injectable `CommandRunner` and the screenshots through an
 * injectable `Screenshotter` ({@link createHandoffTool}), as in the core handoff tests.
 * No MCP SDK import, so it is unit-testable by calling `tool.run()` directly.
 *
 * In the master doc's set (#143): its input schema comes from `@inspa/protocol`.
 */
import path from "node:path";
import {
  checkBranch,
  classifyBranch,
  deliver,
  handoffSlug,
  playwrightScreenshotter,
  prBody,
  readAgentControls,
  ScreenshotsUnavailableError,
  type BehaviourChange,
  type CommandRunner,
  type HandoffResult,
  type PrBodyParts,
  type Screenshotter,
  type ScreenshotRequest,
} from "@inspa/core";
import { lockedChangeRefusal, locksTouchedSinceStep } from "../locks.js";
import { protocolTool } from "../protocol-tool.js";
import { clip } from "../quote.js";
import { githubRunner } from "../../github-runner.js";
import { readServerInfo } from "../../selection-api.js";
import type { McpTool, McpToolResult } from "../types.js";
import { appPage, localUrl } from "./screenshot.js";

export interface HandoffToolDeps {
  run?: CommandRunner;
  screenshot?: Screenshotter;
}

export const NOTHING_TO_HAND_OFF = "Nothing to hand off: the working tree has no changes. Edit the code first, then call handoff.";

const error = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

const originOf = (u: string): string | undefined => {
  try {
    return new URL(u).origin;
  } catch {
    return undefined;
  }
};

/** Screenshot file stem for route `i` (0-based): `before`/`after` for the first, `before-2`… after. */
const stem = (side: "before" | "after", i: number) => (i === 0 ? side : `${side}-${i + 1}`);

/** `http://localhost:5173` + `/pricing` → `http://localhost:5173/pricing`. */
export function routeUrl(base: string, route: string): string {
  return new URL(route, base).toString();
}

/**
 * Before/after rows for every route after the first: the core body's table has one "Page" row.
 * Labels that row with its route and appends the others.
 */
function withRouteRows(body: string, routes: string[], parts: PrBodyParts, branch: string): string {
  if (routes.length === 0 || parts.screenshotsSkipped !== undefined || parts.screenshotsNotUploaded !== undefined) return body;
  const byName = new Map(parts.screenshots.map((p) => [path.posix.basename(p, ".png"), p]));
  const link = (p: string, alt: string) =>
    parts.repoUrl ? `![${alt}](${parts.repoUrl}/blob/${encodeURI(parts.rev ?? branch)}/${encodeURI(p)}?raw=true)` : `\`${p}\``;
  const lines = body.split("\n");
  const at = lines.findIndex((l) => l.startsWith("| Page |"));
  if (at < 0) return body;
  lines[at] = lines[at]!.replace("| Page |", `| Page \`${routes[0]}\` |`);
  const extra: string[] = [];
  routes.slice(1).forEach((route, j) => {
    const i = j + 1;
    const b = byName.get(stem("before", i));
    const a = byName.get(stem("after", i));
    if (!b && !a) return;
    extra.push(`| Page \`${route}\` | ${b ? link(b, `before ${route}`) : "—"} | ${a ? link(a, `after ${route}`) : "—"} |`);
  });
  lines.splice(at + 1, 0, ...extra);
  return lines.join("\n");
}

function resultText(res: HandoffResult, branch: string, base: string, behaviourChange: BehaviourChange | undefined): string {
  const lines = [`Draft PR opened: ${res.prUrl}`, `Branch: ${branch} (base ${base}). Inspa never merges; an engineer reviews and merges.`];
  // Visual only (#239): the PR says it first, and so does the answer, so the calling agent knows.
  if (behaviourChange) lines.push(`Behaviour change (flagged in the PR): ${behaviourChange.reasons.join("; ") || "changes logic, not only how it looks"}`);
  if (res.screenshotsSkipped) lines.push(`Screenshots skipped: ${res.screenshotsSkipped}.`);
  else lines.push(`Screenshots: ${res.screenshots.join(", ")}`);
  const check = res.designCheck;
  if ("error" in check) lines.push(`Design check could not run: ${check.error}`);
  else lines.push(`Design check: ${check.findings.length} off-system value${check.findings.length === 1 ? "" : "s"}.`);
  return lines.join("\n");
}

export function createHandoffTool(deps: HandoffToolDeps = {}): McpTool {
  const run = deps.run ?? githubRunner;
  const shoot = deps.screenshot ?? playwrightScreenshotter;
  return protocolTool({
    name: "handoff",
    description:
      "Hand off the uncommitted working-tree changes as a draft GitHub PR: commits them on a new branch inspa/<slug>, " +
      "takes before/after screenshots of `routes` on the running Inspa's app (or the dev server `url`), runs the design check, pushes and opens a draft PR " +
      "with `gh`. Never merges and never pushes the default branch. Returns the PR URL and branch.",
    async run(args, ctx) {
      const a = args;
      if (!a.title.trim()) return error('`title` is required: a short PR title, e.g. "Make the header blue".');
      if (a.url !== undefined) {
        if (!/^https?:\/\//.test(a.url)) return error("`url` must be an http(s) URL, e.g. http://localhost:5173.");
        // Only the local dev server (or the URL Inspa itself recorded in .inspa/server.json).
        const served = readServerInfo(ctx.root)?.url;
        const sameAsServed = served !== undefined && originOf(a.url) !== undefined && originOf(a.url) === originOf(served);
        const local = localUrl(a.url);
        if (!sameAsServed && typeof local === "string") return error(local);
      }
      if (a.routes !== undefined && a.routes.some((r) => !r.trim())) {
        return error('`routes` must be an array of paths, e.g. ["/", "/pricing"].');
      }
      const appUrl = a.url ?? readServerInfo(ctx.root)?.appUrl;
      if (typeof appUrl === "string" && Array.isArray(a.routes)) {
        const origin = originOf(appUrl);
        const off = (a.routes as string[]).find((r) => {
          try {
            return new URL(r.startsWith("/") ? r : `/${r}`, appUrl).origin !== origin;
          } catch {
            return true;
          }
        });
        if (off !== undefined) return error(`Refusing route ${JSON.stringify(off.slice(0, 200))}: routes must be paths on \`url\`, e.g. "/pricing".`);
      }
      if (a.draft === false) return error("Inspa only opens draft PRs (an engineer reviews and merges); call handoff without `draft: false`.");
      const title = a.title.trim().replace(/\s+/g, " ");
      const notes = a.notes as string | undefined;
      // Pages named without a `url`: the app the running Inspa shows.
      const page = a.url === undefined && !a.routes?.length ? undefined : appPage(ctx.root, a.url);
      const url = page instanceof URL ? page.href : a.url;
      const routes = url ? ((a.routes as string[] | undefined) ?? ["/"]).map((r) => (r.startsWith("/") ? r : `/${r}`)) : [];

      const root = path.resolve(ctx.root);
      const git = (...g: string[]) => run("git", g, { cwd: root });
      const must = async (...g: string[]) => {
        const r = await git(...g);
        if (r.code !== 0) throw new Error(`git ${g.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
        return r.stdout.trim();
      };

      try {
        // 1. Preconditions: a git repo with changes, and gh (checked before anything is touched).
        const top = await git("rev-parse", "--show-toplevel");
        if (top.code !== 0) return error(`${root} is not inside a git repository, so there is nothing to hand off.`);
        const repo = top.stdout.trim();
        const status = await must("status", "--porcelain", "--untracked-files=normal");
        if (!status) return error(NOTHING_TO_HAND_OFF);
        // Guardrails (#143): edits not yet recorded as a step that change a locked element aren't handed off.
        const locked = await locksTouchedSinceStep(root, readAgentControls(root).locks);
        if (locked.length) {
          return error(lockedChangeRefusal("The edits change", locked, "Nothing was committed or pushed: put it back as it was, then call handoff again."));
        }
        const gh = await run("gh", ["--version"], { cwd: repo });
        if (gh.code !== 0) {
          return error(
            "GitHub isn't connected, so nothing was committed or pushed. Ask the person to connect it in Inspa (Settings, then LLM connectors and GitHub), or to install GitHub's CLI and run `gh auth login`, then call handoff again.",
          );
        }
        const auth = await run("gh", ["auth", "status"], { cwd: repo });
        if (auth.code !== 0)
          return error(
            "GitHub isn't connected, so nothing was committed or pushed. Ask the person to connect it in Inspa (Settings, then LLM connectors and GitHub), or to run `gh auth login`, then call handoff again.",
          );

        // 2. Base: the branch we're on (or the commit, when detached). Never committed to.
        const baseSha = (await git("rev-parse", "--verify", "--quiet", "HEAD")).stdout.trim();
        if (!baseSha) return error("The repository has no commits yet; commit a first version before handing off.");
        const current = (await git("symbolic-ref", "--quiet", "--short", "HEAD")).stdout.trim();
        let base = current;
        if (!base || base.startsWith("inspa/")) {
          const remoteHead = (await git("symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD")).stdout.trim();
          base = remoteHead.replace(/^origin\//, "") || "main";
        }

        // 3. New branch inspa/<slug> (first free name) with every change committed on it.
        const slug = handoffSlug(title).slice(0, 50).replace(/-+$/, "") || "handoff";
        let branch = `inspa/${slug}`;
        for (let n = 2; (await git("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)).code === 0; n++) {
          branch = `inspa/${slug}-${n}`;
        }
        await must("switch", "--quiet", "-c", branch);
        await must("add", "-A");
        const name = (await git("config", "user.name")).stdout.trim() || "Inspa";
        const email = (await git("config", "user.email")).stdout.trim() || "inspa@localhost";
        await must(
          "-c",
          `user.name=${name}`,
          "-c",
          `user.email=${email}`,
          "commit",
          "--quiet",
          "--no-verify",
          "-m",
          title,
          ...(notes?.trim() ? ["-m", notes.trim()] : []),
        );

        // 4. Screenshots: "after" on the branch, "before" with the base commit checked out (the tree
        //    is clean now, so switching is safe), then back to the branch whatever happens.
        const screenshot: Screenshotter = async (requests) => {
          if (!url) throw new ScreenshotsUnavailableError("no dev server `url` was given to the handoff tool");
          const after = requests.filter((r) => path.basename(r.pageFile).startsWith("after"));
          const before = requests.filter((r) => path.basename(r.pageFile).startsWith("before"));
          const written = await shoot(after);
          await must("switch", "--quiet", "--detach", baseSha);
          try {
            written.unshift(...(await shoot(before)));
          } finally {
            await must("switch", "--quiet", branch);
          }
          return written;
        };

        const designCheck = await checkBranch({ root: repo, branch, baseRef: baseSha, base, remote: "origin", run });
        // Visual only (#239, gate test 3): an outside agent's logic change gets the "Behaviour change" flag too.
        const behaviourChange = await classifyBranch({ root: repo, branch, baseRef: baseSha, run });
        const res = await deliver({
          root: repo,
          branch,
          base,
          remote: "origin",
          run,
          shoot: screenshot,
          commitMode: false,
          title,
          designCheck,
          requests: (shot) =>
            routes.flatMap((route, i): ScreenshotRequest[] => [
              { url: routeUrl(url!, route), pageFile: shot(stem("before", i)) },
              { url: routeUrl(url!, route), pageFile: shot(stem("after", i)) },
            ]),
          body: (parts) =>
            withRouteRows(prBody({ prompt: title, notes, branch, ...(behaviourChange ? { behaviourChange } : {}), ...parts }), routes, parts, branch),
        });
        if (!res.prUrl) {
          const lines = [
            `No PR was opened: ${res.manualReason ?? "gh couldn't open it."}`,
            `Your changes are committed on the local branch ${branch}.`,
            ...(res.warning ? [res.warning] : []),
            ...(res.manualDetails ? ["", res.manualDetails] : []),
            "",
            res.manualSteps ?? "",
          ];
          return error(lines.join("\n").trim());
        }
        return {
          content: [
            { type: "text", text: JSON.stringify({ prUrl: res.prUrl, branch, base }) },
            { type: "text", text: resultText(res, branch, base, behaviourChange) },
          ],
        };
      } catch (e) {
        return error(`Handoff failed: ${clip((e as Error).message)}`);
      }
    },
  });
}

export const tool: McpTool = createHandoffTool();
