/**
 * Banners (master doc › E12 Surfaces, SF-6): what is true right now, as a 34 px pill at top centre between the
 * islands. One at a time, by priority: build broken, relay lost, following, viewing history, update ready. The
 * signals come from the session store (and, for viewing history, the History panel when it lands).
 */
export interface BannerSignals {
  /** The app's build is broken: the error's one line ("TypeError in useInvoices.ts:18"), true with no line, or null. */
  build?: string | true | null;
  /** The relay to the room is lost (edits stay saved here). */
  relayLost?: boolean;
  /** Who you are following, by name, or null. */
  following?: string | null;
  /** The History step being viewed, as its time ("13:30"), or null for now. */
  viewing?: string | null;
  /** A new version of inspa is ready to install. */
  updateReady?: boolean;
  /** A setup notice (E12 SF-6): the screenshot browser downloading or missing; sign-in is asked at the first prompt. */
  setup?: string | null;
}

export type BannerKind = "build" | "relay" | "following" | "viewing" | "update" | "setup";

export interface Banner {
  kind: BannerKind;
  text: string;
  /** The kit's variant: err for a broken build, live while following, quiet otherwise. */
  tone: "err" | "live" | "quiet";
}

/** Highest first. */
export const BANNER_ORDER: readonly BannerKind[] = ["build", "relay", "following", "viewing", "update", "setup"];

/** Every banner that is true, highest priority first; the editor shows only the first. */
export function banners(s: BannerSignals): Banner[] {
  const out: Banner[] = [];
  if (s.build) out.push({ kind: "build", text: s.build === true ? "Build broken" : `Build broken · ${s.build}`, tone: "err" });
  if (s.relayLost) out.push({ kind: "relay", text: "Reconnecting to the session · your edits are saved here", tone: "quiet" });
  if (s.following) out.push({ kind: "following", text: `Following ${s.following}`, tone: "live" });
  if (s.viewing) out.push({ kind: "viewing", text: `Viewing ${s.viewing}`, tone: "quiet" });
  if (s.updateReady) out.push({ kind: "update", text: "An update is ready", tone: "quiet" });
  if (s.setup) out.push({ kind: "setup", text: s.setup, tone: "quiet" });
  return out;
}

/**
 * The signals as the session says them: the host's `banners`, plus what the app's state already tells (a broken build,
 * a lost relay) when the host gave no line of its own, plus who you follow.
 */
export function sessionSignals(s: { banners?: BannerSignals | undefined; app: { state: string } }, following: string | null): BannerSignals {
  const b = s.banners ?? {};
  return {
    ...b,
    build: b.build || (s.app.state === "broken" ? true : null),
    relayLost: b.relayLost || s.app.state === "relay-lost",
    ...(following ? { following } : {}),
  };
}

/** The one banner to show, or null. */
export function pickBanner(s: BannerSignals): Banner | null {
  return banners(s)[0] ?? null;
}
