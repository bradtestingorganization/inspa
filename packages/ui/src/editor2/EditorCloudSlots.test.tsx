// Cloud UI slots (#953, master doc › E15 SY-8 UI surface), mounted in a real Editor under jsdom: a fake Cloud bundle,
// signed at run time with a P-256 key generated here (no key is committed), fills every slot through the slot API; a
// bundle with a bad signature is refused and Settings › Connections says so; signing out empties every slot and the
// editor keeps working; a bundle for a newer slot API shows "Update inspa to use Cloud".
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  createDocStore,
  createSessionStore,
  createViewStore,
  Editor,
  NO_SNAPSHOTS,
  SLOT_API_VERSION,
  signedBytes,
  type BundleMount,
  type CloudHost,
  type SignedBundle,
} from "@inspa/editor";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let keys: CryptoKeyPair;
let wrong: CryptoKeyPair;
let spki: ArrayBuffer;

beforeAll(async () => {
  keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  wrong = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  spki = await crypto.subtle.exportKey("spki", keys.publicKey);
});

beforeEach(() => {
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(900);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function sign(b: Omit<SignedBundle, "signature">, key = keys.privateKey): Promise<SignedBundle> {
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, signedBytes(b) as BufferSource));
  return { ...b, signature: btoa(String.fromCharCode(...sig)) };
}

const BUNDLE = { apiVersion: SLOT_API_VERSION, version: "1.4.0", code: "export default () => {}" };

/** The fake Cloud bundle: fills every slot with plain DOM, as the real one would with its own renderer. */
const runs: string[] = [];
const fakeBundle: BundleMount = (api) => {
  const text = (t: string) => (el: HTMLElement) => {
    el.textContent = t;
  };
  const offs = [
    api.fillCanvasLayer(text("cursor: Maya")),
    api.fillRailPanel({ id: "comments", label: "Cloud comments", icon: text("C"), panel: text("3 threads") }),
    api.fillAvatar(text("MC")),
    api.fillShareButton({ id: "private", label: "Private link…", run: () => runs.push("private") }),
    api.addMenuItem({ id: "account", label: "Your account", run: () => runs.push("account") }),
  ];
  return () => offs.forEach((off) => off());
};

function mount(cloud: CloudHost) {
  const session = createSessionStore({ project: "Ledgerly" });
  const view = createViewStore({ placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [], loaded: true });
  const r = render(<Editor session={session} doc={doc} view={view} snapshots={NO_SNAPSHOTS} cloud={cloud} />);
  return { view, rerender: (next: CloudHost) => r.rerender(<Editor session={session} doc={doc} view={view} snapshots={NO_SNAPSHOTS} cloud={next} />) };
}

const SLOT_IDS = ["slot-canvas-layer", "slot-avatar", "slot-rail-button"];

