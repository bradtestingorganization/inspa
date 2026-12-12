/**
 * "Publish design system" (#1509, DS-1; master doc › Decisions › Sharing): the design-system site is published on the
 * Share snapshot path (public notice, Pages lookup, credential scan, inspa-pages), and Send to dev keeps it current.
 * Ledgerly is copied to a temp folder; GitHub is a fake `get`, the push goes to a local bare remote.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type GitHubGet, HOUSE_RULES_FILE, publishSnapshot, readTokenModel, setTokenValueInCss, tokenGroup } from "@inspa/core";
import { projectPublishDesignSystemCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DESIGN_SYSTEM_DIR, refreshDesignSystemSite } from "./routes/design-system.js";
import { startInspaServer, type InspaServer } from "./server.js";
import { createShareSnapshotApi, DESIGN_SYSTEM_PUBLISH_PATH, readDesignSystemUrl, SHARE_STATE_FILE } from "./share-snapshot-api.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const LEDGERLY = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));
const GITHUB_REMOTE = "https://github.com/acme/ledgerly.git";

let dirs: string[];
let root: string;
let server: InspaServer | undefined;
let shareApi: ReturnType<typeof createShareSnapshotApi>;

const tmp = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();

beforeEach(() => {
  dirs = [];
  root = tmp("inspa-ds-publish-");
  cpSync(LEDGERLY, root, { recursive: true, filter: (src) => !/node_modules|[\\/]\.inspa|[\\/]dist/.test(src) });
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A fake GitHub: a public repo, with Pages serving as given (null = off). */
function fakeGitHub(pages: null | { branch: string; path: string }): GitHubGet {
  return async (p) => {
    if (p === "/repos/acme/ledgerly") return { status: 200, body: { private: false, owner: { login: "acme", type: "User" } } };
    if (p === "/repos/acme/ledgerly/pages")
      return pages ? { status: 200, body: { build_type: "legacy", source: pages, html_url: "https://acme.github.io/ledgerly/" } } : { status: 404, body: {} };
    if (p === "/user") return { status: 200, body: { login: "acme", plan: { name: "free" } } };
    return { status: 404, body: {} };
  };
}

async function start(get: GitHubGet): Promise<void> {
  const api = (shareApi = createShareSnapshotApi({
    root,
    env: { INSPA_CONFIG_DIR: tmp("inspa-ds-config-") },
    token: () => null,
    remoteUrl: async () => GITHUB_REMOTE,
    get,
    // The real core publish (assemble, scan, push), with no env values to look for.
    publish: (o) => publishSnapshot({ ...o, env: new Map() }),
  }));
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root, fileWatch: false, api });
}

