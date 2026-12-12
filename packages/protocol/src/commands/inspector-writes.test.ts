import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";

/**
 * The answers below are shaped as cli `style-edit-api.ts`, `tailwind-api.ts`, `set-attr-api.ts`, `replace-text-api.ts`,
 * `revert-element-api.ts` and `selection-colours-api.ts` build them.
 */
const file = "src/billing/InvoicesPage.tsx";
const css = "src/billing/InvoicesPage.css";
const src = `${file}:30:9`;
const diff = { file: css, status: "modified", diff: "@@ -4 +4 @@", added: 1, removed: 1, line: 4 };
const write = { ok: true, files: [css], diffs: [diff], message: ".title padding: 8px → var(--space-3) (InvoicesPage.css)", step: 3 };

const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

describe("inspector write commands", () => {
  it("are found by method and path", () => {
    const names: Array<["GET" | "POST", string, string]> = [
      ["POST", "/api/style-edit", "edit.style"],
      ["GET", "/api/tailwind", "edit.tailwind"],
      ["POST", "/api/tailwind-edit", "edit.tailwindEdit"],
      ["GET", "/api/set-attr", "edit.attr"],
      ["POST", "/api/set-attr", "edit.setAttr"],
      ["GET", "/api/replace-text", "edit.findText"],
      ["POST", "/api/replace-text", "edit.replaceText"],
      ["GET", "/api/revert-element", "edit.revertPlan"],
      ["POST", "/api/revert-element", "edit.revertElement"],
      ["POST", "/api/selection-colours", "edit.selectionColours"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    // The POST-only routes answer 405 to a GET, and /api/tailwind is GET only.
    expect(findCommand("GET", "/api/style-edit")).toBeUndefined();
    expect(findCommand("GET", "/api/selection-colours")).toBeUndefined();
    expect(findCommand("POST", "/api/tailwind")).toBeUndefined();
  });

  it("check a style edit the way core parses it", () => {
    const style = cmd("POST", "/api/style-edit");
    const change = { prop: "padding", value: "var(--space-3)", token: "--space-3", from: "8px" };
    expect(style.request.safeParse({ src, changes: [change] }).success).toBe(true);
    expect(style.request.safeParse({ src, changes: [change], direct: "more padding", route: "/invoices" }).success).toBe(true);
    expect(style.request.safeParse({ src, changes: [] }).success).toBe(false);
    expect(style.request.safeParse({ src, changes: [change, { ...change, value: "4px" }] }).success, "two changes to one prop").toBe(false);
    for (const value of ["4px; color: red", "red !important", "a/*b*/", "  "]) {
      expect(style.request.safeParse({ src, changes: [{ ...change, value }] }).success, value).toBe(false);
    }
    expect(style.request.safeParse({ src, changes: [{ ...change, prop: "Padding" }] }).success).toBe(false);
    expect(style.request.safeParse({ src, changes: [{ ...change, from: "" }] }).success).toBe(false);
    expect(style.request.safeParse({ src: "", changes: [change] }).success).toBe(false);
    // #995: a component instance's call site.
    expect(style.request.safeParse({ src, changes: [change], usage: "src/pages/Page.tsx:7:7" }).success).toBe(true);
    expect(style.request.safeParse({ src, changes: [change], usage: "" }).success).toBe(false);
    // The scope chip (IN-3, #703): a media condition and the themes.
    expect(style.request.safeParse({ src, changes: [change], media: "(min-width: 768px) and (max-width: 1023px)", themes: ["light", "dark"] }).success).toBe(
      true,
    );
    for (const media of ["", "(min-width: 1px) { } body {", "screen; @import url(x)", "(min-width: 768px)/* x */"]) {
      expect(style.request.safeParse({ src, changes: [change], media }).success, media).toBe(false);
    }
    expect(style.request.safeParse({ src, changes: [change], themes: [] }).success).toBe(false);
    expect(style.request.safeParse({ src, changes: [change], themes: ["sepia"] }).success).toBe(false);
    const changes = [{ prop: "padding", file: css, selector: ".title", before: "8px", after: "var(--space-3)" }];
    expect(style.response.safeParse({ ...write, changes }).success).toBe(true);
    expect(style.response.safeParse({ ...write, step: undefined, changes: [{ ...changes[0], before: null }] }).success).toBe(true);
    expect(style.response.safeParse({ ...write, changes: [{ ...changes[0], selector: ".card", media: "(min-width: 768px)" }] }).success).toBe(true);
    expect(style.response.safeParse(write).success).toBe(false);
  });

  it("check Tailwind detection and a class edit", () => {
    const info = cmd("GET", "/api/tailwind");
    expect(info.response.safeParse({ tailwind: null }).success).toBe(true);
    expect(info.response.safeParse({ tailwind: { version: 4, file: "src/index.css", scaleFrom: "installed" } }).success).toBe(true);
    expect(info.response.safeParse({ tailwind: { version: 2, file: "tailwind.config.js", scaleFrom: "built-in" } }).success).toBe(false);
    expect(info.response.safeParse({}).success).toBe(false);

    const edit = cmd("POST", "/api/tailwind-edit");
    const item = {
      src,
      changes: [
        { prop: "padding", value: "24px", token: "--spacing-6" },
        { prop: "background-color", value: "#2563eb", state: "hover" },
      ],
    };
    expect(edit.request.safeParse({ items: [item] }).success).toBe(true);
    expect(
      edit.request.safeParse({ items: [{ src, changes: [{ prop: "padding", value: "4px", state: null }] }], direct: "less padding", route: "/" }).success,
    ).toBe(true);
    expect(edit.request.safeParse({ items: [] }).success).toBe(false);
    expect(edit.request.safeParse({ items: [{ src, changes: [] }] }).success).toBe(false);
    expect(edit.request.safeParse({ items: Array.from({ length: 51 }, () => item) }).success).toBe(false);
    const done = {
      src,
      file,
      tag: "div",
      before: "p-2 bg-white",
      after: "p-6 bg-white hover:bg-blue-600",
      added: ["p-6", "hover:bg-blue-600"],
      removed: ["p-2"],
      offSystem: [],
    };
    expect(edit.response.safeParse({ ...write, files: [file], items: [done], offSystem: [] }).success).toBe(true);
    expect(edit.response.safeParse({ ...write, files: [file], items: [done] }).success).toBe(false);
  });

  it("check Add label: the read and the write", () => {
    const read = cmd("GET", "/api/set-attr");
    expect(read.request.safeParse({ target: src, name: "aria-label" }).success).toBe(true);
    expect(read.request.safeParse({ target: src, name: "onclick" }).success).toBe(false);
    expect(read.request.safeParse({ target: "", name: "alt" }).success).toBe(false);
    const info = { tag: "button", name: "aria-label", editable: true, suggestion: "Delete", file, src };
    expect(read.response.safeParse(info).success).toBe(true);
    expect(
      read.response.safeParse({ ...info, current: { kind: "expression", value: "t('del')" }, editable: false, reason: "It's set from code" }).success,
    ).toBe(true);
    expect(read.response.safeParse({ ...info, current: { kind: "jsx", value: "x" } }).success).toBe(false);

    const set = cmd("POST", "/api/set-attr");
    expect(set.request.safeParse({ target: src, name: "alt", value: "Team photo", expect: null, route: "/team" }).success).toBe(true);
    expect(set.request.safeParse({ target: src, name: "title", value: "", expect: "Old" }).success).toBe(true);
    expect(set.request.safeParse({ target: src, name: "aria-label", value: "x".repeat(501) }).success).toBe(false);
    expect(set.request.safeParse({ target: src, name: "aria-label", value: "Delete", expect: 3 }).success).toBe(false);
    const reply = { ...write, files: [file], file, src, tag: "button", name: "aria-label", value: "Delete", message: 'Added aria-label "Delete" to <button>' };
    expect(set.response.safeParse(reply).success).toBe(true);
    expect(set.response.safeParse({ ...reply, old: "Remove" }).success).toBe(true);
    expect(set.response.safeParse({ ...reply, tag: undefined }).success).toBe(false);
  });

  it("check find and replace text", () => {
    const find = cmd("GET", "/api/replace-text");
    expect(find.request.safeParse({ find: "Invoice", matchCase: "1", wholeWord: "0" }).success).toBe(true);
    expect(find.request.safeParse({ find: "" }).success).toBe(true);
    expect(find.request.safeParse({ find: "x".repeat(201) }).success).toBe(false);
    expect(find.request.safeParse({ find: "Invoice", matchCase: "yes" }).success).toBe(false);
    const match = {
      id: `${file}:12:9#0`,
      file,
      line: 12,
      column: 9,
      at: `${file}:12:9`,
      kind: "jsx-text",
      text: "Invoices",
      index: 0,
      length: 7,
      before: "",
      match: "Invoice",
      after: "s",
      src: `${file}:12:5`,
    };
    expect(find.response.safeParse({ matches: [match, { ...match, kind: "constant", via: "TITLE", src: undefined }], truncated: false }).success).toBe(true);
    expect(find.response.safeParse({ matches: [{ ...match, kind: "comment" }], truncated: false }).success).toBe(false);
    expect(find.response.safeParse({ matches: [] }).success).toBe(false);

    const replace = cmd("POST", "/api/replace-text");
    expect(replace.request.safeParse({ find: "Invoice", replace: "Bill" }).success).toBe(true);
    expect(replace.request.safeParse({ find: "Invoice", replace: "", matchCase: true, wholeWord: false, ids: [match.id], route: "/invoices" }).success).toBe(
      true,
    );
    expect(replace.request.safeParse({ find: "  ", replace: "Bill" }).success).toBe(false);
    expect(replace.request.safeParse({ find: "Invoice" }).success).toBe(false);
    expect(replace.request.safeParse({ find: "Invoice", replace: "Bill", ids: [] }).success).toBe(false);
    expect(replace.response.safeParse({ ...write, files: [file], count: 4, message: 'Replaced "Invoice" with "Bill" (4 in 1 file)' }).success).toBe(true);
    expect(replace.response.safeParse({ ...write, files: [file] }).success).toBe(false);
  });

  it("check reset element to session start", () => {
    const plan = cmd("GET", "/api/revert-element");
    expect(plan.request.safeParse({ target: src }).success).toBe(true);
    expect(plan.request.safeParse({}).success).toBe(false);
    const p = { file, src, tag: "Button", jsxChanged: true, cssChanges: [{ file: css, selector: ".title", change: "restored" }], files: [file, css] };
    expect(plan.response.safeParse({ ...p, changed: true }).success).toBe(true);
    expect(
      plan.response.safeParse({
        ...p,
        jsxChanged: false,
        cssChanges: [],
        files: [],
        changed: false,
        reason: "unchanged",
        error: "This element hasn't changed in this session.",
      }).success,
    ).toBe(true);
    expect(plan.response.safeParse({ changed: false, reason: "no-session", error: "Nothing has changed in this session yet." }).success).toBe(true);
    expect(plan.response.safeParse({ changed: false, reason: "unmapped", error: "x" }).success).toBe(true);
    expect(plan.response.safeParse({ changed: false, reason: "busy", error: "x" }).success).toBe(false);
    expect(plan.response.safeParse({ ...p, changed: false }).success).toBe(false);

    const revert = cmd("POST", "/api/revert-element");
    expect(revert.request.safeParse({ target: src, route: "/invoices" }).success).toBe(true);
    expect(revert.request.safeParse({ target: " " }).success).toBe(false);
    expect(revert.response.safeParse({ ...write, ...p, changed: true, diffs: [diff, diff], message: "Reset <Button> to session start" }).success).toBe(true);
    expect(revert.response.safeParse({ ...write, ...p, changed: true, cssChanges: [{ file: css, selector: ".title", change: "moved" }] }).success).toBe(false);
  });

  it("check a selection colour swap", () => {
    const swap = cmd("POST", "/api/selection-colours");
    const rules = [{ file: css, selector: ".title" }];
    for (const from of ["--color-ink-muted", "#5b6070", "#fff", "rgb(91, 96, 112)", "hsla(220, 10%, 40%, 0.8)", "white", " --color-ink-muted "]) {
      expect(swap.request.safeParse({ from, to: "--color-ink", rules }).success, from).toBe(true);
    }
    for (const from of ["", "red", "#12", "color-ink", "--color-ink"]) {
      expect(swap.request.safeParse({ from, to: "--color-ink", rules }).success, from).toBe(false);
    }
    expect(swap.request.safeParse({ from: "#5b6070", to: "#000", rules }).success).toBe(false);
    expect(swap.request.safeParse({ from: "#5b6070", to: "--color-ink", rules: [] }).success).toBe(false);
    expect(swap.request.safeParse({ from: "#5b6070", to: "--color-ink", rules: [{ file: css, selector: "" }] }).success).toBe(false);
    const reply = { ...write, count: 2, rewritten: rules, message: "Swapped #5b6070 for --color-ink in 1 rule" };
    expect(swap.response.safeParse(reply).success).toBe(true);
    expect(swap.response.safeParse({ ...reply, rewritten: [".title"] }).success).toBe(false);
  });
});
