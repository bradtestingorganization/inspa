import { describe, expect, it } from "vitest";
import { launcherIntent, launcherLink } from "./launcherLink.js";

describe("launcherLink / launcherIntent", () => {
  it("round-trips a folder to open, even with odd characters", () => {
    const url = launcherLink("http://127.0.0.1:4100/", { open: "C:\\work\\my app&x" });
    expect(launcherIntent(new URL(url).search)).toEqual({ open: "C:\\work\\my app&x" });
  });
  it("round-trips a screen to land on", () => {
    expect(launcherIntent(new URL(launcherLink("http://127.0.0.1:4100/", { focus: "new" })).search)).toEqual({ focus: "new" });
  });
  it("carries which draft Home started (Blank or From a prompt) to the New project screen", () => {
    expect(launcherIntent(new URL(launcherLink("http://127.0.0.1:4100/", { focus: "new", draft: "blank" })).search)).toEqual({ focus: "new", draft: "blank" });
    expect(launcherIntent("?focus=new&draft=x")).toEqual({ focus: "new" });
  });
  it("is the plain home with no intent, and ignores unknown values", () => {
    expect(launcherLink("http://127.0.0.1:4100/", null)).toBe("http://127.0.0.1:4100/");
    expect(launcherIntent("?focus=bogus")).toBeNull();
    expect(launcherIntent("?open=%20")).toBeNull();
  });
});
