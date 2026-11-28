import { describe, expect, it } from "vitest";
import { findCommand } from "../index.js";

const selection = { src: "src/billing/InvoicesPage.tsx:32:13", component: "Button" };
const option = {
  id: "bolder-a",
  letter: "a",
  branch: "inspa/bolder-a",
  url: "http://127.0.0.1:5174/",
  changedFiles: ["src/components/Button.css"],
  summary: "Heavier label",
  direction: { name: "Bold", changes: ["font-weight 500→700"] },
  outsideScope: [],
  diffs: [{ file: "src/components/Button.css", status: "modified", diff: "@@ -1 +1 @@", added: 1, removed: 1 }],
  findings: [{ file: "src/components/Button.css", line: 4, kind: "color", value: "#3a5bff", suggestion: "--color-accent" }],
};

describe("variants commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("GET", "/api/variants")?.name).toBe("variants.list");
    expect(findCommand("POST", "/api/variants")?.name).toBe("variants.create");
    expect(findCommand("POST", "/api/variants/continue")?.name).toBe("variants.continue");
    expect(findCommand("GET", "/api/variants/continue")).toBeUndefined();
  });

  it("check a new set's request: a prompt, a target, 1 to 26 options", () => {
    const create = findCommand("POST", "/api/variants")!;
    expect(create.request.safeParse({ prompt: "bolder", selection, n: 3 }).success).toBe(true);
    expect(create.request.safeParse({ prompt: "bolder", selection, directions: [{ name: "Bold", changes: [] }] }).success).toBe(true);
    expect(create.request.safeParse({ prompt: "bolder", selection, plan: { steps: ["Make the label heavier"] } }).success).toBe(true);
    expect(create.request.safeParse({ prompt: "bolder", selection, plan: { steps: [] } }).success).toBe(false);
    expect(create.request.safeParse({ prompt: "bolder", selection, n: 27 }).success).toBe(false);
    expect(create.request.safeParse({ prompt: "bolder", n: 3 }).success).toBe(false);
    expect(create.response.safeParse({ variants: [option], plan: { planned: true } }).success).toBe(true);
    expect(create.response.safeParse({ variants: [{ ...option, worktree: undefined, diffs: undefined }], plan: { planned: true } }).success).toBe(false);
  });

  it("check regenerate, combine and continue", () => {
    const regen = findCommand("POST", "/api/variants/regenerate")!;
    expect(regen.request.safeParse({ id: "bolder-a", mode: "more" }).success).toBe(true);
    expect(regen.request.safeParse({ id: "bolder-a", mode: "again" }).success).toBe(false);
    expect(regen.response.safeParse({ variants: [option], replaced: { "bolder-a": "bolder-retry-a" }, failures: [] }).success).toBe(true);

    const combine = findCommand("POST", "/api/variants/combine")!;
    expect(combine.request.safeParse({ picks: [{ id: "bolder-a", hunks: ["src/a.css#0"] }, { id: "bolder-b", hunks: [] }], note: "both" }).success).toBe(true);
    expect(combine.request.safeParse({ picks: [{ id: "bolder-a" }] }).success).toBe(false);
    expect(combine.response.safeParse({ variants: [option], combined: "bolder-combined-c", plan: { planned: false, note: "fallback" } }).success).toBe(true);

    const pick = findCommand("POST", "/api/variants/continue")!;
    expect(pick.request.safeParse({ id: "bolder-a", notes: "this one", route: "/", view: { width: 1280, height: 800 } }).success).toBe(true);
    expect(pick.request.safeParse({ id: "bolder-a", route: "//elsewhere" }).success).toBe(false);
    const session = { id: "s1", name: "Session", cur: 1, steps: [{ n: 0, kind: "base", at: "2026-11-28T10:00:00Z" }, { n: 1, kind: "variant", at: "2026-11-28T10:01:00Z", prompt: "bolder" }] };
    expect(pick.response.safeParse({ ok: true, step: { n: 1, kind: "variant", prompt: "bolder" }, session }).success).toBe(true);
    expect(pick.response.safeParse({ ok: true, step: 1, session }).success).toBe(false);
  });
});
