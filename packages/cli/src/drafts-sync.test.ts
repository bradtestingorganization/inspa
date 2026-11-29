/**
 * Where drafts live, wired into the running server (#431), on a temp git repo with INSPA_AGENT=fake:
 * the saved choice is applied on project open, draft writes reach `inspa/workspace` under side-branch
 * (and deletions leave it), and `GET`/`PUT /api/settings/drafts-location` reads and saves the choice.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DRAFTS_EXCLUDE_MARKER, DRAFTS_SIDE_BRANCH, setDraftsLocation } from "@inspa/core";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

let root: string;
let server: InspaServer | undefined;

const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "pipe" }).toString().trim();
const gitOk = (...a: string[]) => {
  try {
    return git(...a);
  } catch {
    return undefined;
  }
};
const exclude = () => readFileSync(path.join(root, ".git", "info", "exclude"), "utf8");
const writeDraft = (name: string, file = "A.tsx", body = "export default function Draft() { return null; }\n") => {
  const p = path.join(root, "inspa", "drafts", name, file);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, body);
  return p;
};
const branchFiles = () => (gitOk("ls-tree", "-r", "--name-only", DRAFTS_SIDE_BRANCH) ?? "").split("\n").filter(Boolean);

async function until<T>(read: () => T, ok: (v: T) => boolean, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}

const start = async () => {
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: root, draftsSyncDebounceMs: 50 });
  return server;
};
const call = (method: string, body?: unknown) =>
  fetch(new URL("/api/settings/drafts-location", server!.url), {
    method,
    headers: { "content-type": "application/json", origin: new URL(server!.url).origin },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });

beforeEach(() => {
  process.env.INSPA_AGENT = "fake";
  root = mkdtempSync(path.join(os.tmpdir(), "inspa-drafts-sync-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  writeFileSync(path.join(root, "README.md"), "hi\n");
  mkdirSync(path.join(root, ".inspa"), { recursive: true });
  writeFileSync(path.join(root, ".inspa", ".gitignore"), "*\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

describe("project open (#431)", () => {
  it("applies the saved choice: the exclude line matches and side-branch drafts missing on disk come back", async () => {
    writeDraft("welcome");
    await setDraftsLocation(root, "side-branch");
    rmSync(path.join(root, "inspa", "drafts"), { recursive: true });
    // The exclude line went missing too (another machine, a fresh clone): open puts it back.
    writeFileSync(path.join(root, ".git", "info", "exclude"), "");
    const head = git("rev-parse", "HEAD");

    await start();
    const restored = path.join(root, "inspa", "drafts", "welcome", "A.tsx");
    expect(await until(() => existsSync(restored), Boolean)).toBe(true);
    expect(readFileSync(restored, "utf8")).toContain("Draft");
    expect(git("ls-files", "--others", "--exclude-standard")).toBe("inspa/settings.json");
    expect(exclude()).toContain(DRAFTS_EXCLUDE_MARKER);
    expect(git("rev-parse", "HEAD")).toBe(head);
  });

  it("under project, leaves git alone and never makes the side branch", async () => {
    writeDraft("welcome");
    await start();
    writeDraft("pricing");
    await new Promise((r) => setTimeout(r, 300));
    expect(gitOk("rev-parse", "--verify", "--quiet", DRAFTS_SIDE_BRANCH)).toBeUndefined();
    expect(gitOk("status", "--porcelain")).toContain("inspa/");
  });
});

describe("draft writes under side-branch (#431)", () => {
  it("commits each draft write to inspa/workspace without moving HEAD or the index, and drops deleted drafts", async () => {
    writeDraft("welcome");
    await setDraftsLocation(root, "side-branch");
    const head = git("rev-parse", "HEAD");
    const tip = git("rev-parse", DRAFTS_SIDE_BRANCH);
    await start();
    await new Promise((r) => setTimeout(r, 200)); // the watch arms after the open-time apply

    // A new screen, its intent and a shot, as the draft writers would leave them.
    writeDraft("pricing");
    writeDraft("pricing", "intent.md", "# Pricing\n");
    writeDraft("pricing", path.join("shots", "A.png"), "png");
    const files = await until(branchFiles, (f) => f.includes("inspa/drafts/pricing/shots/A.png") && f.includes("inspa/drafts/pricing/intent.md"));
    expect(files).toEqual(["inspa/drafts/pricing/A.tsx", "inspa/drafts/pricing/intent.md", "inspa/drafts/pricing/shots/A.png", "inspa/drafts/welcome/A.tsx"]);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git("diff", "--cached", "--name-only")).toBe("");
    expect(git("merge-base", "--is-ancestor", tip, DRAFTS_SIDE_BRANCH)).toBe("");

    // Deleting a draft takes it off the branch, so the next open does not bring it back.
    rmSync(path.join(root, "inspa", "drafts", "welcome"), { recursive: true });
    expect(await until(branchFiles, (f) => !f.some((x) => x.startsWith("inspa/drafts/welcome/")))).not.toContain("inspa/drafts/welcome/A.tsx");
    await server!.close();
    server = undefined;
    await start();
    await new Promise((r) => setTimeout(r, 300));
    expect(gitOk("ls-files", "--others", "--", "inspa/drafts/welcome")).toBe("");
  });
});

describe("GET/PUT /api/settings/drafts-location (#431)", () => {
  it("reads and saves the choice, and starts the side-branch sync with it", async () => {
    await start();
    const got = await call("GET");
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({
      drafts: "project",
      choices: [
        { id: "project", label: "With the project" },
        { id: "side-branch", label: "On a side branch" },
        { id: "local", label: "On this computer only" },
      ],
    });

    writeDraft("welcome");
    const put = await call("PUT", { drafts: "side-branch" });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { drafts: string }).drafts).toBe("side-branch");
    expect(branchFiles()).toEqual(["inspa/drafts/welcome/A.tsx"]);
    expect(JSON.parse(readFileSync(path.join(root, "inspa", "settings.json"), "utf8"))).toEqual({ drafts: "side-branch" });

    writeDraft("pricing");
    expect(await until(branchFiles, (f) => f.includes("inspa/drafts/pricing/A.tsx"))).toContain("inspa/drafts/pricing/A.tsx");

    const local = await call("PUT", { drafts: "local" });
    expect(((await local.json()) as { drafts: string }).drafts).toBe("local");
    const tip = git("rev-parse", DRAFTS_SIDE_BRANCH);
    writeDraft("about");
    await new Promise((r) => setTimeout(r, 300));
    expect(git("rev-parse", DRAFTS_SIDE_BRANCH)).toBe(tip); // local: nothing goes to the branch
    expect(exclude()).toContain("/inspa/drafts/");
  });

  it("refuses an unknown choice with a plain sentence that never echoes the body", async () => {
    await start();
    const bad = await call("PUT", { drafts: "<b>cloud</b>" });
    expect(bad.status).toBe(400);
    const text = await bad.text();
    expect(text).toContain("Pick where drafts live: project, side-branch, local.");
    expect(text).not.toContain("cloud");
    expect((await call("PUT", "{nope")).status).toBe(400);
    expect((await call("DELETE")).status).toBe(405);
  });
});
