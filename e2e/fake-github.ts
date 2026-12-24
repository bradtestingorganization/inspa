// A GitHub on this computer for the sign-in specs (launcher-open-repo, github-sign-in): the device flow, the parts of
// the API Inspa calls, and real bare repositories served over http by git's own `http-backend` (as in
// packages/cli/src/launcher/clone.test.ts). A "private" repository is served only with the token the sign-in gave.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fakeSecret } from "./test-secrets.ts";

export const TOKEN = fakeSecret("github-oauth", `${"e2eOpenRepo".repeat(2)}0123456789`);
export const USER_CODE = "E2E7-K4QD";
export const DEVICE_CODE = "e2e-device-code-5f1c";
export const REPOS = [
  { full_name: "ana/site", private: false, pushed_at: "2026-11-10T00:00:00Z", description: "The marketing site" },
  { full_name: "ana/private-notes", private: true, pushed_at: "2026-11-09T00:00:00Z", description: null },
  { full_name: "acme/handbook", private: false, pushed_at: "2026-11-08T00:00:00Z", description: null },
  { full_name: "acme/slow-archive", private: false, pushed_at: "2026-11-07T00:00:00Z", description: null },
];

export interface FakeGithub {
  url: string;
  /** The designer typed the code on "GitHub". */
  entered: boolean;
  /** Downloads of a repository with "slow" in its name wait here until released. */
  held: Array<() => void>;
  /** The pull requests that were opened, as they were asked for. */
  pulls: Array<Record<string, unknown>>;
  /** What reviewers wrote on the pull requests: review threads as GitHub's GraphQL gives them. */
  threads: unknown[];
  /** The repositories that were made here, as they were asked for. */
  made: Array<{ name: string; private: boolean }>;
  /** Where the repositories are. */
  gitRoot: string;
  close(): Promise<void>;
}

function serveGit(gitRoot: string, gitEnv: NodeJS.ProcessEnv, fake: FakeGithub, req: IncomingMessage, res: ServerResponse, url: URL): void {
  // A private repository is only handed to git when it brings the token the sign-in gave.
  if (url.pathname.includes("/private-") && req.headers.authorization !== `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`) {
    res.writeHead(401, { "www-authenticate": 'Basic realm="fake"' });
    return void res.end();
  }
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const run = () => {
      const body = Buffer.concat(chunks);
      const cgi = spawn("git", ["http-backend"], {
        env: {
          ...gitEnv,
          GIT_PROJECT_ROOT: gitRoot,
          GIT_HTTP_EXPORT_ALL: "1",
          REQUEST_METHOD: req.method ?? "GET",
          PATH_INFO: url.pathname.replace(/^\/git/, ""),
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers["content-type"] ?? "",
          CONTENT_LENGTH: String(body.length),
          HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"] ?? ""),
          GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
          REMOTE_ADDR: "127.0.0.1",
          // With a user, http-backend takes a push.
          ...(req.headers.authorization ? { REMOTE_USER: "ana" } : {}),
        },
        stdio: ["pipe", "pipe", "ignore"],
      });
      const out: Buffer[] = [];
      cgi.stdout.on("data", (c: Buffer) => out.push(c));
      cgi.on("close", () => {
        const all = Buffer.concat(out);
        const split = all.indexOf("\r\n\r\n");
        const headers: Record<string, string> = {};
        let status = 200;
        for (const line of all.subarray(0, Math.max(split, 0)).toString().split("\r\n")) {
          const at = line.indexOf(":");
          if (at < 0) continue;
          const key = line.slice(0, at).toLowerCase();
          if (key === "status") status = Number.parseInt(line.slice(at + 1), 10);
          else headers[key] = line.slice(at + 1).trim();
        }
        if (res.destroyed) return;
        res.writeHead(status, headers);
        res.end(split < 0 ? undefined : all.subarray(split + 4));
      });
      cgi.stdin.on("error", () => {});
      cgi.stdin.end(body);
    };
    if (req.method === "POST" && url.pathname.includes("slow")) fake.held.push(run);
    else run();
  });
}

