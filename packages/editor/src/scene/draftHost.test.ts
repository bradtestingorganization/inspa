// @vitest-environment jsdom
// DR-7: 1,000 patches render with no remount, and the selection survives. The editor's bridge talks to the host's
// runtime through an in-memory channel that carries the same messages the iframe's postMessage would.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type DraftToEditorMessage, type DraftToHostMessage, type Layer, type SceneOp } from "@inspa/protocol";
import { type DraftBridge, createDraftBridge } from "./bridge.js";
import { DraftHostFrame } from "./DraftHostFrame.js";
import { mountDraftHost } from "./host.js";
import { tokenVar } from "./SceneView.js";
import { applyOp } from "./yscene.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const box = { x: 0, y: 0, w: 120, h: 40 };
const rect = (id: string, parent: string | null): Layer => ({ id, kind: "rect", parent, box });

/** A draft host in this document and the editor's bridge to it, joined by messages. */
async function setup() {
  const el = document.createElement("div");
  document.body.append(el);
  const doc = new Y.Doc();
  const sent: DraftToHostMessage[] = [];
  const listeners = new Set<(e: { data: unknown; source: unknown }) => void>();
  const parent = { postMessage: (m: unknown) => bridge.receive(m as DraftToEditorMessage) };
  const hostWin = {
    parent,
    document,
    addEventListener: (_t: string, l: (e: { data: unknown; source: unknown }) => void) => listeners.add(l),
    removeEventListener: (_t: string, l: (e: { data: unknown; source: unknown }) => void) => listeners.delete(l),
  };
  const bridge: DraftBridge = createDraftBridge(doc, {
    post: (m) => {
      sent.push(m);
      listeners.forEach((l) => l({ data: m, source: parent }));
    },
  });
  let stop!: () => void;
  await act(async () => {
    stop = mountDraftHost(el, hostWin as unknown as Window); // the host says ready, the bridge answers with init
  });
  return { el, doc, bridge, sent, stop };
}

let cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.forEach((f) => f());
  cleanup = [];
  document.body.innerHTML = "";
});

