import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";

/** The answers below are shaped as cli `edit-routes/insert-move.ts`, `text-edit.ts`, `wrap.ts`, `prop-edit.ts` and `undo.ts` build them. */
const file = "src/billing/InvoicesPage.tsx";
const diff = { file, status: "modified", diff: "@@ -32 +32 @@", added: 1, removed: 1, line: 32 };
const reply = { ok: true, file, src: `${file}:32:13`, files: [file], diffs: [diff], message: "Move <Button> after <Button>", step: 2 };
const src = `${file}:30:9`;

const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

describe("direct edit commands", () => {
  it("are found by method and path", () => {
    const names: Array<["GET" | "POST", string, string]> = [
      ["POST", "/api/insert", "edit.insert"],
      ["POST", "/api/move", "edit.move"],
      ["POST", "/api/structure", "edit.structure"],
      ["GET", "/api/text", "edit.text"],
      ["POST", "/api/text-edit", "edit.textEdit"],
      ["POST", "/api/wrap", "edit.wrap"],
      ["POST", "/api/unwrap", "edit.unwrap"],
      ["POST", "/api/link", "edit.link"],
      ["POST", "/api/undo", "edit.undo"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    // Each route answers one method (405 otherwise).
    expect(findCommand("GET", "/api/insert")).toBeUndefined();
    expect(findCommand("POST", "/api/text")).toBeUndefined();
  });

  it("check an insert the way the route parses it", () => {
    const insert = cmd("POST", "/api/insert");
    const ok = { target: src, where: "inside", component: { name: "Button", file: "src/components/Button.tsx" } };
    expect(insert.request.safeParse(ok).success).toBe(true);
    expect(insert.request.safeParse({ ...ok, props: { variant: "ghost", disabled: true, size: 2 }, children: "Pay", route: "/invoices" }).success).toBe(true);
    expect(insert.request.safeParse({ ...ok, props: null }).success).toBe(true);
    expect(insert.request.safeParse({ ...ok, props: { onClick: { code: "f" } } }).success).toBe(false);
    expect(insert.request.safeParse({ ...ok, where: "around" }).success).toBe(false);
    expect(insert.request.safeParse({ ...ok, component: { name: "Button" } }).success).toBe(false);
    expect(insert.request.safeParse({ ...ok, target: "  " }).success).toBe(false);
    expect(insert.response.safeParse({ ...reply, jsx: '<Button variant="ghost" />', imported: true }).success).toBe(true);
    expect(insert.response.safeParse(reply).success).toBe(false);
  });

  it("check a move and a duplicate / delete", () => {
    const move = cmd("POST", "/api/move");
    expect(move.request.safeParse({ src, target: `${file}:34:9`, where: "after" }).success).toBe(true);
    expect(move.request.safeParse({ src, target: `${file}:34:9`, where: "inside" }).success).toBe(false);
    expect(move.response.safeParse({ ...reply, from: src }).success).toBe(true);
    expect(move.response.safeParse({ ...reply, step: undefined, from: src }).success).toBe(true);

    const structure = cmd("POST", "/api/structure");
    expect(structure.request.safeParse({ op: "duplicate", srcs: [src, `${file}:34:9`] }).success).toBe(true);
    expect(structure.request.safeParse({ op: "duplicate", srcs: [] }).success).toBe(false);
    expect(structure.request.safeParse({ op: "rename", srcs: [src] }).success).toBe(false);
    expect(structure.request.safeParse({ op: "delete", srcs: Array.from({ length: 21 }, (_, i) => `${file}:${i + 1}:1`) }).success).toBe(false);
    expect(structure.response.safeParse({ ...reply, op: "delete", srcs: [] }).success).toBe(true);
    expect(structure.response.safeParse({ ...reply, op: "duplicate" }).success).toBe(false);
  });

  it("check inline text: what is editable, and the edit", () => {
    const text = cmd("GET", "/api/text");
    expect(text.request.safeParse({ src, usage: `${file}:12:5`, text: "Invoices" }).success).toBe(true);
    expect(text.request.safeParse({}).success).toBe(false);
    const editable = { editable: true, text: "Invoices", form: "jsx-text", line: 30, src, kind: "jsx-text", file, at: `${file}:30` };
    expect(text.response.safeParse(editable).success).toBe(true);
    const traced = { ...editable, form: "string-literal", kind: "constant", at: "src/labels.ts:4:10", file: "src/labels.ts", via: "STATUS_LABEL" };
    expect(text.response.safeParse(traced).success).toBe(true);
    const candidate = { kind: "data", file: "src/seed.ts", line: 3, column: 9, at: "src/seed.ts:3:9", text: "Paid" };
    const ambiguous = {
      editable: false,
      reason: "ambiguous",
      expr: "row.status",
      message: "Several places",
      agent: true,
      candidates: [candidate, candidate],
      src,
    };
    expect(text.response.safeParse(ambiguous).success).toBe(true);
    expect(text.response.safeParse({ editable: false, reason: "expression", expr: "invoice.title", message: "From code", src }).success).toBe(true);
    expect(text.response.safeParse({ editable: false, reason: "computed", message: "x", src }).success).toBe(false);
    expect(text.response.safeParse({ ...editable, form: "template" }).success).toBe(false);

    const edit = cmd("POST", "/api/text-edit");
    expect(edit.request.safeParse({ src, text: "" }).success).toBe(true);
    expect(edit.request.safeParse({ src, text: "Billing", expect: "Invoices", at: `${file}:30`, route: "/invoices" }).success).toBe(true);
    expect(edit.request.safeParse({ src }).success).toBe(false);
    expect(edit.request.safeParse({ src, text: "x", route: "//evil.example" }).success).toBe(false);
    expect(edit.response.safeParse({ ...reply, message: 'Text: "Invoices" → "Billing"' }).success).toBe(true);
  });

  it("check wrap, unwrap and link", () => {
    const wrap = cmd("POST", "/api/wrap");
    const rect = { x: 0, y: 0, width: 100, height: 40 };
    expect(
      wrap.request.safeParse({
        items: [
          { src, rect },
          { src: `${file}:34:9`, rect: { ...rect, y: 48 } },
        ],
      }).success,
    ).toBe(true);
    expect(wrap.request.safeParse({ items: [{ src }, { src: `${file}:34:9` }], route: "/invoices" }).success).toBe(true);
    expect(wrap.request.safeParse({ items: [{ rect }] }).success).toBe(false);
    expect(wrap.request.safeParse({ items: [{ src, rect: { x: 0, y: 0 } }] }).success).toBe(false);
    expect(wrap.response.safeParse({ ...reply, tag: "Stack", count: 2, direction: "column", gap: "--space-2" }).success).toBe(true);
    expect(wrap.response.safeParse({ ...reply, tag: "div", count: 2, direction: "diagonal" }).success).toBe(false);

    const unwrap = cmd("POST", "/api/unwrap");
    expect(unwrap.request.safeParse({ src }).success).toBe(true);
    expect(unwrap.request.safeParse({ src: "" }).success).toBe(false);
    expect(unwrap.response.safeParse({ ...reply, tag: "Stack", count: 2, fragment: true, importRemoved: "Stack" }).success).toBe(true);
    expect(unwrap.response.safeParse({ ...reply, tag: "Stack", count: 2 }).success).toBe(false);

    const link = cmd("POST", "/api/link");
    for (const href of ["/billing", "/__inspa/proto/checkout", "/invoices?status=paid#top"]) {
      expect(link.request.safeParse({ src, href }).success, href).toBe(true);
    }
    for (const href of ["https://example.com", "//example.com", "billing", '/a"b', "/{x}"]) {
      expect(link.request.safeParse({ src, href }).success, href).toBe(false);
    }
    expect(link.response.safeParse({ ...reply, href: "/billing", how: "wrapped" }).success).toBe(true);
    expect(link.response.safeParse({ ...reply, href: "/billing", how: "onClick" }).success).toBe(false);
  });

  it("check the plain undo: the session's answer, or the snapshot fallback's", () => {
    const undo = cmd("POST", "/api/undo");
    const session = { id: "s1", name: "Invoice polish", cur: 0, steps: [{ n: 0, kind: "manual", at: "2026-11-28T10:00:00.000Z" }] };
    expect(undo.request.safeParse({}).success).toBe(true);
    expect(undo.response.safeParse({ ok: true, files: [file], restored: [file], removed: [], session }).success).toBe(true);
    expect(undo.response.safeParse({ ok: true, files: [file], restored: [file], removed: [] }).success).toBe(true);
    expect(undo.response.safeParse({ ok: true, files: [file] }).success).toBe(false);
  });
});
