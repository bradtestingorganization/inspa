import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDraftContext } from "./context-store.js";
import { findDraft, frameCount, listDrafts } from "./drafts-home.js";
import { createProject } from "./launcher/starter.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "inspa-drafts-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });

function folder(name: string, canvas?: string): string {
  const dir = path.join(root, name);
  mkdirSync(path.join(dir, "inspa"), { recursive: true });
  if (canvas !== undefined) writeFileSync(path.join(dir, "inspa", "canvas.json"), canvas);
  return dir;
}

describe("Home's drafts listing (#1182)", () => {
  it("lists a no-git folder and a local-git folder with no remote, never a repo with a remote", () => {
    folder("sketch", JSON.stringify({ scene: null, frames: { a: {}, b: {} } }));
    const local = folder("started");
    git(local, "init", "-q");
    const repo = folder("ledgerly", JSON.stringify({ frames: { a: {} } }));
    git(repo, "init", "-q");
    git(repo, "remote", "add", "origin", "https://example.test/acme/ledgerly.git");
    mkdirSync(path.join(root, ".hidden"));
    writeFileSync(path.join(root, "notes.txt"), "not a folder");

    const drafts = listDrafts(root);
    expect(drafts.map((d) => d.id).sort()).toEqual(["sketch", "started"]);
    expect(drafts.find((d) => d.id === "sketch")).toMatchObject({ name: "sketch", path: path.join(root, "sketch"), frames: 2, context: 0 });
    expect(findDraft("ledgerly", root)).toBeUndefined();
    expect(findDraft("../x", root)).toBeUndefined();
  });

  it("counts 0 frames for a missing or corrupt canvas.json", () => {
    folder("empty");
    folder("broken", "{ not json");
    folder("odd", JSON.stringify({ frames: [1, 2] }));
    expect(
      listDrafts(root)
        .map((d) => [d.id, d.frames])
        .sort(),
    ).toEqual([
      ["broken", 0],
      ["empty", 0],
      ["odd", 0],
    ]);
    expect(frameCount(path.join(root, "nowhere"))).toBe(0);
  });

  it("counts the draft's own context in <draft>/inspa/context/", () => {
    folder("sketch");
    addDraftContext(root, "sketch", { kind: "link", name: "Moodboard", url: "https://example.test/mood" });
    addDraftContext(root, "sketch", { kind: "doc", name: "brief", content: "a brief" });
    expect(findDraft("sketch", root)).toMatchObject({ context: 2 });
  });

  it("lists the last opened first, and a missing projects folder as none", () => {
    const old = folder("old");
    folder("new");
    const t = new Date("2026-01-01T00:00:00Z");
    for (const p of [old, path.join(old, "inspa")]) utimesSync(p, t, t);
    expect(listDrafts(root).map((d) => d.id)).toEqual(["new", "old"]);
    expect(listDrafts(root).find((d) => d.id === "old")?.lastOpened).toBe(t.toISOString());
    expect(listDrafts(path.join(root, "missing"))).toEqual([]);
  });

  it("lists a Blank draft the launcher's Start something new made (committed locally, no remote) on the next Home open", () => {
    const made = createProject(path.join(root, "blank-idea"), "Blank idea");
    expect(findDraft(path.basename(made.path), root)).toMatchObject({ name: path.basename(made.path), path: made.path });
  });
});
