/**
 * Listing and cloning (#1471) against a fake GitHub on this computer: its REST endpoints, and real bare
 * repositories served over http by git's own `http-backend`. Nothing here touches the network.
 */
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  askpassPath,
  cloneArgs,
  cloneRepo,
  cloneText,
  cloneUrlAllowed,
  CloneError,
  CLONE_MESSAGES,
  diagnoseCloneFailure,
  findCloneUrl,
  isCloneOf,
  listRepos,
  parseCloneProgress,
  parseFullName,
  projectsRoot,
  resolveDestination,
  type CloneErrorCode,
  type CloneStep,
} from "./clone.js";
import { startLauncherServer, type LauncherServer } from "./server.js";
import { fakeCredentialUrl, fakeSecret } from "../../test-secrets.js";

const TOKEN = fakeSecret("github-oauth", `${"SECRETsecret".repeat(2)}1234567890`);
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-clone-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => {
  const dir = path.join(tmp, `${name}-${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] }).toString();

// ---------------------------------------------------------------- the fake GitHub

interface FakeRepo {
  full_name: string;
  private: boolean;
  pushed_at: string;
  description?: string | null;
}

const fake = {
  url: "",
  api: "",
  server: undefined as Server | undefined,
  gitRoot: path.join(tmp, "served"),
  repos: [] as FakeRepo[],
  /** Requests to the API, as `METHOD path?query`. */
  calls: [] as string[],
  /** `Authorization` headers git sent. */
  gitAuth: [] as string[],
  /** Called when git asks for the pack of a repository whose name has "slow" in it; the answer waits for it. */
  held: [] as Array<() => void>,
  onHold: undefined as (() => void) | undefined,
};

function serveGit(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const auth = req.headers.authorization;
  if (auth) fake.gitAuth.push(auth);
  const wanted = `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;
  if (url.pathname.includes("/private-") && auth !== wanted) {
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
          ...GIT_ENV,
          GIT_PROJECT_ROOT: fake.gitRoot,
          GIT_HTTP_EXPORT_ALL: "1",
          REQUEST_METHOD: req.method ?? "GET",
          PATH_INFO: url.pathname.replace(/^\/git/, ""),
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers["content-type"] ?? "",
          CONTENT_LENGTH: String(body.length),
          HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"] ?? ""),
          GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
          REMOTE_ADDR: "127.0.0.1",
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
        res.writeHead(status, headers);
        res.end(split < 0 ? undefined : all.subarray(split + 4));
      });
      cgi.stdin.on("error", () => {});
      cgi.stdin.end(body);
    };
    if (req.method === "POST" && url.pathname.includes("slow")) {
      fake.held.push(run);
      fake.onHold?.();
    } else run();
  });
}

function serveApi(req: IncomingMessage, res: ServerResponse, url: URL): void {
  fake.calls.push(`${req.method} ${url.pathname}${url.search}`);
  const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: "Bad credentials" });
  const row = (r: FakeRepo) => ({
    ...r,
    description: r.description ?? null,
    default_branch: "main",
    clone_url: r.full_name.startsWith("evil/") ? `https://evil.example/${r.full_name}.git` : `${fake.url}/git/${r.full_name}.git`,
  });
  if (url.pathname === "/api/user/repos") {
    if (url.searchParams.get("sort") !== "pushed" || url.searchParams.get("direction") !== "desc") return send(422, { message: "the test wants sort=pushed" });
    const size = Number(url.searchParams.get("per_page") ?? 30);
    const page = Number(url.searchParams.get("page") ?? 1);
    const sorted = [...fake.repos].sort((a, b) => b.pushed_at.localeCompare(a.pushed_at));
    const more = page * size < sorted.length;
    const next = new URL(url);
    next.searchParams.set("page", String(page + 1));
    return send(200, sorted.slice((page - 1) * size, page * size).map(row), more ? { link: `<${next.href}>; rel="next"` } : {});
  }
  const one = /^\/api\/repos\/([^/]+\/[^/]+)$/.exec(url.pathname)?.[1];
  const repo = fake.repos.find((r) => r.full_name === one);
  if (one === "limited/repo") return send(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0" });
  return repo ? send(200, row(repo)) : send(404, { message: "Not Found" });
}

