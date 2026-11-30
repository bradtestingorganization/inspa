/**
 * The editor's side of the Cloud bundle (#953, master doc › E15 SY-8): one slot store and one loader per mount, driven
 * by what the host says about the account. Mounts on a paid, online account; unmounts on sign-out, a free account,
 * going offline, or the editor unmounting. Without a host `cloud` prop the slots stay empty for good.
 */
import { useEffect, useState } from "react";
import { createStore } from "zustand/vanilla";
import { createCloudLoader, type CloudLoader, type CloudLoaderOptions, type CloudStatus } from "./loader.js";
import { createSlotStore, type SlotStore } from "./slots.js";

/** What the host passes as EditorProps.cloud. */
export interface CloudHost extends CloudLoaderOptions {
  /** The inspa Cloud account the designer is signed in to, if any. Only "paid" mounts the bundle. */
  account: "signed-out" | "free" | "paid";
  /** False when the host knows Cloud can't be reached: unmount and wait. Defaults to true. */
  online?: boolean;
}

export function useCloud(host: CloudHost | undefined): {
  slots: SlotStore;
  status: CloudLoader["status"];
  enabled: boolean;
} {
  const [slots] = useState(createSlotStore);
  const [idle] = useState(() => createStore<CloudStatus>(() => ({ state: "off" })));
  const [loader, setLoader] = useState<CloudLoader | null>(null);
  // One loader per key, fetcher and cache: a new host object with the same parts keeps the mounted bundle.
  const publicKey = host?.publicKey;
  const fetchBundle = host?.fetchBundle;
  const cache = host?.cache;
  const evaluate = host?.evaluate;
  const retryMs = host?.retryMs;
  useEffect(() => {
    if (!publicKey || !fetchBundle) return;
    const l = createCloudLoader(slots, {
      publicKey,
      fetchBundle,
      ...(cache ? { cache } : {}),
      ...(evaluate ? { evaluate } : {}),
      ...(retryMs ? { retryMs } : {}),
    });
    setLoader(l);
    return () => {
      l.dispose();
      setLoader(null);
    };
  }, [slots, publicKey, fetchBundle, cache, evaluate, retryMs]);
  const account = host?.account ?? "signed-out";
  const online = host?.online ?? true;
  useEffect(() => {
    if (!loader) return;
    if (account !== "paid") loader.signOut();
    else if (!online) loader.offline();
    else void loader.signIn();
  }, [loader, account, online]);
  return { slots, status: loader?.status ?? idle, enabled: !!host };
}
