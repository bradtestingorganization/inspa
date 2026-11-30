import { describe, expect, it } from "vitest";
import { checksTotal } from "./counts.js";
import { activeRows, createDismissedStore, readDismissed, writeDismissed } from "./dismissed.js";

function memory() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("dismissed Checks findings (PN-8)", () => {
  it("are kept per project and survive a new store (a reload)", () => {
    const mem = memory();
    const a = createDismissedStore(() => mem);
    a.getState().open("ledgerly");
    a.getState().dismiss("off-token|src/A.tsx:1:1|color");
    expect([...a.getState().ids]).toEqual(["off-token|src/A.tsx:1:1|color"]);

    const b = createDismissedStore(() => mem);
    b.getState().open("ledgerly");
    expect(b.getState().ids.has("off-token|src/A.tsx:1:1|color")).toBe(true);
    b.getState().open("other");
    expect(b.getState().ids.size).toBe(0);
  });

  it("restore brings one back, and the last restore clears the project's key", () => {
    const mem = memory();
    const s = createDismissedStore(() => mem);
    s.getState().open("p");
    s.getState().dismiss("x");
    s.getState().dismiss("y");
    s.getState().restore("x");
    expect(readDismissed("p", mem)).toEqual(["y"]);
    s.getState().restore("y");
    expect(mem.m.size).toBe(0);
  });

  it("reads nothing from bad or blocked storage, and writes nothing without a project", () => {
    const mem = memory();
    mem.setItem("inspa.editor.checks-dismissed:p", "{not json");
    expect(readDismissed("p", mem)).toEqual([]);
    mem.setItem("inspa.editor.checks-dismissed:p", JSON.stringify(["a", 3]));
    expect(readDismissed("p", mem)).toEqual(["a"]);
    expect(readDismissed("p", null)).toEqual([]);
    writeDismissed(null, ["a"], mem);
    expect(readDismissed(null, mem)).toEqual([]);
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => undefined,
    };
    const s = createDismissedStore(() => throwing);
    s.getState().open("p");
    s.getState().dismiss("a");
    expect(s.getState().ids.has("a")).toBe(true);
  });

  it("a dismissed finding leaves the list and the badge; restoring puts it back", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(activeRows(rows, new Set(["b"])).map((r) => r.id)).toEqual(["a", "c"]);
    const by = { f1: ["a", "b"], f2: ["c"] };
    expect(checksTotal(by)).toBe(3);
    expect(checksTotal(by, new Set(["b"]))).toBe(2);
    expect(checksTotal(by, new Set(["a", "b", "c"]))).toBe(0);
    expect(checksTotal({})).toBeNull();
  });
});
