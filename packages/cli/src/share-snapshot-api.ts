/**
 * Share-link snapshots over the local API (#445, P0-10; master doc › Canvas screens › E15 › FR-17): `@inspa/protocol`'s
 * `share.snapshot` commands (`commands/share.ts`) on core's `pages/` flow (build, scan, push to `inspa-pages`).
 *
 *   GET  /api/share/snapshot                               →  { support, publicAcknowledged, publicNotice, repo, githubSignedIn }
 *   POST /api/share/snapshot { title, frames, publicAcknowledged? }  →  { ok: true, id, url, ... } | { ok: false, reason, message, ... }
 *
 * Where each input comes from:
 * - the app: the project's folder (`root`), built with its own Vite, or copied as it is for an HTML/CSS project
 *   (core `build.ts`);
 * - the remote: `origin`. Its URL says which GitHub repo to ask about; the push goes to the remote by name, so the
 *   designer's own git credentials (ssh, a credential helper) are used. When `origin` is https on github.com and the
 *   designer signed in with GitHub in the launcher (`github.json`), git is also given that token through the same
 *   askpass script clone.ts uses: never in a URL, an argument or `.git/config`;
 * - GitHub: REST GETs for the repo, its Pages settings and the owner's plan (core `readPagesRepoInfo`), with the
 *   signed-in token when it belongs to the API being asked (`INSPA_GITHUB_API` in tests);
 * - data: synthetic fixtures from `inspa/fixtures/` only (core `isSyntheticFixture`); recorded ones are left out and
 *   counted, never sent;
 * - the public notice: accepted once per project and remembered in `.inspa/share.json`;
 * - options (#633, C06): while an option set is open, each of its options is a picture in the snapshot, the PNG the
 *   option shot endpoint takes of its own dev server (`GET /api/canvas/shot?option=<id>`, #331) at the first frame's
 *   route and size. Only the current set can be shot. An option whose shot fails is left out and counted
 *   (`optionsLeftOut`), never blocking the publish; `options: false` in the request leaves them all out. The pictures
 *   are files of the snapshot, so they pass the same scan as the build.
 * - drafts (DX-3, #1197; master doc › PF-Explore 03 Crit): a screen draft or an explore draft has no route in the
 *   built app, so each draft the request names is a picture of its harness page (`/__inspa/proto/<slug>` or the
 *   component page an explore take renders at; the schema takes nothing else, and the shot never leaves the app's
 *   origin), shot through the canvas shot endpoint at the draft's own size. The snapshot shows them side by side at a
 *   lo-fi look. A draft whose shot fails is left out and counted (`draftsLeftOut`); an explore set alone (no routed
 *   frame) is a snapshot too, and one whose every shot failed is a 422 `refused` before anything is built.
 *
 * Pages being off doesn't block: the snapshot is published (the first one creates the `inspa-pages` branch a repo
 * admin then selects in Settings › Pages) with `url: null` and `pagesSetup`, the steps left. When the designer is
 * signed in with GitHub, inspa then turns Pages on itself (core `enablePages`, `POST /repos/{o}/{r}/pages`) and the
 * reply has the snapshot's `url` and no `pagesSetup`; GitHub's first Pages build takes a minute or two. Only after a
 * pushed snapshot (GitHub refuses a branch that doesn't exist) and only when Pages was off, so no site is replaced.
 * If GitHub says no (not an admin, a plan that can't serve the repo), the reply keeps `pagesSetup`.
 *
 * A blocked publish (notice not accepted, Pages can't serve it, the scan found something) is a 200 with `ok: false`
 * and the plain message the Share popover shows; what can't work offers Live and Private links. Refusals: 400 a body
 * the schema refuses, 409 while another snapshot publishes, 413 too large, 422 a build or push that failed (its
 * message, with the token blanked). No reply quotes the request body.
 *
 * Mounted through `startInspaServer`'s `api` option (index.ts), like frame-status-api.ts; writes pass guard.ts first.
 */
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  classifyPagesSupport,
  enablePages,
  type Fixture,
  FIXTURES_DIR,
  type GitHubGet,
  type GitHubPost,
  type GitHubRepoRef,
  isSyntheticFixture,
  newSnapshotId,
  notGitHubSupport,
  PAGES_FALLBACKS,
  PAGES_PUBLIC_NOTICE,
  PagesPushError,
  type PagesSupport,
  parseFixturesFile,
  parseGitHubRemote,
  publishSnapshot,
  type PublishSnapshotOptions,
  type PublishSnapshotResult,
  readPagesRepoInfo,
  type SnapshotFrame,
  type SnapshotOptionShot,
  SnapshotBuildError,
  SnapshotRefusedError,
  snapshotUrl,
  warmComponentScan,
  writeDesignSystemSite,
} from "@inspa/core";
import { projectPublishDesignSystemCommand, shareSnapshotPublishCommand } from "@inspa/protocol";
import type { Env } from "./cloud-auth.js";
import { describeIssues } from "./command-check.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";
import { askpassPath } from "./launcher/clone.js";
import { githubAuthPath, githubEndpoints, readGithubAuth } from "./launcher/github-auth.js";
import { buildSnapshotData } from "./share-snapshot-data.js";

