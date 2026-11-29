import { describe, expect, it } from "vitest";
import { findCommand } from "../index.js";

const diff = { file: "src/billing/InvoicesPage.tsx", status: "modified", diff: "@@ -32 +32 @@", added: 1, removed: 1, line: 32 };

describe("components commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("GET", "/api/components")?.name).toBe("components.list");
    expect(findCommand("GET", "/api/components/Button")?.name).toBe("components.detail");
    // `file#Name` is one URL-encoded segment.
    expect(findCommand("GET", `/api/components/${encodeURIComponent("src/components/Button.tsx#Button")}`)?.name).toBe("components.detail");
    expect(findCommand("GET", "/api/swap")?.name).toBe("components.previewSwap");
    expect(findCommand("POST", "/api/swap")?.name).toBe("components.swap");
    expect(findCommand("GET", "/api/component-preview")?.name).toBe("components.preview");
    expect(findCommand("POST", "/api/component-preview")?.name).toBe("components.startPreview");
    expect(findCommand("HEAD", "/api/component-preview/shot/0/before")?.name).toBe("components.previewShot");
    expect(findCommand("GET", "/api/canvas/shot")?.name).toBe("canvas.shot");
  });

  it("check a prop edit's value the way the route parses it", () => {
    const edit = findCommand("POST", "/api/prop-edit")!;
    expect(edit.request.safeParse({ src: "src/a.tsx:3:5", name: "variant", value: { kind: "string", value: "ghost" }, expect: null }).success).toBe(true);
    expect(edit.request.safeParse({ src: "src/a.tsx:3:5", name: "disabled", value: { kind: "remove" } }).success).toBe(true);
    expect(edit.request.safeParse({ src: "src/a.tsx:3:5", name: "n", value: { kind: "number", value: "3" } }).success).toBe(false);
    expect(edit.request.safeParse({ src: "", name: "variant", value: { kind: "remove" } }).success).toBe(false);
    const answer = {
      ok: true,
      file: diff.file,
      src: "src/billing/InvoicesPage.tsx:32:13",
      files: [diff.file],
      diffs: [diff],
      message: "<Button> variant",
      step: 1,
    };
    expect(edit.response.safeParse(answer).success).toBe(true);
    expect(edit.response.safeParse({ ...answer, diffs: [{ ...diff, status: "changed" }] }).success).toBe(false);
  });

  it("check a slot edit: a fill names a Library component, a move goes one place", () => {
    const slot = findCommand("POST", "/api/slot-edit")!;
    const src = "src/a.tsx:3:5";
    expect(slot.request.safeParse({ src, op: { op: "fill", slot: "action", component: { name: "Button", file: "src/components/Button.tsx" } } }).success).toBe(
      true,
    );
    expect(slot.request.safeParse({ src, op: { op: "fill", slot: "action", jsx: "<Button />" } }).success).toBe(false);
    expect(slot.request.safeParse({ src, op: { op: "move", slot: "children", index: 1, to: 2 } }).success).toBe(true);
    expect(slot.request.safeParse({ src, op: { op: "move", slot: "children", index: 0, to: 2 } }).success).toBe(false);
    expect(slot.request.safeParse({ src, op: { op: "text", slot: "bad-name", text: "x" } }).success).toBe(false);
  });

  it("check the Library's answers", () => {
    const detail = findCommand("GET", "/api/components/Button")!;
    const button = {
      name: "Button",
      file: "src/components/Button.tsx",
      line: 8,
      folder: "src/components",
      shared: true,
      props: [{ name: "variant", type: '"primary" | "secondary"', optional: true, values: ["primary", "secondary"], default: "primary" }],
      extends: ["ButtonHTMLAttributes<HTMLButtonElement>"],
      uses: 1,
      callSites: [
        {
          tag: "Button",
          file: "src/a.tsx",
          line: 3,
          column: 5,
          src: "src/a.tsx:3:5",
          props: [{ name: "variant", value: "secondary", literal: true }],
          spreads: [],
          text: '<Button variant="secondary">',
        },
      ],
      tokens: ["--color-accent"],
    };
    expect(detail.response.safeParse(button).success).toBe(true);
    expect(detail.response.safeParse({ ...button, tokens: undefined }).success).toBe(false);
    const list = findCommand("GET", "/api/components")!;
    expect(list.response.safeParse({ components: [{ ...button, callSites: undefined, tokens: undefined }], harness: true }).success).toBe(true);
  });

  it("check a canvas shot's query: whole sides from 100 to 4000, same-origin route", () => {
    const shot = findCommand("GET", "/api/canvas/shot")!;
    expect(
      shot.request.safeParse({ route: "/invoices", w: "1280", h: "800", theme: "dark", scheme: "dark", branch: "main", v: "3", cache: "only" }).success,
    ).toBe(true);
    expect(shot.request.safeParse({ w: "99", h: "800" }).success).toBe(false);
    expect(shot.request.safeParse({ w: "1280.5", h: "800" }).success).toBe(false);
    expect(shot.request.safeParse({ route: "//evil.example", w: "1280", h: "800" }).success).toBe(false);
    expect(shot.request.safeParse({ w: "1280", h: "800", branch: "dev" }).success).toBe(false);
    expect(shot.response.safeParse(new Uint8Array([0x89, 0x50, 0x4e, 0x47])).success).toBe(true);
    expect(shot.response.safeParse({ error: "not shot yet" }).success).toBe(false);
  });

  it("start a component preview from a selection or a context, never neither", () => {
    const start = findCommand("POST", "/api/component-preview")!;
    expect(
      start.request.safeParse({ prompt: "rounder", selection: { src: "src/components/Button.tsx:10:10", component: "Button", scope: "component" } }).success,
    ).toBe(true);
    expect(
      start.request.safeParse({ prompt: "rounder", context: { target: { file: "src/components/Button.tsx", line: 10, component: "Button" }, tokens: [] } })
        .success,
    ).toBe(true);
    expect(start.request.safeParse({ prompt: "rounder" }).success).toBe(false);
    expect(start.request.safeParse({ prompt: "", selection: { src: "src/a.tsx:1:1" } }).success).toBe(false);
  });

  it("keep a preview: the step it became and the session as the session area describes it", () => {
    const keep = findCommand("POST", "/api/component-preview/keep")!;
    const session = {
      id: "s1",
      name: "Session",
      cur: 1,
      steps: [
        { n: 0, kind: "manual", summary: "Session start", at: "2026-11-28T10:00:00Z" },
        { n: 1, kind: "component", prompt: "rounder", component: "Button", at: "2026-11-28T10:02:00Z" },
      ],
    };
    expect(keep.response.safeParse({ ok: true, step: { n: 1, kind: "component", prompt: "rounder" }, session }).success).toBe(true);
    expect(keep.response.safeParse({ ok: true, step: { n: 1, kind: "preview" }, session }).success).toBe(false);
    expect(keep.response.safeParse({ ok: true, step: { n: 1, kind: "component" }, session: { ...session, cur: -1 } }).success).toBe(false);
    expect(
      keep.response.safeParse({ ok: true, step: { n: 1, kind: "component" }, session: { ...session, steps: [{ n: 0, kind: "base", at: "x" }] } }).success,
    ).toBe(false);
    // Visual only (#239): a client that can show the held answer asks for it; an edit that changes behaviour is then held.
    expect(keep.request.safeParse({}).success).toBe(true);
    expect(keep.request.safeParse({ holdForApproval: true }).success).toBe(true);
    expect(keep.request.safeParse({ holdForApproval: 1 }).success).toBe(false);
    const needsApproval = { id: "preview-1", ref: "refs/inspa/runs/preview-1", reasons: ["behaviour"], maxFiles: 5 };
    expect(keep.response.safeParse({ ok: true, needsApproval, session }).success).toBe(true);
    expect(keep.response.safeParse({ ok: true, needsApproval: { ...needsApproval, id: "../x" }, session }).success).toBe(false);
  });
});
