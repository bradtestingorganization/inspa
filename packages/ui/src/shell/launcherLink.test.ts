import { describe, expect, it } from "vitest";
import { launcherLink, nativeFolderPicker } from "./launcherLink.js";

it("launcherLink: Home, or a folder to open there, even with odd characters", () => {
  expect(launcherLink("http://127.0.0.1:4100/")).toBe("http://127.0.0.1:4100/");
  expect(new URL(launcherLink("http://127.0.0.1:4100/", "C:\\work\\my app&x")).searchParams.get("open")).toBe("C:\\work\\my app&x");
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