/** Start the fake with one bare repository per entry of REPOS under `dir`. */
export async function startFakeGithub(dir: string): Promise<FakeGithub> {
  const gitRoot = join(dir, "served");
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(dir, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "");
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args], { cwd, env: gitEnv, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  };
  for (const { full_name } of REPOS) {
    const work = mkdtempSync(join(dir, "work-"));
    git(work, "init", "-q", "-b", "main");
    // An example env file and no package.json: once cloned, Inspa says why it can't start it, and waits there.
    writeFileSync(join(work, ".env.example"), "# The key the map uses\nVITE_MAP_TOKEN=\n");
    writeFileSync(join(work, "README.md"), `# ${full_name}\n`);
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "first", "--no-gpg-sign");
    const bare = join(gitRoot, `${full_name}.git`);
    mkdirSync(dirname(bare), { recursive: true });
    git(work, "clone", "-q", "--bare", work, bare);
  }

  const fake: FakeGithub = { url: "", entered: false, held: [], pulls: [], made: [], threads: [], gitRoot, close: async () => {} };
  const row = (r: Omit<(typeof REPOS)[number], "description"> & { description: string | null }) => ({
    ...r,
    default_branch: "main",
    permissions: { push: true, pull: true },
    clone_url: `${fake.url}/git/${r.full_name}.git`,
  });
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", fake.url);
    if (url.pathname.startsWith("/git/")) return serveGit(gitRoot, gitEnv, fake, req, res, url);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const pullIn = req.method === "POST" && /^\/api\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(url.pathname)?.[1];
    if (pullIn && req.headers.authorization === `Bearer ${TOKEN}`) {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        fake.pulls.push(JSON.parse(body) as Record<string, unknown>);
        send(201, { html_url: `https://github.com/${pullIn}/pull/${fake.pulls.length}` });
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/user/repos" && req.headers.authorization === `Bearer ${TOKEN}`) {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        const asked = JSON.parse(body) as FakeGithub["made"][number];
        const full = `ana/${asked.name}`;
        if ([...REPOS.map((r) => r.full_name), ...fake.made.map((r) => `ana/${r.name}`)].includes(full))
          return send(422, { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] });
        fake.made.push(asked);
        git(dir, "init", "-q", "--bare", "-b", "main", join(gitRoot, `${full}.git`));
        send(201, { full_name: full, html_url: `https://github.com/${full}` });
      });
      return;
    }
    req.resume();
    if (req.method === "POST" && url.pathname === "/api/login/device/code") {
      return send(200, { device_code: DEVICE_CODE, user_code: USER_CODE, verification_uri: `${fake.url}/login/device`, expires_in: 900, interval: 1 });
    }
    if (req.method === "POST" && url.pathname === "/api/login/oauth/access_token") {
      return send(200, fake.entered ? { access_token: TOKEN, token_type: "bearer", scope: "repo" } : { error: "authorization_pending" });
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: "Bad credentials" });
    if (url.pathname === "/api/graphql") {
      const pullRequest = { state: "OPEN", isDraft: true, reviewThreads: { nodes: fake.threads }, reviews: { nodes: [] }, comments: { nodes: [] } };
      return send(200, { data: { repository: { pullRequest } } });
    }
    if (url.pathname === "/api/user") return send(200, { login: "ana", avatar_url: null });
    if (url.pathname === "/api/user/repos") {
      const size = Number(url.searchParams.get("per_page") ?? 30);
      const page = Number(url.searchParams.get("page") ?? 1);
      const sorted = [...REPOS].sort((a, b) => b.pushed_at.localeCompare(a.pushed_at));
      return send(200, sorted.slice((page - 1) * size, page * size).map(row));
    }
    const one = /^\/api\/repos\/([^/]+\/[^/]+)$/.exec(url.pathname)?.[1];
    const made = fake.made.find((r) => `ana/${r.name}` === one);
    if (made) return send(200, row({ full_name: one!, private: made.private, pushed_at: "", description: null }));
    const repo = REPOS.find((r) => r.full_name === one);
    return repo ? send(200, row(repo)) : send(404, { message: "Not Found" });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = async () => {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  };
  return fake;
}
