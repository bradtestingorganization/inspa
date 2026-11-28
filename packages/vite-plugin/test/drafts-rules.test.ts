/**
 * The plugin serves drafts (#28) from the paths @inspa/core writes them at, but it can't import core
 * at run time, so it keeps its own copy of the two rules: a screen's file (`inspa/drafts/<slug>/A.tsx`)
 * and a proposal's folder (kebab case). This pins each copy to core's.
 */
import { DRAFT_FIRST_TAKE, DRAFTS_PATH, isDraftName, proposalDraftFiles, proposalDraftName, screenDraftFile } from "@inspa/core";
import { describe, expect, it } from "vitest";
import { DRAFTS_DIR, PROTOTYPE_TAKE, isPrototypeSlug, prototypeFile } from "../src/prototype.js";
import { proposalFolder, proposalModuleFile } from "../src/proposal.js";

const SLUGS = ["welcome", "pricing-v2", "a", "0", "a-b-c", "-a", "a-", "A", "a_b", "a/b", "..", "", "a".repeat(64), "a".repeat(65), "été"];
const NAMES = ["StatCardDense", "HTMLBox", "HtmlBox", "StatusCell", "A", "AB", "ABCd", "X2Y", "Ab9Cd", "statCard", "Stat-Card", "../X", `A${"b".repeat(63)}`, `A${"b".repeat(64)}`, ""];

describe("draft rules match @inspa/core", () => {
  it("names the drafts folder and the first take the same", () => {
    expect(DRAFTS_DIR).toBe(DRAFTS_PATH);
    expect(PROTOTYPE_TAKE).toBe(DRAFT_FIRST_TAKE);
  });

  it("takes the same slugs and puts each screen at the same file", () => {
    for (const slug of SLUGS) {
      expect(isPrototypeSlug(slug), slug).toBe(isDraftName(slug));
      if (isDraftName(slug)) expect(prototypeFile(slug)).toBe(screenDraftFile(slug));
    }
  });

  it("gives each proposal the same folder and file", () => {
    for (const name of NAMES) {
      expect(proposalFolder(name), name).toBe(proposalDraftName(name));
      expect(proposalModuleFile(name), name).toBe(proposalDraftName(name) ? proposalDraftFiles(name).file : undefined);
    }
  });
});
