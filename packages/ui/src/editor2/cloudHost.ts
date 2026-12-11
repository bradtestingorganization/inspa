/**
 * The host side of the Cloud UI slots (#953 part 2, master doc › E15 SY-8 "UI surface" and "Cloud bundle"; Decisions ›
 * Cloud code). Builds the editor's `cloud` prop from the local API: whether this computer is signed in to a paid
 * inspa Cloud account (`GET /api/cloud`), the signed bundle (`GET /api/cloud/bundle`) and its on-disk cache
 * (`/api/cloud/bundle/cache`), all served by the daemon (#1062). The editor verifies the bundle against the public key
 * built into the app and mounts it into the slots; this host never evaluates anything.
 *
 * Without a built-in key the host passes no `cloud` prop at all, so the editor is exactly as it was: the key's public
 * half comes from the private Cloud repo and is deliberately not in this repo until it is handed over.
 */
import type { BundleCache, CloudHost, SignedBundle } from "@inspa/editor";
import { useEffect, useMemo, useState } from "react";
import type { CloudApi, CloudInfo } from "../api/controls.js";

/** The built-in key from the build's environment: the trimmed value, or null when it is unset or blank. */
export function builtInKey(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * inspa's public key for the Cloud bundle, base64 SPKI (ECDSA P-256), built into the app at build time from
 * `VITE_INSPA_CLOUD_PUBLIC_KEY` (#1294's recommended answer), so no key literal lives in this repo. A release build sets
 * it to the public half of the Cloud repo's signing key; e2e builds set it to a key generated at run time. Unset, it
 * is null: nothing ever mounts and Settings shows no Cloud line.
 */
export const CLOUD_PUBLIC_KEY: string | null = builtInKey(import.meta.env.VITE_INSPA_CLOUD_PUBLIC_KEY);

/** How often the host asks the daemon whether the sign-in changed (the daemon reuses Cloud's answer for 60 s). */
const POLL_MS = 30_000;

/** base64 SPKI → bytes; null when it isn't base64. */
export function keyBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64.trim());
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.length ? out : null;
  } catch {
    return null;
  }
}

/** Which account the editor sees, from the daemon's answer. Only an account on a paid plan mounts the bundle. */
export function accountOf(info: CloudInfo | null): CloudHost["account"] {
  if (!info?.signedIn) return "signed-out";
  return info.plan === "paid" ? "paid" : "free";
}

/** The parts of the editor's `cloud` prop that never change while the API and key stay the same. */
export function cloudHostParts(api: CloudApi, publicKey: Uint8Array): Pick<CloudHost, "publicKey" | "fetchBundle"> & { cache?: BundleCache } {
  const getBundle = api.getCloudBundle!;
  const read = api.readCloudBundleCache;
  const write = api.writeCloudBundleCache;
  return {
    publicKey,
    fetchBundle: () => getBundle() as Promise<SignedBundle>,
    ...(read && write
      ? {
          cache: {
            read: () => read().then((b) => (b as SignedBundle | null) ?? null),
            write: (b: SignedBundle) => write(b),
          },
        }
      : {}),
  };
}

interface Seen {
  account: CloudHost["account"];
  online: boolean;
}

/**
 * The editor's `cloud` prop, or undefined when this build has no key or the daemon can't serve the bundle. Watches the
 * sign-in: every 30 s and whenever the window comes back into focus. An answer that says the account is signed in but
 * Cloud couldn't be reached keeps the last account and says offline, so the editor unmounts and retries quietly.
 */
export function useCloudHost(api: CloudApi, publicKey: string | null = CLOUD_PUBLIC_KEY, pollMs = POLL_MS): CloudHost | undefined {
  const parts = useMemo(() => {
    const key = publicKey ? keyBytes(publicKey) : null;
    if (!key || !api.getCloud || !api.getCloudBundle) return undefined;
    return cloudHostParts(api, key);
  }, [api, publicKey]);
  const [seen, setSeen] = useState<Seen>({ account: "signed-out", online: true });

  useEffect(() => {
    if (!parts || !api.getCloud) return;
    const getCloud = api.getCloud;
    let live = true;
    const check = (fresh: boolean) =>
      getCloud(fresh).then(
        (info) => {
          if (!live) return;
          setSeen((prev) => {
            const next: Seen = info.signedIn && info.error ? { account: prev.account, online: false } : { account: accountOf(info), online: true };
            return next.account === prev.account && next.online === prev.online ? prev : next;
          });
        },
        () => {
          // The daemon itself didn't answer: say offline and keep what we knew.
          if (live) setSeen((prev) => (prev.online ? { ...prev, online: false } : prev));
        },
      );
    void check(false);
    const timer = setInterval(() => void check(false), pollMs);
    const onFocus = () => void check(true);
    window.addEventListener("focus", onFocus);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [api, parts, pollMs]);

  return useMemo(() => (parts ? { ...parts, account: seen.account, online: seen.online } : undefined), [parts, seen]);
}
