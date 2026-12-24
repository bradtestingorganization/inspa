/**
 * How Inspa runs `git` and `gh` when the person signed in to GitHub inside Inspa (launcher/github-auth.ts).
 *
 * What is on the computer goes first: someone who uses `gh`, a keychain or an ssh key keeps using it. Only when that
 * isn't there or isn't let in does Inspa's own sign-in do the same thing:
 * - a `git` command that talks to GitHub runs again with the token, given through askpass (launcher/clone.ts), so it is
 *   in no argument, no config file and no keychain;
 * - the few `gh` commands Inspa uses are answered by GitHub's API, with the exit code and the output `gh` gives.
 *
 * Signed out, this is the plain runner. The token is never in what a command answers.
 */
import { readFileSync } from "node:fs";
import * as core from "@inspa/core";
import type { Env } from "./config-dir.js";
import { askpassEnv } from "./launcher/clone.js";
import { githubAuthPath, githubEndpoints, readGithubAuth } from "./launcher/github-auth.js";

type CommandResult = Awaited<ReturnType<core.CommandRunner>>;

export interface GithubRunnerDeps {
  /** What runs `git` and `gh` as they are on this computer. */
  base?: core.CommandRunner;
  env?: Env;
  fetch?: typeof fetch;
}

const TALKS_TO_GITHUB = new Set(["push", "fetch", "clone"]);
const API_TIMEOUT_MS = 15_000;
/** A new fork takes GitHub a moment: how often, and how long apart, its clone is tried. */
const FORK_TRIES = 6;
const FORK_WAIT_MS = 2000;

const ok = (stdout = ""): CommandResult => ({ code: 0, stdout: stdout && `${stdout}\n`, stderr: "" });
const bad = (stderr: string): CommandResult => ({ code: 1, stdout: "", stderr });
const said = (r: CommandResult) => `${r.stderr}\n${r.stdout}`;

/** The program isn't there, nobody is signed in to it, or its account isn't let in: Inspa's sign-in may be. */
function notLetIn(cmd: string, r: CommandResult): boolean {
  if (r.code === 0) return false;
  if (cmd === "gh" && (r.code === 127 || r.code === 4 || /gh auth login|not logged in/i.test(said(r)))) return true;
  return /Host key verification failed/i.test(said(r)) || ["sign-in", "no-access"].includes(core.handoffProblem(said(r)));
}

/** `--name value`, `--name=value` and bare flags of a `gh` command, and what is left. */
function parse(args: readonly string[], bare: readonly string[]): { flags: Map<string, string>; rest: string[] } {
  const flags = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--([\w-]+)(?:=(.*))?$/s.exec(args[i]!);
    if (!m) rest.push(args[i]!);
    else flags.set(m[1]!, m[2] ?? (bare.includes(m[1]!) ? "true" : (args[++i] ?? "")));
  }
  return { flags, rest };
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** What went wrong, worded so that core `handoffProblem` reads it as it reads `gh`. */
function refusal({ status, body }: Answer): string {
  const errors = (Array.isArray(body.errors) ? body.errors : []).map((e: unknown) => {
    const { message, field, code } = (e && typeof e === "object" ? e : { message: e }) as Record<string, unknown>;
    return text(message) || (field ? `${text(field)} branch: ${text(code)}` : "");
  });
  return [text(body.message), ...errors, `HTTP ${status}`].filter(Boolean).join("\n");
}

const PR_QUERY = `fragment P on PullRequest { number url state reviewDecision title isDraft
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
    ... on CheckRun { name status conclusion } ... on StatusContext { context state } } } } } } } }`;

