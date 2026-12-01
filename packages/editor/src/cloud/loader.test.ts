// The Cloud bundle loader and the slot API (#953, master doc › E15 SY-8). Every bundle here is signed at run time with
// a P-256 key generated in the test; no key is committed.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cloudStatusText, createCloudLoader, signedBytes, verifyBundle, type BundleMount, type SignedBundle } from "./loader.js";
import { createSlotStore, SLOT_API_VERSION, slotApi, type SlotApi } from "./slots.js";

let keys: CryptoKeyPair;
let other: CryptoKeyPair;
let spki: ArrayBuffer;

beforeAll(async () => {
  keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  other = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  spki = await crypto.subtle.exportKey("spki", keys.publicKey);
});

afterEach(() => vi.useRealTimers());

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));

async function sign(b: Omit<SignedBundle, "signature">, key = keys.privateKey): Promise<SignedBundle> {
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, signedBytes(b) as BufferSource);
  return { ...b, signature: b64(sig) };
}

const BUNDLE = {
  apiVersion: SLOT_API_VERSION,
  version: "1.0.0",
  code: "export default (api) => {}",
};

/** A fake bundle that fills every slot; `seen` records what API it was handed. */
function fakeMount(seen: { api?: SlotApi; unmounted: number }): BundleMount {
  return (api) => {
    seen.api = api;
    const offs = [
      api.fillCanvasLayer(() => {}),
      api.fillRailPanel({
        id: "comments",
        label: "Comments",
        icon: () => {},
        panel: () => {},
      }),
      api.fillAvatar(() => {}),
      api.fillShareButton({
        id: "private",
        label: "Private link",
        run: () => {},
      }),
      api.addMenuItem({ id: "account", label: "Account", run: () => {} }),
    ];
    return () => {
      seen.unmounted++;
      offs.forEach((off) => off());
    };
  };
}

describe("verifyBundle", () => {
  it("accepts inspa's signature and refuses unsigned, tampered and wrongly signed bundles", async () => {
    const good = await sign(BUNDLE);
    expect(await verifyBundle(good, spki)).toBe("ok");
    expect(await verifyBundle(BUNDLE, spki)).toBe("unsigned");
    expect(await verifyBundle({ ...good, code: good.code + ";alert(1)" }, spki)).toBe("bad-signature");
    expect(await verifyBundle({ ...good, apiVersion: 0 }, spki)).toBe("bad-signature");
    expect(await verifyBundle(await sign(BUNDLE, other.privateKey), spki)).toBe("bad-signature");
    expect(await verifyBundle({ ...good, signature: "%%%" }, spki)).toBe("bad-signature");
  });
});

