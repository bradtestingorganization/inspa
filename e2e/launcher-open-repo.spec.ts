// Open a repo on the launcher's home (#1472), against the real launcher (`inspa desktop`) and a fake GitHub on this
// computer: its device-flow and REST endpoints, and real bare repositories served over http by git's own
// `http-backend` (the fixture of packages/cli/src/launcher/clone.test.ts). Nothing here reaches the network.
//   - Open a repo shows the code with Copy code and Open GitHub, and waits until the code is "entered" on the fake
//   - the list shows what the account can read; a private and an organisation repo look like the others; search narrows it
//   - Cancel in the middle of a download returns to the list and leaves no folder
//   - picking a project from the keyboard downloads it into the projects folder and lands in the set-up steps
//   - the token is in no reply and not in the page, and the code is gone from the page once signed in
//   - with no client id, the screen says GitHub sign-in is not set up and Open a folder is still there
// Each test starts its own launcher (launcher-helpers.ts) with its own config folder and projects folder.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";
import { fakeSecret } from "./test-secrets.ts";

const TOKEN = fakeSecret("github-oauth", `${"e2eOpenRepo".repeat(2)}0123456789`);
const USER_CODE = "E2E7-K4QD";
const DEVICE_CODE = "e2e-device-code-5f1c";
const REPOS = [
  { full_name: "ana/site", private: false, pushed_at: "2026-11-10T00:00:00Z", description: "The marketing site" },
  { full_name: "ana/private-notes", private: true, pushed_at: "2026-11-09T00:00:00Z", description: null },
  { full_name: "acme/handbook", private: false, pushed_at: "2026-11-08T00:00:00Z", description: null },
  { full_name: "acme/slow-archive", private: false, pushed_at: "2026-11-07T00:00:00Z", description: null },
];

// ---------------------------------------------------------------- the fake GitHub

interface FakeGithub {
  url: string;
  /** The designer typed the code on "GitHub". */
  entered: boolean;
  /** Downloads of a repository with "slow" in its name wait here until released. */
  held: Array<() => void>;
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
async function startFakeGithub(dir: string): Promise<FakeGithub> {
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
    // An example env file and no package.json: once cloned, the first set-up step it needs is the env step, which waits.
    writeFileSync(join(work, ".env.example"), "# The key the map uses\nVITE_MAP_TOKEN=\n");
    writeFileSync(join(work, "README.md"), `# ${full_name}\n`);
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "first", "--no-gpg-sign");
    const bare = join(gitRoot, `${full_name}.git`);
    mkdirSync(dirname(bare), { recursive: true });
    git(work, "clone", "-q", "--bare", work, bare);
  }

  const fake: FakeGithub = { url: "", entered: false, held: [], close: async () => {} };
  const row = (r: (typeof REPOS)[number]) => ({ ...r, default_branch: "main", clone_url: `${fake.url}/git/${r.full_name}.git` });
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", fake.url);
    if (url.pathname.startsWith("/git/")) return serveGit(gitRoot, gitEnv, fake, req, res, url);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    req.resume();
    if (req.method === "POST" && url.pathname === "/api/login/device/code") {
      return send(200, { device_code: DEVICE_CODE, user_code: USER_CODE, verification_uri: `${fake.url}/login/device`, expires_in: 900, interval: 1 });
    }
    if (req.method === "POST" && url.pathname === "/api/login/oauth/access_token") {
      return send(200, fake.entered ? { access_token: TOKEN, token_type: "bearer", scope: "repo" } : { error: "authorization_pending" });
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: "Bad credentials" });
    if (url.pathname === "/api/user") return send(200, { login: "ana", avatar_url: null });
    if (url.pathname === "/api/user/repos") {
      const size = Number(url.searchParams.get("per_page") ?? 30);
      const page = Number(url.searchParams.get("page") ?? 1);
      const sorted = [...REPOS].sort((a, b) => b.pushed_at.localeCompare(a.pushed_at));
      return send(200, sorted.slice((page - 1) * size, page * size).map(row));
    }
    const one = /^\/api\/repos\/([^/]+\/[^/]+)$/.exec(url.pathname)?.[1];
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

// ---------------------------------------------------------------- the tests

let launcher: E2eLauncher | undefined;
let fake: FakeGithub | undefined;
let scratch = "";

test.afterEach(async () => {
  for (const release of fake?.held ?? []) release();
  await launcher?.close();
  await fake?.close();
  if (scratch) await removeDir(scratch);
  launcher = undefined;
  fake = undefined;
  scratch = "";
});