/** A bare repository under the served folder, with `files` files in one commit. */
function makeBare(fullName: string, files = 3): void {
  const work = fresh("work");
  git(work, "init", "-q", "-b", "main");
  for (let i = 0; i < files; i++) writeFileSync(path.join(work, `file-${i}.txt`), `${fullName} ${i}\n`.repeat(50));
  git(work, "add", ".");
  git(work, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "first");
  const bare = path.join(fake.gitRoot, `${fullName}.git`);
  mkdirSync(path.dirname(bare), { recursive: true });
  git(work, "clone", "-q", "--bare", work, bare);
}

beforeAll(async () => {
  writeFileSync(GIT_ENV.GIT_CONFIG_GLOBAL, "");
  for (const name of ["ana/site", "ana/private-site", "acme/slow-app"]) makeBare(name);
  fake.server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", fake.url);
    if (url.pathname.startsWith("/git/")) serveGit(req, res, url);
    else serveApi(req, res, url);
  });
  await new Promise<void>((ok) => fake.server?.listen(0, "127.0.0.1", ok));
  fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  fake.api = `${fake.url}/api`;
});
afterAll(async () => {
  fake.server?.closeAllConnections();
  await new Promise<void>((ok) => fake.server?.close(() => ok()));
});
afterEach(() => {
  fake.calls = [];
  fake.gitAuth = [];
  fake.held = [];
  fake.onHold = undefined;
  fake.repos = [];
});

const repo = (full_name: string, day: number, extra: Partial<FakeRepo> = {}): FakeRepo => ({ full_name, private: false, pushed_at: `2026-10-${String(day).padStart(2, "0")}T00:00:00Z`, ...extra });
const call = () => ({ api: fake.api, token: TOKEN });
/** Everything a clone may write: its own config folder, so the askpass script never lands in the real one. */
const cloneEnv = () => ({ ...GIT_ENV, INSPA_CONFIG_DIR: path.join(tmp, "config") });
const code = async (work: () => unknown): Promise<CloneErrorCode | "none"> => {
  try {
    await work();
    return "none";
  } catch (e) {
    if (e instanceof CloneError) return e.code;
    throw e;
  }
};
/** Every file under a folder, as text, to look for a secret in. */
function everything(dir: string): string {
  let all = "";
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    all += entry.isDirectory() ? everything(full) : `${full}\n${readFileSync(full).toString("latin1")}\n`;
  }
  return all;
}

// ---------------------------------------------------------------- listing

describe("listRepos", () => {
  it("lists what the token can read, most recently pushed first, private and organisation repositories included", async () => {
    fake.repos = [repo("ana/old", 1), repo("acme/design-system", 9, { private: true, description: "Tokens" }), repo("ana/site", 5)];
    const root = fresh("root");
    const list = await listRepos({ ...call(), root });
    expect(list.repos.map((r) => r.fullName)).toEqual(["acme/design-system", "ana/site", "ana/old"]);
    expect(list.repos[0]).toMatchObject({ owner: "acme", name: "design-system", private: true, description: "Tokens", defaultBranch: "main", cloned: false, path: path.join(root, "acme", "design-system") });
    expect(list).toMatchObject({ page: 1, hasMore: false });
    expect(JSON.stringify(list)).not.toContain(TOKEN);
  });

  it("pages", async () => {
    fake.repos = Array.from({ length: 7 }, (_, i) => repo(`ana/r${i}`, 20 - i));
    const root = fresh("root");
    const first = await listRepos({ ...call(), root, perPage: 3 });
    expect(first.repos.map((r) => r.name)).toEqual(["r0", "r1", "r2"]);
    expect(first.hasMore).toBe(true);
    const last = await listRepos({ ...call(), root, perPage: 3, page: 3 });
    expect(last.repos.map((r) => r.name)).toEqual(["r6"]);
    expect(last.hasMore).toBe(false);
  });

  it("searches every page of the list by name, whatever the case, and pages the matches", async () => {
    fake.repos = Array.from({ length: 230 }, (_, i) => repo(i % 50 === 0 ? `Acme/Shop-${i}` : `ana/r${i}`, 1, { pushed_at: new Date(Date.UTC(2026, 0, 300 - i)).toISOString() }));
    const root = fresh("root");
    const found = await listRepos({ ...call(), root, q: "acme  shop", perPage: 3 });
    expect(found.repos.map((r) => r.fullName)).toEqual(["Acme/Shop-0", "Acme/Shop-50", "Acme/Shop-100"]);
    expect(found.hasMore).toBe(true);
    const rest = await listRepos({ ...call(), root, q: "acme shop", perPage: 3, page: 2 });
    expect(rest.repos.map((r) => r.fullName)).toEqual(["Acme/Shop-150", "Acme/Shop-200"]);
    expect(rest.hasMore).toBe(false);
    expect((await listRepos({ ...call(), root, q: "nothing-like-it" })).repos).toEqual([]);
  });

  it("says which repositories are already on this computer", async () => {
    fake.repos = [repo("ana/site", 2), repo("ana/other", 1)];
    const root = fresh("root");
    const there = path.join(root, "ana", "site");
    mkdirSync(there, { recursive: true });
    git(there, "init", "-q");
    git(there, "remote", "add", "origin", "https://github.com/ana/site.git");
    mkdirSync(path.join(root, "ana", "other")); // a folder with that name is not a clone
    const list = await listRepos({ ...call(), root });
    expect(list.repos.map((r) => [r.name, r.cloned])).toEqual([
      ["site", true],
      ["other", false],
    ]);
  });

  it("never offers a name that could not be a folder", async () => {
    fake.repos = [repo("ana/site", 2), repo("../evil", 3), repo("ana/-rf", 4)];
    expect((await listRepos({ ...call(), root: fresh("root") })).repos.map((r) => r.fullName)).toEqual(["ana/site"]);
  });

  it("gives a plain-words error for a sign-in GitHub no longer accepts, and for no network", async () => {
    expect(await code(() => listRepos({ api: fake.api, token: fakeSecret("github-oauth", "wrong"), root: tmp }))).toBe("signed-out");
    const offline = (() => Promise.reject(new TypeError("fetch failed"))) as unknown as typeof fetch;
    expect(await code(() => listRepos({ ...call(), root: tmp, fetch: offline }))).toBe("offline");
    for (const message of Object.values(CLONE_MESSAGES)) expect(message).not.toMatch(/git (clone|config)|stderr|exit code|\bHTTP\b|40\d/);
  });
});

