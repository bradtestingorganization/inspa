/**
 * Banners (master doc › E12 Surfaces, SF-6): what is true right now, as a 34 px pill at top centre between the
 * islands. One at a time, by priority: build broken, relay lost, following, viewing history, update ready. The
 * signals come from the session store (and, for viewing history, the History panel when it lands).
 */
export interface BannerSignals {
  /** inspa itself is gone (#1432): its daemon doesn't answer, so the editor is disconnected. */
  disconnected?: boolean;
  /**
   * The app's dev server stopped (V3-11 SF-8, #1432): the route it stopped responding on (true: none known), or null.
   * `appManaged: false` is a dev server the person started themselves, so inspa can't restart it.
   */
  appStopped?: string | true | null;
  appManaged?: boolean;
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

export type BannerKind = "disconnected" | "app" | "build" | "relay" | "following" | "viewing" | "update" | "setup";

export interface Banner {
  kind: BannerKind;
  text: string;
  /** The kit's variant: err for a broken build, a stopped app or inspa gone, live while following, quiet otherwise. */
  tone: "err" | "live" | "quiet";
  /** What its button does: Restart app (SF-8) for a dev server inspa started. */
  action?: "restart-app";
}

/** Highest first: inspa gone, then the app stopped (SF-8: the most severe wins), then the rest. */
export const BANNER_ORDER: readonly BannerKind[] = ["disconnected", "app", "build", "relay", "following", "viewing", "update", "setup"];

/** What the person does when inspa didn't start the app (#1432): Restart app would only get a 409. */
export const START_IT_YOURSELF = "Start it again in the terminal you started it in";

/** Every banner that is true, highest priority first; the editor shows only the first. */
export function banners(s: BannerSignals): Banner[] {
  const out: Banner[] = [];
  if (s.disconnected) out.push({ kind: "disconnected", text: "Disconnected · inspa stopped, start it again in your terminal", tone: "err" });
  if (s.appStopped) {
    const where = s.appStopped === true ? "The app stopped responding" : `The app stopped responding on ${s.appStopped}`;
    out.push(
      s.appManaged === false
        ? { kind: "app", text: `${where} · ${START_IT_YOURSELF}`, tone: "err" }
        : { kind: "app", text: where, tone: "err", action: "restart-app" },
    );
  }
  if (s.build) out.push({ kind: "build", text: s.build === true ? "Build broken" : `Build broken · ${s.build}`, tone: "err" });
  if (s.relayLost) out.push({ kind: "relay", text: "Reconnecting to the session · your edits are saved here", tone: "quiet" });
  if (s.following) out.push({ kind: "following", text: `Following ${s.following}`, tone: "live" });
  if (s.viewing) out.push({ kind: "viewing", text: `You're looking at ${s.viewing}`, tone: "quiet" });
  if (s.updateReady) out.push({ kind: "update", text: "An update is ready", tone: "quiet" });
  if (s.setup) out.push({ kind: "setup", text: s.setup, tone: "quiet" });
  return out;
}

/**
 * The signals as the session says them: the host's `banners`, plus what the app's state already tells (a broken build,
 * a lost relay, the app stopped, inspa gone) when the host gave no line of its own, plus who you follow. `route` is the
 * screen the SF-8 banner names ("on /invoices"), when there is one.
 */
export function sessionSignals(
  s: { banners?: BannerSignals | undefined; app: { state: string; managed?: boolean | undefined } },
  following: string | null,
  route: string | null = null,
): BannerSignals {
  const b = s.banners ?? {};
  return {
    ...b,
    disconnected: b.disconnected || s.app.state === "disconnected",
    appStopped: b.appStopped || (s.app.state === "stopped" ? route || true : null),
    ...(s.app.managed === false ? { appManaged: false } : {}),
    build: b.build || (s.app.state === "broken" ? true : null),
    relayLost: b.relayLost || s.app.state === "relay-lost",
    ...(following ? { following } : {}),
  };
}

/** The one banner to show, or null. */
export function pickBanner(s: BannerSignals): Banner | null {
  return banners(s)[0] ?? null;
}

/** A broken build as the frames' facts carry it (FR-8, `FramesData.build`). */
export interface BrokenBuild {
  ok: boolean;
  message?: string;
  source?: { file: string; line: number } | undefined;
}

/** A parse error as Vite's transformers word it (Rolldown/oxc `PARSE_ERROR`, esbuild and Babel "Unexpected …"). */
const SYNTAX = /\bPARSE_ERROR\b|\bSyntaxError\b|Unexpected (?:token|character|"|end of)|Unterminated |Expected ".+" but found/;

/** The longest line the 34 px pill carries for a build error with no file and line. */
const BUILD_LINE_MAX = 60;

/**
 * The broken build's one line for the SF-6 banner (master doc › E12 Surfaces: "Build broken · TypeError in
 * useInvoices.ts:18"): the error's kind and where, never the dev server's whole multi-line message. The kind is the
 * first `SomethingError` the first line names, else SyntaxError for a parse error, else "Error". No file and line: the first line, cut. Null when the build
 * is fine. In Simple (a draft file) no file, no message: `true`, and the banner says {@link BUILD_SIMPLE_TEXT}.
 */
export function buildLine(build: BrokenBuild, depth: "draft" | "repo" = "repo"): string | true | null {
  if (build.ok) return null;
  if (depth === "draft") return true;
  const first =
    (build.message ?? "")
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  if (build.source) {
    const all = build.message ?? "";
    const kind = /\b([A-Z][A-Za-z]*Error)\b/.exec(first)?.[1] ?? (SYNTAX.test(all) ? "SyntaxError" : "Error");
    const base = build.source.file.split("/").pop() || build.source.file;
    return `${kind} in ${base}:${build.source.line}`;
  }
  if (!first) return true;
  return first.length > BUILD_LINE_MAX ? `${first.slice(0, BUILD_LINE_MAX - 1)}…` : first;
}

/** The SF-6 build banner in Simple: a plain sentence, no file, no stack (E04 FR-8 Simple column). */
export const BUILD_SIMPLE_TEXT = "Something broke · your screens are paused until it works again";

/**
 * What the build banner's Fix it puts into the composer (E12 SF-6; the same seam as a crashed frame's Ask to fix,
 * PM-Specs-AU AU-4): the error and its file and line, for the person to read and send. Simple: the problem only.
 */
export function fixBuildText(build: BrokenBuild, depth: "draft" | "repo" = "repo"): string {
  if (depth === "draft") return "Fix the problem that stops the app from showing.";
  const where = build.source ? ` in ${build.source.file}:${build.source.line}` : "";
  const message = (build.message ?? "").trim();
  return message ? `Fix the build error${where}:\n${message}` : `Fix the build error${where}.`;
}
