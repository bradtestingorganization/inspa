/**
 * Make it real links a draft to a repo (#722, FR-19; master doc › Decisions › Words, Context, Wireframe kit): linking
 * never converts or moves the canvas. The draft's placed wireframe kit parts become the repo's components, its own
 * context moves into the repo's `inspa/context/` (#595's store), and the agent's draft prompt names the kit only while
 * no repo is linked (#569).
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readBlankArrangement, writeBlankDraft, type DraftPlacement } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDraftContext, listContext, listDraftContext } from "./context-store.js";
import {
  BlankDraftError,
  blankDraftLibrary,
  draftLinkTargets,
  draftPromptLibrary,
  linkDraftToRepo,
  makeDraftReal,
  projectRepoLinked,
  prototypePrompt,
  swapKitPlacements,
  WIREFRAME_IMPORT,
} from "./prototypes.js";

const ledgerly = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));

let dir: string;
let repo: string;
let computer: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-link-draft-"));
  repo = join(dir, "ledgerly");
  computer = join(dir, "computer");
  mkdirSync(computer);
  cpSync(ledgerly, repo, { recursive: true, filter: (src) => !/node_modules|[\\/]dist[\\/]?$|[\\/]inspa[\\/]?$/.test(src) });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const KIT: DraftPlacement[] = [
  { id: "nav", component: "WFNav", importPath: WIREFRAME_IMPORT, x: 0, y: 0, width: 640, height: 48 },
  { id: "save", component: "WFButton", importPath: WIREFRAME_IMPORT, x: 0, y: 136, width: 96, height: 32, props: { label: "Save", variant: "solid" } },
  { id: "card", component: "WFCard", importPath: WIREFRAME_IMPORT, x: 120, y: 136, width: 200, height: 120 },
];

describe("swapKitPlacements", () => {
  it("swaps each kit part the repo has for its component, keeps the rest, and never moves anything", () => {
    const library = blankDraftLibrary(repo);
    const button = library.find((c) => c.name === "Button");
    expect(button?.file).toMatch(/components\/Button\.tsx$/);
    const { placements, swapped, kept } = swapKitPlacements(KIT, library);
    expect(swapped.map((s) => [s.id, s.from, s.to.name])).toEqual([
      ["save", "WF-Button", "Button"],
      ["card", "WF-Card", "Card"],
    ]);
    expect(kept).toEqual(["nav"]);
    expect(placements[1]).toEqual({
      id: "save",
      component: "Button",
      importPath: button!.file,
      x: 0,
      y: 136,
      width: 96,
      height: 32,
      props: { children: "Save" },
    });
    expect(placements[0]).toEqual(KIT[0]);
    for (const [i, p] of placements.entries()) expect([p.x, p.y, p.width, p.height]).toEqual([KIT[i]!.x, KIT[i]!.y, KIT[i]!.width, KIT[i]!.height]);
  });

  it("with no repo library (a repo-less draft), nothing swaps", () => {
    const { swapped, kept } = swapKitPlacements(KIT, blankDraftLibrary(computer));
    expect(swapped).toEqual([]);
    expect(kept).toEqual(["nav", "save", "card"]);
  });
});

describe("linkDraftToRepo", () => {
  it("moves the draft's context into the repo's inspa/context/ and swaps the kit", () => {
    addDraftContext(computer, "welcome", { kind: "doc", name: "brief", content: "draft brief" });
    addDraftContext(computer, "welcome", { kind: "link", name: "Moodboard", url: "https://example.test/mood" });
    const link = linkDraftToRepo({ from: computer, draft: "welcome", toRoot: repo, placements: KIT });
    expect(link.context.map((e) => e.name)).toEqual(["brief.md", "moodboard.link.md"]);
    expect(listContext(repo).map((e) => e.name)).toEqual(["brief.md", "moodboard.link.md"]);
    expect(existsSync(join(repo, "inspa", "context", "brief.md"))).toBe(true);
    expect(listDraftContext(computer, "welcome")).toEqual([]);
    expect(link.placements.find((p) => p.id === "save")?.component).toBe("Button");
    expect(link.kept).toEqual(["nav"]);
  });
});

describe("the draft prompt's library (#569)", () => {
  it("names the wireframe kit while no repo is linked, the app's own components once one is", () => {
    expect(draftPromptLibrary(computer)).toBe("kit");
    expect(draftPromptLibrary(repo)).toBe("repo");
    const kit = prototypePrompt("inspa/drafts/welcome/A.tsx", "A welcome screen", undefined, "kit");
    expect(kit).toContain(`from "${WIREFRAME_IMPORT}"`);
    expect(kit).toContain("WFButton");
    expect(kit).not.toContain("the app's own components");
    const own = prototypePrompt("inspa/drafts/welcome/A.tsx", "A welcome screen");
    expect(own).toContain("the app's own components");
    expect(own).not.toContain(WIREFRAME_IMPORT);
  });
});

describe("makeDraftReal: Make it real, written", () => {
  it("writes the draft into the repo with the repo's components, moves its context, brings its intent, and keeps the original", async () => {
    await writeBlankDraft(computer, "welcome", KIT);
    writeFileSync(join(computer, "inspa", "drafts", "welcome", "intent.md"), "---\ndraft: welcome\n---\n## Asked\nA welcome screen\n");
    addDraftContext(computer, "welcome", { kind: "doc", name: "brief", content: "draft brief" });
    const before = readBlankArrangement(computer, "welcome");

    const made = await makeDraftReal({ from: computer, draft: "welcome", toRoot: repo });

    expect(made).toMatchObject({ name: "welcome", root: repo, file: "inspa/drafts/welcome/A.tsx", kept: ["nav"] });
    expect(made.swapped.map((s) => s.to.name)).toEqual(["Button", "Card"]);
    expect(made.files).toEqual(
      expect.arrayContaining(["inspa/drafts/welcome/A.tsx", "inspa/drafts/welcome/arrangement.json", "inspa/drafts/welcome/intent.md"]),
    );
    // The repo's copy renders with the repo's components; the kit part it has nothing like stays a kit part.
    const code = readFileSync(join(repo, "inspa", "drafts", "welcome", "A.tsx"), "utf8");
    expect(code).toMatch(/import \{[^}]*\bButton\b[^}]*\} from "/);
    expect(code).toContain("<Button");
    expect(code).toContain("WFNav");
    const linked = readBlankArrangement(repo, "welcome")!;
    expect(linked.map((p) => p.component)).toEqual(["WFNav", "Button", "Card"]);
    // Linking never moves the canvas.
    for (const [i, p] of linked.entries()) expect([p.x, p.y, p.width, p.height]).toEqual([KIT[i]!.x, KIT[i]!.y, KIT[i]!.width, KIT[i]!.height]);
    expect(readFileSync(join(repo, "inspa", "drafts", "welcome", "intent.md"), "utf8")).toContain("A welcome screen");
    // The context moved; the original draft is otherwise untouched.
    expect(listContext(repo).map((e) => e.name)).toEqual(["brief.md"]);
    expect(listDraftContext(computer, "welcome")).toEqual([]);
    expect(readBlankArrangement(computer, "welcome")).toEqual(before);
  });

  it("refuses a repo that already has a draft by that name, before anything moves", async () => {
    await writeBlankDraft(computer, "welcome", KIT);
    addDraftContext(computer, "welcome", { kind: "doc", name: "brief", content: "draft brief" });
    await writeBlankDraft(repo, "welcome", []);
    const err = await makeDraftReal({ from: computer, draft: "welcome", toRoot: repo }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BlankDraftError);
    expect(err).toMatchObject({ status: 409, reason: "exists" });
    expect(listDraftContext(computer, "welcome").map((e) => e.name)).toEqual(["brief.md"]);
    expect(listContext(repo)).toEqual([]);
  });

  it("refuses a draft that isn't a blank draft (404) and a name that isn't a draft name (400)", async () => {
    await expect(makeDraftReal({ from: computer, draft: "nope", toRoot: repo })).rejects.toMatchObject({ status: 404, reason: "not-found" });
    await expect(makeDraftReal({ from: computer, draft: "../x", toRoot: repo })).rejects.toMatchObject({ status: 400, reason: "invalid-name" });
  });

  it("linking a kit draft to the project that holds it rewrites it in place with that project's components", async () => {
    await writeBlankDraft(repo, "welcome", []);
    // A kit draft kept in the repo (made before the repo had a library, say): its Button becomes the repo's.
    writeFileSync(join(repo, "inspa", "drafts", "welcome", "arrangement.json"), JSON.stringify({ placements: [KIT[0], KIT[1]] }));
    const made = await makeDraftReal({ from: repo, draft: "welcome", toRoot: repo });
    expect(made.swapped.map((s) => s.id)).toEqual(["save"]);
    expect(readBlankArrangement(repo, "welcome")!.map((p) => p.component)).toEqual(["WFNav", "Button"]);
  });
});

describe("draftLinkTargets: the repos Make it real may write to", () => {
  it("is the served project plus the projects this computer has opened that still exist, each once", () => {
    const recents = join(dir, "recents.json");
    const at = new Date().toISOString();
    writeFileSync(
      recents,
      JSON.stringify({
        version: 1,
        projects: [
          { path: repo, name: "ledgerly", lastOpened: at, framework: "vite" },
          { path: computer, name: "computer", lastOpened: at, framework: "vite" },
          { path: join(dir, "gone"), name: "gone", lastOpened: at, framework: "vite" },
        ],
      }),
    );
    const last = (p: string) => p.split(/[\\/]/).pop();
    expect(draftLinkTargets(computer, recents).map(last)).toEqual(["computer", "ledgerly"]);
    expect(draftLinkTargets(computer, join(dir, "none.json")).map(last)).toEqual(["computer"]);
  });
});

describe("projectRepoLinked: the fact the editor's depth follows (Files, not modes)", () => {
  it("is true for a canvas opened from a repo (a git work tree at the folder or above) and false for any other", () => {
    // The temp folder itself must not sit inside a repo, or nothing under it can be a draft.
    if (projectRepoLinked(dir)) return;
    expect(projectRepoLinked(computer)).toBe(false);
    mkdirSync(join(repo, ".git"));
    expect(projectRepoLinked(repo)).toBe(true);
    mkdirSync(join(repo, "site"));
    expect(projectRepoLinked(join(repo, "site"))).toBe(true);
  });
});