describe("Cloud UI slots in the editor (#953, SY-8)", () => {
  it("without a host that loads Cloud: no slots and no Cloud line in Settings › Connections", async () => {
    const view = createViewStore({ placed: true, camera: { x: 0, y: 0, zoom: 1 } });
    render(<Editor session={createSessionStore({})} doc={createDocStore({ frames: [], loaded: true })} view={view} snapshots={NO_SNAPSHOTS} />);
    await act(async () => view.getState().openSheet("settings", "connections"));
    expect(screen.getByTestId("editor-conn-agents")).toBeTruthy();
    expect(screen.queryByTestId("editor-conn-cloud")).toBeNull();
    for (const id of SLOT_IDS) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("are all empty with no Cloud, signed out, or on a free account", async () => {
    const fetchBundle = vi.fn(async () => sign(BUNDLE));
    const { rerender } = mount({ publicKey: spki, fetchBundle, evaluate: async () => fakeBundle, account: "signed-out" });
    rerender({ publicKey: spki, fetchBundle, evaluate: async () => fakeBundle, account: "free" });
    await act(async () => {});
    for (const id of SLOT_IDS) expect(screen.queryByTestId(id)).toBeNull();
    expect(fetchBundle).not.toHaveBeenCalled();
  });

  it("a signed bundle fills each slot; sign-out empties them and the editor works as before", async () => {
    const fetchBundle = vi.fn(async () => sign(BUNDLE));
    const evaluate = async () => fakeBundle;
    const { view, rerender } = mount({ publicKey: spki, fetchBundle, evaluate, account: "paid" });
    await waitFor(() => expect(screen.getByTestId("slot-canvas-layer").textContent).toBe("cursor: Maya"));
    // Canvas layer: in the canvas world, after the frames.
    expect(screen.getByTestId("slot-canvas-layer").closest('[data-testid="editor-world"]')).toBeTruthy();
    // Avatar spot: in the people island.
    expect(screen.getByTestId("slot-avatar").closest('[data-testid="people-island"]')?.textContent).toContain("MC");
    // Rail: one button after the editor's own, opening its panel.
    const railButton = screen.getByTestId("slot-rail-button");
    expect(railButton.getAttribute("aria-label")).toBe("Cloud comments");
    const rail = screen.getByTestId("editor-rail").querySelector(".v-railcol")!;
    expect(rail.lastElementChild).toBe(railButton);
    await act(async () => fireEvent.click(railButton));
    expect(screen.getByTestId("slot-rail-panel").textContent).toBe("3 threads");
    // Share popover button.
    await act(async () => view.getState().open("share"));
    await act(async () => fireEvent.click(screen.getByTestId("slot-share-button")));
    // Menu items.
    await act(async () => view.getState().open("menu"));
    await act(async () => fireEvent.click(screen.getByTestId("slot-menu-account")));
    expect(runs).toEqual(["private", "account"]);
    // Settings › Connections says it is connected.
    await act(async () => view.getState().openSheet("settings", "connections"));
    expect(screen.getByTestId("cloud-connection").textContent).toContain("Connected · 1.4.0");
    await act(async () => view.getState().openSheet(null));

    rerender({ publicKey: spki, fetchBundle, evaluate, account: "signed-out" });
    await act(async () => {});
    for (const id of [...SLOT_IDS, "slot-rail-panel"]) expect(screen.queryByTestId(id)).toBeNull();
    await act(async () => view.getState().open("menu"));
    expect(screen.queryByTestId("slot-menu-account")).toBeNull();
    expect(screen.getByTestId("editor-menu")).toBeTruthy();
  });

  it("refuses a wrongly signed or unsigned bundle and says so in Settings › Connections", async () => {
    for (const [bundle, words] of [
      [await sign(BUNDLE, wrong.privateKey), "signature doesn't match"],
      [BUNDLE, "isn't signed by inspa"],
    ] as const) {
      const evaluate = vi.fn(async () => fakeBundle);
      const { view } = mount({ publicKey: spki, fetchBundle: async () => bundle, evaluate, account: "paid" });
      await act(async () => view.getState().openSheet("settings", "connections"));
      await waitFor(() => expect(screen.getByTestId("cloud-connection").textContent).toContain(words));
      expect(evaluate).not.toHaveBeenCalled();
      for (const id of SLOT_IDS) expect(screen.queryByTestId(id)).toBeNull();
      cleanup();
    }
  });

  it("a bundle built for a newer slot API is not mounted: Update inspa to use Cloud", async () => {
    const evaluate = vi.fn(async () => fakeBundle);
    mount({ publicKey: spki, fetchBundle: async () => sign({ ...BUNDLE, apiVersion: SLOT_API_VERSION + 1 }), evaluate, account: "paid" });
    await waitFor(() => expect(screen.getByTestId("cloud-update").textContent).toBe("Update inspa to use Cloud"));
    expect(evaluate).not.toHaveBeenCalled();
    for (const id of SLOT_IDS) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("offline: mounts nothing, no error, and the slots fill once Cloud is back", async () => {
    let online = false;
    const fetchBundle = vi.fn(async () => {
      if (!online) throw new TypeError("Failed to fetch");
      return sign(BUNDLE);
    });
    const host = { publicKey: spki, fetchBundle, evaluate: async () => fakeBundle, retryMs: 20 } as const;
    mount({ ...host, account: "paid" });
    await waitFor(() => expect(fetchBundle).toHaveBeenCalled());
    for (const id of SLOT_IDS) expect(screen.queryByTestId(id)).toBeNull();
    online = true;
    await waitFor(() => expect(screen.getByTestId("slot-avatar").textContent).toBe("MC"));
  });
});
