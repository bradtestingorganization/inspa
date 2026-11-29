import { describe, expect, it } from "vitest";
import {
  classifyPagesSupport,
  enablePages,
  type GitHubGet,
  type GitHubPost,
  notGitHubSupport,
  type PagesRepoInfo,
  pagesSiteUrl,
  parseGitHubRemote,
  readPagesRepoInfo,
  snapshotUrl,
} from "./support.js";

const repo = (over: Partial<PagesRepoInfo> = {}): PagesRepoInfo => ({
  owner: "Acme",
  repo: "ledgerly",
  private: false,
  plan: "free",
  pages: { buildType: "legacy", source: { branch: "inspa-pages", path: "/" }, htmlUrl: "https://acme.github.io/ledgerly/" },
  ...over,
});

describe("parseGitHubRemote", () => {
  it("reads https, ssh and scp-like remotes", () => {
    expect(parseGitHubRemote("https://github.com/acme/ledgerly.git")).toEqual({ owner: "acme", repo: "ledgerly" });
    expect(parseGitHubRemote("https://github.com/acme/ledgerly")).toEqual({ owner: "acme", repo: "ledgerly" });
    expect(parseGitHubRemote("git@github.com:acme/led.gerly.git")).toEqual({ owner: "acme", repo: "led.gerly" });
    expect(parseGitHubRemote("ssh://git@github.com/acme/ledgerly.git")).toEqual({ owner: "acme", repo: "ledgerly" });
  });

  it("is null for other hosts", () => {
    expect(parseGitHubRemote("https://gitlab.com/acme/ledgerly.git")).toBeNull();
    expect(parseGitHubRemote("/tmp/remote.git")).toBeNull();
  });
});

