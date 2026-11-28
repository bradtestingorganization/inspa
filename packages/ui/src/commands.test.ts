import { describe, expect, it } from "vitest";
import { formatKeys, fuzzyScore, isMac, matchCommands, routeCommands, SHORTCUTS, shortcutKeys, shortcutOf, unwrapState, wrapState, type KeyLike } from "./commands.js";
import { forwardsKey } from "./protocol.js";

const k = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("shortcutOf", () => {
  it("maps ⌘ and Ctrl alike", () => {
    expect(shortcutOf(k("k", { metaKey: true }))).toBe("palette");
    expect(shortcutOf(k("k", { ctrlKey: true }))).toBe("palette");
    expect(shortcutOf(k("z", { metaKey: true }))).toBe("undo");
    expect(shortcutOf(k("Z", { metaKey: true, shiftKey: true }))).toBe("redo");
    expect(shortcutOf(k("z", { ctrlKey: true, shiftKey: true }))).toBe("redo");
    expect(shortcutOf(k("y", { ctrlKey: true }))).toBe("redo");
    expect(shortcutOf(k("y", { metaKey: true }))).toBeNull();
    expect(shortcutOf(k("f", { metaKey: true }))).toBe("find-layer");
    expect(shortcutOf(k("F", { ctrlKey: true }))).toBe("find-layer");
    expect(shortcutOf(k("f", {}))).toBe("frame"); // Ink v8: F draws a frame
    expect(shortcutOf(k("Enter", { metaKey: true }))).toBe("send");
  });
  it("maps zoom keys", () => {
    expect(shortcutOf(k("0", { ctrlKey: true }))).toBe("zoom-reset");
    expect(shortcutOf(k("=", { ctrlKey: true }))).toBe("zoom-in");
    expect(shortcutOf(k("+", { ctrlKey: true, shiftKey: true }))).toBe("zoom-in");
    expect(shortcutOf(k("-", { metaKey: true }))).toBe("zoom-out");
  });
  it("maps bare keys", () => {
    expect(shortcutOf(k("1"))).toBe("viewport-1");
    expect(shortcutOf(k("2"))).toBe("viewport-2");
    expect(shortcutOf(k("3"))).toBe("viewport-3");
    expect(shortcutOf(k("4"))).toBe("sketch-4"); // Ink v8: the note while sketching
    expect(shortcutOf(k("?", { shiftKey: true }))).toBe("cheatsheet");
    expect(shortcutOf(k("Escape"))).toBe("clear");
    expect(shortcutOf(k("z"))).toBeNull();
    // The omnibar (#1357): `/` opens it, as ⌘K does.
    expect(shortcutOf(k("/"))).toBe("palette");
    expect(shortcutOf(k("/", { altKey: true }))).toBeNull();
  });
  it("maps the tree navigation keys (#504)", () => {
    expect(shortcutOf(k("Enter"))).toBe("select-child");
    expect(shortcutOf(k("Enter", { shiftKey: true }))).toBe("select-parent");
    expect(shortcutOf(k("\\"))).toBe("peek-before"); // Ink v8: hold \\ to peek
    expect(shortcutOf(k("Tab"))).toBe("select-next");
    expect(shortcutOf(k("Tab", { shiftKey: true }))).toBe("select-prev");
    expect(shortcutOf(k("Tab", { ctrlKey: true }))).toBeNull();
    expect(formatKeys("shift+tab", true)).toBe("⇧⇥");
    expect(formatKeys("shift+enter", false)).toBe("Shift+Enter");
  });
  it("ignores Alt combos", () => {
    expect(shortcutOf(k("z", { metaKey: true, altKey: true }))).toBeNull();
    expect(shortcutOf(k("1", { altKey: true }))).toBeNull();
  });
  it("maps ⌥⌘A (å on a Mac) and Ctrl+Alt+A to Select matching (#445)", () => {
    expect(shortcutOf(k("a", { metaKey: true, altKey: true }))).toBe("select-matching");
    expect(shortcutOf(k("å", { metaKey: true, altKey: true }))).toBe("select-matching");
    expect(shortcutOf(k("a", { ctrlKey: true, altKey: true }))).toBe("select-matching");
    expect(shortcutOf(k("a", { altKey: true }))).toBeNull();
    expect(shortcutOf(k("A", { shiftKey: true }))).toBe("wrap"); // ⇧A stays Wrap in stack
    expect(formatKeys(shortcutKeys("select-matching"), true)).toBe("⌥⌘A");
  });
  it("maps ⌥⌘C / ⌥⌘V and Ctrl+Alt+C / V to copy / paste style (#306)", () => {
    expect(shortcutOf(k("c", { metaKey: true, altKey: true }))).toBe("copy-style");
    expect(shortcutOf(k("ç", { metaKey: true, altKey: true }))).toBe("copy-style"); // ⌥ on a Mac keyboard
    expect(shortcutOf(k("√", { metaKey: true, altKey: true }))).toBe("paste-style");
    expect(shortcutOf(k("v", { ctrlKey: true, altKey: true }))).toBe("paste-style");
    expect(shortcutOf(k("c", { altKey: true }))).toBeNull();
    expect(shortcutOf(k("c", { metaKey: true, altKey: true, shiftKey: true }))).toBeNull();
    expect(formatKeys("mod+alt+c", true)).toBe("⌥⌘C");
    expect(formatKeys("mod+alt+v", false)).toBe("Ctrl+Alt+V");
  });
  it("duplicate is ⌘/Ctrl+D, delete is Delete or Backspace (#381)", () => {
    expect(shortcutOf(k("d", { metaKey: true }))).toBe("duplicate");
    expect(shortcutOf(k("d", { ctrlKey: true }))).toBe("duplicate");
    expect(shortcutOf(k("p"))).toBe("draw"); // Draw on the page (#734); P since Ink v8
    expect(shortcutOf(k("Delete"))).toBe("delete");
    expect(shortcutOf(k("Backspace"))).toBe("delete");
    expect(shortcutOf(k("Backspace", { metaKey: true }))).toBeNull();
  });

  it("every listed shortcut is reachable from its keys", () => {
    for (const s of SHORTCUTS) {
      const parts = s.keys.split("+");
      const key = parts[parts.length - 1]!;
      const ev = k(key === "enter" ? "Enter" : key === "tab" ? "Tab" : key === "escape" ? "Escape" : key, {
        metaKey: parts.includes("mod"),
        shiftKey: parts.includes("shift") || key === "?",
        altKey: parts.includes("alt"),
      });
      expect(shortcutOf(ev), s.keys).toBe(s.id);
    }
  });
});

