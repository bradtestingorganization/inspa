/**
 * States from fixtures (#243, master doc › PANEL-Actions › P0-2 "States are frames", engine half): from one fixtures
 * file (`inspa/fixtures/<name>.json`, #242), the four standard states a frame can show with no code change:
 *
 * - `as-recorded`: the fixtures as they are.
 * - `empty`: every answer with its lists emptied and its counts zeroed (`emptyBody`).
 * - `loading`: the answers are held for `delayMs` (long enough that the frame never sees one), then sent as recorded.
 * - `error`: every answer is a 500 with a plain text body.
 *
 * The proxy serves one of them per frame (`stateResponse`, packages/cli/src/proxy/states.ts), so other frames keep
 * theirs. `toMswHandlers` (./msw-handlers.ts) writes the same states as MSW handlers for a team's own repo.
 *
 * Pure: no file system, no network. The state ids are frame state ids (`FrameStateIdSchema` in `@inspa/protocol`).
 */

import { type Fixture, matchFixture } from "./fixtures.js";

export const STATE_VARIANT_KINDS = ["as-recorded", "empty", "loading", "error"] as const;
export type StateVariantKind = (typeof STATE_VARIANT_KINDS)[number];

/** How long a loading state holds each answer by default: longer than any frame waits for its data. */
export const LOADING_DELAY_MS = 60_000;
/** The status and body of an error state's answers. */
export const ERROR_STATUS = 500;
export const ERROR_BODY = "Internal Server Error";

export interface StateVariant {
  /** The frame state id: `empty`, `loading`, `error`, or the fixtures file's name for the recorded state. */
  id: string;
  kind: StateVariantKind;
  /** The fixtures file the state is derived from. */
  fixture: string;
  /** The answers the state gives, one per method + URL, as `matchFixture` finds them. */
  fixtures: Fixture[];
  /** `error`: the status every answer has. */
  status?: number;
  /** `loading`: how long each answer is held. */
  delayMs?: number;
}

const COUNT_KEY_RE = /^(?:count|total|totalcount|total_count|totalitems|total_items|totalresults|total_results|size|length|num|number_of_.*|.*count)$/i;

/**
 * An answer with nothing in it, keeping its shape: arrays become `[]`, numbers under a count key (`count`, `total`,
 * `totalCount`, `itemCount`) become 0, nested objects are emptied the same way; everything else is kept.
 */
export function emptyBody(body: unknown): unknown {
  if (Array.isArray(body)) return [];
  if (body === null || typeof body !== "object") return body;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (typeof value === "number" && COUNT_KEY_RE.test(key)) out[key] = 0;
    else out[key] = emptyBody(value);
  }
  return out;
}

/** Only JSON answers can be emptied; a text answer becomes an empty string. */
function emptied(f: Fixture): Fixture {
  return { ...f, body: typeof f.body === "string" ? "" : emptyBody(f.body) };
}

function failed(f: Fixture): Fixture {
  return { ...f, status: ERROR_STATUS, headers: { "content-type": "text/plain; charset=utf-8" }, body: ERROR_BODY };
}

export interface DeriveStatesOptions {
  /** The fixtures file's name (`default`). Default `default`. */
  name?: string;
  /** The loading state's hold. Default `LOADING_DELAY_MS`. */
  delayMs?: number;
}

/** The four standard states of one fixtures file: as recorded, empty, loading and error, in that order. */
export function deriveStates(fixtures: readonly Fixture[], options: DeriveStatesOptions = {}): StateVariant[] {
  const name = options.name ?? "default";
  const recorded = fixtures.map((f) => ({ ...f }));
  return [
    { id: name, kind: "as-recorded", fixture: name, fixtures: recorded },
    { id: "empty", kind: "empty", fixture: name, fixtures: recorded.map(emptied) },
    { id: "loading", kind: "loading", fixture: name, fixtures: recorded, delayMs: options.delayMs ?? LOADING_DELAY_MS },
    { id: "error", kind: "error", fixture: name, fixtures: recorded.map(failed), status: ERROR_STATUS },
  ];
}

/** The state a frame state id names: a derived kind's id, or the recorded state's (the file's name). */
export function findStateVariant(variants: readonly StateVariant[], id: string): StateVariant | undefined {
  return variants.find((v) => v.id === id);
}

/**
 * The state's answer to one request: the fixture to send and how long to hold it first. Undefined when no fixture
 * of the state matches (the request goes on to the app as usual).
 */
export function stateResponse(variant: StateVariant, request: { method: string; url: string }): { fixture: Fixture; delayMs: number } | undefined {
  const fixture = matchFixture(variant.fixtures, request);
  return fixture ? { fixture, delayMs: variant.kind === "loading" ? (variant.delayMs ?? LOADING_DELAY_MS) : 0 } : undefined;
}