export const SHARE_SNAPSHOT_PATH = "/api/share/snapshot";
/** The git remote a snapshot is pushed to. */
export const SNAPSHOT_REMOTE = "origin";
/** Where the accepted public notice is remembered, inside the project. */
export const SHARE_STATE_FILE = ".inspa/share.json";
/** Forty frames with long names and queries fit well inside this. */
export const MAX_BODY = 256 * 1024;

const OFFER = "Share a Live link (while inspa is open) or a Private link (inspa Cloud) instead.";

/** What the route says about support: core's {@link PagesSupport}, or why GitHub couldn't be asked. */
export type SnapshotSupport = PagesSupport | { ok: false; reason: "no-remote" | "lookup-failed"; message: string; fallbacks: typeof PAGES_FALLBACKS };

export interface ShareSnapshotApiOptions {
  /** The app's folder, inside its git repo. */
  root: string;
  /** `origin`'s URL, or null when there is none. Default: `git remote get-url origin` in `root`. */
  remoteUrl?: () => Promise<string | null>;
  /** GitHub REST GET. Default: `fetch` against the GitHub API with the launcher's sign-in. */
  get?: GitHubGet;
  /** GitHub REST POST, used to turn Pages on. Default: `fetch` against the GitHub API with the launcher's sign-in. */
  post?: GitHubPost;
  /** The launcher's GitHub token for `origin`'s host, or null. Default: `github.json` when it belongs to the API. */
  token?: () => string | null;
  /** Default: core's {@link publishSnapshot}. */
  publish?: (opts: PublishSnapshotOptions) => Promise<PublishSnapshotResult>;
  /** The open option set's options (#633), in order; empty when no set is open. Default: none. */
  options?: () => ShareOption[];
  /** The option shot endpoint: a PNG of option `id` at `shot`'s route and size. A throw leaves that option out. */
  shootOption?: (id: string, shot: OptionShotSpec) => Promise<Buffer>;
  /** The canvas shot endpoint on the app: a PNG of a draft's harness page at `shot`'s route and size. A throw leaves it out. */
  shootDraft?: (shot: OptionShotSpec) => Promise<Buffer>;
  env?: Env;
}

/** An option of the open set, as the snapshot labels it. */
export interface ShareOption {
  id: string;
  /** `Option A · Denser rows`. */
  name: string;
}

/** Where and how big an option is shot: the first frame's route and size. */
export interface OptionShotSpec {
  route: string;
  width: number;
  height: number;
}

/** An option's picture size when the first frame has none, and the shot endpoint's bounds (canvas-shot-api.ts). */
export const OPTION_SHOT_DEFAULT = { width: 1280, height: 800 } as const;
const SHOT_MIN = 100;
const SHOT_MAX = 4000;

