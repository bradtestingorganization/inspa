import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alsoContext, buildEditPrompt, FakeAgent, MAX_SELECTED, projectContext, type EditTask } from "../index.js";
import { parseFakeBlocks } from "./fake.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-multi-"));
  await cp(FIXTURE, dir, { recursive: true });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("multi-select edits (#257)", () => {
  it("the FakeAgent makes the same edit on every selected element, one write per file", async () => {
    const task: EditTask = {
      prompt: "make these match",
      context: { target: { file: "src/App.tsx", line: 6 }, also: [{ target: { file: "src/App.tsx", line: 12 } }] },
    };
    const files: string[] = [];
    const res = await new FakeAgent().run(task, { cwd: dir, onEvent: (e) => e.type === "file-changed" && files.push(e.file!) });
    const lines = (await readFile(join(dir, "src/App.tsx"), "utf8")).split("\n");
    expect(lines[5]).toContain('<h1 data-inspa-edit="a"');
    expect(lines[11]).toContain('<p data-inspa-edit="a"');
    expect(res.changedFiles).toEqual(["src/App.tsx"]);
    expect(files).toEqual(["src/App.tsx"]);
    expect(res.summary).toContain("and 1 more (src/App.tsx:12)");
  });

  it("applies design-canvas style lines to every element too", async () => {
    const task: EditTask = {
      prompt: "Apply these\n\n<h1> at src/App.tsx:6:\n- padding: var(--space-3)\n\n<p> at src/App.tsx:12:\n- padding: var(--space-3)",
      context: { target: { file: "src/App.tsx", line: 12 }, also: [{ target: { file: "src/App.tsx", line: 6 } }] },
    };
    await new FakeAgent().run(task, { cwd: dir });
    const src = await readFile(join(dir, "src/App.tsx"), "utf8");
    expect(src.match(/padding: "var\(--space-3\)"/g)).toHaveLength(2);
  });

  it("gives each element its own block's lines when every element has one (page audit Snap all, #403)", async () => {
    const prompt = [
      "Snap 2 off-token values on 2 elements to the nearest token (page audit)",
      "Apply these visual changes",
      "<App> at src/App.tsx:6:\n- color: var(--color-ink) (token --color-ink)",
      "<Card> at src/App.tsx:12 (the <Card> component itself, every usage):\n- padding-top: var(--space-3) (token --space-3)",
    ].join("\n\n");
    expect([...parseFakeBlocks(prompt)]).toEqual([
      ["src/App.tsx:6", [["color", "var(--color-ink)"]]],
      ["src/App.tsx:12", [["paddingTop", "var(--space-3)"]]],
    ]);
    const task: EditTask = { prompt, context: { target: { file: "src/App.tsx", line: 6 }, also: [{ target: { file: "src/App.tsx", line: 12 } }] } };
    await new FakeAgent().run(task, { cwd: dir });
    const lines = (await readFile(join(dir, "src/App.tsx"), "utf8")).split("\n");
    expect(lines[5]).toContain('style={{ color: "var(--color-ink)" }}');
    expect(lines[5]).not.toContain("paddingTop");
    expect(lines[11]).toContain('style={{ paddingTop: "var(--space-3)" }}');
    expect(lines[11]).not.toContain("color:");
  });

  it("their components (#1368): an element edited as its component says so in the context and the prompt", () => {
    const selection = {
      src: "src/App.tsx:6:7",
      also: [
        { src: "src/Button.tsx:2:10", component: "Button", usage: "src/App.tsx:13:9", scope: "component" as const, uses: 4 },
        { src: "src/App.tsx:13:9", component: "Button", scope: "instance" as const, definition: "src/Button.tsx:2:10" },
      ],
    };
    const also = alsoContext(dir, selection)!;
    expect(also[0]!.scope).toEqual({ kind: "component", component: "Button", definition: "src/Button.tsx:2:10", instance: "src/App.tsx:13:9", uses: 4 });
    expect(also[1]!.scope).toEqual({ kind: "instance", component: "Button", instance: "src/App.tsx:13:9", definition: "src/Button.tsx:2:10" });
    const context = projectContext({ root: dir, target: { file: "src/App.tsx", line: 6, column: 7 }, selection, prompt: "rounder" });
    const prompt = buildEditPrompt({ prompt: "rounder", context });
    expect(prompt).toContain("   Scope: the designer chose THE <Button> COMPONENT itself (src/Button.tsx:2:10).");
    expect(prompt).toContain("   Edit the component definition; the change applies to every use (4 uses in the app).");
    expect(prompt).toContain("   Scope: the designer chose THIS INSTANCE only (src/App.tsx:13:9).");
  });

  it("alsoContext: source around each, drops duplicates of the primary, caps the count, stays inside root", () => {
    const also = alsoContext(dir, {
      src: "src/App.tsx:6:7",
      also: [{ src: "src/App.tsx:6:7" }, { src: "src/App.tsx:12:9", component: "App", props: { a: 1 } }, { src: "src/App.tsx:12:9" }],
    })!;
    expect(also).toHaveLength(1);
    expect(also[0]).toMatchObject({ target: { file: "src/App.tsx", line: 12, column: 9, component: "App" }, props: { a: 1 }, surroundingStartLine: 6 });
    expect(also[0]!.surroundingSource).toContain("<p>3 invoices due</p>");
    expect(alsoContext(dir, { src: "src/App.tsx:6:7" })).toBeUndefined();
    const many = Array.from({ length: 30 }, (_, i) => ({ src: `src/App.tsx:${i + 1}:1` }));
    expect(alsoContext(dir, { src: "src/App.tsx:99:1", also: many })).toHaveLength(MAX_SELECTED - 1);
    expect(() => alsoContext(dir, { src: "src/App.tsx:6:7", also: [{ src: "../outside.tsx:1:1" }] })).toThrow();
  });
});
