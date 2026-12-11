import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type SceneJson, SCENE_VERSION } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyDraftMotionPatch,
  CANVAS_DOC_PATH,
  CANVAS_MOTION_KEY,
  copyDraftMotion,
  copyDraftSceneMotion,
  DRAFT_MOTION_VERSION,
  draftMotionCss,
  DraftSceneError,
  readDraftMotion,
  readDraftScene,
  type SceneHome,
  writeDraftMotion,
  writeDraftScene,
} from "./draft-scene.js";
import { EXPLORE_CANVAS_FILE, exploreRef, listExploreDrafts } from "./explore-drafts.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A frame with a rectangle and a text in it, as `saveScene` emits it. */
const drawing = (): SceneJson =>
  ({
    version: SCENE_VERSION,
    layers: [
      { id: "f1", kind: "frame", name: "Frame 1", parent: null, box: { x: 0, y: 0, w: 320, h: 200 } },
      { id: "r1", kind: "rect", name: "Rectangle", parent: "f1", box: { x: 10, y: 10, w: 100, h: 50 } },
      { id: "t1", kind: "text", name: "Text", parent: "f1", box: { x: 10, y: 80, w: 120, h: 24 }, text: "Hello" },
    ],
  }) as unknown as SceneJson;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-draft-scene-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a draft with no repo", () => {
  it("keeps the scene in <folder>/inspa/canvas.json and reads it back exactly", async () => {
    const home: SceneHome = { kind: "folder", dir };
    expect(await readDraftScene(home)).toEqual({ scene: null });
    await writeDraftScene(home, drawing());
    const file = path.join(dir, CANVAS_DOC_PATH);
    const onDisk = JSON.parse(readFileSync(file, "utf8"));
    expect(onDisk.scene).toEqual(drawing());
    expect(readFileSync(file, "utf8")).toMatch(/\n {2}"scene": \{\n/); // readable JSON that diffs
    expect((await readDraftScene(home)).scene).toEqual(drawing());
    // No temp files left behind by the atomic write.
    expect(readdirSync(path.dirname(file))).toEqual(["canvas.json"]);
  });

  it("keeps each draft frame's scene beside the canvas scene and keeps keys it doesn't know", async () => {
    const home: SceneHome = { kind: "folder", dir };
    mkdirSync(path.join(dir, "inspa"), { recursive: true });
    writeFileSync(path.join(dir, CANVAS_DOC_PATH), JSON.stringify({ frames: {}, screens: ["/welcome"] }));
    await writeDraftScene(home, drawing(), "draft-a");
    await writeDraftScene(home, { version: SCENE_VERSION, layers: [] });
    expect((await readDraftScene(home, "draft-a")).scene).toEqual(drawing());
    expect((await readDraftScene(home)).scene).toEqual({ version: SCENE_VERSION, layers: [] });
    expect(JSON.parse(readFileSync(path.join(dir, CANVAS_DOC_PATH), "utf8")).screens).toEqual(["/welcome"]);
  });

  it("refuses a scene that can't load, in a plain sentence, and writes nothing", async () => {
    const home: SceneHome = { kind: "folder", dir };
    const bad = { version: SCENE_VERSION, layers: [{ ...drawing().layers[1], parent: "missing" }] };
    await expect(writeDraftScene(home, bad)).rejects.toThrow(DraftSceneError);
    await expect(writeDraftScene(home, bad)).rejects.toThrow(/^That drawing can't be saved: /);
    await expect(writeDraftScene(home, drawing(), "../x")).rejects.toThrow(/no draft frame/);
    expect(existsSync(path.join(dir, CANVAS_DOC_PATH))).toBe(false);
  });

  it("opens a corrupt document as an empty drawing with a warning and keeps the bad file aside", async () => {
    const home: SceneHome = { kind: "folder", dir };
    mkdirSync(path.join(dir, "inspa"), { recursive: true });
    writeFileSync(path.join(dir, CANVAS_DOC_PATH), "{ not json");
    const got = await readDraftScene(home);
    expect(got.scene).toBeNull();
    expect(got.warning).toMatch(/couldn't be read, so this draft opened empty\. The old file is kept beside it as canvas\.json\.corrupt-\d+\./);
    const aside = readdirSync(path.join(dir, "inspa")).filter((f) => f.startsWith("canvas.json.corrupt-"));
    expect(aside).toHaveLength(1);
    expect(readFileSync(path.join(dir, "inspa", aside[0]!), "utf8")).toBe("{ not json");
    // The next save starts a fresh document.
    await writeDraftScene(home, drawing());
    expect((await readDraftScene(home)).scene).toEqual(drawing());
  });

  it("opens a scene that doesn't check out as empty, with a warning", async () => {
    const home: SceneHome = { kind: "folder", dir };
    mkdirSync(path.join(dir, "inspa"), { recursive: true });
    writeFileSync(path.join(dir, CANVAS_DOC_PATH), JSON.stringify({ scene: { version: 99, layers: [] } }));
    const got = await readDraftScene(home);
    expect(got.scene).toBeNull();
    expect(got.warning).toMatch(/couldn't be opened/);
  });
});

describe("drawn frames in a repo design", () => {
  let root: string;
  beforeEach(() => {
    root = path.join(dir, "repo");
    mkdirSync(root);
    sh(root, "init", "-q", "-b", "main");
    sh(root, "config", "user.email", "t@example.test");
    sh(root, "config", "user.name", "Test");
    writeFileSync(path.join(root, "README.md"), "hi\n");
    sh(root, "add", ".");
    sh(root, "commit", "-q", "-m", "init");
  });

  it("writes through the explore ref: readable there, git status clean, explore drafts unaffected", async () => {
    const home: SceneHome = { kind: "explore", root, sessionId: "s1" };
    expect(await readDraftScene(home)).toEqual({ scene: null });
    await writeDraftScene(home, drawing());
    await writeDraftScene(home, drawing(), "f-beside-welcome");
    expect(sh(root, "status", "--porcelain")).toBe("");
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
    const onRef = JSON.parse(sh(root, "cat-file", "blob", `${exploreRef("s1")}:${EXPLORE_CANVAS_FILE}`));
    expect(onRef.scene).toEqual(drawing());
    expect(onRef.frames["f-beside-welcome"]).toEqual(drawing());
    expect((await readDraftScene(home, "f-beside-welcome")).scene).toEqual(drawing());
    expect(await listExploreDrafts(root, "s1")).toEqual([]);
    // Two saves, two commits on the ref; HEAD is untouched.
    expect(sh(root, "rev-list", "--count", exploreRef("s1"))).toBe("2");
    expect(sh(root, "rev-list", "--count", "HEAD")).toBe("1");
  });

  it("opens a corrupt document on the ref as an empty drawing with a warning", async () => {
    const home: SceneHome = { kind: "explore", root, sessionId: "s2" };
    await writeDraftScene(home, drawing());
    // Put a bad document on the ref by hand.
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: "nope" }).toString().trim();
    const idx = path.join(dir, "idx");
    const env = { ...process.env, GIT_INDEX_FILE: idx };
    execFileSync("git", ["read-tree", exploreRef("s2")], { cwd: root, env });
    execFileSync("git", ["update-index", "--add", "--cacheinfo", `100644,${blob},${EXPLORE_CANVAS_FILE}`], { cwd: root, env });
    const tree = execFileSync("git", ["write-tree"], { cwd: root, env }).toString().trim();
    const commit = sh(root, "commit-tree", tree, "-p", exploreRef("s2"), "-m", "bad");
    sh(root, "update-ref", exploreRef("s2"), commit);
    const got = await readDraftScene(home);
    expect(got.scene).toBeNull();
    expect(got.warning).toMatch(/kept in this design's history/);
  });
});

/** MO-1's change for "hover colour and a 150 ms transition" on a draft button. */
const hoverChange = {
  transition: [{ property: "background-color", durationMs: 150, easing: "ease-out", delayMs: 0 }],
  states: { hover: [{ prop: "background-color", value: "#1d4ed8" }] },
};

describe("motion on draft elements (#1600)", () => {
  it("round-trips through the folder's canvas.json, versioned, beside the scene", async () => {
    const home: SceneHome = { kind: "folder", dir };
    await writeDraftScene(home, drawing(), "f1");
    expect(await readDraftMotion(home, "f1")).toEqual({});
    const entry = await writeDraftMotion(home, "r1", hoverChange, "f1");
    expect(entry).toEqual(hoverChange);
    const onDisk = JSON.parse(readFileSync(path.join(dir, CANVAS_DOC_PATH), "utf8"));
    expect(onDisk.motion).toEqual({ version: DRAFT_MOTION_VERSION, scenes: { f1: { r1: hoverChange } } });
    expect(onDisk.frames.f1).toEqual(drawing()); // the scene is kept
    expect(await readDraftMotion(home, "f1")).toEqual({ r1: hoverChange });
    // Saving the scene again keeps the motion.
    await writeDraftScene(home, drawing(), "f1");
    expect(await readDraftMotion(home, "f1")).toEqual({ r1: hoverChange });
    // Canvas-level elements are their own scene.
    await writeDraftMotion(home, "t1", { states: { enter: [{ prop: "opacity", value: "0" }] } });
    expect(await readDraftMotion(home)).toEqual({ t1: { transition: [], states: { enter: [{ prop: "opacity", value: "0" }] } } });
    expect(JSON.parse(readFileSync(path.join(dir, CANVAS_DOC_PATH), "utf8")).motion.scenes[CANVAS_MOTION_KEY]).toBeDefined();
  });

  it("merges a state by property, removes with an empty value, and drops an element with nothing left", () => {
    const one = applyDraftMotionPatch(undefined, hoverChange)!;
    const two = applyDraftMotionPatch(one, { states: { hover: [{ prop: "color", value: "white" }], active: [{ prop: "transform", value: "scale(0.98)" }] } })!;
    expect(two.states.hover).toEqual([
      { prop: "background-color", value: "#1d4ed8" },
      { prop: "color", value: "white" },
    ]);
    expect(two.transition).toEqual(hoverChange.transition);
    const three = applyDraftMotionPatch(two, {
      transition: [],
      states: {
        hover: [
          { prop: "background-color", value: "" },
          { prop: "color", value: "" },
        ],
        active: [{ prop: "transform", value: "" }],
      },
    });
    expect(three).toBeNull();
  });

  it("refuses a change that can't be written to CSS, in plain words, and writes nothing", async () => {
    const home: SceneHome = { kind: "folder", dir };
    for (const bad of [
      { states: { hover: [{ prop: "color", value: "red; } body { display: none" }] } },
      { states: { wiggle: [{ prop: "color", value: "red" }] } },
      { transition: [{ property: "background-color", durationMs: -1, easing: "ease", delayMs: 0 }] },
      { transition: [{ property: "color", durationMs: 100, easing: "url(x)", delayMs: 0 }] },
      {},
    ]) {
      await expect(writeDraftMotion(home, "r1", bad, "f1")).rejects.toThrow(DraftSceneError);
    }
    await expect(writeDraftMotion(home, "../x", hoverChange, "f1")).rejects.toThrow(/no draft element/);
    expect(existsSync(path.join(dir, CANVAS_DOC_PATH))).toBe(false);
  });

  it("skips a stored entry that doesn't check out, and a motion block from another version", async () => {
    const home: SceneHome = { kind: "folder", dir };
    mkdirSync(path.join(dir, "inspa"), { recursive: true });
    const file = path.join(dir, CANVAS_DOC_PATH);
    writeFileSync(file, JSON.stringify({ motion: { version: DRAFT_MOTION_VERSION, scenes: { f1: { r1: hoverChange, r2: { states: { hover: "red" } } } } } }));
    expect(await readDraftMotion(home, "f1")).toEqual({ r1: hoverChange });
    writeFileSync(file, JSON.stringify({ motion: { version: 99, scenes: { f1: { r1: hoverChange } } } }));
    expect(await readDraftMotion(home, "f1")).toEqual({});
  });

  it("×3 keeps the source's motion on every take, mapping layer ids when the take renamed them", async () => {
    const home: SceneHome = { kind: "folder", dir };
    await writeDraftMotion(home, "r1", hoverChange, "src");
    await copyDraftMotion(home, "src", ["take-a", "take-b", "take-c"]);
    for (const take of ["take-a", "take-b", "take-c"]) expect(await readDraftMotion(home, take)).toEqual({ r1: hoverChange });
    expect(await readDraftMotion(home, "src")).toEqual({ r1: hoverChange }); // the source keeps it
    // A pick or a throw-away of one take leaves the others' motion alone.
    await writeDraftMotion(home, "r1", { transition: [], states: { hover: [{ prop: "background-color", value: "" }] } }, "take-b");
    expect(await readDraftMotion(home, "take-b")).toEqual({});
    expect(await readDraftMotion(home, "take-a")).toEqual({ r1: hoverChange });
    expect(copyDraftSceneMotion({ r1: hoverChange, gone: hoverChange }, { r1: "b-r1" })).toEqual({ "b-r1": hoverChange });
  });

  it("writes plain CSS for Make it real, on the repo's motion tokens when it has them", () => {
    const css = draftMotionCss(".save-button", {
      transition: [{ property: "background-color", durationMs: 150, easing: "ease-out", delayMs: 0 }],
      states: { ...hoverChange.states, active: [{ prop: "transform", value: "scale(0.98)" }], enter: [{ prop: "opacity", value: "0" }] },
    });
    expect(css).toContain(".save-button {\n  transition: background-color 150ms ease-out;\n  animation: inspa-enter-save-button 150ms ease-out both;\n}");
    expect(css).toContain(".save-button:hover {\n  background-color: #1d4ed8;\n}");
    expect(css).toContain(".save-button:active {\n  transform: scale(0.98);\n}");
    expect(css).toContain("@keyframes inspa-enter-save-button {\n  from {\n    opacity: 0;\n  }\n}");
    const onTokens = draftMotionCss(".b", hoverChange, { "150ms": "var(--duration-fast)", "ease-out": "var(--ease-out)" });
    expect(onTokens).toContain("transition: background-color var(--duration-fast) var(--ease-out);");
    expect(onTokens).not.toMatch(/150ms|ease-out;/);
    expect(draftMotionCss(".b", { transition: [], states: {} })).toBe("");
  });
});

describe("motion on drawn frames in a repo design (#1600)", () => {
  it("rides the explore ref with git status clean", async () => {
    const root = path.join(dir, "repo");
    mkdirSync(root);
    sh(root, "init", "-q", "-b", "main");
    sh(root, "config", "user.email", "t@example.test");
    sh(root, "config", "user.name", "Test");
    writeFileSync(path.join(root, "README.md"), "hi\n");
    sh(root, "add", ".");
    sh(root, "commit", "-q", "-m", "init");
    const home: SceneHome = { kind: "explore", root, sessionId: "s1" };
    await writeDraftScene(home, drawing(), "f1");
    await writeDraftMotion(home, "r1", hoverChange, "f1");
    expect(sh(root, "status", "--porcelain")).toBe("");
    const onRef = JSON.parse(sh(root, "cat-file", "blob", `${exploreRef("s1")}:${EXPLORE_CANVAS_FILE}`));
    expect(onRef.motion.scenes.f1.r1).toEqual(hoverChange);
    expect(onRef.frames.f1).toEqual(drawing());
    expect(await readDraftMotion(home, "f1")).toEqual({ r1: hoverChange });
  });
});