describe("findCloneUrl", () => {
  it("gives the plain address of a repository the token can read", async () => {
    fake.repos = [repo("ana/site", 1)];
    expect(await findCloneUrl({ ...call(), fullName: "ana/site" })).toBe(`${fake.url}/git/ana/site.git`);
  });

  it("refuses a repository the token can't read, a rate limit, and an address on another host", async () => {
    fake.repos = [repo("evil/repo", 1)];
    expect(await code(() => findCloneUrl({ ...call(), fullName: "ana/secret" }))).toBe("no-access");
    expect(await code(() => findCloneUrl({ ...call(), fullName: "limited/repo" }))).toBe("rate-limited");
    expect(await code(() => findCloneUrl({ ...call(), fullName: "evil/repo" }))).toBe("failed");
    expect(await code(() => findCloneUrl({ ...call(), fullName: "../../etc" }))).toBe("bad-name");
  });

  it("only lets the token go to GitHub's own host, over https", () => {
    expect(cloneUrlAllowed("https://github.com/ana/site.git", "https://api.github.com")).toBe(true);
    expect(cloneUrlAllowed("http://github.com/ana/site.git", "https://api.github.com")).toBe(false);
    expect(cloneUrlAllowed("https://github.com.evil.example/ana/site.git", "https://api.github.com")).toBe(false);
    expect(cloneUrlAllowed(fakeCredentialUrl("https", "user", "pw", "github.com/ana/site.git"), "https://api.github.com")).toBe(false);
    expect(cloneUrlAllowed("https://ghe.example/ana/site.git", "https://ghe.example/api/v3")).toBe(true);
    expect(cloneUrlAllowed("file:///etc", "https://api.github.com")).toBe(false);
  });
});

// ---------------------------------------------------------------- names and folders

