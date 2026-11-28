// Scoped mode (#1370): which tasks run scoped, on which files, and the one retry as the open task.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  editModeFor,
  importedStylesheets,
  promptNamedFiles,
  runWithModes,
  scopedFiles,
  scopedInstructions,
  ScopedRunIncomplete,
  widerReason,
  WIDENED_NOTE,
  WIDER_MARKER,
  type ModeAttempt,
} from "./mode.js";
import { buildEditPrompt } from "./prompt.js";
import type { EditResult, EditTask } from "./types.js";

const task = (over: Partial<EditTask> = {}, context: Partial<EditTask["context"]> = {}): EditTask => ({
  prompt: "more padding",
  context: { target: { file: "src/billing/InvoiceTable.tsx", line: 12, column: 5, component: "InvoiceTable" }, ...context },
  ...over,
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-mode-"));
  mkdirSync(join(dir, "src/billing"), { recursive: true });
  mkdirSync(join(dir, "src/components"), { recursive: true });
  writeFileSync(
    join(dir, "src/billing/InvoiceTable.tsx"),
    'import { Button } from "../components/Button";\nimport "./InvoiceTable.css";\nimport styles from "./Row.module.css";\nimport "./missing.css";\nimport "../../../outside.css";\nimport "normalize.css";\nexport const InvoiceTable = () => <table />;\n',
  );
  writeFileSync(join(dir, "src/billing/InvoiceTable.css"), ".invoices {}\n");
  writeFileSync(join(dir, "src/billing/Row.module.css"), ".row {}\n");
  writeFileSync(join(dir, "src/components/Button.tsx"), 'import "./Button.css";\nexport const Button = () => <button />;\n');
  writeFileSync(join(dir, "src/components/Button.css"), ".btn {}\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("scopedFiles (#1370)", () => {
  it("one element: its file, plus the stylesheets that file imports", () => {
    expect(scopedFiles(task())).toEqual(["src/billing/InvoiceTable.tsx"]);
    // With the project folder: its own stylesheets too (existing, relative, inside the project; not packages).
    expect(scopedFiles(task(), dir)).toEqual(["src/billing/InvoiceTable.tsx", "src/billing/InvoiceTable.css", "src/billing/Row.module.css"]);
    expect(importedStylesheets(dir, "src/billing/InvoiceTable.tsx")).toEqual(["src/billing/InvoiceTable.css", "src/billing/Row.module.css"]);
    expect(importedStylesheets(dir, "src/nope.tsx")).toEqual([]);
    expect(editModeFor(task(), dir)).toBe("scoped");
  });

  it("several elements of one file are scoped; elements in two files are open", () => {
    const sameFile = task({}, { also: [{ target: { file: "src/billing/InvoiceTable.tsx", line: 30 } }] });
    expect(scopedFiles(sameFile)).toEqual(["src/billing/InvoiceTable.tsx"]);
    const twoFiles = task({}, { also: [{ target: { file: "src/components/Button.tsx", line: 2 } }] });
    expect(scopedFiles(twoFiles)).toBeUndefined();
    expect(editModeFor(twoFiles, dir)).toBe("open");
  });

  it("a component-scope edit adds the component's definition file (and its stylesheet)", () => {
    const component = task({}, { target: { file: "src/billing/InvoiceTable.tsx", line: 12 }, scope: { kind: "component", component: "Button", definition: "src/components/Button.tsx:2:14" } });
    expect(scopedFiles(component)).toEqual(["src/billing/InvoiceTable.tsx", "src/components/Button.tsx"]);
    expect(scopedFiles(component, dir)).toContain("src/components/Button.css");
    // "This instance" must not touch the shared component: its definition is not in the list.
    const instance = task({}, { scope: { kind: "instance", component: "Button", definition: "src/components/Button.tsx:2:14" } });
    expect(scopedFiles(instance)).toEqual(["src/billing/InvoiceTable.tsx"]);
  });

  it("adds the files Inspa's own prompt lines name: a state or breakpoint rule, an Add variant request", () => {
    const state = task({ prompt: "Change these styles:\n- :hover background-color: var(--accent)\n- :hover rule: .btn:hover in src/components/Button.css" });
    expect(promptNamedFiles(state.prompt)).toEqual(["src/components/Button.css"]);
    expect(scopedFiles(state)).toEqual(["src/billing/InvoiceTable.tsx", "src/components/Button.css"]);
    const media = "- @media (max-width: 640px) padding: 4px\n- @media (max-width: 640px) rule: .invoices in src/billing/InvoiceTable.css";
    expect(promptNamedFiles(media)).toEqual(["src/billing/InvoiceTable.css"]);
    const variant = "- add-variant component: Button\n- add-variant file: src/components/Button.tsx\n- add-variant stylesheet: src/components/Button.css";
    expect(promptNamedFiles(variant)).toEqual(["src/components/Button.tsx", "src/components/Button.css"]);
    expect(promptNamedFiles("make the rule in src/x.css nicer")).toEqual([]);
  });

  it("runs open: a forced open task, an option, a build from a design, a plan, drawn marks, a path outside the project", () => {
    const open: Array<[string, EditTask]> = [
      ["mode: open", task({ mode: "open" })],
      ["an option", task({ variant: 0, variantCount: 3 })],
      ["a Figma frame", task({ figma: { url: "https://figma.com/design/k/x", fileKey: "k" } })],
      ["a component inventory", task({ components: [{ name: "Button", file: "src/components/Button.tsx" }] })],
      ["a reference image", task({ images: [{ mediaType: "image/png", data: "AA==" }] })],
      ["an approved plan", task({ plan: { steps: ["a"] } })],
      ["drawn marks", task({}, { marks: [{ n: 1, kind: "box" }] })],
      ["a path that climbs out", task({}, { target: { file: "../escape.tsx", line: 1 } })],
      ["an absolute path", task({}, { target: { file: "/etc/passwd", line: 1 } })],
    ];
    for (const [what, t] of open) expect(scopedFiles(t, dir), what).toBeUndefined();
    // An asset dropped on the element is still a one-file edit.
    expect(scopedFiles(task({ asset: { path: "src/assets/logo.svg", importHint: "import it" } }))).toEqual(["src/billing/InvoiceTable.tsx"]);
  });
});

describe("the scoped prompt (#1370)", () => {
  it("names the only files, says not to search, and how to ask for more", () => {
    expect(scopedInstructions(["src/a.tsx"])[0]).toBe("This is a scoped edit. You may read and edit only this file: src/a.tsx.");
    const prompt = buildEditPrompt(task(), { scopedFiles: ["src/a.tsx", "src/a.css"] });
    expect(prompt).toContain("You may read and edit only these files: src/a.tsx, src/a.css.");
    expect(prompt).toContain("do not search the project");
    expect(prompt).toContain(`${WIDER_MARKER}: <the file or the thing you need>`);
    // The limits come right after the request, before the element.
    expect(prompt.indexOf("This is a scoped edit")).toBeGreaterThan(prompt.indexOf("Designer's request:"));
    expect(prompt.indexOf("This is a scoped edit")).toBeLessThan(prompt.indexOf("Selected element:"));
    // Without options the prompt is the plain one.
    expect(buildEditPrompt(task())).not.toContain("scoped edit");
  });

  it("the open retry says why it runs again and which files may be half done", () => {
    const prompt = buildEditPrompt(task(), { retry: { reason: "src/tokens.css", wrote: ["src/a.tsx"] } });
    expect(prompt).toContain("A first attempt limited to the element's own files could not finish (src/tokens.css). You now have the whole project");
    expect(prompt).toContain("already edited src/a.tsx and may have left it half done");
    expect(buildEditPrompt(task(), { retry: { reason: "it hit the limit of 6 turns", wrote: [] } })).not.toContain("half done");
  });

  it("reads the agent's request for a wider search", () => {
    expect(widerReason(`${WIDER_MARKER}: src/tokens.css`)).toBe("src/tokens.css");
    expect(widerReason(`I can't do this here.\n${WIDER_MARKER}: the Button component's stylesheet.\n`)).toBe("the Button component's stylesheet");
    expect(widerReason(WIDER_MARKER)).toBe("it needs a file outside the named ones");
    expect(widerReason("Headline: Done\nPadded it.")).toBeUndefined();
  });
});

describe("runWithModes (#1370)", () => {
  const ok = (over: Partial<EditResult> = {}): EditResult => ({ changedFiles: ["src/billing/InvoiceTable.tsx"], summary: "Padded it.", ...over });
  const usage = (n: number) => ({ provider: "claude", model: "haiku", inputTokens: n, outputTokens: 1, costUsd: n / 1000 });

  it("an open task is one open run", async () => {
    const seen: ModeAttempt[] = [];
    const result = await runWithModes(task({ mode: "open" }), { cwd: dir }, async (a) => (seen.push(a), ok()));
    expect(seen).toEqual([{ mode: "open" }]);
    expect(result).toEqual({ ...ok(), mode: "open" });
  });

  it("a scoped task that finishes is one scoped run on its files", async () => {
    const seen: ModeAttempt[] = [];
    const result = await runWithModes(task(), { cwd: dir }, async (a) => (seen.push(a), ok()));
    expect(seen).toEqual([{ mode: "scoped", files: ["src/billing/InvoiceTable.tsx", "src/billing/InvoiceTable.css", "src/billing/Row.module.css"] }]);
    expect(result).toEqual({ ...ok(), mode: "scoped" });
  });

  it("asks for a wider search: one retry as the open task, and the result says so and adds up both runs", async () => {
    const seen: ModeAttempt[] = [];
    const events: string[] = [];
    const result = await runWithModes(task(), { cwd: dir, onEvent: (e) => events.push(e.message) }, async (a) => {
      seen.push(a);
      return a.mode === "scoped"
        ? { changedFiles: ["src/billing/InvoiceTable.css"], summary: `${WIDER_MARKER}: src/tokens.css`, usage: usage(100) }
        : ok({ headline: "Roomier rows", usage: usage(300) });
    });
    expect(seen.map((a) => a.mode)).toEqual(["scoped", "open"]);
    expect(seen[1]!.retry).toEqual({ reason: "src/tokens.css", wrote: ["src/billing/InvoiceTable.css"] });
    expect(result).toMatchObject({ mode: "open", widened: true, headline: "Roomier rows" });
    expect(result.summary).toBe(`Padded it.\n\n${WIDENED_NOTE}`);
    // What the scoped run already wrote is part of the change.
    expect(result.changedFiles).toEqual(["src/billing/InvoiceTable.css", "src/billing/InvoiceTable.tsx"]);
    expect(result.usage).toEqual({ provider: "claude", model: "haiku", inputTokens: 400, outputTokens: 2, costUsd: 0.4 });
    expect(events).toEqual(["Needs a wider search (src/tokens.css); running again on the whole project"]);
  });

  it("the turn limit (ScopedRunIncomplete) is retried once; the open run's own failure is the edit's failure", async () => {
    let runs = 0;
    const result = await runWithModes(task(), { cwd: dir }, async (a) => {
      runs++;
      if (a.mode === "scoped") throw new ScopedRunIncomplete("it hit the limit of 6 turns", ["src/billing/InvoiceTable.tsx"], usage(50));
      return ok({ changedFiles: [] });
    });
    expect(runs).toBe(2);
    expect(result).toMatchObject({ mode: "open", widened: true, changedFiles: ["src/billing/InvoiceTable.tsx"], usage: usage(50) });

    await expect(
      runWithModes(task(), { cwd: dir }, async (a) => {
        if (a.mode === "scoped") throw new ScopedRunIncomplete("it hit the limit of 6 turns");
        throw new Error("Claude run failed (error_max_turns): too many turns");
      }),
    ).rejects.toThrow(/error_max_turns/);
  });

  it("any other failure of the scoped run is not retried, and neither is a stopped run", async () => {
    let runs = 0;
    await expect(runWithModes(task(), { cwd: dir }, async () => (runs++, Promise.reject(new Error("Not logged in"))))).rejects.toThrow("Not logged in");
    expect(runs).toBe(1);
    const stopped = new AbortController();
    stopped.abort();
    runs = 0;
    await expect(
      runWithModes(task(), { cwd: dir, signal: stopped.signal }, async () => (runs++, Promise.reject(new ScopedRunIncomplete("it hit the limit of 6 turns")))),
    ).rejects.toBeInstanceOf(ScopedRunIncomplete);
    expect(runs).toBe(1);
  });
});
