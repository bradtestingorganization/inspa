// Which editor opens (#312): ?editor= first, then Settings › New editor in this browser, then the server's
// INSPA_EDITOR=2 (`editor: 2` in /api/config), else the classic editor; a slow server never holds the page long.
import { describe, expect, it, vi } from "vitest";
import { choiceFromConfig, choiceFromSearch, chooseEditor, localChoice, NEW_EDITOR_KEY, readNewEditorSetting, withoutEditorParam, writeNewEditorSetting } from "./flag.js";

function memoryStorage(init: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(init));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
}

describe("editor switch", () => {
  it("?editor=2 opens the new editor and ?editor=1 the classic one; anything else says nothing", () => {
    expect(choiceFromSearch("?editor=2")).toBe("new");
    expect(choiceFromSearch("?view=editor&editor=1")).toBe("classic");
    expect(choiceFromSearch("?editor=3")).toBeNull();
    expect(choiceFromSearch("")).toBeNull();
  });

  it("Settings › New editor is kept in this browser, and a blocked storage is no choice", () => {
    const store = memoryStorage();
    expect(readNewEditorSetting(store)).toBeNull();
    writeNewEditorSetting(true, store);
    expect(store.getItem(NEW_EDITOR_KEY)).toBe("2");
    expect(readNewEditorSetting(store)).toBe("new");
    writeNewEditorSetting(false, store);
    expect(readNewEditorSetting(store)).toBe("classic");
    const blocked = { ...memoryStorage(), getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } } as Storage;
    expect(readNewEditorSetting(blocked)).toBeNull();
    expect(() => writeNewEditorSetting(true, blocked)).not.toThrow();
  });

  it("the address wins over the setting", () => {
    const store = memoryStorage({ [NEW_EDITOR_KEY]: "2" });
    expect(localChoice("?editor=1", store)).toBe("classic");
    expect(localChoice("", store)).toBe("new");
    expect(localChoice("", memoryStorage())).toBeNull();
  });

  it("INSPA_EDITOR=2 reaches the editor as editor: 2 in /api/config", () => {
    expect(choiceFromConfig({ appUrl: "http://x", editor: 2 })).toBe("new");
    expect(choiceFromConfig({ appUrl: "http://x" })).toBe("classic");
    expect(choiceFromConfig({ editor: "2" })).toBe("classic");
    expect(choiceFromConfig(null)).toBe("classic");
  });

  it("asks the server only when there is no local choice", async () => {
    const fetchConfig = vi.fn(async () => ({ editor: 2 }));
    expect(await chooseEditor("?editor=1", fetchConfig, 400, memoryStorage())).toBe("classic");
    expect(await chooseEditor("", fetchConfig, 400, memoryStorage({ [NEW_EDITOR_KEY]: "1" }))).toBe("classic");
    expect(fetchConfig).not.toHaveBeenCalled();
    expect(await chooseEditor("", fetchConfig, 400, memoryStorage())).toBe("new");
    expect(fetchConfig).toHaveBeenCalledTimes(1);
  });

  it("a failing or slow server opens the classic editor", async () => {
    expect(await chooseEditor("", () => Promise.reject(new Error("no server")), 400, memoryStorage())).toBe("classic");
    vi.useFakeTimers();
    try {
      const slow = chooseEditor("", () => new Promise(() => undefined), 400, memoryStorage());
      await vi.advanceTimersByTimeAsync(400);
      expect(await slow).toBe("classic");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the way back drops ?editor= so the next load follows the setting", () => {
    expect(withoutEditorParam("http://127.0.0.1:4100/?editor=2&view=editor")).toBe("http://127.0.0.1:4100/?view=editor");
    expect(withoutEditorParam("http://127.0.0.1:4100/")).toBe("http://127.0.0.1:4100/");
  });
});
