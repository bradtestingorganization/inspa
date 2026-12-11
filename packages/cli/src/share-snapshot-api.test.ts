/**
 * The share-link snapshot routes (#445, FR-17) behind the real server and its guard. GitHub is a fake `get`, the push
 * goes to a local bare remote, and the build is a stand-in except where noted: nothing here reaches GitHub.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Fixture,
  type GitHubGet,
  type GitHubPost,
  publishSnapshot,
  type PublishSnapshotOptions,
  type PublishSnapshotResult,
  serializeFixturesFile,
  SnapshotBuildError,
} from "@inspa/core";
import {
  shareSnapshotPublishCommand,
  shareSnapshotSupportCommand,
} from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "./server.js";
import {
  createGithubPost,
  createShareSnapshotApi,
  type OptionShotSpec,
  optionShotSpec,
  SHARE_STATE_FILE,
  shootDrafts,
  type ShareSnapshotApiOptions,
  snapshotGitEnv,
} from "./share-snapshot-api.js";

const fakeUi = fileURLToPath(
  new URL("../test/fixtures/fake-ui/", import.meta.url),
);
const GITHUB_REMOTE = "https://github.com/acme/ledgerly.git";
const frames = [
  { name: "Invoices · Data", route: "/invoices" },
  { name: "Invoices · Empty", route: "/invoices", search: "?state=empty" },
];

let dirs: string[];
let root: string;
let server: InspaServer | undefined;

const tmp = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  dirs = [];
  root = tmp("inspa-share-api-");
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function start(
  opts: Omit<ShareSnapshotApiOptions, "root">,
): Promise<InspaServer> {
  const api = createShareSnapshotApi({
    root,
    env: { INSPA_CONFIG_DIR: tmp("inspa-share-config-") },
    token: () => null,
    ...opts,
  });
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://x/",
    port: 0,
    projectRoot: root,
    api,
  });
  return server;
}

const url = () => new URL("/api/share/snapshot", server!.url).href;
const support = () =>
  fetch(url(), { headers: { "x-inspa-token": server!.token } });
const share = (body: unknown) =>
  fetch(url(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-inspa-token": server!.token,
    },
    body: JSON.stringify(body),
  });

/** A fake GitHub: a public repo on Free, with Pages as given (null = off). */
function fakeGitHub(
  pages: null | { branch: string; path: string },
  calls: string[] = [],
): GitHubGet {
  return async (p) => {
    calls.push(p);
    if (p === "/repos/acme/ledgerly")
      return {
        status: 200,
        body: { private: false, owner: { login: "acme", type: "User" } },
      };
    if (p === "/repos/acme/ledgerly/pages")
      return pages
        ? {
            status: 200,
            body: {
              build_type: "legacy",
              source: pages,
              html_url: "https://acme.github.io/ledgerly/",
            },
          }
        : { status: 404, body: {} };
    if (p === "/user")
      return { status: 200, body: { login: "acme", plan: { name: "free" } } };
    return { status: 404, body: {} };
  };
}
const PAGES_ON = { branch: "inspa-pages", path: "/" };

/** The designer accepted the public notice earlier. */
function acknowledge(): void {
  mkdirSync(path.join(root, ".inspa"), { recursive: true });
  writeFileSync(
    path.join(root, SHARE_STATE_FILE),
    JSON.stringify({ pagesPublicAcknowledged: true }),
  );
}

const fixture = (from: string, urlPattern: string): Fixture => ({
  method: "GET",
  urlPattern,
  status: 200,
  headers: { "content-type": "application/json" },
  body: [{ id: 1 }],
  recordedAt: "2026-11-29T00:00:00.000Z",
  from,
});

