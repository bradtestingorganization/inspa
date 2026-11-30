import { describe, expect, it } from "vitest";
import { frameMenuItems } from "./menuItems.js";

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
