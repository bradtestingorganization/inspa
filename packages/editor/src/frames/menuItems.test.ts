import { describe, expect, it } from "vitest";
import { COMING_SOON, type FrameCommands } from "./commands.js";
import { frameMenuItems } from "./menuItems.js";

const noop = () => undefined;
const all: FrameCommands = {
  openInChrome: noop,
  copyUrl: noop,
  compareWithMain: noop,
  duplicateAsDraft: noop,
  reload: noop,
  makeReal: noop,
  lockFromAgents: noop,
  remove: noop,
};
const pro = { simple: false, explore: false, live: true };

describe("frameMenuItems", () => {
  it("lists the Pro rows in the board's order", () => {
    expect(frameMenuItems(all, pro).map((i) => i.id)).toEqual([
      "focus",
      "interact",
      "openInChrome",
      "copyUrl",
      "compareWithMain",
      "duplicateAsDraft",
      "reload",
      "lockFromAgents",
      "remove",
    ]);
  });

  it("drops Copy URL and Compare with main in Simple", () => {
    const ids = frameMenuItems(all, { ...pro, simple: true }).map((i) => i.id);
    expect(ids).not.toContain("copyUrl");
    expect(ids).not.toContain("compareWithMain");
    expect(ids).toContain("reload");
    expect(frameMenuItems(all, { ...pro, simple: true }).find((i) => i.id === "duplicateAsDraft")?.label).toBe("Duplicate");
  });

  it("shows a row whose slot the host lacks as disabled with the tooltip", () => {
    const items = frameMenuItems({ copyUrl: noop }, pro);
    const copy = items.find((i) => i.id === "copyUrl")!;
    expect(copy.disabled).toBe(false);
    expect(copy.title).toBeUndefined();
    for (const id of ["openInChrome", "compareWithMain", "duplicateAsDraft", "reload", "lockFromAgents", "remove"]) {
      const it = items.find((i) => i.id === id)!;
      expect(it.disabled, id).toBe(true);
      expect(it.title, id).toBe(COMING_SOON);
    }
  });

  it("keeps Focus live without a host slot, and Interact off until its mode is wired", () => {
    const items = frameMenuItems({}, pro);
    expect(items.find((i) => i.id === "focus")).toMatchObject({ disabled: false, keys: "F" });
    expect(items.find((i) => i.id === "interact")).toMatchObject({ disabled: true, title: COMING_SOON });
    expect(frameMenuItems({}, { ...pro, interact: true }).find((i) => i.id === "interact")?.disabled).toBe(false);
  });

  it("shows Make it real only on an explore draft", () => {
    expect(frameMenuItems(all, pro).some((i) => i.id === "makeReal")).toBe(false);
    const real = frameMenuItems(all, { ...pro, explore: true }).find((i) => i.id === "makeReal");
    expect(real).toMatchObject({ label: "Make it real", disabled: false });
    expect(frameMenuItems({}, { ...pro, explore: true }).find((i) => i.id === "makeReal")?.disabled).toBe(true);
  });

  it("disables the page rows on a frame with no page", () => {
    const items = frameMenuItems(all, { ...pro, live: false });
    for (const id of ["openInChrome", "copyUrl", "compareWithMain", "reload"]) {
      expect(items.find((i) => i.id === id)).toMatchObject({ disabled: true, title: "This frame has no page yet" });
    }
    expect(items.find((i) => i.id === "remove")?.disabled).toBe(false);
  });

  it("marks group starts and the danger row", () => {
    const items = frameMenuItems(all, pro);
    expect(items.filter((i) => i.sep).map((i) => i.id)).toEqual(["openInChrome", "duplicateAsDraft", "lockFromAgents"]);
    expect(items.find((i) => i.id === "remove")?.danger).toBe(true);
  });
});
