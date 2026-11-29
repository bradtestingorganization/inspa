/**
 * Make it real links a draft to a repo (#722, FR-19; master doc › Decisions › Words, Context, Wireframe kit): linking
 * never converts or moves the canvas. The draft's placed wireframe kit parts become the repo's components, its own
 * context moves into the repo's `inspa/context/` (#595's store), and the agent's draft prompt names the kit only while
 * no repo is linked (#569).
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DraftPlacement } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDraftContext, listContext, listDraftContext } from "./context-store.js";
import { blankDraftLibrary, draftPromptLibrary, linkDraftToRepo, prototypePrompt, swapKitPlacements, WIREFRAME_IMPORT } from "./prototypes.js";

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
