import { describe, expect, it } from "vitest";
import { isFolderPath, launcherIntent, launcherLink, nativeFolderPicker } from "./launcherLink.js";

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

describe("isFolderPath (#1087)", () => {
  it("is a full folder path on macOS, Linux and Windows", () => {
    for (const p of ["/Users/me/ledgerly", "C:\\work\\app", "d:/work/app", "\\\\server\\share\\app"]) expect(isFolderPath(p)).toBe(true);
  });
  it("is not a project name or a relative path", () => {
    for (const p of ["ledgerly", "work/app", "", "C:app"]) expect(isFolderPath(p)).toBe(false);
  });
});

describe("nativeFolderPicker (#1087): the desktop shell's folder dialog", () => {
  it("is null in a browser", () => {
    expect(nativeFolderPicker({})).toBeNull();
  });
  it("asks Tauri's dialog plugin for one folder and answers its path; a cancelled dialog is null", async () => {
    const asked: object[] = [];
    let answer: unknown = "/Users/me/ledgerly";
    const pick = nativeFolderPicker({ __TAURI__: { dialog: { open: async (o: object) => (asked.push(o), answer) } } })!;
    expect(await pick()).toBe("/Users/me/ledgerly");
    expect(asked[0]).toEqual({ directory: true, multiple: false, title: "Open a folder" });
    answer = null;
    expect(await pick()).toBeNull();
  });
  it("falls back to the plugin's invoke command when the dialog global isn't there", async () => {
    const calls: Array<[string, object]> = [];
    const pick = nativeFolderPicker({ __TAURI__: { core: { invoke: async (cmd: string, args: object) => (calls.push([cmd, args]), "C:\\work\\app") } } })!;
    expect(await pick()).toBe("C:\\work\\app");
    expect(calls[0]?.[0]).toBe("plugin:dialog|open");
  });
});