/** The option shots' route and size: the snapshot's first frame, inside what the shot endpoint takes. */
export function optionShotSpec(frame: Pick<SnapshotFrame, "route" | "width" | "height">): OptionShotSpec {
  const side = (n: number | undefined, d: number) => Math.min(SHOT_MAX, Math.max(SHOT_MIN, Math.round(n ?? d)));
  return { route: frame.route, width: side(frame.width, OPTION_SHOT_DEFAULT.width), height: side(frame.height, OPTION_SHOT_DEFAULT.height) };
}

/** Shoot every option; the ones that fail are counted, not thrown. */
export async function shootOptions(
  options: readonly ShareOption[],
  shoot: (id: string, shot: OptionShotSpec) => Promise<Buffer>,
  shot: OptionShotSpec,
): Promise<{ shots: SnapshotOptionShot[]; leftOut: number }> {
  const results = await Promise.all(
    options.map((o) =>
      shoot(o.id, shot).then(
        (png) => ({ ...o, png, ...shot }),
        () => null,
      ),
    ),
  );
  const shots = results.filter((r): r is NonNullable<typeof r> => r !== null).map(({ route: _r, ...s }) => s);
  return { shots, leftOut: results.length - shots.length };
}

/** A draft the request names (protocol `SnapshotDraftSchema`). */
export interface ShareDraft {
  id: string;
  name: string;
  route: string;
  width?: number;
  height?: number;
}

/** Shoot every draft at its own route and size; the ones that fail (or with no shooter) are counted, not thrown. */
export async function shootDrafts(
  drafts: readonly ShareDraft[],
  shoot: ((shot: OptionShotSpec) => Promise<Buffer>) | undefined,
): Promise<{ shots: SnapshotOptionShot[]; leftOut: number }> {
  if (!shoot) return { shots: [], leftOut: drafts.length };
  const results = await Promise.all(
    drafts.map((d) => {
      const shot = optionShotSpec(d);
      return shoot(shot).then(
        (png): SnapshotOptionShot => ({ id: d.id, name: d.name, png, width: shot.width, height: shot.height }),
        () => null,
      );
    }),
  );
  const shots = results.filter((r): r is SnapshotOptionShot => r !== null);
  return { shots, leftOut: results.length - shots.length };
}

function gitRemoteUrl(root: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("git", ["remote", "get-url", SNAPSHOT_REMOTE], { cwd: root, timeout: 10_000 }, (err, stdout) => resolve(err ? null : stdout.trim() || null));
  });
}

/** The signed-in token, only when it was issued for the API this build talks to. */
function storedToken(env: Env): string | null {
  const stored = readGithubAuth(githubAuthPath(env));
  const api = githubEndpoints(env)?.api;
  return stored && api && stored.api === api ? stored.token : null;
}

/**
 * A GitHub REST POST with the token. Without a token it answers 401 and sends nothing; like the GET, it never
 * follows a redirect.
 */
