import { afterEach, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { TabLink, ToTab } from "../shell/tabLink.js";
import { exportCommands } from "./exportHost.js";

afterEach(() => void vi.unstubAllGlobals());

const api = { exportImage: async () => new Blob() } as unknown as InspaApi;

function tab(desktop: boolean) {
  const heard = new Set<(m: ToTab) => void>();
  const send = vi.fn();
  const link: TabLink = { desktop, send, on: (hear) => (heard.add(hear), () => void heard.delete(hear)) };
  return { link, send, say: (m: ToTab) => heard.forEach((hear) => hear(m)), heard };
}

it("in a tab of the desktop app, a file is saved to Downloads by the daemon", async () => {
  const fetched = vi.fn(async (_path: string, _init: RequestInit) => new Response(JSON.stringify({ path: "/home/me/Downloads/shop-images" })));
  vi.stubGlobal("fetch", fetched);
  const { exports } = exportCommands(api, tab(true).link);
  expect(await exports!.patch()).toEqual({ name: "shop-images", path: "/home/me/Downloads/shop-images" });
  expect(JSON.parse(String(fetched.mock.calls[0]![1].body))).toEqual({ save: true });
});

it("asks the window for a folder: picked, cancelled, or no dialog; a browser has none to ask", async () => {
  const { link, send, say, heard } = tab(true);
  const pick = exportCommands(api, link).exports!.pickFolder!;
  const picked = pick();
  expect(send).toHaveBeenCalledWith({ type: "inspa:tab-pick-folder", title: "Pick where the code goes" });
  say({ type: "inspa:window-folder", folder: "/work/out" });
  expect(await picked).toBe("/work/out");
  const cancelled = pick();
  say({ type: "inspa:window-folder", folder: null });
  expect(await cancelled).toBeNull();
  const refused = pick();
  say({ type: "inspa:window-folder" });
  await expect(refused).rejects.toThrow("didn't open");
  expect(heard.size).toBe(0);
  expect(exportCommands(api, tab(false).link).exports!.pickFolder).toBeUndefined();
});
