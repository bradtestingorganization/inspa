/**
 * Per-frame states (#314, #440; master doc › Canvas screens › E04 Frames › FR-3 State chip and menu, FR-10 Pinned
 * state; IDs from E02 Inventory): how one frame's report is built. The shapes, the kinds, the cap and the commands
 * are the contract in `@inspa/protocol` (`FrameStatesSchema`, `FRAME_STATE_COMMANDS`); this is the engine's policy
 * for filling them, which the daemon's `frames.states` route serves. The editor never computes a report: it asks
 * the daemon.
 *
 * Pure: no file system. The daemon reads `inspa/fixtures/*.json` and the frame's pins and passes them in.
 *
 * The caller passes valid input: file names that are `FixturesName`s, the app's declaration as overlay
 * `parseDataStates` returns it (values matching `[\w.-]{1,64}`), and only pinned states (modal or drawer) in
 * `pinned`. Other input gives a report `FrameStatesSchema` refuses.
 */

import {
  type DataStates,
  type FrameState,
  type FrameStateKind,
  type FrameStates,
  isPinnedStateKind,
  MAX_FRAME_STATES,
  type PinnedStateKind,
} from "@inspa/protocol";
import type { Fixture } from "./fixtures.js";

/** A state kind that is not a pinned one: what fixtures files and declared values show. */
type DataStateKind = Exclude<FrameStateKind, PinnedStateKind>;

/** An empty answer: an empty array, null, an empty object or string, or an object whose lists are all empty. */
function isEmptyBody(body: unknown): boolean {
  if (body === null || body === undefined || body === "") return true;
  if (Array.isArray(body)) return body.length === 0;
  if (typeof body !== "object") return false;
  const values = Object.values(body as Record<string, unknown>);
  if (values.length === 0) return true;
  const lists = values.filter(Array.isArray);
  return lists.length > 0 && lists.every((l) => l.length === 0);
}

/**
 * The kind a fixtures file shows: `error` when any answer is 4xx or 5xx, `empty` when every answer's body is empty
 * (`isEmptyBody`), else `data`. A file with no fixtures is `empty`. (Loading is told by the file's name: a fixture
 * has no delay to read; see `frameStatesFromFixtures`.)
 */
export function fixturesStateKind(fixtures: readonly Pick<Fixture, "status" | "body">[]): Exclude<DataStateKind, "loading"> {
  if (fixtures.some((f) => f.status >= 400)) return "error";
  return fixtures.every((f) => isEmptyBody(f.body)) ? "empty" : "data";
}

const KIND_ORDER: Record<FrameStateKind, number> = { data: 0, empty: 1, loading: 2, error: 3, modal: 4, drawer: 4 };
const KIND_NAME: Record<FrameStateKind, string> = {
  data: "Normal",
  empty: "Empty",
  loading: "Loading",
  error: "Error",
  modal: "Modal",
  drawer: "Drawer",
};

/** "server-error" → "Server error"; `default` and a name equal to its kind take the kind's name. */
function stateName(name: string, kind: FrameStateKind): string {
  if (name === "default" || name === kind) return KIND_NAME[kind];
  const words = name.replace(/[-_.]+/g, " ").trim();
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 40) || KIND_NAME[kind];
}

/** A name that says the screen is still waiting for its data (E04's "Loading · held"). */
const LOADING_NAME = /loading|pending|held|skeleton|spinner/i;

/** A declared value's kind: by its name (`empty`, `no-invoices` → empty; `loading` → loading; `error`, `failed` → error), else data. */
function declaredKind(value: string): DataStateKind {
  if (/error|fail|500|404|denied|offline/i.test(value)) return "error";
  if (LOADING_NAME.test(value)) return "loading";
  if (/empty|none|no[-_]|zero|blank/i.test(value)) return "empty";
  return "data";
}

