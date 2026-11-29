/**
 * Can this repo serve a share-link snapshot from GitHub Pages? (#445, master doc › Canvas screens › E15 › FR-17
 * "GitHub"). A snapshot is pushed to the repo's `inspa-pages` branch and served at `owner.github.io/repo/s/<id>/`.
 * What can't work is said plainly, with Live and Private links offered instead:
 * - `not-github`: the remote isn't on github.com (GitLab Pages follows with P1-4);
 * - `private-free`: a private repo on GitHub Free (Pages needs a paid plan for private repos);
 * - `pages-off`: Pages isn't turned on; the message says how a repo admin turns it on. This one still publishes
 *   (`canPublish`): GitHub's branch picker lists only branches that exist, so the first snapshot has to create
 *   `inspa-pages` before an admin can select it, and the snapshot goes live once they do;
 * - `other-source`: Pages already serves something else (a docs site from another branch or folder, or a workflow).
 *
 * {@link classifyPagesSupport} is pure over what GitHub's REST API says. {@link readPagesRepoInfo} asks it through an
 * injected `request`, so core never talks to GitHub itself and tests never reach it. Field names relied on (REST
 * v3, not checked against a live repo from here): `GET /repos/{o}/{r}` → `private`, `owner.login`, `owner.type`;
 * `GET /repos/{o}/{r}/pages` → 404 when Pages is off, else `build_type` (`legacy` | `workflow`), `source.branch`,
 * `source.path`, `html_url`; the owner's plan from `GET /user` (`login`, `plan.name`) for the signed-in account or
 * `GET /orgs/{org}` (`plan.name`, shown to org admins only). When the plan can't be read it is `null`, and a
 * private repo without Pages gets the message that covers both causes instead of a guess.
 */

export const PAGES_BRANCH = "inspa-pages";
/** Each snapshot is a sub-path of the one Pages site per repo. */
export const SNAPSHOTS_DIR = "s";

export interface GitHubRepoRef {
  owner: string;
  repo: string;
}

/** `owner/repo` from a GitHub remote URL (https, ssh or scp-like `git@github.com:o/r.git`); null for any other host. */
export function parseGitHubRemote(url: string): GitHubRepoRef | null {
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com(?::\d+)?\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  return m ? { owner: m[1]!, repo: m[2]! } : null;
}

export interface PagesRepoInfo extends GitHubRepoRef {
  private: boolean;
  /** The owner's GitHub plan (`free`, `pro`, `team`, ...), or null when it can't be read. */
  plan: string | null;
  /** Null when Pages is not turned on. */
  pages: null | {
    buildType: "legacy" | "workflow" | null;
    source: { branch: string; path: string } | null;
    htmlUrl: string | null;
  };
}

export type PagesFallback = "live" | "private";
export const PAGES_FALLBACKS: readonly PagesFallback[] = ["live", "private"];

export type PagesSupport =
  | { ok: true; siteUrl: string }
  | {
      ok: false;
      reason: "not-github" | "private-free" | "pages-off" | "other-source";
      /** One plain paragraph for the Share popover. */
      message: string;
      /** For `pages-off`: what a repo admin clicks, in order. */
      steps?: string[];
      /**
       * For `pages-off`: a snapshot can be published anyway, and goes live once Pages serves `inspa-pages`. The first
       * one creates that branch, which the admin then selects (the picker lists only branches that exist).
       */
      canPublish?: boolean;
      /** For `pages-off`: the site's address once Pages is on, so a snapshot published now already has its link. */
      siteUrl?: string;
      fallbacks: readonly PagesFallback[];
    };

const OFFER = "Share a Live link (while inspa is open) or a Private link (inspa Cloud) instead.";

/**
 * How Pages gets turned on for snapshots, step by step. Publishing comes first: GitHub's "Branch" picker lists only
 * branches that exist, and the first snapshot is what creates `inspa-pages`.
 */