describe("GET /api/share/snapshot", () => {
  it("says plainly when there is no remote, or it isn't on GitHub, and offers Live and Private", async () => {
    let remote: string | null = null;
    await start({ remoteUrl: async () => remote, get: fakeGitHub(PAGES_ON) });
    let body = shareSnapshotSupportCommand.response.parse(
      await (await support()).json(),
    );
    expect(body).toMatchObject({
      support: {
        ok: false,
        reason: "no-remote",
        fallbacks: ["live", "private"],
      },
      publicAcknowledged: false,
      repo: null,
      githubSignedIn: false,
    });
    if (body.support.ok) throw new Error("expected no support");
    expect(body.support.message).toMatch(/no git remote named origin/);
    expect(body.publicNotice).toMatch(/public to anyone with the link/);

    remote = "https://gitlab.com/acme/ledgerly.git";
    body = shareSnapshotSupportCommand.response.parse(
      await (await support()).json(),
    );
    expect(body.support).toMatchObject({
      ok: false,
      reason: "not-github",
      fallbacks: ["live", "private"],
    });
  });

  it("asks GitHub: Pages off comes with the steps to turn it on; serving inspa-pages is ok", async () => {
    let pages: null | { branch: string; path: string } = null;
    const calls: string[] = [];
    const get: GitHubGet = (p) => fakeGitHub(pages, calls)(p);
    await start({ remoteUrl: async () => GITHUB_REMOTE, get });
    let body = shareSnapshotSupportCommand.response.parse(
      await (await support()).json(),
    );
    expect(body.repo).toEqual({ owner: "acme", repo: "ledgerly" });
    expect(body.support).toMatchObject({
      ok: false,
      reason: "pages-off",
      canPublish: true,
    });
    if (body.support.ok) throw new Error("expected pages-off");
    expect(body.support.steps?.[1]).toContain(
      "https://github.com/acme/ledgerly/settings/pages",
    );
    expect(calls).toContain("/repos/acme/ledgerly/pages");

    pages = { branch: "gh-pages", path: "/docs" };
    body = shareSnapshotSupportCommand.response.parse(
      await (await support()).json(),
    );
    expect(body.support).toMatchObject({ ok: false, reason: "other-source" });

    pages = PAGES_ON;
    body = shareSnapshotSupportCommand.response.parse(
      await (await support()).json(),
    );
    expect(body.support).toEqual({
      ok: true,
      siteUrl: "https://acme.github.io/ledgerly/",
    });
  });

  it("a GitHub that can't be reached is a lookup failure with the fallbacks, not an error", async () => {
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const body = shareSnapshotSupportCommand.response.parse(
      await (await support()).json(),
    );
    expect(body.support).toMatchObject({
      ok: false,
      reason: "lookup-failed",
      fallbacks: ["live", "private"],
    });
    if (body.support.ok) throw new Error("expected a lookup failure");
    expect(body.support.message).toMatch(
      /^Can't reach GitHub\. Signing in with GitHub may let inspa see it\. Share a Live link/,
    );
  });
});