export interface FrameStatesInput {
  frameId: string;
  route: string;
  /** The project's fixtures files (`inspa/fixtures/*.json`). */
  files?: readonly { name: string; fixtures: readonly Pick<Fixture, "status" | "body">[] }[];
  /** What the app declared in `inspa:ready` (#291), if anything. */
  declared?: DataStates | null;
  /** List the held request states, Loading (`loading`) and Request error (`request-error`) (#307). */
  held?: boolean;
  /** With `held`: the app's code tells a 404 or a 403 apart from other failures, so those are candidates too. */
  statuses?: readonly ("not-found" | "no-access")[];
  /** The project's saved state folders and Signed out (DA-7, `GET /api/data/states`), by their ids. */
  saved?: readonly { id: string; label: string }[];
  /** The frame's pinned states, kept as they were pinned (one whose replay failed may carry `reachable: false`). */
  pinned?: readonly FrameState[];
  /** The state the frame shows; absent or unknown: the first state. */
  current?: string;
}

/** A state id as the editor's state menu names its rows: a declared value as it is, when it is a valid id. */
const STATE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * A frame's states: Normal first (the `default` fixtures file, else the live app), then the other fixtures files,
 * declared values, held request states and saved states by kind (Data, Empty, Loading, Error), then the pinned modals
 * and drawers in pin order. A declared state's id is its value (the editor's row id) when that is a valid id. At most
 * `MAX_FRAME_STATES`; a repeated id keeps its first state. A pinned state whose base state is gone stays, marked
 * `reachable: false` with `reason: "missing-base"`, so the editor shows "Couldn't reach this state" with Re-record.
 */
export function frameStatesFromFixtures(input: FrameStatesInput): FrameStates {
  const found: FrameState[] = [];
  const files = new Set((input.files ?? []).map((f) => f.name));
  for (const file of input.files ?? []) {
    const kind = LOADING_NAME.test(file.name) ? "loading" : fixturesStateKind(file.fixtures);
    found.push({ id: file.name, name: stateName(file.name, kind), kind, source: { from: "fixtures", name: file.name } });
  }
  const declared = input.declared;
  for (const value of declared ? declared.values : []) {
    if (!declared) continue;
    const kind = declaredKind(value);
    const id = STATE_ID.test(value)
      ? value
      : value
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-")
          .replace(/^[^a-z0-9]+/, "")
          .slice(0, 64);
    if (!id) continue;
    found.push({ id, name: stateName(value, kind), kind, source: { from: "declared", query: declared.query, value } });
  }
  if (input.held) {
    found.push({ id: "loading", name: "Loading", kind: "loading", source: { from: "held", mode: "loading" } });
    found.push({ id: "request-error", name: "Request error", kind: "error", source: { from: "held", mode: "error" } });
    for (const mode of input.statuses ?? [])
      found.push({ id: mode, name: mode === "not-found" ? "Not found" : "No access", kind: "error", source: { from: "held", mode } });
  }
  for (const s of input.saved ?? []) {
    if (!STATE_ID.test(s.id)) continue;
    const kind = declaredKind(s.id);
    found.push({ id: s.id, name: stateName(s.label || s.id, kind), kind, source: { from: "fixtures", name: s.id } });
  }
  // `default` leads its kind; otherwise the order files and values came in.
  found.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || Number(b.id === "default") - Number(a.id === "default"));
  const states: FrameState[] = [];
  // The live app is Data unless a fixtures file is (a declared, held or saved state never stands in for it).
  if (!found.some((s) => s.kind === "data" && s.source.from === "fixtures" && files.has(s.id)))
    states.push({ id: "live", name: "Normal", kind: "data", source: { from: "live" } });
  for (const s of [...found, ...(input.pinned ?? [])]) {
    if (states.length === MAX_FRAME_STATES || states.some((x) => x.id === s.id)) continue;
    if (s.source.from === "pinned") {
      const base = s.source.base;
      if (!states.some((x) => x.id === base && !isPinnedStateKind(x.kind))) {
        const { step: _step, ...rest } = s;
        states.push({ ...rest, reachable: false, reason: "missing-base" });
        continue;
      }
    }
    states.push(s);
  }
  const current = input.current && states.some((s) => s.id === input.current) ? input.current : (states[0] as FrameState).id;
  return { frameId: input.frameId, route: input.route, states, current };
}
