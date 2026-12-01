/**
 * The Cloud bundle loader (master doc › E15 SY-8, "Cloud bundle"; Decisions › Cloud code, 30 Nov). On sign-in to a
 * paid account the host fetches the bundle from Cloud; the loader checks inspa's signature against the public key
 * built into the app, checks the slot API version, caches it, and only then mounts it into the slots with the slot API
 * (slots.ts). Signing out or going offline unmounts it and empties the slots; the editor works as before.
 *
 * The editor never touches the network or the disk: the host passes `fetchBundle`, the on-disk `cache` and the
 * `publicKey`, and how to `evaluate` the verified code. Order is fixed: verify, then version, then evaluate. Nothing
 * unverified is ever evaluated. A bundle that throws while mounting or unmounting can't break the editor.
 *
 * Signature: ECDSA P-256 with SHA-256 (WebCrypto in every webview), over the UTF-8 bytes of `signedBytes(bundle)`.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import { clearSlots, SLOT_API_VERSION, slotApi, type SlotApi, type SlotStore } from "./slots.js";

/** What Cloud serves. `signature` is base64 of the raw (r‖s) ECDSA signature; absent on an unsigned bundle. */
export interface SignedBundle {
  /** The slot API version the bundle was built for. */
  apiVersion: number;
  /** The bundle's own version, for Settings. */
  version: string;
  /** An ES module whose default export is `mount(api: SlotApi) => void | (() => void)`. */
  code: string;
  signature?: string;
}

export type BundleMount = (api: SlotApi) => void | (() => void) | Promise<void | (() => void)>;

/** The host's on-disk cache of the last verified bundle. */
export interface BundleCache {
  read(): Promise<SignedBundle | null>;
  write(bundle: SignedBundle): Promise<void>;
}

export interface CloudLoaderOptions {
  /** inspa's public key, built into the app (SPKI bytes or a CryptoKey). Without one nothing ever mounts. */
  publicKey: CryptoKey | ArrayBuffer | Uint8Array;
  /** Fetches the bundle from Cloud; rejects when Cloud can't be reached. */
  fetchBundle: () => Promise<SignedBundle>;
  cache?: BundleCache;
  /** Turns verified code into its mount function (a blob module import by default). */
  evaluate?: (code: string) => Promise<BundleMount>;
  /** How long to wait before trying Cloud again after it couldn't be reached (ms). */
  retryMs?: number;
}

export type CloudStatus =
  | { state: "off" }
  | { state: "loading" }
  | { state: "mounted"; version: string }
  | { state: "offline" }
  | { state: "refused"; reason: "unsigned" | "bad-signature" | "broken" }
  | { state: "update"; needs: number };

/** What Settings › Connections and the update notice say for each status. */
export function cloudStatusText(s: CloudStatus): string {
  switch (s.state) {
    case "off":
      return "Not signed in";
    case "loading":
      return "Connecting…";
    case "mounted":
      return `Connected · ${s.version}`;
    case "offline":
      return "Can't reach inspa Cloud. Trying again.";
    case "refused":
      return s.reason === "unsigned"
        ? "Refused: the Cloud bundle isn't signed by inspa"
        : s.reason === "bad-signature"
          ? "Refused: the Cloud bundle's signature doesn't match"
          : "The Cloud bundle failed to start";
    case "update":
      return "Update inspa to use Cloud";
  }
}

export function signedBytes(b: Pick<SignedBundle, "apiVersion" | "version" | "code">): Uint8Array {
  return new TextEncoder().encode(`inspa-cloud-bundle\n${b.apiVersion}\n${b.version}\n${b.code}`);
}

const ALG = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIG = { name: "ECDSA", hash: "SHA-256" } as const;

function fromBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function importKey(key: CloudLoaderOptions["publicKey"]): Promise<CryptoKey> {
  if (typeof CryptoKey !== "undefined" && key instanceof CryptoKey) return key;
  return crypto.subtle.importKey("spki", key as BufferSource, ALG, false, ["verify"]);
}