describe("formatKeys", () => {
  it("uses symbols on macOS and Ctrl elsewhere", () => {
    expect(formatKeys("mod+k", true)).toBe("⌘K");
    expect(formatKeys("mod+shift+z", true)).toBe("⇧⌘Z");
    expect(formatKeys("mod+enter", true)).toBe("⌘↩");
    expect(formatKeys("mod+k", false)).toBe("Ctrl+K");
    expect(formatKeys("mod+shift+z", false)).toBe("Ctrl+Shift+Z");
    expect(formatKeys("mod+-", false)).toBe("Ctrl+−");
    expect(formatKeys("1", false)).toBe("1");
    expect(formatKeys("escape", true)).toBe("Esc");
  });
  it("detects the platform", () => {
    expect(isMac("MacIntel")).toBe(true);
    expect(isMac("Win32")).toBe(false);
    expect(isMac("Linux x86_64")).toBe(false);
  });
});

describe("fuzzyScore", () => {
  it("matches characters in order, case-insensitively", () => {
    expect(fuzzyScore("undo", "Undo")).not.toBeNull();
    expect(fuzzyScore("udo", "Undo")).not.toBeNull();
    expect(fuzzyScore("odu", "Undo")).toBeNull();
    expect(fuzzyScore("", "anything")).toBe(0);
  });
  it("ranks prefixes and word starts above scattered matches", () => {
    expect(fuzzyScore("zoom", "Zoom in")!).toBeGreaterThan(fuzzyScore("zoom", "Reset zoom to 100%")!);
    expect(fuzzyScore("ph", "Phone viewport")!).toBeGreaterThan(fuzzyScore("ph", "Show Pages history")!);
    expect(fuzzyScore("tv", "Tablet viewport")!).toBeGreaterThan(fuzzyScore("tv", "Activate")!);
  });
});