describe("classifyPagesSupport", () => {
  it("is ok when Pages serves inspa-pages from the root", () => {
    expect(classifyPagesSupport(repo())).toEqual({ ok: true, siteUrl: "https://acme.github.io/ledgerly/" });
    expect(snapshotUrl("https://acme.github.io/ledgerly/", "abcd2345")).toBe("https://acme.github.io/ledgerly/s/abcd2345/");
  });

  it("private repo on GitHub Free: needs a paid plan, offers Live and Private", () => {
    const s = classifyPagesSupport(repo({ private: true, plan: "free", pages: null }));
    expect(s).toMatchObject({ ok: false, reason: "private-free", fallbacks: ["live", "private"] });
    if (!s.ok) expect(s.message).toMatch(/private on GitHub Free.*paid plan/);
  });

  it("Pages not turned on: says how, publishing first (the branch picker lists only branches that exist)", () => {
    const s = classifyPagesSupport(repo({ pages: null }));
    expect(s).toMatchObject({ ok: false, reason: "pages-off", canPublish: true, siteUrl: "https://acme.github.io/ledgerly/", fallbacks: ["live", "private"] });
    if (!s.ok) {
      expect(s.message).toMatch(/isn't turned on for Acme\/ledgerly\. You can publish a snapshot now/);
      expect(s.steps).toHaveLength(4);
      expect(s.steps?.[0]).toMatch(/^Publish a snapshot from inspa's Share once\. It creates "inspa-pages"/);
      expect(s.steps?.[1]).toContain("https://github.com/Acme/ledgerly/settings/pages");
      expect(s.steps?.[3]).toContain('Set Branch to "inspa-pages"');
    }
  });

  it("only Pages being off can still publish", () => {
    for (const info of [
      repo({ private: true, plan: "free", pages: null }),
      repo({ pages: { buildType: "workflow", source: null, htmlUrl: null } }),
      repo({ pages: { buildType: "legacy", source: { branch: "main", path: "/docs" }, htmlUrl: null } }),
    ]) {
      const s = classifyPagesSupport(info);
      expect(s.ok).toBe(false);
      if (!s.ok) expect(s.canPublish).toBeUndefined();
    }
  });

  it("private repo, plan unknown and Pages off: one message for both causes", () => {
    const s = classifyPagesSupport(repo({ private: true, plan: null, pages: null }));
    expect(s.ok).toBe(false);
    if (!s.ok) {
      expect(s.reason).toBe("pages-off");
      expect(s.message).toMatch(/Private repos need a paid GitHub plan/);
    }
  });

  it("a private repo on a paid plan with Pages on is fine", () => {
    expect(classifyPagesSupport(repo({ private: true, plan: "pro" })).ok).toBe(true);
  });

  it("Pages already serves a docs site from another branch or folder", () => {
    const docs = classifyPagesSupport(repo({ pages: { buildType: "legacy", source: { branch: "main", path: "/docs" }, htmlUrl: null } }));
    expect(docs).toMatchObject({ ok: false, reason: "other-source" });
    if (!docs.ok) expect(docs.message).toMatch(/already serves the main branch \(\/docs\), such as a docs site/);
    const folder = classifyPagesSupport(repo({ pages: { buildType: "legacy", source: { branch: "inspa-pages", path: "/docs" }, htmlUrl: null } }));
    expect(folder).toMatchObject({ ok: false, reason: "other-source" });
  });

  it("Pages published by a workflow counts as another source", () => {
    const s = classifyPagesSupport(repo({ pages: { buildType: "workflow", source: null, htmlUrl: null } }));
    expect(s).toMatchObject({ ok: false, reason: "other-source" });
    if (!s.ok) expect(s.message).toMatch(/GitHub Actions workflow/);
  });

  it("a remote that isn't GitHub", () => {
    expect(notGitHubSupport()).toMatchObject({ ok: false, reason: "not-github", fallbacks: ["live", "private"] });
  });

  it("site URL without html_url, including the owner.github.io repo", () => {
    expect(pagesSiteUrl({ owner: "Acme", repo: "ledgerly" })).toBe("https://acme.github.io/ledgerly/");
    expect(pagesSiteUrl({ owner: "Acme", repo: "acme.github.io" })).toBe("https://acme.github.io/");
  });
});

/** A fake GitHub REST API: path → [status, body]. Unknown paths are 404. */
function fakeGitHub(routes: Record<string, [number, unknown]>): GitHubGet & { calls: string[] } {
  const calls: string[] = [];
  const get = async (p: string) => {
    calls.push(p);
    const r = routes[p];
    return r ? { status: r[0], body: r[1] } : { status: 404, body: { message: "Not Found" } };
  };
  return Object.assign(get, { calls });
}

describe("readPagesRepoInfo (mocked GitHub)", () => {
  it("reads a public user repo with Pages on", async () => {
    const get = fakeGitHub({
      "/repos/dana/ledgerly": [200, { private: false, owner: { login: "dana", type: "User" } }],
      "/repos/dana/ledgerly/pages": [200, { build_type: "legacy", source: { branch: "inspa-pages", path: "/" }, html_url: "https://dana.github.io/ledgerly/" }],
      "/user": [200, { login: "dana", plan: { name: "free" } }],
    });
    const info = await readPagesRepoInfo({ owner: "dana", repo: "ledgerly" }, get);
    expect(info).toEqual({
      owner: "dana",
      repo: "ledgerly",
      private: false,
      plan: "free",
      pages: { buildType: "legacy", source: { branch: "inspa-pages", path: "/" }, htmlUrl: "https://dana.github.io/ledgerly/" },
    });
    expect(classifyPagesSupport(info).ok).toBe(true);
  });

  it("a private org repo on Free with Pages off", async () => {
    const get = fakeGitHub({
      "/repos/acme/app": [200, { private: true, owner: { login: "acme", type: "Organization" } }],
      "/orgs/acme": [200, { plan: { name: "free" } }],
    });
    const info = await readPagesRepoInfo({ owner: "acme", repo: "app" }, get);
    expect(info.pages).toBeNull();
    expect(classifyPagesSupport(info)).toMatchObject({ reason: "private-free" });
  });

  it("the plan of someone else's account is unknown, not guessed", async () => {
    const get = fakeGitHub({
      "/repos/acme/app": [200, { private: true, owner: { login: "acme", type: "User" } }],
      "/user": [200, { login: "dana", plan: { name: "pro" } }],
    });
    const info = await readPagesRepoInfo({ owner: "acme", repo: "app" }, get);
    expect(info.plan).toBeNull();
    expect(classifyPagesSupport(info)).toMatchObject({ reason: "pages-off" });
  });

  it("a missing repo is an error", async () => {
    await expect(readPagesRepoInfo({ owner: "acme", repo: "nope" }, fakeGitHub({}))).rejects.toThrow(/can't find acme\/nope/);
  });
});

describe("enablePages (mocked GitHub)", () => {
  it("asks GitHub to serve inspa-pages from the root and returns the site", async () => {
    const calls: [string, unknown][] = [];
    const post: GitHubPost = async (p, body) => (calls.push([p, body]), { status: 201, body: { html_url: "https://acme.github.io/ledgerly" } });
    expect(await enablePages({ owner: "acme", repo: "ledgerly" }, post)).toEqual({ ok: true, siteUrl: "https://acme.github.io/ledgerly/" });
    expect(calls).toEqual([["/repos/acme/ledgerly/pages", { build_type: "legacy", source: { branch: "inspa-pages", path: "/" } }]]);
  });

  it("falls back to GitHub's default address when the reply has none", async () => {
    const post: GitHubPost = async () => ({ status: 201, body: null });
    expect(await enablePages({ owner: "Acme", repo: "ledgerly" }, post)).toEqual({ ok: true, siteUrl: "https://acme.github.io/ledgerly/" });
  });

  it("any refusal or a GitHub that can't be reached is not ok, with the status", async () => {
    for (const status of [403, 404, 409, 422, 500]) {
      expect(await enablePages({ owner: "acme", repo: "ledgerly" }, async () => ({ status, body: { message: "no" } }))).toEqual({ ok: false, status });
    }
    const down: GitHubPost = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await enablePages({ owner: "acme", repo: "ledgerly" }, down)).toEqual({ ok: false, status: 0 });
  });
});
