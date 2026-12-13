import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { blankDraftStyling, blankDraftTokens, checkDiff, checkDraftImports, SketchDraftError, type SketchMark } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { starterFiles } from "./launcher/starter.js";
import { EXPLORE_KIT_DIR, EXPLORE_KIT_TOKENS_IMPORT, EXPLORE_STARTER_LIBRARY, exploreStarterKitFiles, exploreStarterSketchDraft } from "./prototypes.js";

let root: string;
const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

/** A repo with an app and no component library: what an explore project falls back to the starter kit for. */
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-explore-starter-"));
  write("package.json", JSON.stringify({ name: "app", private: true, dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^8.0.0" } }, null, 2));
  write("src/main.tsx", "export {};\n");
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("add", "-A");
  git("commit", "-qm", "base");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A wide card, two cards side by side, a button under them, a note on the whole sketch. */
function sketch(): SketchMark[] {
  return [
    { kind: "box", x: 100, y: 60, w: 400, h: 104 },
    { kind: "text", x: 110, y: 80, w: 0, h: 0, text: "Pick a plan" },
    { kind: "box", x: 100, y: 188, w: 192, h: 160 },
    { kind: "box", x: 308, y: 188, w: 192, h: 160 },
    { kind: "text", x: 120, y: 200, w: 0, h: 0, text: "Basic card" },
    { kind: "box", x: 100, y: 372, w: 160, h: 40 },
    { kind: "text", x: 110, y: 380, w: 0, h: 0, text: "Continue" },
    { kind: "note", at: { x: 700, y: 100 }, text: "Keep it calm" },
  ];
}

describe("exploreStarterKitFiles (#448)", () => {
  it("is the launcher's kit starter, tokens and components, under kit/", () => {
    const launcher = starterFiles("Anything", "anything", "*", "kit");
    expect(exploreStarterKitFiles()).toEqual({
      [`${EXPLORE_KIT_DIR}/tokens.css`]: launcher["src/tokens.css"],
      [`${EXPLORE_KIT_DIR}/Button.tsx`]: launcher["src/components/Button.tsx"],
      [`${EXPLORE_KIT_DIR}/Card.tsx`]: launcher["src/components/Card.tsx"],
    });
    expect(EXPLORE_STARTER_LIBRARY.map((c) => [c.name, c.importPath])).toEqual([
      ["Button", "./kit/Button"],
      ["Card", "./kit/Card"],
    ]);
  });
});

describe("exploreStarterSketchDraft (#448)", () => {
  it("makes a lo-fi take from the kit's components in a repo with no component library, with 0 off-token values", () => {
    const out = exploreStarterSketchDraft(root, sketch(), { name: "plans" });
    expect(out.takes).toHaveLength(1);
    const [take] = out.takes;
    expect(take!.placements.map((p) => [p.component, p.importPath, p.props])).toEqual([
      ["Card", "./kit/Card", { children: "Pick a plan" }],
      ["Card", "./kit/Card", { children: "Basic card" }],
      ["Card", "./kit/Card", undefined],
      ["Button", "./kit/Button", { children: "Continue" }],
    ]);
    expect(JSON.stringify(take!.layout)).not.toContain("inspa/drafts");
    expect(take!.layout.offToken).toEqual([]);

    const code = out.files["A.tsx"]!;
    expect(code.split("\n")[0]).toBe(EXPLORE_KIT_TOKENS_IMPORT);
    expect(code).toContain('import { Button } from "./kit/Button";');
    expect(code).toContain('import { Card } from "./kit/Card";');
    expect(code).toContain('import styles from "./A.module.css";');
    // The only inline style is each drawn box's placeholder block at its drawn size (#1795): no px, no colours.
    expect(code.replace(/ style=\{\{ width: \d+, height: \d+, boxSizing: "border-box", border: "1px dashed", overflow: "hidden" \}\}/g, "")).not.toMatch(
      /style=|\d+px|#[0-9a-f]{3,6}\b/i,
    );
    expect(out.files["A.module.css"]).toMatch(/var\(--space-\d\)/);
    expect(out.files["A.module.css"]).not.toMatch(/\d+px|#[0-9a-f]{3,6}\b/i);
    expect(Object.keys(out.files).sort()).toEqual(["A.module.css", "A.tsx", "kit/Button.tsx", "kit/Card.tsx", "kit/tokens.css"]);
    expect(out.intent.status).toBe("sketch");
    expect(out.intent.asked).toContain('notes: "Keep it calm"');
  });

  it("writes nothing to the repo: git status stays clean, no ref moves, no cache folder appears", () => {
    const refs = git("for-each-ref");
    exploreStarterSketchDraft(root, sketch(), { name: "plans", takes: 3 });
    expect(git("status", "--porcelain", "--ignored")).toBe("");
    expect(git("for-each-ref")).toBe(refs);
  });

  it("stays honest once made real into inspa/drafts/: only its own files, every gap a kit token", () => {
    const out = exploreStarterSketchDraft(root, sketch(), { name: "plans" });
    for (const [file, text] of Object.entries(out.files)) write(`inspa/drafts/plans/${file}`, text);
    expect(checkDraftImports(root, { draft: "plans" })).toEqual([]);
    const take = { "inspa/drafts/plans/A.tsx": out.files["A.tsx"]!, "inspa/drafts/plans/A.module.css": out.files["A.module.css"]! };
    const tokens = blankDraftTokens(root);
    expect(tokens.map((t) => t.name)).toContain("--space-5");
    expect(checkDiff({ before: {}, after: take, tokens })).toEqual([]);
  });

  it("gives ×3 when asked: three takes, each its own file pair, one kit", () => {
    const out = exploreStarterSketchDraft(root, sketch(), { name: "plans", takes: 3 });
    expect(out.takes.map((t) => t.letter)).toEqual(["A", "B", "C"]);
    expect(
      Object.keys(out.files)
        .filter((f) => !f.startsWith("kit/"))
        .sort(),
    ).toEqual(["A.module.css", "A.tsx", "B.module.css", "B.tsx", "C.module.css", "C.tsx"]);
    expect(out.takes[1]!.placements.map((p) => p.component)).not.toEqual(out.takes[0]!.placements.map((p) => p.component));
    expect(out.intent.takes.map((t) => t.letter)).toEqual(["A", "B", "C"]);
  });

  it("styles a Tailwind repo's take with CSS Modules (the kit's spaces are not Tailwind's), and plain CSS when asked", () => {
    write(
      "package.json",
      JSON.stringify({ name: "app", private: true, dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^8.0.0", tailwindcss: "^4.0.0" } }),
    );
    write("src/index.css", '@import "tailwindcss";\n');
    expect(blankDraftStyling(root)).toBe("tailwind");
    const tw = exploreStarterSketchDraft(root, sketch(), { name: "plans" });
    expect(tw.takes[0]!.source.styling).toBe("css-modules");
    expect(tw.files["A.tsx"]).not.toContain('className="flex');

    const css = exploreStarterSketchDraft(root, sketch(), { name: "plans", styling: "css" });
    expect(css.files["A.tsx"]).toContain('import "./A.css";');
    expect(css.files["A.css"]).toMatch(/\.inspa-draft-plans__root \{/);
    expect(css.files["A.module.css"]).toBeUndefined();
  });

  it("imports the draft's own kit even when the repo has a kit/ folder of its own", () => {
    write("kit/Button.tsx", "export function Button() {\n  return <button />;\n}\n");
    write("kit/Card.tsx", "export function Card() {\n  return <section />;\n}\n");
    const code = exploreStarterSketchDraft(root, sketch(), { name: "plans" }).files["A.tsx"]!;
    expect(code).toContain('from "./kit/Button"');
    expect(code).toContain('from "./kit/Card"');
    expect(code).not.toContain("../");
  });

  it("refuses a name that can't name a draft, and a sketch with no box", () => {
    expect(() => exploreStarterSketchDraft(root, sketch(), { name: "Plans!" })).toThrow(SketchDraftError);
    expect(() => exploreStarterSketchDraft(root, [{ kind: "note", at: { x: 0, y: 0 }, text: "hi" }])).toThrow(SketchDraftError);
  });
});