describe("matchCommands", () => {
  const cmds = [
    { id: "redo", title: "Redo" },
    { id: "undo", title: "Undo", keywords: "back revert" },
    { id: "hand", title: "Hand off", keywords: "pull request pr" },
    { id: "zoom", title: "Zoom in" },
  ];
  it("returns everything in order for an empty query", () => {
    expect(matchCommands(cmds, "").map((c) => c.id)).toEqual(["redo", "undo", "hand", "zoom"]);
  });
  it("puts the best match first", () => {
    expect(matchCommands(cmds, "undo")[0]!.id).toBe("undo");
    expect(matchCommands(cmds, "do").map((c) => c.id).slice(0, 2)).toEqual(["redo", "undo"]);
  });
  it("matches keywords, below title matches", () => {
    expect(matchCommands(cmds, "revert").map((c) => c.id)).toEqual(["undo"]);
    expect(matchCommands(cmds, "pr")[0]!.id).toBe("hand");
  });
  it("drops non-matches", () => {
    expect(matchCommands(cmds, "xyz")).toEqual([]);
  });
});

describe("forwardsKey (overlay → UI)", () => {
  const ev = (key: string, mods: Partial<KeyLike> = {}, target?: unknown) => ({ ...k(key, mods), target });
  it("forwards modifier shortcuts always", () => {
    expect(forwardsKey(ev("k", { metaKey: true }), false)).toBe(true);
    expect(forwardsKey(ev("z", { ctrlKey: true }), false)).toBe(true);
    expect(forwardsKey(ev("Enter", { metaKey: true }), false)).toBe(true);
    expect(forwardsKey(ev("c", { metaKey: true }), true)).toBe(false);
    expect(forwardsKey(ev("å", { metaKey: true, altKey: true }), false)).toBe(true); // Select matching (#445)
    expect(forwardsKey(ev("a", { ctrlKey: true, altKey: true }), true)).toBe(true);
    // Unwrap (#491): Shift+Cmd/Ctrl+G must reach the UI after a canvas click, in any mode.
    expect(forwardsKey(ev("G", { metaKey: true, shiftKey: true }), false)).toBe(true);
    expect(forwardsKey(ev("g", { ctrlKey: true, shiftKey: true }), true)).toBe(true);
    expect(forwardsKey(ev("g", { metaKey: true }), true)).toBe(false);
    expect(forwardsKey(ev("G", { shiftKey: true }), true)).toBe(false);
    expect(forwardsKey(ev("G", { ctrlKey: true, shiftKey: true }, { tagName: "INPUT" }), true)).toBe(false);
  });
  it("forwards bare keys only in a select mode", () => {
    expect(forwardsKey(ev("1"), true)).toBe(true);
    expect(forwardsKey(ev("?"), true)).toBe(true);
    expect(forwardsKey(ev("i"), true)).toBe(true); // Eyedropper (#382)
    expect(forwardsKey(ev("i"), false)).toBe(false);
    expect(forwardsKey(ev("p"), true)).toBe(true); // Draw on the page (#734); P since Ink v8
    expect(forwardsKey(ev("1"), false)).toBe(false);
    // The omnibar (#1357): `/` is forwarded while selecting, never from the app's own fields or in Interact.
    expect(forwardsKey(ev("/"), true)).toBe(true);
    expect(forwardsKey(ev("/"), false)).toBe(false);
    expect(forwardsKey(ev("/", {}, { tagName: "INPUT" }), true)).toBe(false);
    expect(forwardsKey(ev("a"), true)).toBe(false);
    expect(forwardsKey(ev("A", { shiftKey: true }), true)).toBe(true);
    expect(forwardsKey(ev("A", { shiftKey: true }), false)).toBe(false);
  });
  it("forwards ⌘D always and Delete/Backspace only in a select mode (#381)", () => {
    expect(forwardsKey(ev("d", { metaKey: true }), false)).toBe(true);
    expect(forwardsKey(ev("Delete"), true)).toBe(true);
    expect(forwardsKey(ev("Backspace"), true)).toBe(true);
    expect(forwardsKey(ev("Backspace"), false)).toBe(false);
    expect(forwardsKey(ev("Backspace", {}, { tagName: "INPUT" }), true)).toBe(false);
  });
  it("forwards the tree navigation keys only in a select mode (#504)", () => {
    expect(forwardsKey(ev("Enter"), true)).toBe(true);
    expect(forwardsKey(ev("Enter", { shiftKey: true }), true)).toBe(true);
    expect(forwardsKey(ev("\\"), true)).toBe(true);
    expect(forwardsKey(ev("Tab", { shiftKey: true }), true)).toBe(true);
    expect(forwardsKey(ev("Tab"), false)).toBe(false);
    expect(forwardsKey(ev("Enter"), false)).toBe(false);
    expect(forwardsKey(ev("Tab", {}, { tagName: "TEXTAREA" }), true)).toBe(false);
  });
  it("never forwards while typing in the app's fields", () => {
    expect(forwardsKey(ev("z", { metaKey: true }, { tagName: "INPUT" }), true)).toBe(false);
    expect(forwardsKey(ev("1", {}, { tagName: "DIV", isContentEditable: true }), true)).toBe(false);
  });
});

