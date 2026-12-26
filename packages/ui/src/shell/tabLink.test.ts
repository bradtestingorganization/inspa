import { expect, it, vi } from "vitest";
import { sendTab, tabKeyOf, tabLink } from "./tabLink.js";

const key = (over: object) => tabKeyOf({ key: "Tab", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });

it("knows the keys of a window with tabs", () => {
  expect(key({ ctrlKey: true })).toBe("next");
  expect(key({ ctrlKey: true, shiftKey: true })).toBe("previous");
  expect(key({ key: "w", metaKey: true })).toBe("close");
  expect([key({}), key({ key: "w" }), key({ key: "W", metaKey: true, shiftKey: true })]).toEqual([null, null, null]);
});

function framed(above: string) {
  const parent = { postMessage: vi.fn() };
  const heard = new Set<(e: MessageEvent) => void>();
  const win = {
    parent,
    location: { ancestorOrigins: [above] },
    document: { referrer: "" },
    addEventListener: (_: string, f: (e: MessageEvent) => void) => heard.add(f),
    removeEventListener: (_: string, f: (e: MessageEvent) => void) => heard.delete(f),
  } as unknown as Window;
  return { win, parent, say: (e: object) => heard.forEach((f) => f(e as MessageEvent)) };
}

it("talks only to a window of this computer, and hears only that window", () => {
  expect(tabLink(framed("https://example.com").win, "t")).toBeNull();
  expect(tabLink(framed("http://127.0.0.1:1").win, null)).toBeNull();
  const { win, parent, say } = framed("http://127.0.0.1:1");
  const link = tabLink(win, "t")!;
  link.send({ type: "inspa:tab-ready-to-close" });
  expect(parent.postMessage).toHaveBeenCalledWith({ type: "inspa:tab-ready-to-close" }, "http://127.0.0.1:1");
  const hear = vi.fn();
  const off = link.on(hear);
  const data = { type: "inspa:window-close" };
  say({ source: {}, origin: "http://127.0.0.1:1", data });
  say({ source: parent, origin: "http://127.0.0.1:2", data });
  say({ source: parent, origin: "http://127.0.0.1:1", data: { type: "other" } });
  expect(hear).not.toHaveBeenCalled();
  say({ source: parent, origin: "http://127.0.0.1:1", data });
  expect(hear).toHaveBeenCalledWith(data);
  off();
  say({ source: parent, origin: "http://127.0.0.1:1", data });
  expect(hear).toHaveBeenCalledTimes(1);
});

it("says the tab with every request to its own server, and with no other", async () => {
  const plain = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response());
  const win = { fetch: plain, location: { href: "http://127.0.0.1:1/?tab=t", origin: "http://127.0.0.1:1" } } as unknown as Window;
  sendTab("t", win);
  await win.fetch("/api/designs");
  await win.fetch("/api/designs", { headers: { "x-inspa-tab": "new" } });
  await win.fetch("https://example.com/");
  const sent = plain.mock.calls.map(([, init]) => new Headers(init?.headers).get("x-inspa-tab"));
  expect(sent).toEqual(["t", "new", null]);
});
