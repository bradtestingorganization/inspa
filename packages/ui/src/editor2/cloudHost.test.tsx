// The host side of the Cloud UI slots (#953 part 2, master doc › E15 SY-8): the editor's `cloud` prop built from a fake
// local API. A paid sign-in fetches the bundle through the daemon, the editor verifies it against a P-256 key generated
// here (no key is committed), caches it and fills the slots; signing out (seen on the next check) empties them; a
// signed-in answer that couldn't reach Cloud unmounts; no built-in key means no Cloud at all.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import {
  createDocStore,
  createSessionStore,
  createViewStore,
  Editor,
  NO_SNAPSHOTS,
  SLOT_API_VERSION,
  signedBytes,
  type BundleMount,
  type SignedBundle,
} from "@inspa/editor";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudApi, CloudBundle, CloudInfo } from "../api/controls.js";
import { accountOf, builtInKey, CLOUD_PUBLIC_KEY, keyBytes, useCloudHost } from "./cloudHost.js";

let keys: CryptoKeyPair;
let wrong: CryptoKeyPair;
let keyB64: string;

const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

beforeAll(async () => {
  keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  wrong = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  keyB64 = b64(await crypto.subtle.exportKey("spki", keys.publicKey));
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
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, signedBytes(b) as BufferSource);
  return { ...b, signature: b64(sig) };
}

const BUNDLE = { apiVersion: SLOT_API_VERSION, version: "2.0.1", code: "export default () => {}" };
const fakeBundle: BundleMount = (api) => {
  const offs = [
    api.fillAvatar((el) => {
      el.textContent = "MC";
    }),
    api.fillCanvasLayer((el) => {
      el.textContent = "cursor: Maya";
    }),
  ];
  return () => offs.forEach((off) => off());
};

const PAID: CloudInfo = { signedIn: true, cloud: "https://cloud.example", plan: "paid" };

function fakeApi(bundle: () => Promise<CloudBundle>) {
  const state = { info: PAID as CloudInfo, cached: [] as CloudBundle[] };
  const api: CloudApi = {
    getCloud: vi.fn(async () => state.info),
    getCloudBundle: vi.fn(bundle),
    readCloudBundleCache: vi.fn(async () => state.cached.at(-1) ?? null),
    writeCloudBundleCache: vi.fn(async (b: CloudBundle) => void state.cached.push(b)),
  };
  return { api, state };
}

/** The host the way EditorHost uses it, with an `evaluate` jsdom can run (it has no blob module imports). */
function Host({ api, publicKey }: { api: CloudApi; publicKey: string | null }) {
  const cloud = useCloudHost(api, publicKey);
  const [session] = useState(() => createSessionStore({ project: "Ledgerly" }));
  const [doc] = useState(() => createDocStore({ frames: [], loaded: true }));
  const [view] = useState(() => createViewStore({ placed: true, camera: { x: 0, y: 0, zoom: 1 } }));
  hostView = view;
  return <Editor session={session} doc={doc} view={view} snapshots={NO_SNAPSHOTS} {...(cloud ? { cloud: { ...cloud, evaluate } } : {})} />;
}
let hostView: ReturnType<typeof createViewStore>;
/** Stable, as the host's own parts are: a new one each render would start a new loader. */
const evaluate = async () => fakeBundle;

const SLOT_IDS = ["slot-avatar", "slot-canvas-layer"];

