import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionState, type SessionState } from "./session-state.js";
import { skillLink } from "./skill-market.js";
import { createSkillsApi } from "./skills-api.js";

let dir: string;
let shop: string;
let server: Server;
let base: string;
let session: SessionState;
let asked: string[];

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", ...args], { cwd });
const write = (root: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-skills-api-"));
  shop = mkdtempSync(path.join(tmpdir(), "inspa-skills-shop-"));
  write(dir, "package.json", "{}");
  write(shop, "skills/palette/SKILL.md", "---\nname: palette\ndescription: >\n  Picks colors\n  that go together.\nlicense: MIT\n---\n\nUse few colors.\n");
  write(shop, "skills/palette/refs/warm.md", "Warm ones.");
  write(shop, "skills/type/SKILL.md", "---\nname: type\ndescription: Sets type.\n---\nUse one face.");
  if (process.platform !== "win32") symlinkSync("/etc/hosts", path.join(shop, "skills/palette/hosts"));
  for (const at of [dir, shop]) {
    git(at, "init", "-q", "-b", "main");
    git(at, "add", "-A");
    git(at, "commit", "-q", "-m", "init");
  }
  session = createSessionState(dir);
  asked = [];
  const api = createSkillsApi({ root: dir, session } as Parameters<typeof createSkillsApi>[0], {
    address: () => `file://${shop.replaceAll("\\", "/")}`,
    fetch: (async (url: string) => {
      asked.push(url);
      return Response.json({
        skills: [
          { source: "acme/kit", skillId: "palette", installs: 12 },
          { source: "a-website.example", skillId: "no" },
        ],
      });
    }) as unknown as typeof fetch,
  });
  server = createServer((req, res) => {
    if (!api(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/skills`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  for (const at of [dir, shop]) rmSync(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const get = async (p = "") => (await fetch(base + p)).json();
const post = async (p: string, body: unknown) => {
  const res = await fetch(`${base}/${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

describe("/api/skills", () => {
  it("finds, shows, adds and removes a skill, each write a step", async () => {
    expect(await get("/find?q=colors")).toEqual({ skills: [{ name: "palette", from: "acme/kit", installs: 12 }] });
    expect(asked[0]).toContain("q=colors");
    const look = await get("/look?from=acme/kit&name=palette");
    expect(look).toMatchObject({ name: "palette", description: "Picks colors that go together.", text: "Use few colors.", files: 1, path: "skills/palette" });

    const added = await post("add", { from: "acme/kit", path: look.path, rev: look.rev });
    expect(added).toMatchObject({ status: 200, body: { message: "Added the skill palette", step: 1 } });
    expect(readFileSync(path.join(dir, ".claude/skills/palette/refs/warm.md"), "utf8")).toBe("Warm ones.");
    // A link in the repository is not followed or copied.
    expect(existsSync(path.join(dir, ".claude/skills/palette/hosts"))).toBe(false);
    expect((await get()).skills).toEqual([
      { name: "palette", description: "Picks colors that go together.", source: "project", dir: ".claude/skills/palette" },
    ]);
    expect((await post("add", { from: "acme/kit", path: look.path, rev: look.rev })).body.error).toContain("already has");

    expect((await post("remove", { dir: ".claude/skills/palette" })).body.step).toBe(2);
    expect(existsSync(path.join(dir, ".claude/skills/palette"))).toBe(false);
  });

  it("adds only what was looked at, and only a skill's folder is removed", async () => {
    const look = await get("/look?from=acme/kit&name=type");
    write(shop, "skills/type/SKILL.md", "---\nname: type\n---\nSomething else.");
    git(shop, "commit", "-qam", "change");
    const added = await post("add", { from: "acme/kit", path: look.path, rev: look.rev });
    expect(added).toMatchObject({ status: 422, body: { error: expect.stringContaining("Look at it again") } });
    expect(existsSync(path.join(dir, ".claude"))).toBe(false);
    expect((await post("remove", { dir: ".git" })).status).toBe(422);
    expect((await post("remove", { dir: "../x" })).status).toBe(422);
  });

  it("lists every skill of a repository that is linked to", async () => {
    expect((await get("/find?q=https://github.com/acme/kit")).skills.map((s: { path: string }) => s.path)).toEqual(["skills/palette", "skills/type"]);
    expect((await get("/find?q=https://github.com/acme/kit/tree/main/skills/type")).skills).toHaveLength(1);
    expect(asked).toEqual([]);
  });

  it("saves the person's own, and keeps what else its top says when it is changed", async () => {
    const own = { name: "Our voice", description: 'For any "words" on a page', text: "Write like a neighbour." };
    expect((await post("save", own)).status).toBe(200);
    expect((await get()).skills).toEqual([{ name: own.name, description: own.description, source: "project", dir: ".claude/skills/our-voice" }]);
    write(dir, ".claude/skills/our-voice/SKILL.md", "---\nname: Our voice\nlicense: MIT\ndescription: >\n  Old\n  words\n---\nOld.");
    await post("save", { ...own, dir: ".claude/skills/our-voice", text: "New." });
    expect(readFileSync(path.join(dir, ".claude/skills/our-voice/SKILL.md"), "utf8")).toBe(
      '---\nname: "Our voice"\ndescription: "For any \\"words\\" on a page"\nlicense: MIT\n---\n\nNew.\n',
    );
    expect(await get("/text?dir=.claude/skills/our-voice")).toEqual({ text: "New." });
    expect((await post("save", { ...own, name: "…" })).status).toBe(422);
  });
});

describe("skillLink", () => {
  it.each([
    ["acme/kit", { from: "acme/kit" }],
    ["https://skills.sh/acme/kit/palette", { from: "acme/kit", name: "palette" }],
    ["npx skills add https://github.com/acme/kit --skill palette", { from: "acme/kit", name: "palette" }],
    ["https://github.com/acme/kit.git", { from: "acme/kit" }],
    ["https://github.com/acme/kit/blob/dev/skills/palette/SKILL.md", { from: "acme/kit", ref: "dev", path: "skills/palette" }],
    ["landing pages", undefined],
    ["colors", undefined],
    ["https://example.com/a/b", undefined],
  ])("%s", (text, link) => expect(skillLink(text)).toEqual(link));
});