describe("POST /api/share/snapshot", () => {
  it("refuses a body the schema refuses, without quoting it", async () => {
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(PAGES_ON),
    });
    const res = await share({
      title: "Ledgerly",
      frames: [{ name: "x", route: "//evil.test/secret-route-name" }],
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      ok: false,
      reason: "invalid-request",
    });
    expect(text).not.toContain("secret-route-name");
  });

  it("asks for the public notice first and asks GitHub nothing; once accepted it is remembered", async () => {
    const calls: string[] = [];
    const published: PublishSnapshotOptions[] = [];
    // Pages is off, so the accepted publish really pushes: a stand-in build, to a local bare remote.
    const remote = path.join(tmp("inspa-share-remote-"), "r.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
    const build = async (outDir: string) => {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(
        path.join(outDir, "index.html"),
        "<!doctype html><html><head></head><body>Ledgerly</body></html>",
      );
    };
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(null, calls),
      publish: (o) => (
        published.push(o),
        publishSnapshot({ ...o, remote, build, env: new Map() })
      ),
    });
    let res = await share({ title: "Ledgerly", frames });
    expect(res.status).toBe(200);
    let body = shareSnapshotPublishCommand.response.parse(await res.json());
    expect(body).toMatchObject({ ok: false, reason: "public-unacknowledged" });
    expect(calls).toEqual([]);
    expect(existsSync(path.join(root, SHARE_STATE_FILE))).toBe(false);

    // Accepted now: remembered. Pages is off, which doesn't block: GitHub's branch picker lists only branches that
    // exist, so this first snapshot creates inspa-pages and the reply says what the admin does next.
    res = await share({ title: "Ledgerly", frames, publicAcknowledged: true });
    body = shareSnapshotPublishCommand.response.parse(await res.json());
    if (!body.ok) throw new Error(`expected a publish: ${body.message}`);
    expect(body).toMatchObject({ ok: true, url: null, branch: "inspa-pages" });
    expect(body.pagesSetup?.url).toBe(
      `https://acme.github.io/ledgerly/s/${body.id}/`,
    );
    expect(body.pagesSetup?.message).toMatch(
      /link works once a repo admin turns it on for "inspa-pages"/,
    );
    expect(body.pagesSetup?.steps[0]).toContain(
      "https://github.com/acme/ledgerly/settings/pages",
    );
    expect(body.pagesSetup?.steps.at(-1)).toContain(
      'Set Branch to "inspa-pages"',
    );
    expect(
      execFileSync("git", ["ls-tree", "-r", "--name-only", "inspa-pages"], {
        cwd: remote,
        encoding: "utf8",
      }),
    ).toContain(`s/${body.id}/index.html`);
    expect(published).toHaveLength(2);
    expect(published[1]).toMatchObject({
      support: { ok: false, reason: "pages-off", canPublish: true },
    });
    expect(
      JSON.parse(readFileSync(path.join(root, SHARE_STATE_FILE), "utf8")),
    ).toEqual({ pagesPublicAcknowledged: true });
    expect(
      shareSnapshotSupportCommand.response.parse(await (await support()).json())
        .publicAcknowledged,
    ).toBe(true);
  });

  it("publishes with origin, synthetic fixtures only, and the sign-in for git on an https GitHub remote", async () => {
    mkdirSync(path.join(root, "inspa", "fixtures"), { recursive: true });
    writeFileSync(
      path.join(root, "inspa", "fixtures", "default.json"),
      serializeFixturesFile("default", [
        fixture("synthetic:sample invoices", "/api/invoices"),
        fixture("https://api.ledgerly.test", "/api/customers"),
      ]),
    );
    acknowledge();
    const token = ["test", "token", "value"].join("-");
    let seen: PublishSnapshotOptions | undefined;
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(PAGES_ON),
      token: () => token,
      publish: async (o): Promise<PublishSnapshotResult> => {
        seen = o;
        return {
          ok: true,
          id: "abcdabcdabcdabcdabcd",
          url: "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/",
          files: 4,
          bytes: 10,
          ms: 5,
          commit: "c0ffee",
          branch: "inspa-pages",
          pruned: [],
          siteBytes: 10,
        };
      },
    });
    const res = await share({ title: "Ledgerly invoices", frames });
    const body = shareSnapshotPublishCommand.response.parse(await res.json());
    expect(body).toMatchObject({
      ok: true,
      url: "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/",
      fixturesLeftOut: 1,
    });
    expect(seen).toMatchObject({
      root,
      remote: "origin",
      title: "Ledgerly invoices",
      frames,
      publicAcknowledged: true,
      support: { ok: true },
    });
    // The repo goes along: a Next export needs the site's address before it builds (#445).
    expect(seen!.repo).toEqual({ owner: "acme", repo: "ledgerly" });
    expect(seen!.fixtures!.map((f) => f.urlPattern)).toEqual(["/api/invoices"]);
    expect(seen!.gitEnv).toMatchObject({
      INSPA_GIT_HOST: "github.com",
      INSPA_GIT_USER: "x-access-token",
      INSPA_GIT_TOKEN: token,
    });
    expect(seen!.gitEnv!.GIT_ASKPASS).toBeTruthy();
  });

  it("one publish at a time; a failed build is a 422 with the token blanked", async () => {
    acknowledge();
    const token = ["test", "token", "value"].join("-");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const publishing = new Promise<void>((r) => (started = r));
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(PAGES_ON),
      token: () => token,
      publish: async () => {
        started();
        await gate;
        throw new SnapshotBuildError(
          `The app's build failed:\nfetch https://x-access-token:${token}@github.com failed`,
        );
      },
    });
    const first = share({ title: "Ledgerly", frames });
    await publishing;
    const second = await share({ title: "Ledgerly", frames });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ ok: false, reason: "busy" });
    release();
    const res = await first;
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      ok: false,
      reason: "build-failed",
    });
    expect(text).not.toContain(token);
    expect(text).toContain("***");
  });

  it(
    "end to end with core: a snapshot lands on inspa-pages in the remote, and the project is untouched",
    { timeout: 60_000 },
    async () => {
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, {
          cwd,
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "t",
            GIT_AUTHOR_EMAIL: "t@t",
            GIT_COMMITTER_NAME: "t",
            GIT_COMMITTER_EMAIL: "t@t",
          },
        }).trim();
      const bare = path.join(tmp("inspa-share-remote-"), "ledgerly.git");
      git(root, "init", "-q", "-b", "main");
      writeFileSync(path.join(root, "README.md"), "ledgerly\n");
      writeFileSync(path.join(root, ".gitignore"), ".inspa/\n");
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
      git(root, "init", "-q", "--bare", bare);
      git(root, "remote", "add", "origin", bare);
      const build = async (outDir: string) => {
        mkdirSync(path.join(outDir, "assets"), { recursive: true });
        writeFileSync(
          path.join(outDir, "index.html"),
          '<!doctype html><html><head><script src="./assets/app.js"></script></head><body></body></html>',
        );
        writeFileSync(
          path.join(outDir, "assets", "app.js"),
          'document.body.textContent="Northwind Traders";',
        );
      };
      // The GitHub side is faked by the remote URL the route asks GitHub about; the push goes to the real `origin`.
      await start({
        remoteUrl: async () => GITHUB_REMOTE,
        get: fakeGitHub(PAGES_ON),
        publish: (o) => publishSnapshot({ ...o, build, env: new Map() }),
      });
      const res = await share({
        title: "Ledgerly invoices",
        frames,
        publicAcknowledged: true,
      });
      const body = shareSnapshotPublishCommand.response.parse(await res.json());
      if (!body.ok) throw new Error(body.message);
      expect(body.url).toBe(`https://acme.github.io/ledgerly/s/${body.id}/`);
      expect(body.fixturesLeftOut).toBe(0);
      const files = git(
        bare,
        "ls-tree",
        "-r",
        "--name-only",
        "inspa-pages",
      ).split("\n");
      expect(files).toEqual(
        expect.arrayContaining([
          ".nojekyll",
          `s/${body.id}/index.html`,
          `s/${body.id}/snapshot.json`,
          `s/${body.id}/app/index.html`,
          `s/${body.id}/app/assets/app.js`,
        ]),
      );
      expect(git(root, "status", "--porcelain")).toBe("");
      expect(git(root, "branch", "--list")).toBe("* main");
    },
  );
});