export function enablePagesSteps(ref: GitHubRepoRef): string[] {
  return [
    `Publish a snapshot from inspa's Share once. It creates "${PAGES_BRANCH}", which GitHub serves snapshots from.`,
    `Open https://github.com/${ref.owner}/${ref.repo}/settings/pages (you need admin access to the repo).`,
    'Under "Build and deployment", set Source to "Deploy from a branch".',
    `Set Branch to "${PAGES_BRANCH}" and the folder to "/ (root)", then Save. Snapshots already published go live at their links within a few minutes.`,
  ];
}

/** The Pages site's address: GitHub's `html_url` when known, else `https://<owner>.github.io/<repo>/`. */
export function pagesSiteUrl(info: GitHubRepoRef & { pages?: PagesRepoInfo["pages"] }): string {
  const known = info.pages?.htmlUrl;
  if (known) return known.endsWith("/") ? known : `${known}/`;
  const host = `${info.owner.toLowerCase()}.github.io`;
  return info.repo.toLowerCase() === host ? `https://${host}/` : `https://${host}/${info.repo}/`;
}

/** The public address of snapshot `id` on the site at `siteUrl`. */
export function snapshotUrl(siteUrl: string, id: string): string {
  return `${siteUrl.endsWith("/") ? siteUrl : `${siteUrl}/`}${SNAPSHOTS_DIR}/${id}/`;
}

export function notGitHubSupport(): PagesSupport {
  return {
    ok: false,
    reason: "not-github",
    message: `Snapshot links are served by GitHub Pages, and this project's remote isn't on GitHub (GitLab Pages comes later). ${OFFER}`,
    fallbacks: PAGES_FALLBACKS,
  };
}

export function classifyPagesSupport(info: PagesRepoInfo): PagesSupport {
  const name = `${info.owner}/${info.repo}`;
  const plan = info.plan?.toLowerCase() ?? null;
  if (info.private && plan === "free" && !info.pages) {
    return {
      ok: false,
      reason: "private-free",
      message: `${name} is private on GitHub Free, and GitHub Pages needs a paid plan (Pro, Team or Enterprise) for private repos. ${OFFER}`,
      fallbacks: PAGES_FALLBACKS,
    };
  }
  if (!info.pages) {
    const paid = info.private && plan === null ? " Private repos need a paid GitHub plan for Pages; if yours is on GitHub Free, this can't be turned on." : "";
    return {
      ok: false,
      reason: "pages-off",
      message: `GitHub Pages isn't turned on for ${name}. You can publish a snapshot now; it goes live once a repo admin turns Pages on for "${PAGES_BRANCH}".${paid} Until then, share a Live link (while inspa is open) or a Private link (inspa Cloud).`,
      steps: enablePagesSteps(info),
      canPublish: true,
      siteUrl: pagesSiteUrl(info),
      fallbacks: PAGES_FALLBACKS,
    };
  }
  const { buildType, source } = info.pages;
  if (buildType === "workflow") {
    return {
      ok: false,
      reason: "other-source",
      message: `${name}'s Pages site is already published by a GitHub Actions workflow (a docs site, say), and a repo has one Pages site. Snapshots would replace it, so inspa won't. ${OFFER}`,
      fallbacks: PAGES_FALLBACKS,
    };
  }
  if (source && (source.branch !== PAGES_BRANCH || (source.path !== "/" && source.path !== ""))) {
    const from = `the ${source.branch} branch${source.path && source.path !== "/" ? ` (${source.path})` : ""}`;
    return {
      ok: false,
      reason: "other-source",
      message: `${name}'s Pages site already serves ${from}, such as a docs site, and a repo has one Pages site. Snapshots need it to serve "${PAGES_BRANCH}" from the root, which would replace what's there. ${OFFER}`,
      fallbacks: PAGES_FALLBACKS,
    };
  }
  return { ok: true, siteUrl: pagesSiteUrl(info) };
}

/** What the Share popover says once per project before the first snapshot (FR-17 "Public"). */
export const PAGES_PUBLIC_NOTICE =
  "A snapshot on GitHub Pages is public to anyone with the link, even from a private repo. It shows the frames you pick with sample data, never your data, session or keys.";

/** A GitHub REST GET: `path` such as `/repos/o/r`; resolves the status and the parsed JSON body. */
export type GitHubGet = (path: string) => Promise<{ status: number; body: unknown }>;