describe("createCloudLoader", () => {
  it("mounts a signed bundle into every slot, caches it, and hands it only the slot API", async () => {
    const slots = createSlotStore();
    const seen = { unmounted: 0 } as { api?: SlotApi; unmounted: number };
    const written: SignedBundle[] = [];
    const evaluate = vi.fn(async () => fakeMount(seen));
    const loader = createCloudLoader(slots, {
      publicKey: spki,
      fetchBundle: async () => sign(BUNDLE),
      cache: {
        read: async () => null,
        write: async (b) => void written.push(b),
      },
      evaluate,
    });
    await loader.signIn();
    expect(loader.status.getState()).toEqual({
      state: "mounted",
      version: "1.0.0",
    });
    const s = slots.getState();
    expect(s.canvasLayer).toBeTypeOf("function");
    expect(s.railPanel?.label).toBe("Comments");
    expect(s.avatar).toBeTypeOf("function");
    expect(s.shareButton?.label).toBe("Private link");
    expect(s.menuItems.map((m) => m.label)).toEqual(["Account"]);
    expect(written).toHaveLength(1);
    // The bundle gets the slot API and nothing else, frozen.
    expect(Object.keys(seen.api!).sort()).toEqual(["addMenuItem", "fillAvatar", "fillCanvasLayer", "fillRailPanel", "fillShareButton", "version"]);
    expect(Object.isFrozen(seen.api)).toBe(true);
    expect(cloudStatusText(loader.status.getState())).toBe("Connected · 1.0.0");
  });

  it("sign-out unmounts the bundle and empties every slot", async () => {
    const slots = createSlotStore();
    const seen = { unmounted: 0 } as { api?: SlotApi; unmounted: number };
    const loader = createCloudLoader(slots, {
      publicKey: spki,
      fetchBundle: async () => sign(BUNDLE),
      evaluate: async () => fakeMount(seen),
    });
    await loader.signIn();
    loader.signOut();
    expect(seen.unmounted).toBe(1);
    expect(slots.getState()).toEqual({
      canvasLayer: null,
      railPanel: null,
      avatar: null,
      shareButton: null,
      menuItems: [],
    });
    expect(loader.status.getState()).toEqual({ state: "off" });
  });

  it("never evaluates an unsigned or wrongly signed bundle, and says so", async () => {
    for (const [bundle, reason, text] of [
      [BUNDLE, "unsigned", "Refused: the Cloud bundle isn't signed by inspa"],
      [await sign(BUNDLE, other.privateKey), "bad-signature", "Refused: the Cloud bundle's signature doesn't match"],
    ] as const) {
      const slots = createSlotStore();
      const evaluate = vi.fn();
      const loader = createCloudLoader(slots, {
        publicKey: spki,
        fetchBundle: async () => bundle,
        evaluate,
      });
      await loader.signIn();
      expect(evaluate).not.toHaveBeenCalled();
      expect(loader.status.getState()).toEqual({ state: "refused", reason });
      expect(cloudStatusText(loader.status.getState())).toBe(text);
      expect(slots.getState().menuItems).toEqual([]);
    }
  });

  it("doesn't mount a bundle built for a newer slot API: Update inspa to use Cloud", async () => {
    const evaluate = vi.fn();
    const loader = createCloudLoader(createSlotStore(), {
      publicKey: spki,
      fetchBundle: async () => sign({ ...BUNDLE, apiVersion: SLOT_API_VERSION + 1 }),
      evaluate,
    });
    await loader.signIn();
    expect(evaluate).not.toHaveBeenCalled();
    expect(loader.status.getState()).toEqual({
      state: "update",
      needs: SLOT_API_VERSION + 1,
    });
    expect(cloudStatusText(loader.status.getState())).toBe("Update inspa to use Cloud");
  });

  it("offline with a cached bundle: mounts nothing, empties the slots and retries quietly", async () => {
    vi.useFakeTimers();
    const slots = createSlotStore();
    const seen = { unmounted: 0 } as { api?: SlotApi; unmounted: number };
    const cached = await sign(BUNDLE);
    let online = true;
    const fetchBundle = vi.fn(async () => {
      if (!online) throw new TypeError("Failed to fetch");
      return cached;
    });
    const loader = createCloudLoader(slots, {
      publicKey: spki,
      fetchBundle,
      cache: { read: async () => cached, write: async () => {} },
      evaluate: async () => fakeMount(seen),
      retryMs: 1000,
    });
    online = false;
    await loader.signIn();
    expect(loader.status.getState()).toEqual({ state: "offline" });
    expect(slots.getState().railPanel).toBeNull();
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    const seenStates: string[] = [];
    const offStates = loader.status.subscribe((s) => seenStates.push(s.state));
    await vi.advanceTimersByTimeAsync(1000);
    offStates();
    expect(fetchBundle).toHaveBeenCalledTimes(2);
    // Quietly: the status never left "offline" while it retried.
    expect(seenStates).not.toContain("loading");
    online = true;
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() =>
      expect(loader.status.getState()).toEqual({
        state: "mounted",
        version: "1.0.0",
      }),
    );
    expect(slots.getState().railPanel?.id).toBe("comments");
    // Going offline after a mount (the host signs out on lost connection) unmounts cleanly; no retry after sign-out.
    loader.signOut();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchBundle).toHaveBeenCalledTimes(3);
    expect(seen.unmounted).toBe(1);
  });

  it("a bundle that throws on mount is refused and leaves the slots empty", async () => {
    const slots = createSlotStore();
    const loader = createCloudLoader(slots, {
      publicKey: spki,
      fetchBundle: async () => sign(BUNDLE),
      evaluate: async () => (api) => {
        api.addMenuItem({ id: "x", label: "X", run: () => {} });
        throw new Error("boom");
      },
    });
    await loader.signIn();
    expect(loader.status.getState()).toEqual({
      state: "refused",
      reason: "broken",
    });
    expect(slots.getState().menuItems).toEqual([]);
  });

  it("a sign-out while the bundle is still loading wins", async () => {
    const slots = createSlotStore();
    let release!: (b: SignedBundle) => void;
    const loader = createCloudLoader(slots, {
      publicKey: spki,
      fetchBundle: () => new Promise<SignedBundle>((r) => (release = r)),
      evaluate: async () => fakeMount({ unmounted: 0 }),
    });
    const loading = loader.signIn();
    loader.signOut();
    release(await sign(BUNDLE));
    await loading;
    expect(loader.status.getState()).toEqual({ state: "off" });
    expect(slots.getState().railPanel).toBeNull();
  });
});

describe("slotApi", () => {
  it("a disposer only empties the slot while it still holds that fill", () => {
    const slots = createSlotStore();
    const api = slotApi(slots);
    const a = () => {};
    const b = () => {};
    const offA = api.fillAvatar(a);
    api.fillAvatar(b);
    offA();
    expect(slots.getState().avatar).toBe(b);
  });
});

// Vite reads every source file of the package as text; typed here since the package has no vite/client types.
declare global {
  interface ImportMeta {
    glob(pattern: string | string[], options: { query: "?raw"; import: "default"; eager: true }): Record<string, string>;
  }
}

describe("no Cloud code in @inspa/editor", () => {
  it("nothing in packages/editor imports a Cloud package", () => {
    const files = import.meta.glob(["../**/*.ts", "../**/*.tsx", "../../package.json"], { query: "?raw", import: "default", eager: true });
    expect(Object.keys(files).length).toBeGreaterThan(50);
    for (const [name, text] of Object.entries(files)) {
      expect(text, name).not.toMatch(/["']@inspa\/cloud/);
    }
  });
});
