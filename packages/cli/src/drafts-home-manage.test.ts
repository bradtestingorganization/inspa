import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDraftContext } from "./context-store.js";
import {
  DRAFT_HOME_RECORD,
  DraftHomeError,
  THROWN_AWAY_DAYS,
  duplicateDraft,
  findDraft,
  listDrafts,
  listHomeDrafts,
  renameDraft,
  restoreDraft,
  throwAwayDraft,
} from "./drafts-home.js";
import { handleHomeApi } from "./home-api.js";
import { createFolder, fileItem, listFolders } from "./home-folders.js";

let root: string;
let cfg: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "inspa-drafts-manage-"));
  cfg = mkdtempSync(path.join(os.tmpdir(), "inspa-drafts-cfg-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(cfg, { recursive: true, force: true });
});

const SCENE = JSON.stringify({
  scene: null,
  frames: { a: { name: "Welcome" }, b: { name: "Sign in" } },
});

function draft(name: string): string {
  const dir = path.join(root, name);
  mkdirSync(path.join(dir, "inspa", "drafts", name), { recursive: true });
  writeFileSync(path.join(dir, "inspa", "canvas.json"), SCENE);
  writeFileSync(
    path.join(dir, "inspa", "drafts", name, "intent.md"),
    `---\ndraft: ${name}\nstatus: draft\n---\n## Asked\n"Calm first screen"\n`,
  );
  mkdirSync(path.join(dir, ".git"), { recursive: true });
  writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  return dir;
}

const DAY = 24 * 60 * 60 * 1000;

describe("Managing Home's drafts (#1258)", () => {
  it("renames a draft in its own record: the folder, drawing and context stay put", () => {
    const dir = draft("welcome");
    expect(renameDraft(root, "welcome", "  Payment reminder  ")).toMatchObject({
      id: "welcome",
      name: "Payment reminder",
      path: dir,
    });
    expect(findDraft("welcome", root)).toMatchObject({
      name: "Payment reminder",
      frames: 2,
    });
    expect(
      JSON.parse(readFileSync(path.join(dir, DRAFT_HOME_RECORD), "utf8")),
    ).toEqual({ name: "Payment reminder" });
    expect(() => renameDraft(root, "welcome", "   ")).toThrow(DraftHomeError);
    expect(() => renameDraft(root, "welcome", "x".repeat(81))).toThrow(
      /at most 80/,
    );
    expect(() => renameDraft(root, "../welcome", "x")).toThrow(/no draft/);
    expect(() => renameDraft(root, "nope", "x")).toThrow(/no draft/);
  });

  it("duplicates a draft with its drawing, intent and context, named <name> copy, without its local history", () => {
    draft("welcome");
    renameDraft(root, "welcome", "Welcome");
    addDraftContext(root, "welcome", {
      kind: "doc",
      name: "brief",
      content: "Calm, one action",
    });
    const copy = duplicateDraft(root, "welcome");
    expect(copy).toMatchObject({
      id: "welcome-copy",
      name: "Welcome copy",
      frames: 2,
      context: 1,
    });
    expect(
      readFileSync(
        path.join(root, "welcome-copy", "inspa", "canvas.json"),
        "utf8",
      ),
    ).toBe(SCENE);
    expect(
      readFileSync(
        path.join(
          root,
          "welcome-copy",
          "inspa",
          "drafts",
          "welcome",
          "intent.md",
        ),
        "utf8",
      ),
    ).toContain("Calm first screen");
    expect(existsSync(path.join(root, "welcome-copy", ".git"))).toBe(false);
    // A second copy gets the next free name and folder.
    expect(duplicateDraft(root, "welcome")).toMatchObject({
      id: "welcome-copy-2",
      name: "Welcome copy 2",
    });
    expect(
      listDrafts(root)
        .map((d) => d.name)
        .sort(),
    ).toEqual(["Welcome", "Welcome copy", "Welcome copy 2"]);
  });

  it("throws a draft away into Recently thrown away for 30 days, restores it where it was, and removes it after", () => {
    draft("welcome");
    draft("other");
    const now = Date.parse("2026-12-11T05:00:00Z");
    throwAwayDraft(root, "welcome", now);
    const listed = listHomeDrafts(root, now + DAY);
    expect(listed.drafts.map((d) => d.id)).toEqual(["other"]);
    expect(listed.thrownAway).toEqual([
      expect.objectContaining({
        id: "welcome",
        thrownAwayAt: "2026-12-11T05:00:00.000Z",
        expiresAt: new Date(now + THROWN_AWAY_DAYS * DAY).toISOString(),
      }),
    ]);
    expect(findDraft("welcome", root)).toBeUndefined(); // context and opening only take live drafts

    restoreDraft(root, "welcome");
    expect(listHomeDrafts(root, now + DAY).thrownAway).toEqual([]);
    expect(findDraft("welcome", root)).toMatchObject({ frames: 2 });

    throwAwayDraft(root, "welcome", now);
    const removed: string[] = [];
    expect(
      listHomeDrafts(root, now + 29 * DAY, (d) => removed.push(d.id))
        .thrownAway,
    ).toHaveLength(1);
    const after = listHomeDrafts(root, now + 30 * DAY + 1, (d) =>
      removed.push(d.id),
    );
    expect(after).toMatchObject({ drafts: [{ id: "other" }], thrownAway: [] });
    expect(removed).toEqual(["welcome"]);
    expect(existsSync(path.join(root, "welcome"))).toBe(false);
    expect(existsSync(path.join(root, "other"))).toBe(true);
  });
});

