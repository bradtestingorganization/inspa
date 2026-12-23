import { describe, expect, it } from "vitest";
import { frameMenuItems, isReloadKey } from "./menuItems.js";

describe("frame menu: Share link (FR-17)", () => {
  it("is live with no host slot, on a live frame and on a draft, in Simple too", () => {
    for (const ctx of [
      { simple: false, explore: false, live: true },
      { simple: false, explore: true, live: false },
      { simple: true, explore: false, live: true },
    ]) {
      const share = frameMenuItems({}, ctx).find((i) => i.id === "shareLink");
      expect(share).toMatchObject({ label: "Share link…", disabled: false });
      expect(share?.title).toBeUndefined();
    }
  });

  it("keeps a slot-less row disabled with its tooltip", () => {
    const reload = frameMenuItems({}, { simple: false, explore: false, live: true }).find((i) => i.id === "reload");
    expect(reload?.disabled).toBe(true);
    expect(reload?.title).toBeTruthy();
  });
});

describe("frame menu: Reload ⌘R (FR-11)", () => {
  const key = (over: Partial<KeyboardEvent>) =>
    ({ key: "r", code: "KeyR", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, ...over }) as KeyboardEvent;

  it("shows ⌘R on the Reload row", () => {
    const row = frameMenuItems({ reload: () => {} }, { simple: false, explore: false, live: true }).find((i) => i.id === "reload");
    expect(row).toMatchObject({ keys: "⌘R", disabled: false });
  });

  it("is ⌘R or Ctrl+R alone: not bare R, not with ⇧ or ⌥, not a repeat", () => {
    expect(isReloadKey(key({ metaKey: true }))).toBe(true);
    expect(isReloadKey(key({ ctrlKey: true, key: "R" }))).toBe(true);
    expect(isReloadKey(key({}))).toBe(false);
    expect(isReloadKey(key({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isReloadKey(key({ metaKey: true, altKey: true }))).toBe(false);
    expect(isReloadKey(key({ metaKey: true, repeat: true }))).toBe(false);
    expect(isReloadKey(key({ metaKey: true, key: "t", code: "KeyT" }))).toBe(false);
  });
});

describe("frame menu: Check in Chrome (#235)", () => {
  const open = () => undefined;
  it("is live on a live frame when the host offers it, in Pro and in Simple, in plain words", () => {
    for (const simple of [false, true]) {
      const row = frameMenuItems({ openInChrome: open }, { simple, explore: false, live: true }).find((i) => i.id === "openInChrome");
      expect(row).toMatchObject({ label: "Check in Chrome", disabled: false });
      expect(row?.label).not.toMatch(/https?:|\//);
    }
  });

  it("is disabled on a frame with no page, saying why", () => {
    const row = frameMenuItems({ openInChrome: open }, { simple: true, explore: false, live: false }).find((i) => i.id === "openInChrome");
    expect(row).toMatchObject({ disabled: true, title: "This frame has no page yet" });
  });
});

describe("frame menu: Delete", () => {
  const rows = (deletes?: "page" | "prototype" | "version") =>
    frameMenuItems({ remove: () => {} }, { simple: false, explore: false, live: true, ...(deletes ? { deletes } : {}) })
      .filter((r) => r.id === "remove" || r.id.startsWith("delete"))
      .map((r) => [r.label, !!r.danger]);
  it("is one word for taking the thing away, another for taking it off the canvas", () => {
    expect(rows()).toEqual([["Remove from canvas", false]]);
    expect(rows("page")).toEqual([
      ["Remove from canvas", false],
      ["Delete page", true],
    ]);
    expect(rows("prototype")).toEqual([
      ["Remove this step", false],
      ["Delete prototype", true],
    ]);
    expect(rows("version")).toEqual([["Delete version", true]]);
  });
});

describe("frame menu: Make it real (FR-19)", () => {
  const makeReal = () => {};
  const ids = (ctx: Parameters<typeof frameMenuItems>[1]) => frameMenuItems({ makeReal }, ctx).filter((i) => i.id.startsWith("makeReal"));

  it("is not on a frame that is neither an explore draft nor a proposal", () => {
    expect(ids({ simple: false, explore: false, live: true })).toEqual([]);
  });

  it("offers an explore draft both places E15 names: Drafts, then a page, in Pro and Simple", () => {
    for (const simple of [false, true]) {
      const rows = ids({ simple, explore: true, exploreDraft: true, live: false });
      expect(rows.map((r) => [r.id, r.label, r.disabled])).toEqual([
        ["makeReal", "Make it real in Drafts", false],
        ["makeRealPage", "Make it real on a page", false],
      ]);
      for (const r of rows) expect(r.label).not.toMatch(/\b(PR|branch|commit|push|merge)\b/i);
    }
  });

  it("SR-8: beside a screen it leads with Replace <screen>, then Drafts, then a new screen, in plain words", () => {
    for (const simple of [false, true]) {
      const rows = ids({ simple, explore: true, exploreDraft: true, live: false, origin: { route: "/invoices", name: "Invoices", page: true } });
      expect(rows.map((r) => [r.id, r.label, r.disabled])).toEqual([
        ["makeRealOnto", "Replace Invoices", false],
        ["makeReal", "Make it real in Drafts", false],
        ["makeRealPage", "Make it a new screen", false],
      ]);
      for (const r of rows) expect(r.label).not.toMatch(/\b(PR|branch|commit|push|merge)\b/i);
    }
  });

  it("SR-8: a screen with no page of its own holds Replace disabled with its one-sentence reason; a new screen still works", () => {
    const why = "Ledger has no page of its own to replace, so this can only be a new screen";
    const rows = ids({ simple: true, explore: true, exploreDraft: true, live: false, origin: { route: "/ledger", name: "Ledger", page: false, why } });
    expect(rows[0]).toMatchObject({ id: "makeRealOnto", label: "Replace Ledger", disabled: true, title: why });
    expect(rows.find((r) => r.id === "makeRealPage")).toMatchObject({ label: "Make it a new screen", disabled: false });
  });

  it("gives a proposal its one Make it real", () => {
    expect(ids({ simple: false, explore: true, live: false }).map((r) => [r.id, r.label])).toEqual([["makeReal", "Make it real"]]);
  });

  it("gives a new screen (a draft frame, SR-6) its one Make it real, in Pro and Simple, and a live screen none", () => {
    for (const simple of [false, true]) {
      expect(ids({ simple, explore: false, draft: true, live: false }).map((r) => [r.id, r.label, r.disabled])).toEqual([["makeReal", "Make it real", false]]);
      expect(ids({ simple, explore: false, live: true })).toEqual([]);
    }
  });

  it("holds both rows disabled with the tooltip when the host has no Make it real yet", () => {
    const rows = frameMenuItems({}, { simple: false, explore: true, exploreDraft: true, live: false }).filter((i) => i.id.startsWith("makeReal"));
    expect(rows.map((r) => r.disabled)).toEqual([true, true]);
    expect(rows.every((r) => r.title === "Coming in the new editor")).toBe(true);
  });
});

describe("throwing explore drafts away (DX-6, #1257)", () => {
  const remove = () => undefined;
  it("reads Throw away on an explore draft, and offers the set when it has more than one", () => {
    const rows = frameMenuItems(
      { remove, throwAwaySet: remove },
      { simple: true, explore: true, exploreDraft: true, live: false, exploreSet: { name: "plans", size: 3 } },
    );
    expect(rows.filter((r) => r.id === "remove" || r.id === "throwAwaySet").map((r) => [r.id, r.label, r.disabled, r.danger])).toEqual([
      ["remove", "Throw away", false, true],
      ["throwAwaySet", "Throw away the set (3)", false, true],
    ]);
    for (const r of rows) expect(r.label).not.toMatch(/\b(delete|ref|branch|commit)\b/i);
  });

  it("has no set row for a draft alone, a screen or a proposal; a screen still reads Remove from canvas", () => {
    const alone = frameMenuItems({ remove }, { simple: false, explore: true, exploreDraft: true, live: false });
    expect(alone.some((r) => r.id === "throwAwaySet")).toBe(false);
    const screen = frameMenuItems({ remove }, { simple: false, explore: false, live: true, exploreSet: { name: "plans", size: 3 } });
    expect(screen.find((r) => r.id === "remove")?.label).toBe("Remove from canvas");
    expect(screen.some((r) => r.id === "throwAwaySet")).toBe(false);
  });
});

describe("frame menu: Size and Theme when the header is compact (#1412, AU-4)", () => {
  const base = { simple: false, explore: false, live: true };
  it("has neither while the header shows their chips", () => {
    const ids = frameMenuItems({}, base).map((i) => i.id);
    expect(ids).not.toContain("size");
    expect(ids).not.toContain("theme");
    expect(ids[0]).toBe("focus");
  });
  it("leads with Size and Theme, each with its value and its own menu, then a separator before Focus", () => {
    const items = frameMenuItems({}, { ...base, size: "Desktop · 1280", theme: "Light" });
    expect(items.slice(0, 3).map((i) => i.id)).toEqual(["size", "theme", "focus"]);
    expect(items[0]).toMatchObject({ label: "Size", hint: "Desktop · 1280", submenu: true, disabled: false });
    expect(items[1]).toMatchObject({ label: "Theme", hint: "Light", submenu: true, disabled: false });
    expect(items[2]?.sep).toBe(true);
  });
  it("leaves Theme out where the theme chip would not show (no dark mode), in Simple too", () => {
    const items = frameMenuItems({}, { ...base, simple: true, size: "Phone" });
    expect(items.slice(0, 2).map((i) => i.id)).toEqual(["size", "focus"]);
    expect(items.map((i) => i.id)).not.toContain("theme");
  });
});
