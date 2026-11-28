// #149: the Edited badge (on and off by the session's steps) and the Design footer's target and words.
import { describe, expect, it } from "vitest";
import type { SessionStep } from "./api/session.js";
import { plainCode, projectStylingWords, selectionEdited, srcFile, stylesheetStyling, writeFooterText, writeTarget } from "./writeTarget.js";

const step = (n: number, over: Partial<SessionStep> = {}): SessionStep => ({ n, kind: "inspector", at: "", ...over });
const start = step(0, { kind: "start" });
const pill = { src: "src/components/StatusPill.tsx:16:10", usage: "src/billing/InvoiceTable.tsx:52:15" };
const title = { src: "src/layout/PageHeader.tsx:14:7" };

describe("selectionEdited (the top bar's Edited badge)", () => {
  it("is off with no session, no selection, or only the session start", () => {
    expect(selectionEdited(null, title)).toBe(false);
    expect(selectionEdited({ cur: 0, steps: [start] }, null)).toBe(false);
    expect(selectionEdited({ cur: 0, steps: [start] }, title)).toBe(false);
  });

  it("is on when a live step targeted the element, by file and line (any column, any selection token)", () => {
    const steps = [start, step(1, { src: "src/layout/PageHeader.tsx:14:3#r2.m5" })];
    expect(selectionEdited({ cur: 1, steps }, title)).toBe(true);
    expect(selectionEdited({ cur: 1, steps }, { src: "src/layout/PageHeader.tsx:15:7" })).toBe(false);
    expect(selectionEdited({ cur: 1, steps }, { src: "src/layout/Other.tsx:14:7" })).toBe(false);
  });

  it("goes off when Undo steps back past the step, and comes back with Redo", () => {
    const steps = [start, step(1, { src: "src/App.tsx:3:1" }), step(2, { src: title.src })];
    expect(selectionEdited({ cur: 2, steps }, title)).toBe(true);
    expect(selectionEdited({ cur: 1, steps }, title)).toBe(false);
    expect(selectionEdited({ cur: 0, steps }, title)).toBe(false);
  });

  it("counts a multi-select step's other elements (`also`)", () => {
    const steps = [start, step(1, { src: "src/App.tsx:3:1", also: [{ src: title.src }] })];
    expect(selectionEdited({ cur: 1, steps }, title)).toBe(true);
  });

  it("counts a component instance's call site and, for its root, a change to the component's file", () => {
    expect(selectionEdited({ cur: 1, steps: [start, step(1, { src: pill.usage })] }, pill)).toBe(true);
    expect(selectionEdited({ cur: 1, steps: [start, step(1, { src: "src/components/StatusPill.tsx:20:3" })] }, pill)).toBe(true);
    expect(selectionEdited({ cur: 1, steps: [start, step(1, { kind: "prompt", files: ["src/components/StatusPill.tsx"] })] }, pill)).toBe(true);
    // A plain element is not edited by another change in its file.
    expect(selectionEdited({ cur: 1, steps: [start, step(1, { files: ["src/layout/PageHeader.tsx"], src: "src/layout/PageHeader.tsx:20:3" })] }, title)).toBe(false);
  });
});

describe("writeTarget (where a direct edit goes)", () => {
  it("is Tailwind classes in the element's own file in a Tailwind project", () => {
    expect(writeTarget({ src: "src/components/StatusPill.tsx:16:10", tailwind: true, rule: null })).toEqual({
      file: "src/components/StatusPill.tsx",
      styling: "Tailwind classes",
    });
  });

  it("is the element's own stylesheet rule otherwise: CSS Modules or plain CSS", () => {
    expect(writeTarget({ src: pill.src, tailwind: false, rule: { file: "src/components/StatusPill.css" } })).toEqual({
      file: "src/components/StatusPill.css",
      styling: "plain CSS",
    });
    expect(writeTarget({ src: pill.src, tailwind: false, rule: { file: "src/Card.module.css" } })?.styling).toBe("CSS Modules");
    expect(stylesheetStyling("a/B.MODULE.CSS")).toBe("CSS Modules");
  });

  it("with no rule found, is the element's own file, styled as the project is", () => {
    expect(writeTarget({ src: pill.src, tailwind: false, rule: null, projectStyling: "Plain CSS" })).toEqual({
      file: "src/components/StatusPill.tsx",
      styling: "plain CSS",
    });
    expect(writeTarget({ src: pill.src, tailwind: false, rule: null, projectStyling: "CSS Modules" })?.styling).toBe("CSS Modules");
    expect(projectStylingWords("Tailwind v4")).toBe("Tailwind classes");
    expect(projectStylingWords("Sass")).toBeNull();
  });

  it("is not known with nothing selected, an unknown styling, or in the component view without a rule", () => {
    expect(writeTarget({ src: null, tailwind: true, rule: null })).toBeNull();
    expect(writeTarget({ src: pill.src, tailwind: false, rule: null })).toBeNull();
    expect(writeTarget({ src: pill.src, tailwind: false, rule: undefined, projectStyling: "Sass" })).toBeNull();
    expect(writeTarget({ src: pill.src, tailwind: false, rule: null, projectStyling: "Plain CSS", componentView: true })).toBeNull();
    // In the component view a known target still shows.
    expect(writeTarget({ src: pill.src, tailwind: false, rule: { file: "src/a.css" }, componentView: true })?.file).toBe("src/a.css");
    expect(writeTarget({ src: pill.src, tailwind: true, rule: null, componentView: true })?.styling).toBe("Tailwind classes");
  });

  it("carries why an element has no direct-write path", () => {
    expect(writeTarget({ src: pill.src, tailwind: false, rule: { file: "src/x.css" }, agentOnly: { why: "Its class is shared." } })?.agentOnly).toBe(
      "Its class is shared.",
    );
  });

  it("reads the file of a location", () => {
    expect(srcFile("src/A.tsx:1:2")).toBe("src/A.tsx");
    expect(srcFile("src/A.tsx:1:2#r1.m2")).toBe("src/A.tsx");
    expect(srcFile("src/A.tsx")).toBe("src/A.tsx");
  });
});

describe("writeFooterText", () => {
  const tw = { file: "src/components/StatusPill.tsx", styling: "Tailwind classes" as const };

  it("names the file and the styling in Pro", () => {
    expect(writeFooterText(tw, { filePaths: true, name: "Status pill" })).toEqual({
      where: "StatusPill.tsx",
      how: " as Tailwind classes",
      tail: "No agent, one undo.",
    });
    expect(writeFooterText({ file: "src/B.module.css", styling: "CSS Modules" }, { filePaths: true, name: "B" }).how).toBe(" as CSS Modules");
    expect(writeFooterText({ file: "src/B.css", styling: "plain CSS" }, { filePaths: true, name: "B" }).how).toBe(" as plain CSS");
  });

  it("names the element plainly in Simple, with no file", () => {
    expect(writeFooterText(tw, { filePaths: false, name: "Status pill" })).toEqual({ where: "Status pill’s code", how: "", tail: "No agent, one undo." });
    expect(plainCode("Page header")).toBe("Page header’s code");
  });

  it("says the agent makes it for an element with no direct-write path", () => {
    expect(writeFooterText({ ...tw, agentOnly: "Shared." }, { filePaths: true, name: "x" }).tail).toBe("Your agent makes it, one undo.");
  });
});