test("sign in with a code, search, cancel one download, then clone a private repo from the keyboard into the set-up steps", async ({ page, context }) => {
  test.setTimeout(240_000);
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "inspa-open-repo-e2e-")));
  const projects = join(scratch, "Inspa");
  mkdirSync(projects);
  fake = await startFakeGithub(scratch);
  launcher = await startLauncher({ env: { INSPA_GITHUB_CLIENT_ID: "e2e-client-id", INSPA_GITHUB_API: `${fake.url}/api`, INSPA_PROJECTS_DIR: projects } });
  const origin = new URL(launcher.url).origin;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });

  // Every reply of the launcher's routes, to look for the token afterwards.
  const replies: Array<Promise<string>> = [];
  page.on("response", (res) => {
    const to = new URL(res.url());
    if (to.origin === origin && to.pathname.startsWith("/api/")) replies.push(res.text().catch(() => ""));
  });

  await page.goto(launcher.url);
  const screen = page.getByTestId("open-repo");
  await expect(page.getByLabel("Folder path")).toBeVisible(); // open a folder is still there, above

  // Signed out: Open a repo shows the code, Copy code and Open GitHub, and waits.
  await screen.getByRole("button", { name: "Open a repo" }).click();
  await expect(screen.getByTestId("open-repo-code")).toHaveText(USER_CODE);
  await expect(screen.getByRole("link", { name: "Open GitHub" })).toHaveAttribute("href", `${fake.url}/login/device`);
  await expect(screen.getByTestId("open-repo-link")).toHaveText(`${fake.url}/login/device`);
  await screen.getByRole("button", { name: "Copy code" }).click();
  await expect(screen.getByText("Copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(USER_CODE);
  await expect(screen.getByTestId("open-repo-waiting")).toContainText("Waiting for you to enter the code");

  // The code is entered on GitHub: the list replaces the code, and the code is nowhere in the page.
  fake.entered = true;
  const options = screen.getByRole("option");
  await expect(options).toHaveCount(REPOS.length, { timeout: 30_000 });
  await expect(screen.getByTestId("open-repo-account")).toContainText("ana");
  await expect(page.locator("body")).not.toContainText(USER_CODE);
  const search = screen.getByRole("combobox", { name: "Search your projects on GitHub" });
  await expect(search).toBeFocused();

  // Most recently pushed first; a private repo and an organisation's repo are rows like any other.
  await expect(options.nth(0)).toContainText("ana/site");
  await expect(options.nth(0)).toContainText("The marketing site");
  const looks = await options.evaluateAll((rows) => rows.map((row) => ({ cls: row.className, text: row.textContent ?? "", children: row.childElementCount })));
  expect(new Set(looks.map((l) => l.cls)).size).toBe(1);
  expect(new Set(looks.filter((l) => !l.text.includes("The marketing site")).map((l) => l.children)).size).toBe(1);
  expect(looks.filter((l) => /\bprivate\b(?!-notes)|organi[sz]ation/i.test(l.text))).toEqual([]);

  // Search narrows the list.
  await search.fill("acme");
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toContainText("acme/handbook");

  // Cancel in the middle of a download: back to the list, and no folder is left.
  await search.fill("slow");
  await expect(options).toHaveCount(1);
  await search.press("Enter");
  await expect(screen.getByRole("heading", { name: "Downloading acme/slow-archive" })).toBeVisible();
  await expect(screen.getByTestId("open-repo-progress")).toBeVisible();
  await expect.poll(() => fake!.held.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect(screen.getByTestId("open-repo-note")).toHaveText("The download was stopped. Nothing was kept.", { timeout: 30_000 });
  await expect(search).toBeFocused();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(existsSync(join(projects, "acme", "slow-archive"))).toBe(false);

  // Pick the private repo from the keyboard: it is downloaded with the sign-in's token, then the set-up steps take over.
  await search.fill("ana");
  await expect(options).toHaveCount(2);
  await search.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(options.nth(1)).toContainText("ana/private-notes");
  await search.press("Enter");
  const dest = join(projects, "ana", "private-notes");
  const setup = page.getByTestId("launcher-setup");
  await expect(setup).toBeVisible({ timeout: 60_000 });
  await expect(setup).toContainText(dest);
  await expect(setup.getByRole("heading", { name: "This project needs a few settings" })).toBeVisible({ timeout: 30_000 });
  await expect(setup).toContainText("VITE_MAP_TOKEN");
  expect(existsSync(join(dest, ".git"))).toBe(true);
  expect(existsSync(join(dest, ".env.example"))).toBe(true);

  // Back on the home, the project is marked as on this computer, and picking it again opens it without a download.
  await setup.getByRole("button", { name: "Cancel" }).click();
  await expect(options.filter({ hasText: "ana/private-notes" })).toContainText("On this computer");
  await options.filter({ hasText: "ana/private-notes" }).click();
  await expect(setup.getByRole("heading", { name: "This project needs a few settings" })).toBeVisible({ timeout: 30_000 });

  // Nothing sensitive reached the page: not the token, not the code GitHub's servers use.
  for (const body of await Promise.all(replies)) {
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain(DEVICE_CODE);
  }
  const html = await page.content();
  expect(html).not.toContain(TOKEN);
  expect(html).not.toContain(USER_CODE);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).toBe("[{},{}]");
});

test("with no GitHub client id, the screen says sign-in is not set up and Open a folder is still offered", async ({ page }) => {
  test.setTimeout(120_000);
  launcher = await startLauncher({ env: { INSPA_GITHUB_CLIENT_ID: undefined } });
  await page.goto(launcher.url);
  const screen = page.getByTestId("open-repo");
  await expect(screen.getByTestId("open-repo-unavailable")).toContainText("GitHub sign-in is not set up in this build of Inspa.");
  await expect(screen.getByTestId("open-repo-unavailable")).toContainText("You can still open a folder");
  await expect(screen.getByRole("button", { name: "Open a repo" })).toHaveCount(0);
  await expect(screen.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByLabel("Folder path")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open a folder" })).toBeEnabled();
});
