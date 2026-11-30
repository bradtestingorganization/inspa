/** The way out's words by file depth, and the git-word guard over them (#722; Decisions › Send to dev, No git words, Words). */
import { describe, expect, it } from "vitest";
import { FILE_DEPTHS, showsGit, type FileDepth } from "./fileDepth.js";
import { LEAVING_OUTCOMES, leavingCopy } from "./leaving.js";
import { gitWordsIn, shellDepth } from "./shell.js";

/** Every string a person can read on the way out at `depth`: the sheet's words, and the shell's leaving button. */
function stringsAt(depth: FileDepth): string[] {
  const c = leavingCopy(depth);
  const out = [c.dialogLabel, c.sticker, c.note, c.submit, c.pending];
  for (const n of [0, 1, 3]) out.push(c.title(n));
  for (const o of LEAVING_OUTCOMES) out.push(c.doneTitle(o));
  const shell = shellDepth(depth);
  out.push(shell.leaving.label, shell.placeholder);
  return out.filter((s) => s !== "");
}

describe("leavingCopy by file depth", () => {
  it("a draft and a repo file send to dev, in plain words", () => {
    for (const d of ["draft", "repo"] as const) {
      const c = leavingCopy(d);
      expect(c.dialogLabel).toBe("Send to dev");
      expect(c.submit).toBe("Send to dev");
      expect(c.title(1)).toBe("Send 1 change to dev");
      expect(c.title(3)).toBe("Send 3 changes to dev");
    }
    // The plain repo sheet lost "One branch and a draft PR…" and "Branch pushed".
    expect(leavingCopy("repo").note).not.toMatch(/branch|PR\b/i);
    expect(LEAVING_OUTCOMES.map((o) => leavingCopy("repo").doneTitle(o))).not.toContain("Branch pushed");
  });

  it("repo+code (I ship code) opens a pull request, and may say so", () => {
    const c = leavingCopy("repo+code");
    expect(c.dialogLabel).toBe("Open pull request");
    expect(c.submit).toBe("Open pull request");
    expect(c.doneTitle("pushed")).toBe("Branch pushed");
  });

  it("never says Make it real: that word means only linking a draft to a repo (Decisions › Words)", () => {
    for (const d of FILE_DEPTHS) {
      const c = leavingCopy(d);
      const words = [c.dialogLabel, c.sticker, c.note, c.submit, c.pending, c.title(2), ...LEAVING_OUTCOMES.map((o) => c.doneTitle(o))];
      for (const w of words) expect(w, `${d}: ${w}`).not.toMatch(/make it real/i);
    }
  });
});

describe("the git-word guard over the way out (Decisions › No git words)", () => {
  for (const depth of FILE_DEPTHS) {
    it(`${depth}: ${showsGit(depth) ? "git words allowed" : "no git words in any string"}`, () => {
      const strings = stringsAt(depth);
      expect(strings.length).toBeGreaterThan(10);
      if (!showsGit(depth)) {
        for (const s of strings) expect(gitWordsIn(s), `${depth}: ${s}`).toEqual([]);
      } else {
        // With "I ship code" the sheet names the pull request and the branch: that's the point of the setting.
        expect(strings.some((s) => gitWordsIn(s).length > 0)).toBe(true);
      }
    });
  }
});
