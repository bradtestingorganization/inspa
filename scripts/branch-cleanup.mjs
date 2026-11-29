#!/usr/bin/env node
// Branch cleanup (#403). GitHub's "Automatically delete head branches" removes the branch of a merged PR, but not
// the branch of a PR closed without merging, a branch pushed with no PR, or anything once that setting is off. This
// does the rest, over GitHub's REST API with the workflow's token (.github/workflows/branch-cleanup.yml).
//
//   node scripts/branch-cleanup.mjs sweep [--dry-run]       every branch with no open PR whose last commit is over 3 days old
//   node scripts/branch-cleanup.mjs closed <PR> [--dry-run] the head branch of one PR that was closed without merging
//
// Env: GITHUB_TOKEN (or GH_TOKEN), GITHUB_REPOSITORY (owner/name; `--repo owner/name` overrides it), GITHUB_API_URL (default https://api.github.com),
// GITHUB_STEP_SUMMARY (optional: the report also goes there). --dry-run makes GET requests only and lists what a real
// run would delete.
//
// Never deleted: `main`, the default branch, `polish-evidence`, `release/*`, protected branches, the head or base
// branch of an open PR. A branch of a merged PR goes only while it still points at the commit that PR merged (new
// commits on it are new work). The sweep keeps a branch `agent/<N>-...` with no PR while issue #N is open: that is
// where `board.py release` and `reap` leave partial work for the next engineer, and a branch with no PR has no
// "Restore branch" button. A 404 for #N means no ticket (the other rules apply); any other answer keeps the branch
// and fails the run. The sweep fails (exit 1) when `delete_branch_on_merge` is off or can't be read, after
// the cleanup, and both commands fail when a delete or a per-branch lookup failed.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MAX_AGE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
export const KEEP_NAMES = ["main", "polish-evidence"];

/** Why a branch is never deleted by name or protection, or null. */
export function keepReason(name, { defaultBranch, isProtected } = {}) {
  if (name === defaultBranch) return "the default branch";
  if (KEEP_NAMES.includes(name)) return "always kept";
  if (name.startsWith("release/")) return "release branch";
  if (isProtected) return "protected";
  return null;
}

/** Whether a commit date is more than `maxAgeDays` before `now`. An unreadable date is never old. */
export function isOld(dateIso, now, maxAgeDays = MAX_AGE_DAYS) {
  const t = Date.parse(dateIso ?? "");
  return Number.isFinite(t) && now - t > maxAgeDays * DAY_MS;
}

/** For each branch name, the open PRs that use it as head (`head`) or base (`base`), in this repository only. */
export function openPrRefs(openPulls, repo) {
  const refs = new Map();
  const add = (name, why) => {
    if (!refs.has(name)) refs.set(name, why);
  };
  for (const pr of openPulls) {
    if (pr?.head?.repo?.full_name === repo) add(pr.head.ref, `head of open PR #${pr.number}`);
    if (pr?.base?.ref) add(pr.base.ref, `base of open PR #${pr.number}`);
  }
  return refs;
}

const refPath = (name) => name.split("/").map(encodeURIComponent).join("/");

function nextLink(res) {
  const link = res.headers?.get?.("link") ?? "";
  const m = /<([^>]+)>;\s*rel="next"/.exec(link);
  return m ? m[1] : null;
}

