import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";

/** The answers below are shaped as cli `sketch-drafts-api.ts` and core `draft-sketch.ts` build them. */
const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

describe("make this commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("GET", "/api/sketch-drafts/library")?.name).toBe("canvas.sketchLibrary");
    expect(findCommand("POST", "/api/sketch-drafts")?.name).toBe("canvas.makeSketchDraft");
    expect(findCommand("GET", "/api/sketch-drafts")).toBeUndefined();
  });

  it("check the library", () => {
    const { response } = cmd("GET", "/api/sketch-drafts/library");
    const components = [
      { name: "Button", importPath: "src/components/Button.tsx", textProp: "children" },
      { name: "Tag", importPath: "src/Tag.tsx" },
    ];
    expect(response.safeParse({ components }).success).toBe(true);
    expect(response.safeParse({ components: [{ name: "", importPath: "src/Tag.tsx" }] }).success).toBe(false);
  });

  it("check a request: marks, a draft name and 1 to 3 takes", () => {
    const { request } = cmd("POST", "/api/sketch-drafts");
    const marks = [
      { kind: "box", x: 0, y: 0, w: 120, h: 40 },
      { kind: "note", at: { x: 4, y: 4 }, text: "Send" },
      { kind: "arrow", from: { x: 0, y: 0 }, to: { x: 10, y: 10 } },
      { kind: "pen", points: [{ x: 0, y: 0 }] },
    ];
    expect(request.safeParse({ marks, name: "plans", takes: 3 }).success).toBe(true);
    expect(request.safeParse({ marks: [] }).success).toBe(false);
    expect(request.safeParse({ marks, takes: 4 }).success).toBe(false);
    expect(request.safeParse({ marks, name: "Not A Name" }).success).toBe(false);
    expect(request.safeParse({ marks: [{ kind: "box", x: 0, y: 0, w: 0, h: 10 }] }).success).toBe(false);
    expect(request.safeParse({ marks: [{ kind: "circle" }] }).success).toBe(false);
  });

  it("check an answer", () => {
    const { response } = cmd("POST", "/api/sketch-drafts");
    const code = "export default function PlansDraft() {}";
    const answer = {
      ok: true,
      name: "plans",
      takes: [{ letter: "A", summary: "Lo-fi from the sketch: Card, Button", components: ["Card", "Button"], code, cssFile: "A.module.css", css: "" }],
      files: { "A.tsx": code, "A.module.css": "" },
      intent: {
        draft: "plans",
        status: "sketch",
        references: [],
        asked: "make this: 2 boxes",
        takes: [{ letter: "A", summary: "Lo-fi from the sketch: Card, Button" }],
        offSystem: [],
      },
      sketch: { boxes: 2, flows: ["Card → Button"], notes: [], strokes: 0 },
      library: "repo",
      explore: [],
    };
    expect(response.safeParse(answer).success).toBe(true);
    expect(response.safeParse({ ...answer, takes: [] }).success).toBe(false);
    expect(response.safeParse({ ...answer, ok: false }).success).toBe(false);
  });
});
