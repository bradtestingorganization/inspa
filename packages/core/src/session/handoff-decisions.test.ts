import { describe, expect, it } from "vitest";
import type { Decision } from "@inspa/protocol";
import { decisionsSection, handoffDecisions, MAX_HANDOFF_DECISIONS } from "./handoff-decisions.js";
import { sessionPrBody } from "./handoff.js";

const flow = (session: string, name: string, step?: number): Decision => ({
  id: `pick:${session}:${name}`,
  kind: "flow",
  name,
  who: { by: "Maya, with Claude Code", person: "Maya", agent: "Claude Code" },
  about: { screen: "/invoices" },
  asked: "Make overdue rows louder",
  chosen: { letter: "A", summary: "tinted row", why: "scans fastest" },
  losers: [{ letter: "B", summary: "pill only", reasons: ["too quiet"], lives: { kind: "explore-draft", id: `${name}-b`, session } }],
  criteria: ["scannability"],
  votes: [{ letter: "A", who: "@sam", reason: "<b>clear</b>" }],
  links: step === undefined ? {} : { step, session },
});
const draft = (name: string): Decision => ({
  id: `draft:${name}`,
  kind: "draft",
  name,
  who: {},
  about: { screen: name },
  chosen: { letter: "B", summary: "big preview" },
  losers: [{ letter: "A", summary: "stat first", reasons: [], lives: { kind: "draft", draft: name, letter: "A" } }],
  criteria: [],
  votes: [],
  links: { draft: name },
});

describe("handoffDecisions (#686)", () => {
  it("keeps this design's picks on ticked steps, old picks with no step, and drafts promoted here only", () => {
    const index = [flow("s1", "rows", 2), flow("s1", "header", 3), flow("s1", "old"), flow("s2", "other", 2), draft("welcome"), draft("loose")];
    const got = handoffDecisions(index, { session: "s1", steps: [1, 2], drafts: ["welcome"] });
    expect(got.map((d) => d.id)).toEqual(["pick:s1:rows", "pick:s1:old", "draft:welcome"]);
    expect(handoffDecisions(index, { session: "s1", steps: [] }).map((d) => d.id)).toEqual(["pick:s1:old"]);
  });
});

describe("decisionsSection (#686)", () => {
  it("lists the pick in the designer's words, made safe for markdown, with no section without picks", () => {
    expect(decisionsSection([])).toEqual([]);
    const text = decisionsSection([flow("s1", "rows", 2), draft("welcome")]).join("\n");
    expect(text).toContain("## Decisions");
    expect(text).toContain("- **Make overdue rows louder (/invoices)**");
    expect(text).toContain("  - Chose A, tinted row. Why: “scans fastest”");
    expect(text).toContain("  - Judged on: scannability");
    expect(text).toContain("  - 1 vote: A (@‍sam): “&lt;b>clear&lt;/b>”");
    expect(text).toContain("  - Not picked: B, pill only: “too quiet” (kept as an explore draft)");
    expect(text).toContain("  - Not picked: A, stat first (kept in the draft)");
    expect(text).toContain("  - Picked by Maya, with Claude Code");
    // No git words (master doc › Decisions › No git words), whoever reads it.
    expect(text).not.toMatch(/\b(?:git|commits?|branch(?:es)?|push|pull|merge|diff|refs?|PRs?|pull requests?)\b/i);
  });

  it("caps the list and counts the rest", () => {
    const many = Array.from({ length: MAX_HANDOFF_DECISIONS + 3 }, (_, i) => flow("s1", `p${i}`, 1));
    const text = decisionsSection(many).join("\n");
    expect(text.match(/^- \*\*/gm)).toHaveLength(MAX_HANDOFF_DECISIONS);
    expect(text).toContain("…and 3 more picks (see Decisions in inspa)");
  });

  it("goes into the session summary after the designer's notes, and the body is unchanged without picks", () => {
    const input = { name: "Calm", steps: [], excluded: [], shots: [], branch: "inspa/calm", screenshots: [], designCheck: { findings: [] } };
    const plain = sessionPrBody(input);
    expect(plain).not.toContain("## Decisions");
    const body = sessionPrBody({ ...input, decisions: [flow("s1", "rows", 1)] });
    expect(body.indexOf("**Designer's notes**")).toBeLessThan(body.indexOf("## Decisions"));
    expect(body.replace(decisionsSection([flow("s1", "rows", 1)]).join("\n") + "\n", "")).toBe(plain);
  });
});