/** A small REST client. Every non-2xx answer throws an Error with `.status`. */
export function client({ token, apiUrl = "https://api.github.com", fetch: fetchImpl = globalThis.fetch }) {
  const headers = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "branch-cleanup (scheduled workflow)",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  async function call(method, urlOrPath, body) {
    const url = urlOrPath.startsWith("http") ? urlOrPath : `${apiUrl}${urlOrPath}`;
    const res = await fetchImpl(url, {
      method,
      headers: body ? { ...headers, "content-type": "application/json" } : headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    let json = null;
    try {
      json = res.status === 204 ? null : await res.json();
    } catch {
      // Not JSON: the status decides.
    }
    if (res.status < 200 || res.status >= 300) {
      const err = new Error(`${method} ${url.replace(apiUrl, "")} answered ${res.status}${json?.message ? `: ${json.message}` : ""}`);
      err.status = res.status;
      throw err;
    }
    return { json, res };
  }
  return {
    get: async (path) => (await call("GET", path)).json,
    /** Every page of a list endpoint, following the Link header. */
    async list(path) {
      const out = [];
      let url = path;
      while (url) {
        const { json, res } = await call("GET", url);
        if (!Array.isArray(json)) throw new Error(`GET ${path} did not answer a list`);
        out.push(...json);
        url = nextLink(res);
      }
      return out;
    },
    post: async (path, body) => (await call("POST", path, body)).json,
    /** Deletes a branch. Returns "deleted", or "gone" when it was already deleted. */
    async deleteBranch(repo, name) {
      try {
        await call("DELETE", `/repos/${repo}/git/refs/heads/${refPath(name)}`);
        return "deleted";
      } catch (err) {
        // 422 "Reference does not exist" (or 404): someone deleted it first, e.g. GitHub's own delete on merge.
        if (err.status === 422 || err.status === 404) return "gone";
        throw err;
      }
    },
  };
}

/** `delete_branch_on_merge`: true, false, or null when the token can't read it (REST, then GraphQL). */
async function deleteOnMergeSetting(gh, repo, repoJson) {
  if (typeof repoJson?.delete_branch_on_merge === "boolean") return repoJson.delete_branch_on_merge;
  try {
    const [owner, name] = repo.split("/");
    const q = "query($o:String!,$n:String!){repository(owner:$o,name:$n){deleteBranchOnMerge}}";
    const v = (await gh.post("/graphql", { query: q, variables: { o: owner, n: name } }))?.data?.repository?.deleteBranchOnMerge;
    return typeof v === "boolean" ? v : null;
  } catch {
    return null;
  }
}

async function mergedHeadShas(gh, repo, name) {
  const owner = repo.split("/")[0];
  const q = new URLSearchParams({ state: "closed", head: `${owner}:${name}`, per_page: "100" });
  const pulls = await gh.list(`/repos/${repo}/pulls?${q}`);
  return pulls.filter((p) => p.merged_at && p.head?.ref === name).map((p) => ({ number: p.number, sha: p.head.sha }));
}

/** The ticket number in an `agent/<N>-...` branch name, or null. */
export function ticketOf(name) {
  const m = /^agent\/(\d+)-/.exec(name);
  return m ? Number(m[1]) : null;
}

/** Why the branch's ticket keeps it ("ticket #N is open"), or null. 404 is no ticket; other errors throw. */
async function openTicketReason(gh, repo, name) {
  const n = ticketOf(name);
  if (n === null) return null;
  let issue;
  try {
    issue = await gh.get(`/repos/${repo}/issues/${n}`);
  } catch (err) {
    if (err.status === 404) return null;
    throw new Error(`ticket #${n}: ${err.message}`, { cause: err });
  }
  return issue?.state === "closed" ? null : `ticket #${n} is open`;
}

async function remove(gh, repo, name, reason, dryRun, report) {
  if (dryRun) {
    report.wouldDelete.push({ name, reason });
    return;
  }
  try {
    const how = await gh.deleteBranch(repo, name);
    report.deleted.push({ name, reason: how === "gone" ? `${reason} (already gone)` : reason });
  } catch (err) {
    report.failed.push({ name, reason: `delete failed: ${err.message}` });
  }
}

const emptyReport = (mode, dryRun) => ({ mode, dryRun, deleted: [], wouldDelete: [], kept: [], failed: [], setting: undefined });

/**
 * The daily sweep. Returns the report: { deleted, wouldDelete, kept, failed } (each [{ name, reason }]) and
 * `setting` (delete_branch_on_merge: true, false or null).
 */
export async function sweep({ gh, repo, now = Date.now(), dryRun = false, maxAgeDays = MAX_AGE_DAYS }) {
  const report = emptyReport("sweep", dryRun);
  const repoJson = await gh.get(`/repos/${repo}`);
  const defaultBranch = repoJson?.default_branch ?? "main";
  const branches = await gh.list(`/repos/${repo}/branches?per_page=100`);
  const open = openPrRefs(await gh.list(`/repos/${repo}/pulls?state=open&per_page=100`), repo);
  for (const branch of branches) {
    const name = branch.name;
    const kept = keepReason(name, { defaultBranch, isProtected: branch.protected }) ?? open.get(name);
    if (kept) {
      report.kept.push({ name, reason: kept });
      continue;
    }
    try {
      const commit = await gh.get(`/repos/${repo}/commits/${branch.commit.sha}`);
      const date = commit?.commit?.committer?.date ?? commit?.commit?.author?.date;
      if (!isOld(date, now, maxAgeDays)) {
        report.kept.push({ name, reason: `last commit ${date ?? "unknown"}, not over ${maxAgeDays} days old` });
        continue;
      }
      const merged = await mergedHeadShas(gh, repo, name);
      if (merged.length) {
        const same = merged.find((m) => m.sha === branch.commit.sha);
        if (!same) {
          report.kept.push({ name, reason: `has commits after its merged PR #${merged[0].number}` });
          continue;
        }
        await remove(gh, repo, name, `merged in PR #${same.number}, last commit ${date}`, dryRun, report);
        continue;
      }
      const ticket = await openTicketReason(gh, repo, name);
      if (ticket) {
        report.kept.push({ name, reason: ticket });
        continue;
      }
      await remove(gh, repo, name, `no open PR, last commit ${date}`, dryRun, report);
    } catch (err) {
      report.kept.push({ name, reason: "lookup failed" });
      report.failed.push({ name, reason: `lookup failed: ${err.message}` });
    }
  }
  report.setting = await deleteOnMergeSetting(gh, repo, repoJson);
  return report;
}

/** The head branch of PR `number` when it was closed without merging. Returns the report (see sweep). */
export async function closedPr({ gh, repo, number, dryRun = false }) {
  const report = emptyReport("closed", dryRun);
  const pr = await gh.get(`/repos/${repo}/pulls/${number}`);
  const name = pr?.head?.ref;
  const skip = (reason) => {
    report.kept.push({ name: name ?? `PR #${number}`, reason });
    return report;
  };
  if (pr.state !== "closed") return skip(`PR #${number} is ${pr.state}`);
  if (pr.merged_at) return skip(`PR #${number} was merged (delete on merge handles it)`);
  if (pr.head?.repo?.full_name !== repo) return skip(`PR #${number} comes from another repository`);
  const repoJson = await gh.get(`/repos/${repo}`);
  let branch;
  try {
    branch = await gh.get(`/repos/${repo}/branches/${refPath(name)}`);
  } catch (err) {
    if (err.status === 404) return skip("already gone");
    throw err;
  }
  const kept = keepReason(name, { defaultBranch: repoJson?.default_branch ?? "main", isProtected: branch.protected });
  if (kept) return skip(kept);
  if (branch.commit?.sha !== pr.head.sha) return skip(`has commits since PR #${number} closed`);
  const open = openPrRefs(await gh.list(`/repos/${repo}/pulls?state=open&per_page=100`), repo).get(name);
  if (open) return skip(open);
  await remove(gh, repo, name, `PR #${number} closed without merging`, dryRun, report);
  return report;
}

/** The report as Markdown (job summary) and whether the run should fail. */
export function render(report) {
  const lines = [];
  const what = report.mode === "sweep" ? "Branch cleanup, daily sweep" : "Branch cleanup, closed PR";
  lines.push(`### ${what}${report.dryRun ? " (dry run: nothing deleted)" : ""}`, "");
  const section = (title, rows) => {
    lines.push(`**${title}: ${rows.length}**`, "");
    for (const r of rows) lines.push(`- \`${r.name}\`: ${r.reason}`);
    if (rows.length) lines.push("");
  };
  if (report.dryRun) section("Would delete", report.wouldDelete);
  else section("Deleted", report.deleted);
  if (report.failed.length) section("Failed", report.failed);
  section("Kept", report.kept);
  let fail = report.failed.length > 0;
  if (report.mode === "sweep") {
    if (report.setting === false) {
      lines.push("**ERROR: `delete_branch_on_merge` is off.** Turn on Settings > General > Automatically delete head branches.");
      fail = true;
    } else if (report.setting !== true) {
      lines.push("**ERROR: could not read `delete_branch_on_merge`** (the token sees neither the REST field nor the GraphQL one).");
      fail = true;
    } else {
      lines.push("`delete_branch_on_merge` is on.");
    }
  }
  return { markdown: `${lines.join("\n")}\n`, fail };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const repoAt = args.indexOf("--repo");
  const repo = repoAt >= 0 ? args[repoAt + 1] : process.env.GITHUB_REPOSITORY;
  const [mode, number] = args.filter((a, i) => !a.startsWith("--") && (repoAt < 0 || i !== repoAt + 1));
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!repo || !token || (mode !== "sweep" && !(mode === "closed" && /^\d+$/.test(number ?? "")))) {
    console.error("usage: GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/name node scripts/branch-cleanup.mjs sweep|closed <PR> [--dry-run] [--repo owner/name]");
    process.exit(2);
  }
  const gh = client({ token, apiUrl: process.env.GITHUB_API_URL || undefined });
  const report = mode === "sweep" ? await sweep({ gh, repo, dryRun }) : await closedPr({ gh, repo, number: Number(number), dryRun });
  const { markdown, fail } = render(report);
  process.stdout.write(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  for (const f of report.failed) console.log(`::error::${f.name}: ${f.reason}`);
  if (report.mode === "sweep" && report.setting !== true) console.log("::error::delete_branch_on_merge is off or unreadable");
  process.exit(fail ? 1 : 0);
}