export class PagesLookupError extends Error {}

/**
 * Ask GitHub (through `get`) what {@link classifyPagesSupport} needs. A 404 on the repo means it doesn't exist or the
 * signed-in account can't see it; any other failure is a {@link PagesLookupError}.
 */
export async function readPagesRepoInfo(ref: GitHubRepoRef, get: GitHubGet): Promise<PagesRepoInfo> {
  const base = `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  const repo = await get(base);
  if (repo.status === 404) throw new PagesLookupError(`GitHub can't find ${ref.owner}/${ref.repo}, or this account can't see it.`);
  if (repo.status !== 200) throw new PagesLookupError(`GitHub answered ${repo.status} for ${ref.owner}/${ref.repo}.`);
  const r = repo.body as { private?: boolean; owner?: { login?: string; type?: string } };
  const pagesRes = await get(`${base}/pages`);
  let pages: PagesRepoInfo["pages"] = null;
  if (pagesRes.status === 200) {
    const p = pagesRes.body as { build_type?: string | null; source?: { branch?: string; path?: string } | null; html_url?: string | null };
    pages = {
      buildType: p.build_type === "workflow" ? "workflow" : p.build_type === "legacy" ? "legacy" : null,
      source: p.source?.branch ? { branch: p.source.branch, path: p.source.path ?? "/" } : null,
      htmlUrl: p.html_url ?? null,
    };
  } else if (pagesRes.status !== 404) {
    throw new PagesLookupError(`GitHub answered ${pagesRes.status} for ${ref.owner}/${ref.repo}'s Pages settings.`);
  }
  return { ...ref, private: r.private === true, plan: await readPlan(r.owner?.login ?? ref.owner, r.owner?.type, get), pages };
}

async function readPlan(login: string, type: string | undefined, get: GitHubGet): Promise<string | null> {
  try {
    const res = type === "Organization" ? await get(`/orgs/${encodeURIComponent(login)}`) : await get("/user");
    if (res.status !== 200) return null;
    const body = res.body as { login?: string; plan?: { name?: string } };
    if (type !== "Organization" && body.login?.toLowerCase() !== login.toLowerCase()) return null;
    return typeof body.plan?.name === "string" ? body.plan.name : null;
  } catch {
    return null;
  }
}

/** A GitHub REST POST with a JSON body: resolves the status and the parsed JSON body. */
export type GitHubPost = (path: string, body: unknown) => Promise<{ status: number; body: unknown }>;

export type EnablePagesResult = { ok: true; siteUrl: string } | { ok: false; status: number };

/**
 * Turn Pages on for `ref`, serving {@link PAGES_BRANCH} from the root (`POST /repos/{o}/{r}/pages`, REST v3:
 * `build_type: "legacy"` and `source`, answered 201 with the site's `html_url`). Only call it when
 * {@link classifyPagesSupport} said `pages-off`, so no other site is replaced, and after a snapshot is pushed: GitHub
 * refuses a source branch that doesn't exist. Any other answer (no admin rights or scope, a plan that can't serve
 * this repo, Pages already on) or a failure to reach GitHub is `ok: false` and changes nothing: the designer still
 * gets {@link enablePagesSteps}.
 */
export async function enablePages(ref: GitHubRepoRef, post: GitHubPost): Promise<EnablePagesResult> {
  let res: { status: number; body: unknown };
  try {
    res = await post(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pages`, {
      build_type: "legacy",
      source: { branch: PAGES_BRANCH, path: "/" },
    });
  } catch {
    return { ok: false, status: 0 };
  }
  if (res.status < 200 || res.status > 299) return { ok: false, status: res.status };
  const html = (res.body as { html_url?: unknown } | null)?.html_url;
  const htmlUrl = typeof html === "string" && /^https:\/\//.test(html) ? html : null;
  return { ok: true, siteUrl: pagesSiteUrl({ ...ref, pages: { buildType: "legacy", source: { branch: PAGES_BRANCH, path: "/" }, htmlUrl } }) };
}
