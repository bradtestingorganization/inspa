import { describe, expect, it } from "vitest";
import { DRAFT_PUBLIC_NOTICE, plainReason, shareNotice, shareWords } from "./ShareLinks.js";

// E14 SY-3 › Trust and explore, draft column: "Share a link (live or snapshot, no Pages or branch words)".
const HOSTING = /\b(GitHub|GitLab|Pages|repos?|repositor(y|ies)|remotes?)\b/i;
const GIT_WORDS = /\b(PRs?|MR|branch(es)?|commits?|pull|push|merge|rebase|diffs?)\b/i;

/** Every sentence a set of words can show, with a sample screen name filled in. */
function sentences(draft: boolean): string[] {
  const w = shareWords(draft);
  return [w.snapshotNote, w.snapshotTitle("Invoices"), w.noTargets, w.unsupported, w.stillWorks, w.notLiveYet];
}

describe("Share in a draft file (SY-3, FR-17, #315)", () => {
  it("never names GitHub, Pages, a repo or a git word", () => {
    for (const s of sentences(true)) {
      expect(s).not.toMatch(HOSTING);
      expect(s).not.toMatch(GIT_WORDS);
    }
    expect(shareWords(true).snapshotNote).toBe("free");
  });

  it("lists Live and Snapshot only: Private is a repo file's, and nothing points to it", () => {
    expect(shareWords(true).privateLink).toBe(false);
    expect(shareWords(true).stillWorks).not.toMatch(/Private/);
    expect(shareWords(false).privateLink).toBe(true);
  });

  it("lists Session rules only in a repo file: a draft file's Share is a link only", () => {
    expect(shareWords(true).sessionRules).toBe(false);
    expect(shareWords(false).sessionRules).toBe(true);
  });

  it("doesn't tell a draft file to pick a screen of the app it doesn't have", () => {
    expect(shareWords(true).noTargets).not.toMatch(/\bapp\b|route/i);
  });

  it("replaces a host reason that names GitHub, Pages or a repo, even with I ship code on", () => {
    const pagesOff = `GitHub Pages isn't turned on for acme/ledgerly. You can publish a snapshot now.`;
    expect(plainReason(pagesOff, false, "plain", true)).toBe("plain");
    expect(plainReason(pagesOff, true, "plain", true)).toBe("plain");
    expect(plainReason("The branch couldn't be pushed.", true, "plain", true)).toBe("plain");
    expect(plainReason("The scan found a key in the bundle.", false, "plain", true)).toBe("The scan found a key in the bundle.");
  });

  it("keeps the public warning, in plain words, when the host's notice names Pages", () => {
    const host =
      "A snapshot on GitHub Pages is public to anyone with the link, even from a private repo. It shows the frames you pick with sample data, never your data, session or keys.";
    const shown = shareNotice(host, true);
    expect(shown).toBe(DRAFT_PUBLIC_NOTICE);
    expect(shown).toMatch(/public/);
    expect(shown).toMatch(/anyone with the link/);
    expect(shown).not.toMatch(HOSTING);
    expect(shareNotice("", true)).toBe(DRAFT_PUBLIC_NOTICE);
    // A plain notice from the host is shown as it is.
    expect(shareNotice("Snapshot links are public: anyone with the link can open them.", true)).toBe(
      "Snapshot links are public: anyone with the link can open them.",
    );
  });
});

describe("Share in a repo file is unchanged", () => {
  it("names GitHub Pages and lists Private", () => {
    const w = shareWords(false);
    expect(w.snapshotNote).toBe("GitHub Pages · free");
    expect(w.snapshotTitle("Invoices")).toBe("A static copy of Invoices on your GitHub Pages");
    expect(w.stillWorks).toBe("Live and Private links still work.");
  });

  it("keeps the host's notice and hides only git words while I ship code is off", () => {
    const host = "A snapshot on GitHub Pages is public to anyone with the link, even from a private repo.";
    expect(shareNotice(host, false)).toBe(host);
    expect(plainReason("GitHub Pages isn't turned on.", false, "plain")).toBe("GitHub Pages isn't turned on.");
    expect(plainReason("The branch couldn't be pushed.", false, "plain")).toBe("plain");
    expect(plainReason("The branch couldn't be pushed.", true, "plain")).toBe("The branch couldn't be pushed.");
  });
});