/** Whether inspa signed this bundle: "ok", "unsigned" or "bad-signature". */
export async function verifyBundle(bundle: SignedBundle, publicKey: CloudLoaderOptions["publicKey"]): Promise<"ok" | "unsigned" | "bad-signature"> {
  if (!bundle.signature) return "unsigned";
  const sig = fromBase64(bundle.signature);
  if (!sig) return "bad-signature";
  try {
    const key = await importKey(publicKey);
    return (await crypto.subtle.verify(SIG, key, sig as BufferSource, signedBytes(bundle) as BufferSource)) ? "ok" : "bad-signature";
  } catch {
    return "bad-signature";
  }
}

async function evaluateModule(code: string): Promise<BundleMount> {
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    const mod = (await import(/* @vite-ignore */ url)) as { default?: unknown };
    if (typeof mod.default !== "function") throw new Error("The bundle has no mount function");
    return mod.default as BundleMount;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface CloudLoader {
  status: StoreApi<CloudStatus>;
  /** Signed in to a paid account: fetch, verify, cache, mount. */
  signIn(): Promise<void>;
  /** Signed out: unmount and empty the slots. */
  signOut(): void;
  /** The host lost Cloud after a mount: unmount and empty the slots until the next `signIn`. */
  offline(): void;
  /** Stops retrying and unmounts (the editor unmounted). */
  dispose(): void;
}

export function createCloudLoader(slots: SlotStore, opts: CloudLoaderOptions): CloudLoader {
  const status = createStore<CloudStatus>(() => ({ state: "off" }));
  const evaluate = opts.evaluate ?? evaluateModule;
  let unmount: (() => void) | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  // Each sign-in gets a token; a sign-out (or a newer sign-in) makes an older one's late results do nothing.
  let token = 0;

  const stopRetry = () => {
    if (retry) clearTimeout(retry);
    retry = null;
  };
  const teardown = () => {
    const u = unmount;
    unmount = null;
    try {
      u?.();
    } catch {
      // A bundle that throws on the way out still leaves.
    }
    clearSlots(slots);
  };

  async function load(mine: number): Promise<void> {
    // A quiet retry: while offline, Settings keeps saying so instead of flashing "Connecting…" on every try.
    if (status.getState().state !== "offline") status.setState({ state: "loading" }, true);
    let bundle: SignedBundle;
    try {
      bundle = await opts.fetchBundle();
    } catch {
      if (mine !== token) return;
      // Offline: mount nothing (not even the cached bundle) and try again quietly.
      teardown();
      status.setState({ state: "offline" }, true);
      stopRetry();
      retry = setTimeout(() => void load(mine), opts.retryMs ?? 30_000);
      return;
    }
    if (mine !== token) return;
    const verdict = await verifyBundle(bundle, opts.publicKey);
    if (mine !== token) return;
    if (verdict !== "ok") {
      teardown();
      status.setState({ state: "refused", reason: verdict }, true);
      return;
    }
    if (!Number.isInteger(bundle.apiVersion) || bundle.apiVersion > SLOT_API_VERSION) {
      teardown();
      status.setState({ state: "update", needs: bundle.apiVersion }, true);
      return;
    }
    try {
      await opts.cache?.write(bundle);
    } catch {
      // A cache that can't write only costs the next start a download.
    }
    try {
      const mount = await evaluate(bundle.code);
      if (mine !== token) return;
      teardown();
      const api = slotApi(slots);
      const done = await mount(api);
      if (mine !== token) {
        if (typeof done === "function") done();
        clearSlots(slots);
        return;
      }
      unmount = typeof done === "function" ? done : null;
      status.setState({ state: "mounted", version: bundle.version }, true);
    } catch {
      if (mine !== token) return;
      teardown();
      status.setState({ state: "refused", reason: "broken" }, true);
    }
  }

  return {
    status,
    signIn() {
      stopRetry();
      return load(++token);
    },
    signOut() {
      token++;
      stopRetry();
      teardown();
      status.setState({ state: "off" }, true);
    },
    offline() {
      token++;
      stopRetry();
      teardown();
      status.setState({ state: "offline" }, true);
    },
    dispose() {
      this.signOut();
    },
  };
}
