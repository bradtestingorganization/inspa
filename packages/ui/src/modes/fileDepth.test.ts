import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, FILE_DEPTHS, SHIPS_CODE_KEY, createShipsCodeStore, fileDepth, hasCode, isFileDepth, showsGit } from "./fileDepth.js";

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe("fileDepth (Decisions › Files, not modes)", () => {
  it("a canvas not linked to a repo is a draft, whatever the person's setting", () => {
    expect(fileDepth({ repoLinked: false, shipsCode: false })).toBe("draft");
    expect(fileDepth({ repoLinked: false, shipsCode: true })).toBe("draft");
  });
  it("a repo file adds code; I ship code adds git", () => {
    expect(fileDepth({ repoLinked: true, shipsCode: false })).toBe("repo");
    expect(fileDepth({ repoLinked: true, shipsCode: true })).toBe("repo+code");
  });
  it("names three depths and says what each has", () => {
    expect(FILE_DEPTHS).toEqual(["draft", "repo", "repo+code"]);
    expect(FILE_DEPTHS.map(hasCode)).toEqual([false, true, true]);
    expect(FILE_DEPTHS.map(showsGit)).toEqual([false, false, true]);
    expect(["simple", "pro", "", null].some(isFileDepth)).toBe(false);
    expect(FILE_DEPTHS.every(isFileDepth)).toBe(true);
  });
  it("asks for one result by default", () => {
    expect(DEFAULT_OPTIONS).toBe(1);
  });
});

describe("createShipsCodeStore", () => {
  it("is off until the person turns it on, and remembers it", () => {
    const storage = memory();
    const a = createShipsCodeStore(storage);
    expect(a.get()).toBe(false);
    a.set(true);
    expect(storage.data.get(SHIPS_CODE_KEY)).toBe("on");
    expect(createShipsCodeStore(storage).get()).toBe(true);
    a.set(false);
    expect(storage.data.has(SHIPS_CODE_KEY)).toBe(false);
  });
  it("notifies only on a real change, and stops after unsubscribe", () => {
    const s = createShipsCodeStore(memory());
    const l = vi.fn();
    const off = s.subscribe(l);
    s.set(false);
    s.set(true);
    s.set(true);
    expect(l).toHaveBeenCalledTimes(1);
    off();
    s.set(false);
    expect(l).toHaveBeenCalledTimes(1);
  });
  it("keeps working when storage throws or is missing", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    const s = createShipsCodeStore(broken);
    expect(s.get()).toBe(false);
    s.set(true);
    expect(s.get()).toBe(true);
    const none = createShipsCodeStore(undefined);
    none.set(true);
    expect(none.get()).toBe(true);
  });
});
