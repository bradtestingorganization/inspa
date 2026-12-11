import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import {
  DRAFT_PUBLIC_NOTICE,
  plainReason,
  shareNotice,
  shareWords,
  snapshotDrafts,
  snapshotFrames,
} from "./ShareLinks.js";

// E14 SY-3 › Trust and explore, draft column: "Share a link (live or snapshot, no Pages or branch words)".
const HOSTING = /\b(GitHub|GitLab|Pages|repos?|repositor(y|ies)|remotes?)\b/i;
const GIT_WORDS =
  /\b(PRs?|MR|branch(es)?|commits?|pull|push|merge|rebase|diffs?)\b/i;

/** Every sentence a set of words can show, with a sample screen name filled in. */
function sentences(draft: boolean): string[] {
  const w = shareWords(draft);
  return [
    w.snapshotNote,
    w.snapshotTitle("Invoices"),
    w.noTargets,
    w.unsupported,
    w.stillWorks,
    w.notLiveYet,
  ];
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
    expect(
      plainReason("The branch couldn't be pushed.", true, "plain", true),
    ).toBe("plain");
    expect(
      plainReason("The scan found a key in the bundle.", false, "plain", true),
    ).toBe("The scan found a key in the bundle.");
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
    expect(
      shareNotice(
        "Snapshot links are public: anyone with the link can open them.",
        true,
      ),
    ).toBe("Snapshot links are public: anyone with the link can open them.");
  });
});

describe("Share in a repo file is unchanged", () => {
  it("names GitHub Pages and lists Private", () => {
    const w = shareWords(false);
    expect(w.snapshotNote).toBe("GitHub Pages · free");
    expect(w.snapshotTitle("Invoices")).toBe(
      "A static copy of Invoices on your GitHub Pages",
    );
    expect(w.stillWorks).toBe("Live and Private links still work.");
  });

  it("keeps the host's notice and hides only git words while I ship code is off", () => {
    const host =
      "A snapshot on GitHub Pages is public to anyone with the link, even from a private repo.";
    expect(shareNotice(host, false)).toBe(host);
    expect(plainReason("GitHub Pages isn't turned on.", false, "plain")).toBe(
      "GitHub Pages isn't turned on.",
    );
    expect(plainReason("The branch couldn't be pushed.", false, "plain")).toBe(
      "plain",
    );
    expect(plainReason("The branch couldn't be pushed.", true, "plain")).toBe(
      "The branch couldn't be pushed.",
    );
  });
});

describe("draft frames in a snapshot (DX-3, #1197)", () => {
  const app = "http://127.0.0.1:5199";
  const screen: Frame = {
    id: "s1",
    name: "Invoices",
    route: "/invoices",
    x: 0,
    y: 0,
    w: 1280,
    h: 800,
    src: `${app}/invoices`,
  };
  const explore = (t: string): Frame => ({
    id: `explore:dense-${t}`,
    name: `Option ${t.toUpperCase()}`,
    route: `inspa/drafts/dense-${t}/A.tsx`,
    x: 0,
    y: 900,
    w: 640,
    h: 480.4,
    src: `${app}/__inspa/component?name=Dense${t.toUpperCase()}&file=x&single=1`,
  });
  const set = ["a", "b", "c"].map(explore);
  const take: Frame = {
    id: "take:plans:A",
    name: "Plans · A",
    route: "inspa/drafts/plans/A.tsx",
    x: 0,
    y: 0,
    w: 390,
    h: 844,
    src: `${app}/__inspa/proto/plans?take=A`,
  };
  const blank: Frame = {
    id: "bd:1",
    name: "New",
    route: "",
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    src: null,
    draft: true,
  };

  it("an explore set of three goes in as three drafts at their harness pages; screens stay frames", () => {
    expect(snapshotDrafts([screen, ...set], [])).toEqual(
      ["a", "b", "c"].map((t) => ({
        id: `explore-dense-${t}`,
        name: `Option ${t.toUpperCase()}`,
        route: `/__inspa/component?name=Dense${t.toUpperCase()}&file=x&single=1`,
        width: 640,
        height: 480,
      })),
    );
    expect(snapshotFrames([screen, ...set], []).map((f) => f.route)).toEqual([
      "/invoices",
    ]);
  });

  it("follows the selection, takes a screen draft's take, and skips a draft with no page or a page off the harness", () => {
    expect(
      snapshotDrafts([screen, ...set], ["explore:dense-b"]).map((d) => d.id),
    ).toEqual(["explore-dense-b"]);
    expect(snapshotDrafts([take, blank], [])).toEqual([
      {
        id: "take-plans-A",
        name: "Plans · A",
        route: "/__inspa/proto/plans?take=A",
        width: 390,
        height: 844,
      },
    ]);
    expect(
      snapshotDrafts([{ ...explore("d"), src: `${app}/admin` }], []),
    ).toEqual([]);
    expect(snapshotDrafts([screen], [])).toEqual([]);
  });

  it("ids are file-name safe and unique; at most 12 drafts", () => {
    const twins = [explore("a"), { ...explore("a"), id: "explore/dense-a" }];
    expect(snapshotDrafts(twins, []).map((d) => d.id)).toEqual([
      "explore-dense-a",
      "explore-dense-a-2",
    ]);
    const many = Array.from({ length: 15 }, (_, i) => ({
      ...explore("a"),
      id: `explore:x${i}`,
    }));
    expect(snapshotDrafts(many, [])).toHaveLength(12);
  });

  it("a draft file's words for nothing to snapshot name no host, git word, app or route", () => {
    expect(shareWords(true).noTargets).not.toMatch(HOSTING);
    expect(shareWords(true).noTargets).not.toMatch(GIT_WORDS);
  });
});