describe("draft host", () => {
  it("draws the scene it is sent once, and a patch changes only what it touched", async () => {
    const { el, bridge, doc, stop } = await setup();
    cleanup.push(stop);
    await act(async () => {
      for (const op of [
        { op: "create", layer: { id: "f", kind: "frame", parent: null, box } },
        { op: "create", layer: rect("a", "f") },
        { op: "create", layer: rect("b", "f") },
      ] as SceneOp[])
        bridge.apply(op);
    });
    const [f, a, b] = ["f", "a", "b"].map((id) => el.querySelector(`[data-layer="${id}"]`));
    expect(el.querySelectorAll("[data-layer]").length).toBe(3);
    await act(async () => bridge.apply({ op: "update", id: "a", patch: { box: { ...box, x: 40 } } }));
    expect(el.querySelector('[data-layer="a"]')).toBe(a);
    expect((a as HTMLElement).style.left).toBe("40px");
    expect(el.querySelector('[data-layer="f"]')).toBe(f);
    expect(el.querySelector('[data-layer="b"]')).toBe(b);
    expect(doc.getMap("scene.layers").size).toBe(3);
  });

  it("1,000 patches: no remount, the selection survives, every patch is acknowledged", async () => {
    const { el, bridge, sent, stop } = await setup();
    cleanup.push(stop);
    await act(async () => {
      bridge.apply({ op: "create", layer: { id: "f", kind: "frame", parent: null, box: { ...box, w: 800, h: 600 } } });
      for (let i = 0; i < 20; i++) bridge.apply({ op: "create", layer: rect(`r${i}`, "f") });
      bridge.select(["r3"]);
    });
    const root = el.firstElementChild;
    const keep = el.querySelector('[data-layer="r3"]');
    const frame = el.querySelector('[data-layer="f"]');
    expect(keep?.getAttribute("data-selected")).toBe("true");
    const sentBefore = sent.length;
    await act(async () => {
      for (let i = 0; i < 1000; i++) {
        const k = i % 20;
        if (i % 10 === 0)
          bridge.apply({ op: "reorder", id: `r${k}`, index: i % 7 }); // z-order moves
        else if (i % 10 === 5)
          bridge.apply({ op: "update", id: "r3", patch: { box: { ...box, x: i } } }); // the selected layer
        else bridge.apply({ op: "update", id: `r${k}`, patch: { box: { ...box, y: i } } });
      }
    });
    expect(sent.length - sentBefore).toBe(1000); // one patch per op, no init in between (no full reload)
    expect(sent.slice(sentBefore).every((m) => m.type === "inspa:draft-patch")).toBe(true);
    expect(bridge.applied).toBe(1000 + 21 + 0); // the host acknowledged them all, the setup ops too
    expect(el.firstElementChild).toBe(root);
    expect(el.querySelector('[data-layer="f"]')).toBe(frame);
    expect(el.querySelector('[data-layer="r3"]')).toBe(keep);
    expect(keep?.getAttribute("data-selected")).toBe("true");
    expect((keep as HTMLElement).style.left).toBe("995px");
    expect(el.querySelectorAll("[data-layer]").length).toBe(21);
  });

  it("an undo or a teammate's change goes out as a fresh scene, not a patch, and still doesn't remount", async () => {
    const { el, bridge, doc, sent, stop } = await setup();
    cleanup.push(stop);
    await act(async () => {
      bridge.apply({ op: "create", layer: { id: "f", kind: "frame", parent: null, box } });
      bridge.apply({ op: "create", layer: rect("a", "f") });
    });
    const frame = el.querySelector('[data-layer="f"]');
    await act(async () => applyOp(doc, { op: "create", layer: rect("theirs", "f") }, "teammate"));
    expect(sent.at(-1)?.type).toBe("inspa:draft-init");
    expect(el.querySelector('[data-layer="theirs"]')).not.toBeNull();
    expect(el.querySelector('[data-layer="f"]')).toBe(frame);
  });

  it("a bad op is refused by the editor and sends nothing; a bad message to the host is ignored", async () => {
    const { bridge, sent, el, stop } = await setup();
    cleanup.push(stop);
    const n = sent.length;
    expect(() => bridge.apply({ op: "delete", id: "nope" })).toThrow();
    expect(sent.length).toBe(n);
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:draft-patch", host: 9 } }));
    expect(el.querySelectorAll("[data-layer]").length).toBe(0);
  });

  it("a click on a layer is reported as a pick", async () => {
    const picks: (string | null)[] = [];
    const el = document.createElement("div");
    document.body.append(el);
    const doc = new Y.Doc();
    const listeners = new Set<(e: { data: unknown; source: unknown }) => void>();
    const parent = { postMessage: (m: unknown) => bridge.receive(m as DraftToEditorMessage) };
    const bridge: DraftBridge = createDraftBridge(doc, {
      post: (m) => listeners.forEach((l) => l({ data: m, source: parent })),
      onPick: (id) => picks.push(id),
    });
    const win = {
      parent,
      document,
      addEventListener: (_: string, l: never) => listeners.add(l),
      removeEventListener: (_: string, l: never) => listeners.delete(l),
    };
    let stop!: () => void;
    await act(async () => {
      stop = mountDraftHost(el, win as unknown as Window);
    });
    cleanup.push(stop);
    await act(async () => bridge.apply({ op: "create", layer: { id: "f", kind: "frame", parent: null, box } }));
    el.querySelector('[data-layer="f"]')!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(picks).toEqual(["f"]);
  });
});

describe("project tokens in the host", () => {
  it("a token is the project's CSS custom property by its listed name, with or without the leading dashes", () => {
    expect(tokenVar("--color-accent")).toBe("var(--color-accent)");
    expect(tokenVar("color-accent")).toBe("var(--color-accent)");
  });

  it("the editor's tokens become custom properties on the host's root, and a layer draws with them", async () => {
    const { el, bridge, stop } = await setup();
    cleanup.push(stop);
    await act(async () => {
      bridge.apply({ op: "create", layer: { id: "r", kind: "rect", parent: null, box, style: { fill: { token: "--color-accent" } } } });
      bridge.setTokens({ "--color-accent": "#2b59ff" });
    });
    const scene = el.querySelector("[data-scene]") as HTMLElement;
    expect(scene.style.getPropertyValue("--color-accent")).toBe("#2b59ff");
    expect((el.querySelector('[data-layer="r"]') as HTMLElement).style.background).toBe("var(--color-accent)");
    expect(el.querySelector('[data-layer="r"]')).not.toBeNull();
  });
});

describe("DraftHostFrame", () => {
  it("is one sandboxed iframe whose src never changes while the scene does", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const doc = new Y.Doc();
    let bridge: DraftBridge | null = null;
    const root = createRoot(el);
    await act(async () => root.render(createElement(DraftHostFrame, { doc, onBridge: (b) => (bridge = b) })));
    const iframe = el.querySelector("iframe")!;
    const src = iframe.getAttribute("src");
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts"); // no allow-same-origin: an origin of its own
    await act(async () => {
      bridge!.apply({ op: "create", layer: { id: "f", kind: "frame", parent: null, box } });
      for (let i = 0; i < 100; i++) bridge!.apply({ op: "update", id: "f", patch: { box: { ...box, x: i } } });
    });
    expect(el.querySelector("iframe")).toBe(iframe);
    expect(iframe.getAttribute("src")).toBe(src);
    await act(async () => root.unmount());
    expect(bridge).toBeNull();
  });
});