export function createGithubPost(token: () => string | null, env: Env = process.env, doFetch: typeof fetch = fetch): GitHubPost {
  return async (p, body) => {
    const api = githubEndpoints(env)?.api;
    if (!api) throw new Error("GitHub isn't set up in this build of inspa.");
    const t = token();
    if (!t) return { status: 401, body: null };
    const res = await doFetch(`${api}${p}`, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "inspa",
        "x-github-api-version": "2022-11-28",
        authorization: `Bearer ${t}`,
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

/** A GitHub REST GET with the token, if any. Never follows a redirect (it must not carry the token elsewhere). */
export function createGithubGet(token: () => string | null, env: Env = process.env, doFetch: typeof fetch = fetch): GitHubGet {
  return async (p) => {
    const api = githubEndpoints(env)?.api;
    if (!api) throw new Error("GitHub isn't set up in this build of inspa.");
    const t = token();
    const res = await doFetch(`${api}${p}`, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "inspa",
        "x-github-api-version": "2022-11-28",
        ...(t ? { authorization: `Bearer ${t}` } : {}),
      },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

/**
 * git's askpass environment for an https github.com remote and a token (as clone.ts), else nothing. The credential
 * helpers are switched off with it (`credential.helper=` through `GIT_CONFIG_*`, added after any the process has, as
 * clone.ts does with `-c`): nothing may answer instead of the askpass script, and no helper may store the token
 * after a push succeeds.
 */
export function snapshotGitEnv(remoteUrl: string | null, token: string | null, env: Env = process.env): Record<string, string> {
  if (!remoteUrl || !token) return {};
  let u: URL;
  try {
    u = new URL(remoteUrl);
  } catch {
    return {};
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.username || u.password) return {};
  const had = Number(env.GIT_CONFIG_COUNT);
  const n = Number.isInteger(had) && had > 0 ? had : 0;
  return {
    GIT_CONFIG_COUNT: String(n + 1),
    [`GIT_CONFIG_KEY_${n}`]: "credential.helper",
    [`GIT_CONFIG_VALUE_${n}`]: "",
    GIT_ASKPASS: askpassPath(env),
    INSPA_GIT_ORIGIN: u.origin,
    INSPA_GIT_SCHEME: "https",
    INSPA_GIT_HOST: u.host,
    INSPA_GIT_USER: "x-access-token",
    INSPA_GIT_TOKEN: token,
  };
}

/** The project's fixtures, split into the synthetic ones a snapshot may use and a count of the recorded ones. */
export function readSnapshotFixtures(root: string): { synthetic: Fixture[]; recorded: number } {
  const dir = path.join(root, FIXTURES_DIR);
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((n) => n.endsWith(".json"))
      .sort();
  } catch {
    return { synthetic: [], recorded: 0 };
  }
  const synthetic: Fixture[] = [];
  let recorded = 0;
  for (const name of names) {
    let fixtures: Fixture[] | null;
    try {
      fixtures = parseFixturesFile(readFileSync(path.join(dir, name), "utf8"));
    } catch {
      fixtures = null; // an unreadable file adds nothing
    }
    for (const f of fixtures ?? []) {
      if (isSyntheticFixture(f)) synthetic.push(f);
      else recorded++;
    }
  }
  return { synthetic, recorded };
}

export function readPublicAcknowledged(root: string): boolean {
  try {
    return (JSON.parse(readFileSync(path.join(root, SHARE_STATE_FILE), "utf8")) as { pagesPublicAcknowledged?: unknown }).pagesPublicAcknowledged === true;
  } catch {
    return false;
  }
}

/** `.inspa/share.json` as it is on disk (`{}` when missing or unreadable). */
function readShareState(root: string): Record<string, unknown> {
  try {
    const v = JSON.parse(readFileSync(path.join(root, SHARE_STATE_FILE), "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Merge `patch` into `.inspa/share.json`, keeping what else it holds. */
function writeShareState(root: string, patch: Record<string, unknown>): void {
  const file = path.join(root, SHARE_STATE_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...readShareState(root), ...patch }, null, 2)}\n`);
  renameSync(tmp, file);
}

function writePublicAcknowledged(root: string): void {
  writeShareState(root, { pagesPublicAcknowledged: true });
}

/** Where "Publish design system" (#1509, DS-1) publishes the design-system site as a snapshot link. */
export const DESIGN_SYSTEM_PUBLISH_PATH = "/api/design-system/publish";
/** The local copy of the site, root-relative (cli `routes/design-system.ts` builds the same folder). */
const DESIGN_SYSTEM_LOCAL_DIR = ".inspa/design-system";

/**
 * The design-system site's snapshot id: one per project, kept in `.inspa/share.json`, so republishing (after Send to
 * dev) replaces `s/<id>/` on `inspa-pages` and the link stays the same. Made like every snapshot id (unguessable).
 */
export function designSystemSnapshotId(root: string): string {
  const known = readShareState(root).designSystemId;
  if (typeof known === "string" && /^[a-z2-7]{20}$/.test(known)) return known;
  const id = newSnapshotId();
  writeShareState(root, { designSystemId: id });
  return id;
}

/** The design-system site's published link, when it has been published with a known address. */
export function readDesignSystemUrl(root: string): string | null {
  const url = readShareState(root).designSystemUrl;
  return typeof url === "string" && /^https:\/\//.test(url) ? url : null;
}

/** Copy a built site folder into `outDir` (the snapshot's `app/`). */
function copySite(from: string, outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  cpSync(from, outDir, { recursive: true });
}

/** The handler for `startInspaServer`'s `api`: true when it answered the request. */
export function createShareSnapshotApi(opts: ShareSnapshotApiOptions) {
  const env = opts.env ?? process.env;
  const token = opts.token ?? (() => storedToken(env));
  const get = opts.get ?? createGithubGet(token, env);
  const post = opts.post ?? createGithubPost(token, env);
  const remoteUrl = opts.remoteUrl ?? (() => gitRemoteUrl(opts.root));
  const publish = opts.publish ?? publishSnapshot;
  let busy = false;

  async function lookup(): Promise<{ support: SnapshotSupport; repo: GitHubRepoRef | null; url: string | null }> {
    const url = await remoteUrl();
    if (!url) {
      return {
        url,
        repo: null,
        support: {
          ok: false,
          reason: "no-remote",
          message: `This project has no git remote named ${SNAPSHOT_REMOTE}, so there's no GitHub repo to publish a snapshot to. Push the project to GitHub first. ${OFFER}`,
          fallbacks: PAGES_FALLBACKS,
        },
      };
    }
    const repo = parseGitHubRemote(url);
    if (!repo) return { url, repo, support: notGitHubSupport() };
    try {
      return { url, repo, support: classifyPagesSupport(await readPagesRepoInfo(repo, get)) };
    } catch (e) {
      const why = e instanceof TypeError || (e as Error).name === "TimeoutError" ? "Can't reach GitHub." : (e as Error).message;
      const signIn = token() ? "" : " Signing in with GitHub may let inspa see it.";
      return { url, repo, support: { ok: false, reason: "lookup-failed", message: `${why}${signIn} ${OFFER}`, fallbacks: PAGES_FALLBACKS } };
    }
  }

  /**
   * Pages was off and the snapshot is now on `inspa-pages`: with a GitHub sign-in, turn Pages on for that branch and
   * give the snapshot its link. Anything GitHub refuses leaves the reply as it was, with the steps for an admin.
   */
  async function turnPagesOn(result: Extract<PublishSnapshotResult, { ok: true }>, repo: GitHubRepoRef | null): Promise<PublishSnapshotResult> {
    if (!result.pagesSetup || !repo || !token()) return result;
    const on = await enablePages(repo, post);
    if (!on.ok) return result;
    const { pagesSetup: _done, ...rest } = result;
    return { ...rest, url: snapshotUrl(on.siteUrl, result.id) };
  }

  const blank = (s: string) => {
    const t = token();
    return t ? s.split(t).join("***") : s;
  };

  async function handlePost(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: unknown;
    try {
      body = await readJsonBody(req, { maxBytes: MAX_BODY });
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, reason: "invalid-request", error: (e as Error).message });
    }
    const parsed = shareSnapshotPublishCommand.request.safeParse(body);
    if (!parsed.success) {
      return sendJson(res, 400, { ok: false, reason: "invalid-request", error: `${shareSnapshotPublishCommand.name}: ${describeIssues(parsed.error)}` });
    }
    if (busy) return sendJson(res, 409, { ok: false, reason: "busy", error: "A snapshot is already publishing. Wait for it, then share again." });
    busy = true;
    try {
      const { title, frames, drafts: wantDrafts = [], publicAcknowledged, options: wantOptions } = parsed.data;
      if (publicAcknowledged === true) writePublicAcknowledged(opts.root);
      const acknowledged = publicAcknowledged ?? readPublicAcknowledged(opts.root);
      const base = { root: opts.root, remote: SNAPSHOT_REMOTE, title, frames };
      // Core answers this before it builds or asks anything.
      if (!acknowledged) return sendJson(res, 200, await publish({ ...base, publicAcknowledged: false }));
      const { support, url, repo } = await lookup();
      // Pages off still publishes (core `canPublish`): the first snapshot creates the branch the admin selects.
      if (!support.ok && !("canPublish" in support && support.canPublish))
        return sendJson(res, 200, { ok: false, reason: "unsupported", support, message: support.message });
      const fixtures = readSnapshotFixtures(opts.root);
      const sample = buildSnapshotData(opts.root);
      const open = wantOptions === false || !opts.shootOption || !frames[0] ? [] : (opts.options?.() ?? []);
      const options = open.length ? await shootOptions(open, opts.shootOption!, optionShotSpec(frames[0]!)) : null;
      const drafts = wantDrafts.length ? await shootDrafts(wantDrafts, opts.shootDraft) : null;
      if (!frames.length && !drafts?.shots.length) {
        return sendJson(res, 422, {
          ok: false,
          reason: "refused",
          error: "Couldn't take a picture of the drafts. Check that the app is running, then share again.",
        });
      }
      const result = await publish({
        ...base,
        publicAcknowledged: true,
        support: support as PagesSupport,
        // A Next export needs the site's address before it builds; GitHub's default for this repo when unknown.
        ...(repo ? { repo } : {}),
        fixtures: fixtures.synthetic,
        ...(sample.data ? { data: sample.data } : {}),
        ...(options?.shots.length ? { options: options.shots } : {}),
        ...(drafts?.shots.length ? { drafts: drafts.shots } : {}),
        gitEnv: snapshotGitEnv(url, token(), env),
      });
      const optionCounts = {
        ...(options ? { options: options.shots.length, optionsLeftOut: options.leftOut } : {}),
        ...(drafts ? { drafts: drafts.shots.length, draftsLeftOut: drafts.leftOut } : {}),
      };
      sendJson(
        res,
        200,
        result.ok
          ? {
              ...(await turnPagesOn(result, repo)),
              fixturesLeftOut: fixtures.recorded + sample.leftOut,
              ...(sample.data ? { sampleData: { fixtures: sample.data.fixtures, states: sample.data.states } } : {}),
              ...optionCounts,
            }
          : result,
      );
    } catch (e) {
      const known = e instanceof SnapshotBuildError || e instanceof PagesPushError || e instanceof SnapshotRefusedError;
      const reason =
        e instanceof SnapshotBuildError
          ? "build-failed"
          : e instanceof PagesPushError
            ? "push-failed"
            : e instanceof SnapshotRefusedError
              ? "refused"
              : "failed";
      sendJson(res, known ? 422 : 500, { ok: false, reason, error: blank(known ? (e as Error).message : "The snapshot couldn't be published.") });
    } finally {
      busy = false;
    }
  }

  /**
   * "Publish design system" (#1509, DS-1; master doc › Decisions › Sharing): build the design-system site from the
   * repo's tokens, components and house rules, refresh the local copy in `.inspa/design-system/`, and publish it on the
   * Share snapshot path: the same public notice, Pages lookup, credential scan and `inspa-pages` push as a frame
   * snapshot, as an HTML site (`pages`) with no fixtures (the site renders from the repo's fixtures as pictures and
   * text only, never recorded data). Where Pages can't serve it, the reply is the snapshot path's `unsupported`
   * block, which offers Live and Private links. The id is the project's own ({@link designSystemSnapshotId}), so a
   * republish keeps the link.
   */
  async function handleDesignSystemPublish(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: unknown;
    try {
      body = await readJsonBody(req, { maxBytes: 4096, empty: {} });
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, reason: "invalid-request", error: (e as Error).message });
    }
    const parsed = projectPublishDesignSystemCommand.request.safeParse(body);
    if (!parsed.success) {
      return sendJson(res, 400, { ok: false, reason: "invalid-request", error: `${projectPublishDesignSystemCommand.name}: ${describeIssues(parsed.error)}` });
    }
    const { status, body: reply } = await publishDesignSystem(parsed.data.publicAcknowledged);
    sendJson(res, status, reply);
  }

  /** The publish itself, for the route and for Send to dev's republish: a status and the reply's body. */
  async function publishDesignSystem(publicAcknowledged: boolean | undefined): Promise<{ status: number; body: unknown }> {
    if (busy) return { status: 409, body: { ok: false, reason: "busy", error: "A snapshot is already publishing. Wait for it, then publish again." } };
    busy = true;
    try {
      if (publicAcknowledged === true) writePublicAcknowledged(opts.root);
      const acknowledged = publicAcknowledged ?? readPublicAcknowledged(opts.root);
      const title = `${path.basename(path.resolve(opts.root))} design system`;
      const base = { root: opts.root, remote: SNAPSHOT_REMOTE, title, frames: [{ name: "Design system", route: "/" }] };
      if (!acknowledged) return { status: 200, body: await publish({ ...base, publicAcknowledged: false }) };
      const { support, url, repo } = await lookup();
      if (!support.ok && !("canPublish" in support && support.canPublish))
        return { status: 200, body: { ok: false, reason: "unsupported", support, message: support.message } };
      // The local copy first: what is published is what the designer can open in .inspa/design-system/.
      await warmComponentScan(opts.root);
      const local = path.join(opts.root, DESIGN_SYSTEM_LOCAL_DIR);
      rmSync(local, { recursive: true, force: true });
      writeDesignSystemSite(opts.root, local, path.basename(path.resolve(opts.root)));
      const result = await publish({
        ...base,
        id: designSystemSnapshotId(opts.root),
        publicAcknowledged: true,
        support: support as PagesSupport,
        ...(repo ? { repo } : {}),
        kind: "pages",
        build: async (outDir) => copySite(local, outDir),
        fixtures: [],
        gitEnv: snapshotGitEnv(url, token(), env),
      });
      if (!result.ok) return { status: 200, body: result };
      const done = await turnPagesOn(result, repo);
      const link = done.ok ? (done.url ?? done.pagesSetup?.url ?? null) : null;
      if (link) writeShareState(opts.root, { designSystemUrl: link });
      return { status: 200, body: { ...done, dir: DESIGN_SYSTEM_LOCAL_DIR } };
    } catch (e) {
      const known = e instanceof SnapshotBuildError || e instanceof PagesPushError || e instanceof SnapshotRefusedError;
      const reason = e instanceof PagesPushError ? "push-failed" : known ? "refused" : "failed";
      return {
        status: known ? 422 : 500,
        body: { ok: false, reason, error: blank(known ? (e as Error).message : "The design system couldn't be published.") },
      };
    } finally {
      busy = false;
    }
  }

  /**
   * Send to dev (#1509 AC 2): a design system published before is published again at the same link, so the hand-off's
   * link shows the tokens it hands off. Only once the notice was accepted and a link is known; never throws.
   */
  async function republishDesignSystem(): Promise<{ ok: boolean; skipped?: true }> {
    if (!readDesignSystemUrl(opts.root) || !readPublicAcknowledged(opts.root)) return { ok: false, skipped: true };
    const r = await publishDesignSystem(undefined).catch(() => null);
    return { ok: (r?.body as { ok?: unknown } | undefined)?.ok === true };
  }

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    let p: string;
    try {
      p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    } catch {
      return false;
    }
    if (p === DESIGN_SYSTEM_PUBLISH_PATH) {
      if (req.method !== "POST") {
        res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "POST" });
        res.end(JSON.stringify({ error: "method not allowed" }));
        return true;
      }
      await handleDesignSystemPublish(req, res);
      return true;
    }
    if (p !== SHARE_SNAPSHOT_PATH) return false;
    if (req.method === "GET" || req.method === "HEAD") {
      const { support, repo } = await lookup();
      sendJson(res, 200, {
        support,
        publicAcknowledged: readPublicAcknowledged(opts.root),
        publicNotice: PAGES_PUBLIC_NOTICE,
        repo,
        githubSignedIn: token() !== null,
      });
      return true;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD, POST" });
      res.end(JSON.stringify({ error: "method not allowed" }));
      return true;
    }
    await handlePost(req, res);
    return true;
  };
  return Object.assign(handler, { republishDesignSystem });
}