describe("the destination", () => {
  it("is <root>/<owner>/<repo>, and the root is configurable", () => {
    const root = fresh("root");
    expect(resolveDestination({ fullName: "ana/site", root, home: fresh("home") })).toEqual({ dest: path.join(root, "ana", "site"), state: "new" });
    expect(projectsRoot({}, "/Users/ana")).toBe(path.join("/Users/ana", "Inspa"));
    expect(projectsRoot({ INSPA_PROJECTS_DIR: "/Volumes/Work/Projects" }, "/Users/ana")).toBe(path.resolve("/Volumes/Work/Projects"));
    expect(projectsRoot({ INSPA_PROJECTS_DIR: "relative" }, "/Users/ana")).toBe(path.join("/Users/ana", "Inspa"));
  });

  it("refuses names that are not owner/repo", async () => {
    for (const bad of ["site", "a/b/c", "../x", "ana/..", "ana/.git", "-o/x", "ana/a b", "ana/", "", 7, null, "ana/x\0"]) expect(await code(() => parseFullName(bad)), String(bad)).toBe("bad-name");
    expect(parseFullName("Ana-1/my.site_2")).toEqual({ owner: "Ana-1", name: "my.site_2", fullName: "Ana-1/my.site_2" });
  });

  it("takes a folder the caller chose inside the home folder, and nothing that escapes it", async () => {
    const home = fresh("home");
    const root = path.join(home, "Inspa");
    const at = (dir: unknown) => code(() => resolveDestination({ fullName: "ana/site", root, home, dir }));
    expect(resolveDestination({ fullName: "ana/site", root, home, dir: path.join(home, "Work", "site") })).toEqual({ dest: path.join(home, "Work", "site"), state: "new" });
    expect(await at(path.join(home, "..", "elsewhere"))).toBe("bad-folder");
    expect(await at(`${home}/Work/../../x`)).toBe("bad-folder");
    expect(await at("relative/site")).toBe("bad-folder");
    expect(await at(path.join(tmp, "outside-home"))).toBe("bad-folder");
    expect(await at(home)).toBe("bad-folder");
    expect(await at(path.join(home, ".ssh", "site"))).toBe("bad-folder");
    expect(await at(42)).toBe("bad-folder");
    // A link inside the home folder that leads out of it is followed before judging.
    const outside = fresh("outside");
    symlinkSync(outside, path.join(home, "link"));
    expect(await at(path.join(home, "link", "site"))).toBe("bad-folder");
  });

  it("opens a folder that holds this repository, uses an empty one, and refuses one with anything else in it", async () => {
    const home = fresh("home");
    const root = path.join(home, "Inspa");
    const dest = path.join(root, "ana", "site");
    mkdirSync(dest, { recursive: true });
    expect(resolveDestination({ fullName: "ana/site", root, home }).state).toBe("empty");
    writeFileSync(path.join(dest, "notes.txt"), "mine");
    expect(await code(() => resolveDestination({ fullName: "ana/site", root, home }))).toBe("folder-taken");
    git(dest, "init", "-q");
    git(dest, "remote", "add", "origin", "git@github.com:Ana/Site.git");
    expect(resolveDestination({ fullName: "ana/site", root, home }).state).toBe("cloned");
    expect(isCloneOf(dest, "ana/other")).toBe(false);
    writeFileSync(path.join(root, "ana", "file"), "");
    expect(await code(() => resolveDestination({ fullName: "ana/file", root, home }))).toBe("folder-taken");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses a folder this user can't write to", async () => {
    const home = fresh("home");
    const locked = path.join(home, "Locked");
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    try {
      expect(await code(() => resolveDestination({ fullName: "ana/site", root: path.join(home, "Inspa"), home, dir: path.join(locked, "site") }))).toBe("no-permission");
    } finally {
      chmodSync(locked, 0o700);
    }
  });
});

// ---------------------------------------------------------------- progress