export function createGithubRunner(deps: GithubRunnerDeps = {}): core.CommandRunner {
  const base = deps.base ?? core.defaultRunner;
  const env = () => deps.env ?? process.env;

  function signedIn() {
    const stored = readGithubAuth(githubAuthPath(env()));
    const endpoints = githubEndpoints(env());
    // A token is only for the GitHub it came from.
    return stored && endpoints && stored.api === endpoints.api ? { token: stored.token, ...endpoints } : null;
  }

  const run: core.CommandRunner = async (cmd, args, opts) => {
    const first = await base(cmd, args, opts);
    if (cmd === "git" ? !TALKS_TO_GITHUB.has(args[0]!) : cmd !== "gh") return first;
    if (!notLetIn(cmd, first)) return first;
    const auth = signedIn();
    if (!auth) return first;
    if (cmd === "gh") return (await asGh(auth, args, opts.cwd)) ?? first;
    // Also for a remote written the ssh way. No credential helper: none may answer instead, or keep the token.
    const ssh = ["git@github.com:", "ssh://git@github.com/"].flatMap((from) => ["-c", `url.${auth.web}/.insteadOf=${from}`]);
    return base("git", ["-c", "credential.helper=", ...ssh, ...args], {
      ...opts,
      env: { ...opts.env, ...askpassEnv(new URL(auth.web), auth.token, env()), GCM_INTERACTIVE: "never" },
    });
  };

  /** One of the `gh` commands Inspa uses, through the API; null for any other. */
  async function asGh(auth: { token: string; api: string }, args: string[], cwd: string): Promise<CommandResult | null> {
    async function ask(method: string, path: string, body?: unknown): Promise<Answer> {
      const res = await (deps.fetch ?? fetch)(`${auth.api}${path}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${auth.token}`,
          "user-agent": "inspa",
          "x-github-api-version": "2022-11-28",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: method === "GET" ? "follow" : "error", // a renamed repository answers with its new address
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      const got: unknown = await res.json().catch(() => null);
      return { status: res.status, body: got && typeof got === "object" ? (got as Record<string, unknown>) : {} };
    }
    const worked = (a: Answer) => a.status >= 200 && a.status < 300;
    /** `owner/name` of the project's own repository. */
    const here = async () => {
      const r = await base("git", ["remote", "get-url", "origin"], { cwd });
      return core.githubRepoUrl(r.stdout)?.replace("https://github.com/", "") ?? null;
    };

    const what = args.slice(0, 2).join(" ");
    const { flags, rest } = parse(args.slice(2), ["draft", "private", "public"]);
    try {
      if (args[0] === "--version") return ok("Inspa's own GitHub sign-in");
      if (what === "auth status" || what === "api user") {
        const me = await ask("GET", "/user");
        return worked(me) ? ok(text(me.body.login)) : bad(refusal(me));
      }
      if (what === "repo view") {
        const repo = await ask("GET", `/repos/${rest[0]}`);
        if (!worked(repo)) return bad(refusal(repo));
        const can = (repo.body.permissions ?? {}) as Record<string, unknown>;
        return ok(can.admin ? "ADMIN" : can.maintain ? "MAINTAIN" : can.push ? "WRITE" : "READ");
      }
      if (what === "repo create") {
        const [name, owner] = rest[0]!.split("/").reverse();
        const me = owner ? await ask("GET", "/user") : null;
        if (me && !worked(me)) return bad(refusal(me));
        const mine = !owner || text(me?.body.login).toLowerCase() === owner.toLowerCase();
        const made = await ask("POST", mine ? "/user/repos" : `/orgs/${owner}/repos`, { name, private: flags.has("private") });
        return worked(made) ? ok(text(made.body.html_url)) : bad(refusal(made));
      }
      if (what === "pr create") {
        const repo = flags.get("repo") ?? (await here());
        if (!repo) return null;
        const head = flags.get("head") ?? "";
        let into = flags.get("base");
        if (!into) {
          const about = await ask("GET", `/repos/${repo}`);
          if (!worked(about)) return bad(refusal(about));
          into = text(about.body.default_branch);
        }
        const body = readFileSync(flags.get("body-file")!, "utf8");
        const made = await ask("POST", `/repos/${repo}/pulls`, { title: flags.get("title"), head, base: into, body, draft: flags.has("draft") });
        if (worked(made)) return ok(text(made.body.html_url));
        const why = refusal(made);
        if (!/already exists/i.test(why)) return bad(why);
        const from = head.includes(":") ? head : `${repo.split("/")[0]}:${head}`;
        const open = await ask("GET", `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(from)}`);
        return bad(`${why}\n${text((Object.values(open.body)[0] as Record<string, unknown> | undefined)?.html_url)}`);
      }
      if (what === "api graphql") {
        // As gh reads them: -f is text, and a number after -F is one.
        const given = args.flatMap((a, i) => {
          const [, name, value] = (/^-[fF]$/.test(args[i - 1] ?? "") && /^([^=]+)=(.*)$/s.exec(a)) || [];
          return name ? [[name, args[i - 1] === "-F" && /^\d+$/.test(value!) ? Number(value) : value!] as const] : [];
        });
        const { query, ...variables } = Object.fromEntries(given);
        const got = await ask("POST", "/graphql", { query, variables });
        return worked(got) && !got.body.errors ? ok(JSON.stringify(got.body)) : bad(refusal(got));
      }
      if (what === "pr view") return await prView(ask, rest[0] ?? "", here);
      if (what === "issue create") {
        const body = readFileSync(flags.get("body-file")!, "utf8");
        const made = await ask("POST", `/repos/${flags.get("repo")}/issues`, { title: flags.get("title"), body });
        return worked(made) ? ok(text(made.body.html_url)) : bad(refusal(made));
      }
      if (what === "repo fork") {
        const made = await ask("POST", `/repos/${rest[0]}/forks`, {});
        return worked(made) ? ok(text(made.body.html_url)) : bad(refusal(made));
      }
      if (what === "repo clone") {
        const cut = args.indexOf("--");
        const url = `https://github.com/${args[2]}.git`;
        for (let left = FORK_TRIES; ; ) {
          const r = await run("git", ["clone", ...(cut < 0 ? [] : args.slice(cut + 1)), url, args[3]!], { cwd });
          if (r.code === 0 || !--left || core.handoffProblem(said(r)) !== "no-access") return r;
          await new Promise((done) => setTimeout(done, FORK_WAIT_MS));
        }
      }
    } catch {
      return bad("error connecting to GitHub"); // the cause is not passed on, as in github-auth.ts
    }
    return null;
  }

  return run;
}

/** `gh pr view <address, number or branch> --json …`, in the shape core `parsePrView` reads. */
async function prView(ask: (method: string, path: string, body?: unknown) => Promise<Answer>, ref: string, here: () => Promise<string | null>) {
  const link = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(ref);
  const [owner, name] = (link?.[1] ?? (await here()) ?? "").split("/");
  if (!owner || !name) return null;
  const number = Number(link?.[2] ?? (/^\d+$/.test(ref) ? ref : 0));
  const query = number
    ? `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { ...P } } } ${PR_QUERY}`
    : `query($owner: String!, $name: String!, $head: String!) { repository(owner: $owner, name: $name) {
        pullRequests(headRefName: $head, first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ...P } } } } ${PR_QUERY}`;
  const got = await ask("POST", "/graphql", { query, variables: { owner, name, ...(number ? { number } : { head: ref }) } });
  interface Pr {
    commits?: { nodes?: Array<{ commit?: { statusCheckRollup?: { contexts?: { nodes?: unknown[] } } | null } }> };
  }
  const repo = (got.body.data as { repository?: { pullRequest?: Pr | null; pullRequests?: { nodes?: Pr[] } } | null } | undefined)?.repository;
  const pr = repo?.pullRequest ?? repo?.pullRequests?.nodes?.[0];
  if (!pr) return bad(refusal(got));
  const { commits, ...shown } = pr;
  return ok(JSON.stringify({ ...shown, statusCheckRollup: commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [] }));
}

/** Inspa's `git` and `gh`. */
export const githubRunner = createGithubRunner();
/** The state of a pull request, asked the same way. */
export const githubPrReader = (): core.PrReader => core.ghPrReader(createGithubRunner({ base: core.ghRunner }));
/** The comments on a pull request, asked the same way. */
export const githubReviewReader = (): core.ReviewReader => core.ghReviewReader(createGithubRunner({ base: core.ghRunner }));
