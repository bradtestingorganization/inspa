/**
 * Read adapter (DA-3): where the proxy reads the old flat fixtures, it first asks the new layout
 * (`inspa/fixtures/{_manifest.json,<state>/<METHOD> <path>.json}`, `@inspa/data`). No new layout in the folder: nothing
 * here answers and the proxy behaves as before.
 *
 * shortcut: the proxy sends only `content-type` of a fixture's headers, and does not read the request body, so a
 * GraphQL or tRPC fixture is answered by the service worker (DA-1), not through here; REST fixtures work as they are.
 */
import { answerBody, matchRequest, type MatchResult } from "@inspa/data";
import { createFixtureDirReader } from "@inspa/data/node";
import type { Fixture } from "@inspa/core";

export interface DataLayout {
  /** The new layout's answer for a request in a state (`data` by default); undefined when the folder is not in the new layout. */
  match(method: string, url: string, state?: string): MatchResult | undefined;
}

export function createDataLayout(dirOf: () => string): DataLayout {
  let dir = "";
  let reader: ReturnType<typeof createFixtureDirReader> | undefined;
  return {
    match(method, url, state = "data") {
      const now = dirOf();
      if (!reader || dir !== now) {
        dir = now;
        reader = createFixtureDirReader(now);
      }
      const set = reader.load();
      if (!set) return undefined;
      const hit = matchRequest(set, { method, url, state });
      return hit.kind === "none" && method.toUpperCase() === "HEAD" ? matchRequest(set, { method: "GET", url, state }) : hit;
    },
  };
}

/** An answer of the new layout as the old `Fixture` the proxy sends (`sendFixture`). */
export function answerAsFixture(hit: Extract<MatchResult, { kind: "answer" }>, method: string, url: string): Fixture {
  const { contentType } = answerBody(hit.answer);
  return {
    method: method.toUpperCase(),
    urlPattern: url,
    status: hit.answer.status,
    headers: { "content-type": contentType },
    body: hit.answer.body ?? "",
    recordedAt: "",
    from: "inspa/fixtures",
  };
}
