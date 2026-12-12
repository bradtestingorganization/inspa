// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/client.js";
import { RouteMessageSchema } from "@inspa/protocol";
import { isAppPath, type OverlayToUiMessage } from "../src/protocol.js";

describe("Pages (#264): routes in the overlay", () => {
  let overlay: OverlayHandle;
  let sent: OverlayToUiMessage[];
  const routes = () => sent.filter((m) => m.type === "inspa:route").map((m) => new URL((m as { url: string }).url).pathname);
  const fromParent = (data: object) =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...data }, source: window.parent }));

  beforeEach(() => {
    window.history.replaceState(null, "", "/invoices");
    document.body.innerHTML = `<div id="app"></div>`;
    sent = [];
    overlay = installOverlay({ post: (m) => sent.push(m), storage: null });
  });
  afterEach(() => overlay.destroy());

  it("route-go pushes the path, fires popstate for the app's router, and reports the new route", () => {
    const pops: string[] = [];
    const onPop = () => pops.push(window.location.pathname);
    window.addEventListener("popstate", onPop);
    try {
      fromParent({ type: "inspa:route-go", path: "/settings?tab=2" });
      expect(window.location.pathname).toBe("/settings");
      expect(window.location.search).toBe("?tab=2");
      expect(pops).toEqual(["/settings"]);
      expect(routes()).toEqual(["/settings"]);
      // Already there: no new history entry, no event.
      fromParent({ type: "inspa:route-go", path: "/settings?tab=2" });
      expect(pops).toHaveLength(1);
    } finally {
      window.removeEventListener("popstate", onPop);
    }
  });

  it("reports pushState navigations the app makes itself (no event fires for those)", async () => {
    window.history.pushState(null, "", "/customers");
    // Poll for the report instead of sleeping a fixed time (#539).
    await vi.waitFor(() => expect(routes()).toEqual(["/customers"]), { timeout: 5000, interval: 10 });
  });

  it("a pushState to /login after load is reported with the page it left, for a client-side sign-in redirect (FR-8, #951)", async () => {
    window.history.pushState(null, "", "/login?next=%2Finvoices");
    await vi.waitFor(() => expect(routes()).toEqual(["/login"]), { timeout: 5000, interval: 10 });
    const msg = sent.find((m) => m.type === "inspa:route") as { url: string; from?: string };
    expect(new URL(msg.url).pathname + new URL(msg.url).search).toBe("/login?next=%2Finvoices");
    expect(new URL(msg.from!).pathname).toBe("/invoices");
    // The message is still a valid `inspa:route` for the protocol.
    expect(RouteMessageSchema.safeParse(msg).success).toBe(true);
  });

  it("a selection made right after the app changed its URL is preceded by the new route, without waiting for the check", () => {
    // A client redirect at start (`/` → `/invoices`) and a click before the 250 ms check has run: a change
    // made on that selection used to be recorded on the page the app had left.
    document.body.innerHTML = `<h1 id="title" data-inspa-src="src/App.tsx:3:5" data-inspa-component="App">Title</h1>`;
    overlay.setMode(true);
    window.history.replaceState(null, "", "/customers");
    document.querySelector("#title")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const order = sent.filter((m) => m.type === "inspa:route" || m.type === "inspa:select").map((m) => m.type);
    expect(order).toEqual(["inspa:route", "inspa:select"]);
    expect(routes()).toEqual(["/customers"]);
  });

  it("ignores paths that would leave the app", () => {
    for (const path of ["//evil.example/x", "https://evil.example/", "javascript:alert(1)", "settings", "/\\evil"]) {
      fromParent({ type: "inspa:route-go", path });
    }
    expect(window.location.pathname).toBe("/invoices");
    expect(routes()).toEqual([]);
  });

  it("isAppPath accepts only same-origin absolute paths", () => {
    expect(isAppPath("/")).toBe(true);
    expect(isAppPath("/invoices/42?x=1#top")).toBe(true);
    expect(isAppPath("//host")).toBe(false);
    expect(isAppPath("/\\host")).toBe(false);
    expect(isAppPath("/a\nb")).toBe(false);
    expect(isAppPath(42)).toBe(false);
  });
});