describe("routeCommands", () => {
  const calls: string[] = [];
  const base = {
    current: "/about",
    enabled: true,
    canBack: true,
    canForward: false,
    open: (r: string) => calls.push(`open ${r}`),
    showPages: () => calls.push("pages"),
    back: () => calls.push("back"),
    forward: () => calls.push("forward"),
  };
  const items = [
    { route: "/", label: "Home", dynamic: false, origin: "app" as const },
    { route: "/about", label: "/about", dynamic: false, origin: "app" as const },
    { route: "/users/:id", label: "User", dynamic: true, origin: "app" as const },
    { route: "/search?q=x", label: "/search?q=x", dynamic: false, origin: "visited" as const },
  ];
  it("lists every page plus back/forward, and runs the right action", () => {
    calls.length = 0;
    const cmds = routeCommands({ ...base, items });
    expect(cmds.map((c) => c.title)).toEqual([
      "Go to Home (/)",
      "Go to /about",
      "Go to User (/users/:id): fill in the value",
      "Go to /search?q=x",
      "Go back a page",
      "Go forward a page",
    ]);
    expect(cmds.every((c) => c.group === "Pages")).toBe(true);
    cmds[0]!.run();
    cmds[2]!.run();
    cmds[3]!.run();
    cmds[4]!.run();
    expect(calls).toEqual(["open /", "pages", "open /search?q=x", "back"]);
  });
  it("disables the current page, unavailable back/forward, and everything when disabled", () => {
    const cmds = routeCommands({ ...base, items });
    expect(cmds.map((c) => !!c.disabled)).toEqual([false, true, false, false, false, true]);
    expect(routeCommands({ ...base, items, enabled: false }).every((c) => c.disabled)).toBe(true);
  });
  it("is found by the palette matcher for 'go to', a path and 'route'", () => {
    const cmds = routeCommands({ ...base, items });
    expect(matchCommands(cmds, "go home")[0]!.title).toBe("Go to Home (/)");
    expect(matchCommands(cmds, "users")[0]!.title).toContain("/users/:id");
    expect(matchCommands(cmds, "route").length).toBe(cmds.length);
  });
});

