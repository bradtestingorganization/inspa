import { describe, expect, it } from "vitest";
import { prBody } from "./handoff.js";
import { capPrBody, clipText, MAX_PR_BODY, safeText } from "./pr-body.js";
import { sessionPrBody, type SessionPrBodyInput, type SessionStep } from "./session/handoff.js";

const shotsInput = {
  shots: [{ label: "Page", beforeUrl: "http://b/", afterUrl: "http://a/" }],
  screenshots: ["shot-1-before.png", "shot-1-after.png"],
  repoUrl: "https://github.com/acme/app",
  rev: "abc123",
  storage: "Screenshots are in commit `abc123`:",
  designCheck: { findings: [] },
};

describe("capPrBody (#1294)", () => {
  it("returns a body that fits exactly as joined lines", () => {
    expect(capPrBody([["a", "b"], { items: [["1. x"], ["2. y"]], more: () => ["more"] }, ["c"]])).toBe("a\nb\n1. x\n2. y\nc");
  });

  it("cuts lists from the end, sharing the room fairly, and never exceeds max", () => {
    const big = { items: Array.from({ length: 100 }, (_, i) => [`${i}. ${"x".repeat(95)}`]), more: (n: number) => [`…and ${n} more`] };
    const small = { items: [["note 1"], ["note 2"]], more: (n: number) => [`…${n} notes`] };
    const out = capPrBody([["HEAD"], big, small, ["TAIL"]], 2_000);
    expect(out.length).toBeLessThanOrEqual(2_000);
    expect(out.startsWith("HEAD\n0. ")).toBe(true);
    expect(out).toMatch(/…and \d+ more\nnote 1\nnote 2\nTAIL$/);
  });

  it("hard-cuts with a note when the fixed parts alone are too long", () => {
    const out = capPrBody([["y".repeat(5_000)]], 1_000);
    expect(out.length).toBeLessThanOrEqual(1_000);
    expect(out).toContain("cut to fit GitHub's size limit");
  });

  it("clipText ends a cut text with an ellipsis", () => {
    expect(clipText("abcdef", 10)).toBe("abcdef");
    expect(clipText("abcdef", 4)).toBe("abc…");
  });
});

describe("session PR body size cap (#1294)", () => {
  const steps: SessionStep[] = Array.from({ length: 200 }, (_, i) => ({
    n: i + 1,
    kind: "prompt",
    text: `step ${i + 1} ${"p".repeat(5_000)}`,
    element: "Card · src/Card.tsx:4:2",
    files: ["src/Card.tsx"],
  }));
  const pinnedNotes = Array.from({ length: 100 }, (_, i) => ({
    n: i + 1,
    src: "src/Card.tsx:4:2",
    component: "Card",
    text: `note ${i + 1} ${"n".repeat(300)}`,
  }));
  const input = {
    name: "Long session",
    steps,
    excluded: [],
    notes: "Please look at the cards.",
    pinnedNotes,
    branch: "inspa/long-session",
    ...shotsInput,
  } as SessionPrBodyInput;

  it("keeps a 200-step, 100-note body under GitHub's limit with header, summary and screenshots", () => {
    const body = sessionPrBody(input);
    expect(body.length).toBeLessThanOrEqual(65_000);
    expect(MAX_PR_BODY).toBe(65_000);
    expect(body.startsWith("## Design handoff from Inspa\n\n**Session:** Long session · 200 steps\n\n## Steps\n\n1. step 1 ")).toBe(true);
    const listed = (body.match(/^\d+\. step /gm) ?? []).length;
    expect(listed).toBeGreaterThan(10);
    expect(body).toContain(`_…and ${200 - listed} more steps (see History in Inspa)_`);
    expect(body).toMatch(/_…and \d+ more notes \(see Notes in Inspa\)_/);
    expect(body).toContain("Please look at the cards.");
    expect(body).toContain("## Design-system check");
    expect(body).toContain("![before: Page](https://github.com/acme/app/blob/abc123/shot-1-before.png?raw=true)");
    expect(body).toContain("- `shot-1-after.png`");
    expect(body.trimEnd().endsWith("_")).toBe(true); // PR footer kept
  });

  it("clips one huge prompt or note instead of dropping everything", () => {
    const body = sessionPrBody({ ...input, steps: steps.slice(0, 1), pinnedNotes: [], notes: "z".repeat(200_000) });
    expect(body.length).toBeLessThanOrEqual(65_000);
    expect(body).toMatch(/^1\. step 1 p+…$/m);
    expect(body).not.toContain("more steps");
  });
});

describe("designer text can't break the PR body (#1294)", () => {
  const evil = "<!-- hide </details> ```js\n~~~\n@octocat and @acme/team";

  it("safeText neutralises comments, tags, fences and mentions", () => {
    const t = safeText(evil);
    expect(t).not.toContain("<");
    expect(t).not.toMatch(/(^|[^\\])`/);
    expect(t).not.toMatch(/^~~~/m);
    expect(t).not.toMatch(/@[A-Za-z]/);
    expect(t).toContain("&lt;!-- hide &lt;/details> \\`\\`\\`js");
    expect(t).toContain("@\u200Doctocat");
    expect(t).toContain("@‍acme/team");
    expect(safeText("a &lt; b & c")).toBe("a &amp;lt; b & c");
  });

  it("session body: prompt, notes, pinned notes and name render as text", () => {
    const body = sessionPrBody({
      name: "@octocat <b>s</b>",
      steps: [{ n: 1, kind: "prompt", text: "make it <!-- red ``` @octocat", files: ["src/A.tsx"] }],
      excluded: [],
      notes: "```\n</details>\n@octocat",
      pinnedNotes: [{ n: 1, src: "src/A.tsx:2:1", component: "App", text: "<!-- @octocat" }],
      branch: "inspa/s",
      ...shotsInput,
    } as SessionPrBodyInput);
    expect(body).not.toContain("<!--");
    expect(body).not.toContain("</details>");
    expect(body).not.toContain("```");
    expect(body).not.toMatch(/@octocat/);
    expect(body).toContain("1. make it &lt;!-- red \\`\\`\\` @‍octocat");
    expect(body).toContain("**Session:** @‍octocat &lt;b>s&lt;/b>");
    expect(body).toContain("## Before / after");
  });

  it("single-prompt body: prompt and notes render as text, and the body is capped", () => {
    const body = prBody({ prompt: evil, notes: "</details> @octocat", branch: "inspa/x", screenshots: [] });
    expect(body).not.toContain("<!--");
    expect(body).not.toContain("</details>");
    expect(body).not.toContain("```");
    expect(body).not.toMatch(/@octocat/);
    expect(body).toContain("> &lt;!-- hide");
    const huge = prBody({ prompt: "p".repeat(100_000), notes: "n".repeat(100_000), summary: "s".repeat(100_000), branch: "b", screenshots: [] });
    expect(huge.length).toBeLessThanOrEqual(65_000);
    expect(huge).toContain("## Before / after");
  });
});

it("lists what is still pretend", () => {
  const step: SessionStep = {
    kind: "manual",
    text: "Added Invite to the app",
    files: [],
    pretend: [{ what: "Sending the email", why: "No email service found" }],
  };
  const body = sessionPrBody({ ...shotsInput, name: "Invite", steps: [step], excluded: [], branch: "b" });
  expect(body).toContain("## Still pretend");
  expect(body).toContain("- Sending the email (No email service found)");
});