describe("options in a snapshot (#633)", () => {
  const ok: PublishSnapshotResult = {
    ok: true,
    id: "abcdabcdabcdabcdabcd",
    url: "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/",
    files: 4,
    bytes: 10,
    ms: 5,
    commit: "c0ffee",
    branch: "inspa-pages",
    pruned: [],
    siteBytes: 10,
  };
  const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, n]);
  const openSet = [
    { id: "dense-a", name: "Option A · Denser rows" },
    { id: "dense-b", name: "Option B" },
    { id: "dense-c", name: "Option C" },
  ];

  async function publishWith(
    body: Record<string, unknown>,
    shoot: (id: string, shot: OptionShotSpec) => Promise<Buffer>,
  ) {
    acknowledge();
    let seen: PublishSnapshotOptions | undefined;
    const shot: [string, OptionShotSpec][] = [];
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(PAGES_ON),
      options: () => openSet,
      shootOption: (id, spec) => (shot.push([id, spec]), shoot(id, spec)),
      publish: async (o) => ((seen = o), ok),
    });
    const res = await share({ title: "Ledgerly invoices", frames, ...body });
    return {
      body: shareSnapshotPublishCommand.response.parse(await res.json()),
      seen: seen!,
      shot,
    };
  }

  it("shoots each option of the open set at the first frame's route and size; a failed shot is left out and counted", async () => {
    const { body, seen, shot } = await publishWith({}, async (id) => {
      if (id === "dense-b") throw new Error("404");
      return png(id === "dense-a" ? 1 : 3);
    });
    expect(shot).toEqual(
      openSet.map((o) => [
        o.id,
        { route: "/invoices", width: 1280, height: 800 },
      ]),
    );
    expect(seen.options).toEqual([
      {
        id: "dense-a",
        name: "Option A · Denser rows",
        png: png(1),
        width: 1280,
        height: 800,
      },
      {
        id: "dense-c",
        name: "Option C",
        png: png(3),
        width: 1280,
        height: 800,
      },
    ]);
    expect(body).toMatchObject({ ok: true, options: 2, optionsLeftOut: 1 });
  });

  it("options: false leaves them out and shoots nothing", async () => {
    const { body, seen, shot } = await publishWith(
      { options: false },
      async () => png(1),
    );
    expect(shot).toEqual([]);
    expect(seen.options).toBeUndefined();
    expect(body.ok && body.options).toBeUndefined();
  });

  it("no option set open: nothing is shot", async () => {
    acknowledge();
    let seen: PublishSnapshotOptions | undefined;
    let shots = 0;
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(PAGES_ON),
      options: () => [],
      shootOption: async () => (shots++, png(1)),
      publish: async (o) => ((seen = o), ok),
    });
    const body = shareSnapshotPublishCommand.response.parse(
      await (await share({ title: "T", frames })).json(),
    );
    expect(body.ok).toBe(true);
    expect(shots).toBe(0);
    expect(seen!.options).toBeUndefined();
  });

  it("optionShotSpec keeps the shot inside what the shot endpoint takes", () => {
    expect(optionShotSpec({ route: "/x", width: 390, height: 844 })).toEqual({
      route: "/x",
      width: 390,
      height: 844,
    });
    expect(optionShotSpec({ route: "/x", width: 1, height: 9000 })).toEqual({
      route: "/x",
      width: 100,
      height: 4000,
    });
    expect(optionShotSpec({ route: "/" })).toEqual({
      route: "/",
      width: 1280,
      height: 800,
    });
  });

  it(
    "end to end with core: the option pictures land on inspa-pages next to the app",
    { timeout: 60_000 },
    async () => {
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, {
          cwd,
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "t",
            GIT_AUTHOR_EMAIL: "t@t",
            GIT_COMMITTER_NAME: "t",
            GIT_COMMITTER_EMAIL: "t@t",
          },
        }).trim();
      const bare = path.join(tmp("inspa-share-remote-"), "ledgerly.git");
      git(root, "init", "-q", "-b", "main");
      writeFileSync(path.join(root, "README.md"), "ledgerly\n");
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
      git(root, "init", "-q", "--bare", bare);
      git(root, "remote", "add", "origin", bare);
      const build = async (outDir: string) => {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(
          path.join(outDir, "index.html"),
          "<!doctype html><html><head></head><body></body></html>",
        );
      };
      await start({
        remoteUrl: async () => GITHUB_REMOTE,
        get: fakeGitHub(PAGES_ON),
        options: () => openSet.slice(0, 2),
        shootOption: async (id) => png(id.length),
        publish: (o) => publishSnapshot({ ...o, build, env: new Map() }),
      });
      const body = shareSnapshotPublishCommand.response.parse(
        await (
          await share({ title: "T", frames, publicAcknowledged: true })
        ).json(),
      );
      if (!body.ok) throw new Error(body.message);
      const files = git(
        bare,
        "ls-tree",
        "-r",
        "--name-only",
        "inspa-pages",
      ).split("\n");
      expect(files).toEqual(
        expect.arrayContaining([
          `s/${body.id}/options/dense-a.png`,
          `s/${body.id}/options/dense-b.png`,
        ]),
      );
      const viewer = git(bare, "show", `inspa-pages:s/${body.id}/index.html`);
      expect(viewer).toContain('<img src="options/dense-a.png"');
      expect(viewer).toContain("Option A · Denser rows");
    },
  );
});