describe("progress in plain words", () => {
  it("reads git's progress lines into phases", () => {
    expect(parseCloneProgress("remote: Enumerating objects: 1543, done.")).toEqual({ phase: "counting" });
    expect(parseCloneProgress("remote: Counting objects:  12% (19/153)")).toEqual({ phase: "counting", percent: 12 });
    expect(parseCloneProgress("remote: Compressing objects: 100% (98/98), done.")).toEqual({ phase: "counting", percent: 100 });
    expect(parseCloneProgress("Receiving objects:  42% (648/1543), 1.20 MiB | 2.31 MiB/s")).toEqual({ phase: "receiving", percent: 42 });
    expect(parseCloneProgress("Resolving deltas:   7% (60/857)")).toEqual({ phase: "resolving", percent: 7 });
    expect(parseCloneProgress("Updating files:  88% (1320/1500)")).toEqual({ phase: "checking-out", percent: 88 });
    expect(parseCloneProgress("Cloning into '/Users/ana/Inspa/ana/site'...")).toBeNull();
    expect(parseCloneProgress("fatal: unable to access")).toBeNull();
  });

  it("says each phase without a git word", () => {
    expect(cloneText("receiving", 42)).toBe("Downloading 42%");
    expect(cloneText("resolving", 7)).toBe("Unpacking");
    expect(cloneText("done")).toBe("Done");
    for (const phase of ["starting", "counting", "receiving", "resolving", "checking-out"] as const) expect(cloneText(phase, 5)).not.toMatch(/object|delta|clone|git|remote/i);
  });

  it("names why a clone failed from what git printed", () => {
    expect(diagnoseCloneFailure(["fatal: write error: No space left on device", "fatal: fetch-pack: invalid index-pack output"])).toBe("disk-full");
    expect(diagnoseCloneFailure(["fatal: unable to access 'https://github.com/ana/site.git/': Could not resolve host: github.com"])).toBe("offline");
    expect(diagnoseCloneFailure(["error: RPC failed; curl 56 Recv failure: Connection reset by peer", "fatal: early EOF"])).toBe("offline");
    expect(diagnoseCloneFailure(["remote: Repository not found.", "fatal: repository 'https://github.com/ana/gone.git/' not found"])).toBe("no-access");
    expect(diagnoseCloneFailure(["fatal: Authentication failed for 'https://github.com/ana/site.git/'"])).toBe("no-access");
    expect(diagnoseCloneFailure(["fatal: could not create work tree dir 'x': Permission denied"])).toBe("no-permission");
    expect(diagnoseCloneFailure(["xcode-select: note: No developer tools were found, requesting install."])).toBe("git-missing");
    expect(diagnoseCloneFailure(["fatal: something new"])).toBe("failed");
  });
});

// ---------------------------------------------------------------- cloning

