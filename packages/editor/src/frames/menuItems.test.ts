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