describe("draft frames in a snapshot (DX-3, #1197)", () => {
  const ok: PublishSnapshotResult = {
    ok: true,
    id: "abcdabcdabcdabcdabcd",
    url: "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/",
    files: 4,
    bytes: 10,
    ms: 5,
    commit: "c0ffee",
    branch: "inspa-pages",
    pruned: [],
    siteBytes: 10,
  };
  const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, n]);
  const exploreSet = ["a", "b", "c"].map((t) => ({
    id: `explore-dense-${t}`,
    name: `Option ${t.toUpperCase()}`,
    route: `/__inspa/component?name=Dense${t.toUpperCase()}&file=x&single=1`,
    width: 640,
    height: 480,
  }));

  async function publishWith(
    body: Record<string, unknown>,
    shootDraft?: (shot: OptionShotSpec) => Promise<Buffer>,
  ) {
    acknowledge();
    let seen: PublishSnapshotOptions | undefined;
    const shot: OptionShotSpec[] = [];
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(PAGES_ON),
      ...(shootDraft
        ? {
            shootDraft: (spec: OptionShotSpec) => (
              shot.push(spec),
              shootDraft(spec)
            ),
          }
        : {}),
      publish: async (o) => ((seen = o), ok),
    });
    const res = await share({ title: "Crit", frames: [], ...body });
    return { res, seen, shot };
  }

  it("an explore set of three alone: each draft is shot at its own harness page and size, in order", async () => {
    const { res, seen, shot } = await publishWith(
      { drafts: exploreSet },
      async (s) => png(s.route.length),
    );
    const body = shareSnapshotPublishCommand.response.parse(await res.json());
    expect(body).toMatchObject({ ok: true, drafts: 3, draftsLeftOut: 0 });
    expect(shot).toEqual(
      exploreSet.map((d) => ({ route: d.route, width: 640, height: 480 })),
    );
    expect(seen!.frames).toEqual([]);
    expect(seen!.drafts).toEqual(
      exploreSet.map((d) => ({
        id: d.id,
        name: d.name,
        png: png(d.route.length),
        width: 640,
        height: 480,
      })),
    );
  });

  it("a draft whose shot fails is left out and counted; routed frames still publish when every draft fails", async () => {
    const one = await publishWith({ drafts: exploreSet }, async (s) => {
      if (s.route.includes("DenseB")) throw new Error("404");
      return png(1);
    });
    expect(
      shareSnapshotPublishCommand.response.parse(await one.res.json()),
    ).toMatchObject({ ok: true, drafts: 2, draftsLeftOut: 1 });
    expect(one.seen!.drafts!.map((d) => d.id)).toEqual([
      "explore-dense-a",
      "explore-dense-c",
    ]);
  });

  it("drafts alone with no picture at all are refused before anything is built", async () => {
    const { res, seen } = await publishWith(
      { drafts: exploreSet },
      async () => {
        throw new Error("app down");
      },
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as { reason: string; error: string };
    expect(body.reason).toBe("refused");
    expect(body.error).not.toMatch(/GitHub|Pages|branch|commit|repo|push/i);
    expect(seen).toBeUndefined();
  });

  it("the schema takes only a draft's harness page on the app, and a draft id that can't leave its folder", async () => {
    for (const bad of [
      { ...exploreSet[0], route: "/invoices" },
      { ...exploreSet[0], route: "//evil.example/__inspa/proto/x" },
      { ...exploreSet[0], route: "/__inspa/proto/../../etc" },
      { ...exploreSet[0], id: "explore:a" },
    ]) {
      const { res, seen } = await publishWith({ drafts: [bad] }, async () =>
        png(1),
      );
      expect(res.status).toBe(400);
      expect(seen).toBeUndefined();
    }
    const none = await publishWith({}, async () => png(1));
    expect(none.res.status).toBe(400);
  });

  it("shootDrafts with no shooter leaves every draft out, counted", async () => {
    expect(await shootDrafts(exploreSet, undefined)).toEqual({
      shots: [],
      leftOut: 3,
    });
  });

  it(
    "end to end with core: an explore set lands on inspa-pages as lo-fi pictures side by side",
    { timeout: 60_000 },
    async () => {
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, {
          cwd,
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "t",
            GIT_AUTHOR_EMAIL: "t@t",
            GIT_COMMITTER_NAME: "t",
            GIT_COMMITTER_EMAIL: "t@t",
          },
        }).trim();
      const bare = path.join(tmp("inspa-share-remote-"), "ledgerly.git");
      git(root, "init", "-q", "-b", "main");
      writeFileSync(path.join(root, "README.md"), "ledgerly\n");
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
      git(root, "init", "-q", "--bare", bare);
      git(root, "remote", "add", "origin", bare);
      const build = async (outDir: string) => {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(
          path.join(outDir, "index.html"),
          "<!doctype html><html><head></head><body></body></html>",
        );
      };
      await start({
        remoteUrl: async () => GITHUB_REMOTE,
        get: fakeGitHub(PAGES_ON),
        shootDraft: async (s) => png(s.width % 255),
        publish: (o) => publishSnapshot({ ...o, build, env: new Map() }),
      });
      const res = await share({
        title: "Crit",
        frames: [],
        drafts: exploreSet,
        publicAcknowledged: true,
      });
      const body = shareSnapshotPublishCommand.response.parse(await res.json());
      if (!body.ok) throw new Error(body.message);
      const files = git(
        bare,
        "ls-tree",
        "-r",
        "--name-only",
        "inspa-pages",
      ).split("\n");
      expect(files).toEqual(
        expect.arrayContaining(
          exploreSet.map((d) => `s/${body.id}/drafts/${d.id}.png`),
        ),
      );
      const viewer = git(bare, "show", `inspa-pages:s/${body.id}/index.html`);
      expect(viewer.match(/<figure class="lofi"/g)).toHaveLength(3);
      expect(viewer).toContain('<img src="drafts/explore-dense-b.png"');
      // Only the remembered notice is written; the branch is untouched.
      expect(git(root, "status", "--porcelain")).toBe("?? .inspa/");
      expect(git(root, "branch", "--list")).toBe("* main");
    },
  );
});