describe("Cloud host (#953 part 2, SY-8)", () => {
  it("maps the daemon's answer to the editor's account: only a paid plan mounts", () => {
    expect(accountOf(null)).toBe("signed-out");
    expect(accountOf({ signedIn: false })).toBe("signed-out");
    expect(accountOf({ signedIn: true })).toBe("free");
    expect(accountOf({ signedIn: true, plan: "free" })).toBe("free");
    expect(accountOf({ signedIn: true, plan: "paid" })).toBe("paid");
  });

  it("reads a base64 SPKI key and refuses anything else", () => {
    expect(keyBytes(keyB64)?.length).toBeGreaterThan(60);
    expect(keyBytes("not base64 !!")).toBeNull();
    expect(keyBytes("")).toBeNull();
  });

  it("takes the built-in key from the build's VITE_INSPA_CLOUD_PUBLIC_KEY; unset or blank is no key", () => {
    expect(builtInKey(undefined)).toBeNull();
    expect(builtInKey("")).toBeNull();
    expect(builtInKey("   ")).toBeNull();
    expect(builtInKey(42)).toBeNull();
    expect(builtInKey(` ${keyB64}\n`)).toBe(keyB64);
  });

  it("ships no key: without one there is no cloud prop and the daemon is never asked", () => {
    expect(CLOUD_PUBLIC_KEY).toBeNull();
    const { api } = fakeApi(() => sign(BUNDLE));
    const { result } = renderHook(() => useCloudHost(api, CLOUD_PUBLIC_KEY));
    expect(result.current).toBeUndefined();
    expect(api.getCloud).not.toHaveBeenCalled();
    expect(api.getCloudBundle).not.toHaveBeenCalled();
  });

  it("no cloud prop when the daemon has no bundle endpoint", () => {
    const { result } = renderHook(() => useCloudHost({ getCloud: async () => PAID }, keyB64));
    expect(result.current).toBeUndefined();
  });

  it("a paid sign-in fetches the bundle through the daemon, caches it and fills the slots; sign-out empties them", async () => {
    const { api, state } = fakeApi(() => sign(BUNDLE));
    render(<Host api={api} publicKey={keyB64} />);
    await waitFor(() => expect(screen.getByTestId("slot-avatar").textContent).toBe("MC"));
    expect(screen.getByTestId("slot-canvas-layer").textContent).toBe("cursor: Maya");
    expect(api.getCloudBundle).toHaveBeenCalledTimes(1);
    expect(state.cached.map((b) => b.version)).toEqual(["2.0.1"]);
    await act(async () => hostView.getState().openSheet("settings", "connections"));
    expect(screen.getByTestId("cloud-connection").textContent).toContain("Connected · 2.0.1");
    await act(async () => hostView.getState().openSheet(null));

    // Signed out on this computer (`inspa logout`): the next check (window focus) empties every slot.
    state.info = { signedIn: false };
    await act(async () => fireEvent.focus(window));
    await waitFor(() => expect(screen.queryByTestId("slot-avatar")).toBeNull());
    for (const id of SLOT_IDS) expect(screen.queryByTestId(id)).toBeNull();
    expect(api.getCloud).toHaveBeenLastCalledWith(true);
    // The editor still works: its menu opens.
    await act(async () => hostView.getState().open("menu"));
    expect(screen.getByTestId("editor-menu")).toBeTruthy();
  });

  it("a free account never fetches the bundle", async () => {
    const { api, state } = fakeApi(() => sign(BUNDLE));
    state.info = { signedIn: true, plan: "free" };
    render(<Host api={api} publicKey={keyB64} />);
    await waitFor(() => expect(api.getCloud).toHaveBeenCalled());
    await act(async () => {});
    expect(api.getCloudBundle).not.toHaveBeenCalled();
    for (const id of SLOT_IDS) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("a wrongly signed bundle from the daemon is refused, not cached, and Settings says so", async () => {
    const { api, state } = fakeApi(() => sign(BUNDLE, wrong.privateKey));
    render(<Host api={api} publicKey={keyB64} />);
    await act(async () => hostView.getState().openSheet("settings", "connections"));
    await waitFor(() => expect(screen.getByTestId("cloud-connection").textContent).toContain("signature doesn't match"));
    expect(state.cached).toEqual([]);
    for (const id of SLOT_IDS) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("signed in but Cloud unreachable: unmounts, keeps the account, and mounts again when Cloud answers", async () => {
    const { api, state } = fakeApi(() => sign(BUNDLE));
    render(<Host api={api} publicKey={keyB64} />);
    await waitFor(() => expect(screen.getByTestId("slot-avatar").textContent).toBe("MC"));
    state.info = { signedIn: true, cloud: "https://cloud.example", error: "fetch failed" };
    await act(async () => fireEvent.focus(window));
    await waitFor(() => expect(screen.queryByTestId("slot-avatar")).toBeNull());
    await act(async () => hostView.getState().openSheet("settings", "connections"));
    expect(screen.getByTestId("cloud-connection").textContent).toContain("Can't reach inspa Cloud");
    await act(async () => hostView.getState().openSheet(null));
    state.info = PAID;
    await act(async () => fireEvent.focus(window));
    await waitFor(() => expect(screen.getByTestId("slot-avatar").textContent).toBe("MC"));
  });
});