describe("Wrap in stack (#367)", () => {
  it("is Shift+A", () => {
    expect(shortcutOf(k("A", { shiftKey: true }))).toBe("wrap");
    expect(shortcutOf(k("a"))).toBeNull();
    expect(shortcutOf(k("a", { metaKey: true, shiftKey: true }))).toBeNull();
  });
  it("needs 2+ elements in one file, sent at their call sites with rects", () => {
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    expect(wrapState([])).toEqual({ reason: "Shift-click 2 or more siblings to wrap them" });
    expect(wrapState([{ src: "src/A.tsx:3:5" }, { src: "src/A.tsx:3:5" }])).toHaveProperty("reason");
    expect(wrapState([{ src: "src/A.tsx:3:5" }, { src: "src/B.tsx:4:5" }])).toEqual({ reason: "The selected elements are written in different files" });
    expect(
      wrapState([
        { src: "src/components/Button.tsx:9:3", usage: "src/Page.tsx:12:9", rect },
        { src: "src/components/Button.tsx:9:3", usage: "src/Page.tsx:13:9" },
      ]),
    ).toEqual({ items: [{ src: "src/Page.tsx:12:9", rect }, { src: "src/Page.tsx:13:9" }] });
  });
});

describe("Unwrap (#491)", () => {
  it("is Shift+Cmd+G / Shift+Ctrl+G and in the cheat sheet", () => {
    expect(shortcutOf(k("g", { metaKey: true, shiftKey: true }))).toBe("unwrap");
    expect(shortcutOf(k("G", { ctrlKey: true, shiftKey: true }))).toBe("unwrap");
    expect(shortcutOf(k("g", { metaKey: true }))).toBeNull();
    expect(SHORTCUTS.find((s) => s.id === "unwrap")).toMatchObject({ keys: "mod+shift+g", label: "Unwrap the selection" });
    // Hide / show the selection (#496): ⇧⌘H, Ctrl+Shift+H.
    expect(shortcutOf({ key: "H", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false })).toBe("toggle-hidden");
    expect(shortcutOf({ key: "h", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false })).toBe("toggle-hidden");
    expect(shortcutOf({ key: "h", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false })).toBeNull();
    expect(formatKeys("mod+shift+g", true)).toBe("⇧⌘G");
    expect(formatKeys("mod+shift+g", false)).toBe("Ctrl+Shift+G");
  });
  it("needs exactly one element, sent at its call site", () => {
    expect(unwrapState([])).toEqual({ reason: "Select the wrapper to unwrap" });
    expect(unwrapState([{ src: "src/A.tsx:3:5" }, { src: "src/A.tsx:4:5" }])).toEqual({ reason: "Select one wrapper to unwrap" });
    expect(unwrapState([{ src: "src/components/Stack.tsx:9:3", usage: "src/Page.tsx:12:9" }])).toEqual({ src: "src/Page.tsx:12:9" });
  });
});

describe("Tidy up (#492)", () => {
  it("is Alt+Shift+T (⌥⇧T, ˇ on a Mac) and forwarded from the app only while selecting", () => {
    expect(shortcutOf(k("T", { altKey: true, shiftKey: true }))).toBe("tidy-up");
    expect(shortcutOf(k("ˇ", { altKey: true, shiftKey: true }))).toBe("tidy-up");
    expect(shortcutOf(k("t", { altKey: true }))).toBeNull();
    expect(shortcutOf(k("t", { altKey: true, shiftKey: true, metaKey: true }))).toBeNull();
    expect(formatKeys(shortcutKeys("tidy-up"), true)).toBe("⇧⌥T");
    expect(formatKeys(shortcutKeys("tidy-up"), false)).toBe("Alt+Shift+T");
    const ev = (key: string, mods: Partial<KeyLike> = {}) => ({ ...k(key, mods) });
    expect(forwardsKey(ev("T", { altKey: true, shiftKey: true }), true)).toBe(true);
    expect(forwardsKey(ev("T", { altKey: true, shiftKey: true }), false)).toBe(false);
    expect(forwardsKey(ev("t", { altKey: true }), true)).toBe(false);
  });
});