describe("turning Pages on after the first snapshot (#445)", () => {
  const token = ["test", "token", "value"].join("-");
  /** What core answers when Pages was off: pushed to inspa-pages, no link yet, the admin's steps. */
  const pushedWithPagesOff = async (
    o: PublishSnapshotOptions,
  ): Promise<PublishSnapshotResult> => ({
    ok: true,
    id: "abcdabcdabcdabcdabcd",
    url: null,
    files: 4,
    bytes: 10,
    ms: 5,
    commit: "c0ffee",
    branch: "inspa-pages",
    pruned: [],
    siteBytes: 10,
    ...(o.support && !o.support.ok
      ? {
          pagesSetup: {
            message: "turn it on",
            steps: o.support.steps ?? [],
            url: "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/",
          },
        }
      : {}),
  });

  it("signed in: inspa turns Pages on for inspa-pages and the reply has the link", async () => {
    acknowledge();
    const posts: [string, unknown][] = [];
    const post: GitHubPost = async (p, b) => (
      posts.push([p, b]),
      { status: 201, body: { html_url: "https://acme.github.io/ledgerly/" } }
    );
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(null),
      post,
      token: () => token,
      publish: pushedWithPagesOff,
    });
    const body = shareSnapshotPublishCommand.response.parse(
      await (await share({ title: "Ledgerly", frames })).json(),
    );
    if (!body.ok) throw new Error(body.message);
    expect(body.url).toBe(
      "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/",
    );
    expect(body.pagesSetup).toBeUndefined();
    expect(posts).toEqual([
      [
        "/repos/acme/ledgerly/pages",
        { build_type: "legacy", source: { branch: "inspa-pages", path: "/" } },
      ],
    ]);
  });

  it("GitHub says no (not an admin, a plan that can't serve it): the reply keeps the admin's steps", async () => {
    acknowledge();
    for (const status of [403, 422]) {
      const post: GitHubPost = async () => ({
        status,
        body: { message: "Resource not accessible by integration" },
      });
      await start({
        remoteUrl: async () => GITHUB_REMOTE,
        get: fakeGitHub(null),
        post,
        token: () => token,
        publish: pushedWithPagesOff,
      });
      const body = shareSnapshotPublishCommand.response.parse(
        await (await share({ title: "Ledgerly", frames })).json(),
      );
      if (!body.ok) throw new Error(body.message);
      expect(body.url).toBeNull();
      expect(body.pagesSetup?.steps[1]).toContain(
        "https://github.com/acme/ledgerly/settings/pages",
      );
      await server?.close();
      server = undefined;
    }
  });

  it("never asks without a sign-in, when Pages is already on, or when nothing was pushed", async () => {
    acknowledge();
    const posts: string[] = [];
    const post: GitHubPost = async (p) => (
      posts.push(p),
      { status: 201, body: {} }
    );
    // No sign-in: the steps, nothing posted.
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(null),
      post,
      publish: pushedWithPagesOff,
    });
    let body = shareSnapshotPublishCommand.response.parse(
      await (await share({ title: "Ledgerly", frames })).json(),
    );
    expect(body).toMatchObject({
      ok: true,
      url: null,
      pagesSetup: { message: "turn it on" },
    });
    await server?.close();
    // Pages already serves inspa-pages: nothing to turn on.
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(PAGES_ON),
      post,
      token: () => token,
      publish: async (o) => ({
        ...(await pushedWithPagesOff(o)),
        url: "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/",
      }),
    });
    body = shareSnapshotPublishCommand.response.parse(
      await (await share({ title: "Ledgerly", frames })).json(),
    );
    expect(body).toMatchObject({
      ok: true,
      url: "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/",
    });
    await server?.close();
    // The scan blocked it: nothing was pushed, so Pages is left alone.
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(null),
      post,
      token: () => token,
      publish: async () => ({
        ok: false,
        reason: "scan",
        findings: [],
        message: "blocked",
      }),
    });
    body = shareSnapshotPublishCommand.response.parse(
      await (await share({ title: "Ledgerly", frames })).json(),
    );
    expect(body).toMatchObject({ ok: false, reason: "scan" });
    expect(posts).toEqual([]);
  });
});

