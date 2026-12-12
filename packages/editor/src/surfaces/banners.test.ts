// E12 SF-6 banners (#585): one at a time by priority (build broken, relay lost, following, viewing history, update
// ready), fed from the session store, with no git words.
import { describe, expect, it } from "vitest";
import { BANNER_ORDER, banners, pickBanner, sessionSignals } from "./banners.js";

describe("SF-6 banners", () => {
  it("shows only the highest: a broken build over following", () => {
    const b = pickBanner({ build: "TypeError in useInvoices.ts:18", following: "Maya" });
    expect(b).toEqual({ kind: "build", text: "Build broken · TypeError in useInvoices.ts:18", tone: "err" });
    expect(banners({ build: "x", following: "Maya" }).map((x) => x.kind)).toEqual(["build", "following"]);
  });

  it("orders every signal as the board does", () => {
    const all = banners({
      disconnected: true,
      appStopped: "/invoices",
      build: "x",
      relayLost: true,
      following: "Maya",
      viewing: "13:30",
      updateReady: true,
      setup: "Getting the screenshot browser",
    });
    expect(all.map((b) => b.kind)).toEqual([...BANNER_ORDER]);
    for (const b of all) expect(b.text).not.toMatch(/\b(commit|branch|PR|pull|push|main|merge)\b/i);
  });

  it("is nothing when nothing is true", () => {
    expect(pickBanner({})).toBeNull();
  });

  it("reads a broken build and a lost relay from the app's state when the host gave no line", () => {
    expect(pickBanner(sessionSignals({ app: { state: "broken" } }, "Maya"))).toEqual({ kind: "build", text: "Build broken", tone: "err" });
    expect(pickBanner(sessionSignals({ app: { state: "relay-lost" } }, null))?.kind).toBe("relay");
    expect(pickBanner(sessionSignals({ app: { state: "running" } }, "Maya"))).toEqual({ kind: "following", text: "Following Maya", tone: "live" });
    // The host's own line wins over the bare state.
    expect(pickBanner(sessionSignals({ banners: { build: "SyntaxError in App.tsx:4" }, app: { state: "broken" } }, null))?.text).toBe(
      "Build broken · SyntaxError in App.tsx:4",
    );
    expect(pickBanner(sessionSignals({ app: { state: "running" } }, null))).toBeNull();
  });

  // V3-11 SF-8 (#1432): the app stopped and inspa gone are errors, above everything else.
  it("says the app stopped on the route, with Restart app, above a broken build", () => {
    const b = pickBanner(sessionSignals({ app: { state: "stopped" } }, "Maya", "/invoices"));
    expect(b).toEqual({ kind: "app", text: "The app stopped responding on /invoices", tone: "err", action: "restart-app" });
    expect(pickBanner({ appStopped: true, build: "x" })?.text).toBe("The app stopped responding");
  });

  it("tells the person to start an app inspa didn't start, with no Restart app", () => {
    const b = pickBanner(sessionSignals({ app: { state: "stopped", managed: false } }, null, "/"));
    expect(b).toEqual({ kind: "app", text: "The app stopped responding on / · Start it again in the terminal you started it in", tone: "err" });
  });

  it("says disconnected when inspa itself is gone, over the app stopped", () => {
    const b = pickBanner(sessionSignals({ app: { state: "disconnected" }, banners: { appStopped: "/x" } }, null));
    expect(b?.kind).toBe("disconnected");
    expect(b?.tone).toBe("err");
    expect(b?.text).toMatch(/^Disconnected/);
    expect(pickBanner(sessionSignals({ app: { state: "starting" } }, null, "/invoices"))).toBeNull();
  });
});