describe("cloneRepo", () => {
  it("clones a private repository with the token reaching git through GIT_ASKPASS only", async () => {
    const root = fresh("root");
    const dest = path.join(root, "ana", "private-site");
    // A git that writes down its arguments and its environment's names, then runs the real one.
    const seen = path.join(fresh("seen"), "args.txt");
    const wrapper = path.join(path.dirname(seen), "git");
    writeFileSync(wrapper, `#!/bin/sh\nprintf '%s\\n' "$@" > "${seen}"\nexec git "$@"\n`, { mode: 0o755 });
    const env = cloneEnv();
    const url = `${fake.url}/git/ana/private-site.git`;

    const run = cloneRepo({ fullName: "ana/private-site", url, dest, token: TOKEN, git: wrapper, env });
    const steps: CloneStep[] = [];
    for await (const step of run) steps.push(step);
    const result = await run.result;
    expect(result).toMatchObject({ ok: true, path: dest, existing: false });
    expect(readFileSync(path.join(dest, "file-0.txt"), "utf8")).toContain("ana/private-site 0");
    expect(steps[0]).toEqual({ phase: "starting", text: "Getting ready" });
    expect(steps[steps.length - 1]).toEqual({ phase: "done", text: "Done", path: dest, existing: false });
    expect(steps.some((s) => s.phase === "receiving" && /^Downloading \d+%$/.test(s.text) && typeof s.percent === "number")).toBe(true);
    expect(run.steps()).toEqual(steps);

    // The server only answers with the token, so git did get it...
    expect(fake.gitAuth).toContain(`Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`);
    // ...and it is in no argument, no file of the clone, no remote address, no step, no log.
    const args = readFileSync(seen, "utf8");
    expect(args).toContain(url);
    expect(args).not.toContain(TOKEN);
    expect(args).not.toContain("x-access-token");
    expect(cloneArgs(url, "/x").join(" ")).toContain("credential.helper=");
    expect(git(dest, "remote", "get-url", "origin").trim()).toBe(url);
    expect(readFileSync(path.join(dest, ".git", "config"), "utf8")).not.toMatch(/x-access-token|gho_/);
    expect(everything(dest)).not.toContain(TOKEN);
    expect(JSON.stringify([steps, result])).not.toContain(TOKEN);
    expect(readFileSync(askpassPath(env), "utf8")).not.toContain(TOKEN);
    expect(everything(env.INSPA_CONFIG_DIR)).not.toContain(TOKEN);
    // Nothing is left next to the project.
    expect(readdirSync(path.dirname(dest))).toEqual(["private-site"]);
  });

  it("does not hand the token to another host than the one being cloned from", () => {
    const env = cloneEnv();
    const ask = (prompt: string, vars: Record<string, string>) =>
      execFileSync(askpassPath(env), [prompt], { env: { PATH: process.env.PATH, INSPA_GIT_USER: "x-access-token", INSPA_GIT_TOKEN: TOKEN, ...vars } }).toString();
    const vars = { INSPA_GIT_ORIGIN: "https://github.com", INSPA_GIT_SCHEME: "https", INSPA_GIT_HOST: "github.com" };
    expect(ask("Username for 'https://github.com': ", vars)).toBe("x-access-token\n");
    expect(ask("Password for 'https://x-access-token@github.com': ", vars)).toBe(`${TOKEN}\n`);
    expect(ask("Password for 'https://x-access-token@evil.example': ", vars)).toBe("");
    expect(ask("Password for 'https://someone@github.com': ", vars)).toBe("");
    expect(ask("Username for 'https://github.com.evil.example': ", vars)).toBe("");
  });

  it("gives a plain-words error for a repository that needs a sign-in it does not have, and leaves nothing behind", async () => {
    const root = fresh("root");
    const dest = path.join(root, "ana", "private-site");
    for (const token of [null, fakeSecret("github-oauth", "not-the-right-one")]) {
      const result = await cloneRepo({ fullName: "ana/private-site", url: `${fake.url}/git/ana/private-site.git`, dest, token, env: cloneEnv() }).result;
      expect(result).toMatchObject({ ok: false, error: "no-access", message: CLONE_MESSAGES["no-access"] });
      expect(JSON.stringify(result)).not.toContain(fakeSecret("github-oauth", "not-the-right-one"));
    }
    expect(readdirSync(root)).toEqual([]); // not even the owner's folder
  });

  it("cancel in the middle of a clone stops git and leaves no partial folder", async () => {
    const root = fresh("root");
    mkdirSync(path.join(root, "acme")); // was there before: it stays
    const dest = path.join(root, "acme", "slow-app");
    const holding = new Promise<void>((ok) => (fake.onHold = ok));
    const run = cloneRepo({ fullName: "acme/slow-app", url: `${fake.url}/git/acme/slow-app.git`, dest, token: TOKEN, env: cloneEnv() });
    await holding; // git has asked for the objects and is waiting for them
    const partial = readdirSync(path.join(root, "acme"));
    expect(partial).toHaveLength(1);
    expect(partial[0]).toMatch(/^\.slow-app\.cloning-/);
    expect(existsSync(dest)).toBe(false);
    const pid = run.pid as number;

    const result = await run.cancel();
    expect(result).toMatchObject({ ok: false, error: "cancelled" });
    expect(run.current()).toMatchObject({ phase: "failed", error: "cancelled", message: CLONE_MESSAGES.cancelled });
    expect(readdirSync(path.join(root, "acme"))).toEqual([]);
    expect(readdirSync(root)).toEqual(["acme"]);
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("says git is missing when there is no git", async () => {
    const root = fresh("root");
    const result = await cloneRepo({ fullName: "ana/site", url: `${fake.url}/git/ana/site.git`, dest: path.join(root, "ana", "site"), token: TOKEN, git: path.join(tmp, "no-such-git"), env: cloneEnv() }).result;
    expect(result).toMatchObject({ ok: false, error: "git-missing", message: CLONE_MESSAGES["git-missing"] });
    expect(readdirSync(root)).toEqual([]);
  });

  it("says the network is the problem when nothing answers", async () => {
    const closed = createServer();
    await new Promise<void>((ok) => closed.listen(0, "127.0.0.1", ok));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((ok) => closed.close(() => ok()));
    const root = fresh("root");
    const result = await cloneRepo({ fullName: "ana/site", url: `http://127.0.0.1:${port}/git/ana/site.git`, dest: path.join(root, "ana", "site"), token: TOKEN, env: cloneEnv() }).result;
    expect(result).toMatchObject({ ok: false, error: "offline" });
    expect(readdirSync(root)).toEqual([]);
  });

  it("opens a folder that already holds the repository, uses an empty folder, and never overwrites anything else", async () => {
    const root = fresh("root");
    const dest = path.join(root, "ana", "site");
    const url = `${fake.url}/git/ana/site.git`;
    mkdirSync(dest, { recursive: true }); // empty: used
    expect(await cloneRepo({ fullName: "ana/site", url, dest, env: cloneEnv() }).result).toMatchObject({ ok: true, existing: false });
    writeFileSync(path.join(dest, "my-work.txt"), "keep me");

    const again = cloneRepo({ fullName: "ana/site", url, dest, env: cloneEnv() });
    expect(await again.result).toMatchObject({ ok: true, path: dest, existing: true });
    expect(again.pid).toBeUndefined(); // git never ran
    expect(readFileSync(path.join(dest, "my-work.txt"), "utf8")).toBe("keep me");

    const taken = path.join(root, "ana", "taken");
    mkdirSync(taken);
    writeFileSync(path.join(taken, "notes.txt"), "mine");
    expect(await cloneRepo({ fullName: "ana/taken", url, dest: taken, env: cloneEnv() }).result).toMatchObject({ ok: false, error: "folder-taken" });
    expect(readdirSync(taken)).toEqual(["notes.txt"]);
  });

  it("will not send a token in clear over a network, or in the address", async () => {
    const root = fresh("root");
    for (const url of ["http://example.com/ana/site.git", `http://x-access-token:${TOKEN}@127.0.0.1:1/ana/site.git`]) {
      const run = cloneRepo({ fullName: "ana/site", url, dest: path.join(root, "ana", "site"), token: TOKEN, env: cloneEnv() });
      expect(await run.result).toMatchObject({ ok: false, error: "failed" });
      expect(run.pid).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------- the routes

describe("the launcher routes", () => {
  const servers: LauncherServer[] = [];
  const saved = { ...process.env };
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });

  async function launcher(signedIn = true) {
    const config = fresh("config");
    const root = fresh("projects");
    Object.assign(process.env, { INSPA_CONFIG_DIR: config, INSPA_GITHUB_API: fake.api, INSPA_GITHUB_CLIENT_ID: "client", INSPA_PROJECTS_DIR: root, GIT_CONFIG_GLOBAL: GIT_ENV.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" });
    if (signedIn) writeFileSync(path.join(config, "github.json"), JSON.stringify({ token: TOKEN, login: "ana", avatarUrl: null, scopes: ["repo"], api: fake.api, createdAt: "2026-11-14T00:00:00Z" }), { mode: 0o600 });
    const server = await startLauncherServer({ port: 0 });
    servers.push(server);
    return { server, root };
  }

  /** One request; `onChunk` sees the body as it arrives. */
  function send(server: LauncherServer, method: string, pathname: string, body?: unknown, onChunk?: (text: string) => void): Promise<{ status: number; type: string; text: string }> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? "" : JSON.stringify(body);
      const headers = { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)), "x-inspa-token": server.token };
      const req = httpRequest(new URL(pathname, server.url), { method, headers }, (res) => {
        let text = "";
        res.on("data", (c: Buffer) => {
          text += c.toString();
          onChunk?.(text);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), text }));
      });
      req.on("error", reject);
      req.end(payload);
    });
  }
  const lines = (text: string) => text.trim().split("\n").map((l) => JSON.parse(l) as CloneStep);

  it("GET /api/launcher/repos lists, searches and pages, with whether each is cloned", async () => {
    fake.repos = [repo("ana/site", 3), repo("acme/slow-app", 2, { private: true }), repo("ana/private-site", 1, { private: true })];
    const { server, root } = await launcher();
    const all = await send(server, "GET", "/api/launcher/repos");
    expect(all.status).toBe(200);
    const body = JSON.parse(all.text) as { repos: Array<{ fullName: string; cloned: boolean; private: boolean }>; hasMore: boolean; root: string };
    expect(body.repos.map((r) => r.fullName)).toEqual(["ana/site", "acme/slow-app", "ana/private-site"]);
    expect(body.repos.every((r) => r.cloned === false)).toBe(true);
    expect(body).toMatchObject({ hasMore: false, root });
    const found = JSON.parse((await send(server, "GET", "/api/launcher/repos?q=SITE&perPage=1")).text) as typeof body;
    expect(found.repos.map((r) => r.fullName)).toEqual(["ana/site"]);
    expect(found.hasMore).toBe(true);
    expect(all.text + JSON.stringify(found)).not.toContain(TOKEN);
  });

  it("POST /api/launcher/clone streams NDJSON steps and the repository is then listed as cloned and opened, not cloned again", async () => {
    fake.repos = [repo("ana/private-site", 1, { private: true })];
    const { server, root } = await launcher();
    const dest = path.join(root, "ana", "private-site");
    const res = await send(server, "POST", "/api/launcher/clone", { fullName: "ana/private-site" });
    expect(res.status).toBe(200);
    expect(res.type).toContain("application/x-ndjson");
    const steps = lines(res.text);
    expect(steps[steps.length - 1]).toEqual({ phase: "done", text: "Done", path: dest, existing: false });
    expect(steps.map((s) => s.phase)).toContain("receiving");
    expect(res.text).not.toContain(TOKEN);
    expect(git(dest, "remote", "get-url", "origin").trim()).toBe(`${fake.url}/git/ana/private-site.git`);
    expect(everything(dest)).not.toContain(TOKEN);

    const list = JSON.parse((await send(server, "GET", "/api/launcher/repos")).text) as { repos: Array<{ cloned: boolean; path: string }> };
    expect(list.repos[0]).toMatchObject({ cloned: true, path: dest });
    const again = await send(server, "POST", "/api/launcher/clone", { fullName: "ana/private-site" });
    expect(lines(again.text)).toEqual([{ phase: "done", text: "Already on this computer", path: dest, existing: true }]);
  });

  it("DELETE /api/launcher/clone cancels a clone that is running and removes the partial folder", async () => {
    fake.repos = [repo("acme/slow-app", 1)];
    const { server, root } = await launcher();
    const holding = new Promise<void>((ok) => (fake.onHold = ok));
    const streaming = send(server, "POST", "/api/launcher/clone", { fullName: "acme/slow-app" });
    await holding;
    expect(readdirSync(path.join(root, "acme")).join()).toMatch(/^\.slow-app\.cloning-/);
    const cancelled = await send(server, "DELETE", "/api/launcher/clone", { fullName: "acme/slow-app" });
    expect(JSON.parse(cancelled.text)).toEqual({ cancelled: true });
    const steps = lines((await streaming).text);
    expect(steps[steps.length - 1]).toMatchObject({ phase: "failed", error: "cancelled", message: CLONE_MESSAGES.cancelled });
    expect(readdirSync(root)).toEqual([]);
    expect(JSON.parse((await send(server, "DELETE", "/api/launcher/clone", { fullName: "acme/slow-app" })).text)).toEqual({ cancelled: false });
  });

  it("closing the launcher stops a running clone", async () => {
    fake.repos = [repo("acme/slow-app", 1)];
    const { server, root } = await launcher();
    const holding = new Promise<void>((ok) => (fake.onHold = ok));
    void send(server, "POST", "/api/launcher/clone", { fullName: "acme/slow-app" }).catch(() => {});
    await holding;
    await server.close();
    expect(readdirSync(root)).toEqual([]);
  });

  it("refuses in plain words: signed out, a bad name, a folder outside, a folder in use, a repository without access", async () => {
    fake.repos = [repo("ana/site", 1)];
    const out = await launcher(false);
    for (const [method, pathname, body] of [
      ["GET", "/api/launcher/repos", undefined],
      ["POST", "/api/launcher/clone", { fullName: "ana/site" }],
    ] as const) {
      const res = await send(out.server, method, pathname, body);
      expect(res.status).toBe(401);
      expect(JSON.parse(res.text)).toEqual({ error: "signed-out", message: CLONE_MESSAGES["signed-out"] });
    }
    await out.server.close();

    const { server, root } = await launcher();
    const refused = async (body: unknown) => {
      const res = await send(server, "POST", "/api/launcher/clone", body);
      return [res.status, (JSON.parse(res.text) as { error: string }).error];
    };
    expect(await refused({ fullName: "../etc" })).toEqual([400, "bad-name"]);
    expect(await refused({})).toEqual([400, "bad-name"]);
    expect(await refused({ fullName: "ana/site", dir: "/etc/site" })).toEqual([400, "bad-folder"]);
    expect(await refused({ fullName: "ana/nope" })).toEqual([403, "no-access"]);
    mkdirSync(path.join(root, "ana", "site"), { recursive: true });
    writeFileSync(path.join(root, "ana", "site", "notes.txt"), "mine");
    expect(await refused({ fullName: "ana/site" })).toEqual([409, "folder-taken"]);
    expect(readdirSync(path.join(root, "ana", "site"))).toEqual(["notes.txt"]);
  });
});
