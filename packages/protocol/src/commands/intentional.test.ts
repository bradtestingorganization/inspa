import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";

/** The answers below are shaped as cli `intentional-api.ts` builds them. */
const src = "src/App.tsx:4:10";
const diff = { file: "src/App.tsx", status: "modified", diff: "@@ -4 +4 @@", added: 1, removed: 0, line: 4 };
const edit = { ok: true, file: "src/App.tsx", src, files: ["src/App.tsx"], diffs: [diff], message: "", step: 1 };

const cmd = (path: string) => {
  const c = findCommand("POST", path);
  if (!c) throw new Error(`no command for POST ${path}`);
  return c;
};

describe("Mark as intentional commands", () => {
  it("are found by path, POST only", () => {
    expect(findCommand("POST", "/api/intentional/list")?.name).toBe("edit.intentional");
    expect(findCommand("POST", "/api/intentional")?.name).toBe("edit.markIntentional");
    expect(findCommand("GET", "/api/intentional")).toBeUndefined();
    expect(findCommand("GET", "/api/intentional/list")).toBeUndefined();
  });

  it("check Mark as intentional: the list and the write", () => {
    const list = cmd("/api/intentional/list");
    expect(list.request.safeParse({ srcs: [src] }).success).toBe(true);
    expect(list.request.safeParse({ srcs: [], values: [{ src, kind: "color", value: "#3a5bff" }] }).success).toBe(true);
    expect(list.request.safeParse({}).success).toBe(false);
    expect(list.request.safeParse({ srcs: [src, 3] }).success).toBe(false);
    expect(list.request.safeParse({ srcs: Array.from({ length: 5001 }, () => src) }).success).toBe(false);
    expect(list.request.safeParse({ srcs: [], values: [{ src, kind: "color" }] }).success).toBe(false);
    const levels = { color: "error", spacing: "off", "font-size": "warn", radius: "warn", "rebuilt-component": "warn", "client-boundary": "warn" };
    const answer = { intentional: { [src]: ["spacing"], "src/Header.tsx:8:7": ["*"], "src/Card.tsx:3:5": ["color=#3a5bff"] } };
    expect(list.response.safeParse(answer).success).toBe(true);
    expect(list.response.safeParse({ intentional: {}, rules: { file: "inspa.config.json", levels } }).success).toBe(true);
    expect(list.response.safeParse({ ...answer, rules: { file: "../../inspa.config.json", levels, error: "Invalid JSON" } }).success).toBe(true);
    expect(list.response.safeParse({ ...answer, rules: { file: "inspa.config.json", levels: { ...levels, color: "loud" } } }).success).toBe(false);
    const { color: _color, ...partial } = levels;
    expect(list.response.safeParse({ ...answer, rules: { file: "inspa.config.json", levels: partial } }).success, "every kind's level").toBe(false);
    expect(list.response.safeParse({ intentional: { [src]: "spacing" } }).success).toBe(false);

    const mark = cmd("/api/intentional");
    expect(mark.request.safeParse({ target: src, kind: "spacing" }).success).toBe(true);
    expect(mark.request.safeParse({ target: src, kind: "color", route: "/settings" }).success).toBe(true);
    expect(mark.request.safeParse({ target: src, kind: "everything" }).success).toBe(false);
    expect(mark.request.safeParse({ target: "", kind: "spacing" }).success).toBe(false);
    const marked = { ...edit, src: "src/App.tsx:5:10", message: "Marked the h1's spacing as intentional", tag: "h1", kind: "spacing", how: "comment" };
    expect(mark.response.safeParse(marked).success).toBe(true);
    expect(mark.response.safeParse({ ...marked, how: "kind", step: undefined }).success).toBe(true);
    expect(mark.response.safeParse({ ...marked, how: "line" }).success).toBe(false);
  });
});
