// @vitest-environment happy-dom
// Data states (#291): the plugin option reaches the UI on `inspa:ready`; URL helpers.
import { afterEach, describe, expect, it } from "vitest";
import { clientModuleSource } from "../src/index.js";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { dataStateOf, parseDataStates, withDataState, type OverlayToUiMessage } from "../src/overlay/protocol.js";

describe("data states (#291)", () => {
  let overlay: OverlayHandle | undefined;
  afterEach(() => {
    overlay?.destroy();
    overlay = undefined;
    delete (window as unknown as { __INSPA__?: unknown }).__INSPA__;
  });

  it("parseDataStates keeps only a well-formed declaration", () => {
    expect(parseDataStates({ query: "state", values: ["empty", "error"] })).toEqual({ query: "state", values: ["empty", "error"] });
    expect(parseDataStates({ query: "state", values: ["empty", "empty", "", "a b", 3, "error"] })).toEqual({
      query: "state",
      values: ["empty", "error"],
    });
    expect(parseDataStates({ query: "state", values: [] })).toBeNull();
    expect(parseDataStates({ query: "a&b", values: ["x"] })).toBeNull();
    expect(parseDataStates({ values: ["x"] })).toBeNull();
    expect(parseDataStates(null)).toBeNull();
    expect(parseDataStates({ query: "s", values: Array.from({ length: 20 }, (_, i) => `v${i}`) })!.values).toHaveLength(12);
  });

  it("the client module carries the declaration in window.__INSPA__", () => {
    const src = clientModuleSource({ root: "/app", dataStates: { query: "state", values: ["empty"] } });
    expect(src).toContain(`"dataStates":{"query":"state","values":["empty"]}`);
    expect(clientModuleSource({ root: "/app" })).not.toContain("dataStates");
    // A malformed declaration is dropped, not shipped.
    expect(clientModuleSource({ root: "/app", dataStates: { query: "", values: ["x"] } })).not.toContain("dataStates");
  });

  it("the overlay sends the declaration on inspa:ready", () => {
    (window as unknown as { __INSPA__?: unknown }).__INSPA__ = { version: 1, dataStates: { query: "state", values: ["empty", "error"] } };
    const sent: OverlayToUiMessage[] = [];
    overlay = installOverlay({ post: (m) => sent.push(m), storage: null });
    const ready = sent.find((m) => m.type === "inspa:ready") as { dataStates?: unknown };
    expect(ready.dataStates).toEqual({ query: "state", values: ["empty", "error"] });
  });

  it("no declaration: inspa:ready has no dataStates", () => {
    const sent: OverlayToUiMessage[] = [];
    overlay = installOverlay({ post: (m) => sent.push(m), storage: null });
    expect(sent.find((m) => m.type === "inspa:ready")).not.toHaveProperty("dataStates");
  });

  it("route-go with replace replaces the history entry and still fires popstate", () => {
    window.history.replaceState(null, "", "/invoices");
    const sent: OverlayToUiMessage[] = [];
    overlay = installOverlay({ post: (m) => sent.push(m), storage: null });
    const before = window.history.length;
    let pops = 0;
    const onPop = () => pops++;
    window.addEventListener("popstate", onPop);
    try {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { version: 1, type: "inspa:route-go", path: "/invoices?state=empty", replace: true },
          source: window.parent,
        }),
      );
    } finally {
      window.removeEventListener("popstate", onPop);
    }
    expect(window.location.search).toBe("?state=empty");
    expect(window.history.length).toBe(before);
    expect(pops).toBe(1);
  });

  it("withDataState sets or removes the parameter and keeps the rest of the route", () => {
    expect(withDataState("/invoices", "state", "empty")).toBe("/invoices?state=empty");
    expect(withDataState("/invoices?tab=2#top", "state", "error")).toBe("/invoices?tab=2&state=error#top");
    expect(withDataState("/invoices?state=empty", "state", "error")).toBe("/invoices?state=error");
    expect(withDataState("/invoices?state=empty&tab=2", "state", null)).toBe("/invoices?tab=2");
    expect(withDataState("/invoices?state=empty", "state", null)).toBe("/invoices");
  });

  it("dataStateOf reads only declared values", () => {
    const decl = { query: "state", values: ["empty", "error"] };
    expect(dataStateOf("/invoices?state=empty", decl)).toBe("empty");
    expect(dataStateOf("/invoices?state=other", decl)).toBeNull();
    expect(dataStateOf("/invoices", decl)).toBeNull();
  });
});