describe("/api/home/drafts writes (#1258)", () => {
  let server: Server;
  let base: string;
  const foldersFile = () => path.join(cfg, "home-folders.json");
  beforeEach(async () => {
    server = createServer((req, res) => {
      void handleHomeApi(req, res, {
        root: cfg,
        foldersFile: foldersFile(),
        draftsRoot: root,
      }).then((handled) => {
        if (!handled) res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.status,
      json: (await res.json()) as { drafts: Array<{ id: string }>; thrownAway: unknown[] } & Record<string, unknown>,
    };
  };

  it("renames, duplicates into the same folder, throws away and restores through protocol commands", async () => {
    const dir = draft("welcome");
    const folder = createFolder(foldersFile(), "Billing");
    fileItem(
      foldersFile(),
      { kind: "draft", project: dir, draft: "welcome" },
      folder.id,
    );

    const renamed = await call("PATCH", "/api/home/drafts", {
      id: "welcome",
      name: "Payment reminder",
    });
    expect(renamed).toMatchObject({
      status: 200,
      json: {
        ok: true,
        drafts: [{ id: "welcome", name: "Payment reminder" }],
        thrownAway: [],
      },
    });
    expect(
      (await call("PATCH", "/api/home/drafts", { id: "welcome", name: "" }))
        .status,
    ).toBe(400);
    expect(
      (await call("PATCH", "/api/home/drafts", { id: "nope", name: "x" }))
        .status,
    ).toBe(404);

    const dup = await call("POST", "/api/home/drafts", { id: "welcome" });
    expect(dup.json).toMatchObject({
      ok: true,
      draft: { id: "welcome-copy", name: "Payment reminder copy", frames: 2 },
    });
    expect(listFolders(foldersFile()).items[folder.id]).toEqual([
      { kind: "draft", project: dir, draft: "welcome" },
      {
        kind: "draft",
        project: path.join(root, "welcome-copy"),
        draft: "welcome-copy",
      },
    ]);

    const gone = await call("DELETE", "/api/home/drafts?id=welcome");
    expect(gone.json).toMatchObject({
      ok: true,
      drafts: [{ id: "welcome-copy" }],
      thrownAway: [{ id: "welcome", name: "Payment reminder" }],
    });
    expect((await call("DELETE", "/api/home/drafts")).status).toBe(400);
    expect((await call("DELETE", "/api/home/drafts?id=..%2Fx")).status).toBe(
      404,
    );

    const back = await call("PATCH", "/api/home/drafts", {
      id: "welcome",
      restore: true,
    });
    expect(back.json.thrownAway).toEqual([]);
    expect(back.json.drafts.map((d) => d.id).sort()).toEqual([
      "welcome",
      "welcome-copy",
    ]);
    // Back where it was: still filed in its folder.
    expect(listFolders(foldersFile()).items[folder.id]).toContainEqual({
      kind: "draft",
      project: dir,
      draft: "welcome",
    });
  });
});