const publishDs = async (body: unknown = {}) => {
  const res = await fetch(new URL(DESIGN_SYSTEM_PUBLISH_PATH, server!.url), {
    method: "POST",
    headers: { "content-type": "application/json", "x-inspa-token": server!.token },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: projectPublishDesignSystemCommand.response.parse(await res.json()) as Record<string, unknown> };
};

/** Ledgerly in a git repo whose origin is a local bare remote. */
function withRemote(): string {
  const bare = path.join(tmp("inspa-ds-remote-"), "ledgerly.git");
  git(root, "init", "-q", "-b", "main");
  writeFileSync(path.join(root, ".gitignore"), ".inspa/\nnode_modules/\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  git(root, "init", "-q", "--bare", bare);
  git(root, "remote", "add", "origin", bare);
  return bare;
}

function changeAColourToken(value: string): void {
  const token = readTokenModel(root).find((t) => tokenGroup(t) === "color" && t.format !== "json")!;
  const file = path.join(root, token.file);
  writeFileSync(file, setTokenValueInCss(readFileSync(file, "utf8"), token.name, value));
}

describe("POST /api/design-system/publish (#1509)", () => {
  it("asks for the public notice first, like any snapshot, and builds nothing", async () => {
    await start(fakeGitHub({ branch: "inspa-pages", path: "/" }));
    // Never published: Send to dev has nothing to republish.
    expect(await shareApi.republishDesignSystem()).toEqual({ ok: false, skipped: true });
    const r = await publishDs();
    expect(r.json).toMatchObject({ ok: false, reason: "public-unacknowledged" });
    expect(existsSync(path.join(root, DESIGN_SYSTEM_DIR))).toBe(false);
  });

  it("where Pages can't serve it, falls back to Live and Private links (Decisions › Sharing)", async () => {
    await start(fakeGitHub({ branch: "gh-pages", path: "/docs" }));
    const r = await publishDs({ publicAcknowledged: true });
    expect(r.json).toMatchObject({ ok: false, reason: "unsupported", support: { reason: "other-source", fallbacks: ["live", "private"] } });
    expect(String(r.json.message)).toMatch(/Live link.*Private link/);
  });

  it(
    "end to end on Ledgerly: the site lands on inspa-pages at a link that stays the same, and a token change shows after republishing",
    { timeout: 90_000 },
    async () => {
      const bare = withRemote();
      await start(fakeGitHub({ branch: "inspa-pages", path: "/" }));
      const first = await publishDs({ publicAcknowledged: true });
      if (!first.json.ok) throw new Error(String(first.json.message ?? first.json.error));
      const id = String(first.json.id);
      expect(first.json.url).toBe(`https://acme.github.io/ledgerly/s/${id}/`);
      expect(readDesignSystemUrl(root)).toBe(first.json.url);
      const files = git(bare, "ls-tree", "-r", "--name-only", "inspa-pages").split("\n");
      expect(files).toEqual(expect.arrayContaining([`s/${id}/index.html`, `s/${id}/app/index.html`, `s/${id}/app/tokens.html`]));
      expect(files.some((f) => f.startsWith(`s/${id}/app/components/`))).toBe(true);
      // Fixtures only: no recorded data, no data worker.
      expect(files.some((f) => f.includes("inspa-data"))).toBe(false);
      expect(existsSync(path.join(root, DESIGN_SYSTEM_DIR, "index.html"))).toBe(true);

      changeAColourToken("#abcdef");
      const second = await publishDs();
      if (!second.json.ok) throw new Error(String(second.json.message ?? second.json.error));
      expect(second.json.id).toBe(id);
      expect(git(bare, "show", `inspa-pages:s/${id}/app/tokens.html`)).toContain("#abcdef");

      // Send to dev's republish (index.ts wires it after a hand-off): same link, the new value.
      changeAColourToken("#123456");
      expect(await shareApi.republishDesignSystem()).toEqual({ ok: true });
      expect(git(bare, "show", `inspa-pages:s/${id}/app/tokens.html`)).toContain("#123456");
      expect(readDesignSystemUrl(root)).toBe(first.json.url);
      expect(git(root, "branch", "--list")).toBe("* main");
    },
  );

  it("the credential scan blocks a site that shows something shaped like a key", { timeout: 60_000 }, async () => {
    withRemote();
    acknowledgeNotice();
    // Built at run time: never a literal shaped like a credential in the repo.
    const key = ["gh", "p_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
    writeFileSync(path.join(root, HOUSE_RULES_FILE), `- Never paste ${key} into a screen.\n`);
    await start(fakeGitHub({ branch: "inspa-pages", path: "/" }));
    const r = await publishDs();
    expect(r.json).toMatchObject({ ok: false, reason: "scan" });
    expect(JSON.stringify(r.json)).not.toContain(key);
  });
});

function acknowledgeNotice(): void {
  mkdirSync(path.join(root, ".inspa"), { recursive: true });
  writeFileSync(path.join(root, SHARE_STATE_FILE), JSON.stringify({ pagesPublicAcknowledged: true }));
}

describe("Send to dev keeps the site current (#1509 AC 2)", () => {
  it("never built: nothing to refresh; built: rebuilt with the new token value", async () => {
    expect(await refreshDesignSystemSite(root)).toBeNull();
    await refreshDesignSystemSite(root);
    expect(existsSync(path.join(root, DESIGN_SYSTEM_DIR))).toBe(false);
    mkdirSync(path.join(root, DESIGN_SYSTEM_DIR), { recursive: true });
    writeFileSync(path.join(root, DESIGN_SYSTEM_DIR, "index.html"), "old");
    changeAColourToken("#fedcba");
    const r = await refreshDesignSystemSite(root);
    expect(r?.files).toContain("tokens.html");
    expect(readFileSync(path.join(root, DESIGN_SYSTEM_DIR, "tokens.html"), "utf8")).toContain("#fedcba");
  });
});