describe("createGithubPost", () => {
  it("posts JSON with the token, never follows a redirect, and sends nothing without a token", async () => {
    const env = { INSPA_CONFIG_DIR: tmp("inspa-share-config-") };
    const token = ["test", "token", "value"].join("-");
    const seen: [string, RequestInit][] = [];
    const doFetch = (async (u: string, init: RequestInit) => (
      seen.push([u, init]),
      new Response(JSON.stringify({ html_url: "x" }), { status: 201 })
    )) as unknown as typeof fetch;
    const res = await createGithubPost(
      () => token,
      env,
      doFetch,
    )("/repos/acme/ledgerly/pages", { a: 1 });
    expect(res).toEqual({ status: 201, body: { html_url: "x" } });
    expect(seen).toHaveLength(1);
    const [u, init] = seen[0]!;
    expect(u).toMatch(/\/repos\/acme\/ledgerly\/pages$/);
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      body: '{"a":1}',
    });
    expect((init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${token}`,
    );
    expect(await createGithubPost(() => null, env, doFetch)("/x", {})).toEqual({
      status: 401,
      body: null,
    });
    expect(seen).toHaveLength(1);
  });
});

describe("snapshotGitEnv", () => {
  it("gives git the sign-in only for an https github.com remote without credentials of its own", () => {
    const env = { INSPA_CONFIG_DIR: tmp("inspa-share-config-") };
    const token = ["test", "token", "value"].join("-");
    expect(snapshotGitEnv(GITHUB_REMOTE, token, env)).toMatchObject({
      INSPA_GIT_TOKEN: token,
      INSPA_GIT_ORIGIN: "https://github.com",
    });
    expect(snapshotGitEnv(GITHUB_REMOTE, null, env)).toEqual({});
    expect(
      snapshotGitEnv("git@github.com:acme/ledgerly.git", token, env),
    ).toEqual({});
    expect(
      snapshotGitEnv("https://gitlab.com/acme/ledgerly.git", token, env),
    ).toEqual({});
    expect(
      snapshotGitEnv("http://github.com/acme/ledgerly.git", token, env),
    ).toEqual({});
  });

  it("switches the credential helpers off, so none answers instead of askpass or stores the token", () => {
    const env = { INSPA_CONFIG_DIR: tmp("inspa-share-config-") };
    const token = ["test", "token", "value"].join("-");
    const gitEnv = snapshotGitEnv(GITHUB_REMOTE, token, env);
    expect(gitEnv).toMatchObject({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "",
    });
    // Added after the process's own GIT_CONFIG_* entries, not over them.
    expect(
      snapshotGitEnv(GITHUB_REMOTE, token, { ...env, GIT_CONFIG_COUNT: "2" }),
    ).toMatchObject({
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_2: "credential.helper",
      GIT_CONFIG_VALUE_2: "",
    });
    // In real git: a repo whose config stores credentials ends with an empty helper, which resets the list.
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["config", "credential.helper", "store"], {
      cwd: root,
    });
    const helpers = execFileSync(
      "git",
      ["config", "--get-all", "credential.helper"],
      { cwd: root, encoding: "utf8", env: { ...process.env, ...gitEnv } },
    );
    expect(helpers.split("\n").slice(0, -1).at(-1)).toBe("");
  });
});
