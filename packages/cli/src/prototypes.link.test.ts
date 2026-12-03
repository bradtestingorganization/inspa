/**
 * The agent's draft prompt names the wireframe kit only while no repo is linked (#569), and the editor's depth follows
 * whether the canvas is linked to a repo (#722).
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { draftPromptLibrary, projectRepoLinked, prototypePrompt, WIREFRAME_IMPORT } from "./prototypes.js";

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
