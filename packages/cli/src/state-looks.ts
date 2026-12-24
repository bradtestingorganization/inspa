/**
 * Which of a page's states the app really has. Inspa can put any page in a loading or a failed state by holding its
 * requests, but not every page draws something for it: some ask for nothing, some have no loading look, some go blank.
 *
 * The pages' own pictures say which (`frame-state-thumbs.ts`): a loading picture that is the normal page's again means
 * nobody designed one. A state that can't be there for a page (`dropped`) is not listed at all; one that can happen but
 * has no look of its own (`missing`) is, with what the page shows instead, so the editor can offer to design it.
 *
 * Only what the pictures show for certain is said. A state whose picture isn't there yet, a page whose backend is down
 * and a state the app declared itself are never called missing.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { FrameState, FrameStateMissing } from "@inspa/protocol";
import { decodePng } from "./mcp/tools/compare-with-main.js";

/** What a page's requests did when it was last loaded (proxy/sample-data.ts). */
export interface PageRequests {
  failed?: readonly string[];
  used?: readonly string[];
  ok?: number;
}

export const asksForData = (p: PageRequests): boolean => !!(p.failed?.length || p.used?.length || p.ok);

/** Up to this share of the picture may differ and still be the same look: a caret, one row of anti-aliasing. */
const SAME = 0.0004;
/** A channel's step that counts as another colour. */
const STEP = 24;

export function sameLook(a: Uint8Array, b: Uint8Array): boolean {
  if (Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(b)) return true;
  const x = decodePng(a);
  const y = decodePng(b);
  if (!x || !y || x.width !== y.width || x.height !== y.height) return false;
  return changed(x.rgba, (i) => y.rgba[i]!) <= SAME * x.width * x.height;
}

/** One colour from edge to edge. */
export function isBlank(png: Uint8Array): boolean {
  const x = decodePng(png);
  return !!x && changed(x.rgba, (i) => x.rgba[i % 4]!) <= SAME * x.width * x.height;
}

function changed(rgba: Uint8Array, other: (i: number) => number): number {
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4)
    if (Math.abs(rgba[i]! - other(i)) > STEP || Math.abs(rgba[i + 1]! - other(i + 1)) > STEP || Math.abs(rgba[i + 2]! - other(i + 2)) > STEP) n++;
  return n;
}

/** States Inspa makes by itself, so only the page can say whether they are there: held requests and sample data's. */
const made = (s: FrameState): boolean => s.source.from === "held" || (s.source.from === "fixtures" && s.id.startsWith("sample-"));

export interface Looks {
  /** Ids of the states this page can't be in. */
  dropped: ReadonlySet<string>;
  /** Ids of the states with no look of their own, and what the page shows instead. */
  missing: ReadonlyMap<string, FrameStateMissing>;
  /** Some of this isn't known yet: a picture is still being taken. */
  pending: boolean;
}

/**
 * @param pics each state's picture by id (`live` for the normal page); left out while it isn't taken yet
 * @param page undefined when nobody watched its requests (an app with Inspa's own plugin isn't behind the proxy)
 * @param onServer the app also loads data on its own server, which Inspa can't hold: no difference proves nothing there
 */
export function judgeLooks(states: readonly FrameState[], pics: ReadonlyMap<string, Uint8Array>, page: PageRequests | undefined, onServer: boolean): Looks {
  const dropped = new Set<string>();
  const missing = new Map<string, FrameStateMissing>();
  const mine = states.filter(made);
  if (!mine.length) return { dropped, missing, pending: false };
  if (page && !asksForData(page) && !onServer) return { dropped: new Set(mine.map((s) => s.id)), missing, pending: false };

  const live = pics.get("live");
  const waits = mine.some((s) => !pics.has(s.id));
  // A page that shows nothing at all, or is broken, says nothing about its other looks.
  if (live && isBlank(live)) return { dropped, missing, pending: waits };
  /** The page as it is now is a failed one, so looking like it says nothing. */
  const failing = !!page?.failed?.length && page.failed.length >= (page.ok ?? 0) && !page.used?.length;
  /** Requests of the page itself were seen, so holding them does something. */
  const seen = !!page && asksForData(page) && !(onServer && !page.used?.length && !page.ok);
  const like = (id: string, other: string) => {
    const a = pics.get(id);
    const b = pics.get(other);
    return !!a && !!b && sameLook(a, b);
  };
  for (const { id } of mine) {
    const pic = pics.get(id);
    if (!pic || !live) continue;
    const asNow = !failing && sameLook(pic, live);
    if (id === "loading" || id === "request-error" || id === "sample-empty") {
      if (isBlank(pic)) missing.set(id, "blank");
      // There was nothing to hold: the page asks for nothing, or its app's server does. Or it has no list to be empty.
      else if (asNow && (id === "sample-empty" || !seen)) dropped.add(id);
      else if (asNow) missing.set(id, "normal");
      else if (id !== "sample-empty" && like(id, "sample-empty")) missing.set(id, "empty");
      else if (id === "request-error" && like(id, "loading")) missing.set(id, "loading");
    }
    // The page says the same whatever went wrong, or doesn't show what the look is about.
    else if (id === "not-found" || id === "no-access") {
      if (asNow || isBlank(pic) || like(id, "request-error")) dropped.add(id);
    }
    // A long list can look the same with more rows below the edge, unless the page looks the same with none at all.
    else if (asNow && (id !== "sample-lots" || like("sample-empty", "live"))) dropped.add(id);
  }
  return { dropped, missing, pending: !live || waits };
}

const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "public", "inspa"]);
const NOT_FOUND = /(?:status(?:Code)?|code)\)?\s*[!=]==?\s*404\b|\b404\s*[!=]==?\s*[\w.?]*status|\bcase 404\b/;
const NO_ACCESS = /(?:status(?:Code)?|code)\)?\s*[!=]==?\s*403\b|\b403\s*[!=]==?\s*[\w.?]*status|\bcase 403\b/;
const MAX_FILES = 3000;
const handled = new Map<string, { at: number; found: Promise<("not-found" | "no-access")[]> }>();

/** Which refusals the app's code tells apart from any other failure. Read again after a minute. */
export function statusesHandled(root: string): Promise<("not-found" | "no-access")[]> {
  const was = handled.get(root);
  if (was && Date.now() - was.at < 60_000) return was.found;
  const found = (async () => {
    const out = new Set<"not-found" | "no-access">();
    let left = MAX_FILES;
    const walk = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (left <= 0 || out.size === 2) return;
        if (e.name.startsWith(".") || SKIP.has(e.name)) continue;
        const at = path.join(dir, e.name);
        if (e.isDirectory()) await walk(at);
        else if (/\.(?:[cm]?[jt]sx?|vue|svelte)$/.test(e.name) && !/\.(?:test|spec|d)\./.test(e.name)) {
          left--;
          const code = await readFile(at, "utf8").catch(() => "");
          if (NOT_FOUND.test(code)) out.add("not-found");
          if (NO_ACCESS.test(code)) out.add("no-access");
        }
      }
    };
    await walk(root);
    return (["not-found", "no-access"] as const).filter((s) => out.has(s));
  })();
  handled.set(root, { at: Date.now(), found });
  return found;
}
