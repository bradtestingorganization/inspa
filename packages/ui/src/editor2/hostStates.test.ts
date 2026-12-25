import type { FrameFacts } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { WorkspaceDoc } from "../canvasModel.js";
import { declaredIn, oneByOne, pageReportOf, pinsOf, srcFor, statesChangedOf, thumbsOf, withDataState, withStates } from "./hostStates.js";

const ws = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800, dataState: "error" },
  ],
} as unknown as WorkspaceDoc;

const facts = (kind: FrameFacts["kind"]): FrameFacts => ({ states: [], current: null, viewport: 1280, theme: "system", status: { kind: "live" }, kind });

describe("hostStates (FR-3)", () => {
  it("saves a screen's data state, and the live data takes the field away", () => {
    expect(withDataState(ws, "s1", "empty")!.screens[0]).toMatchObject({ id: "s1", dataState: "empty" });
    expect(withDataState(ws, "s2", "")!.screens[1]).not.toHaveProperty("dataState");
    // The neighbour is untouched.
    expect(withDataState(ws, "s1", "empty")!.screens[1]).toBe(ws.screens[1]);
    expect(withDataState(ws, "nope", "empty")).toBeNull();
  });

  it("asks for one page's states at a time, and goes on after one that fails", async () => {
    const inTurn = oneByOne();
    let busy = 0;
    let most = 0;
    const done: number[] = [];
    const ask = (n: number) =>
      inTurn(async () => {
        most = Math.max(most, ++busy);
        await new Promise((r) => setTimeout(r, 2));
        busy--;
        if (n === 1) throw new Error("no answer");
        done.push(n);
      });
    await Promise.all([0, 1, 2, 3].map(ask));
    expect(most).toBe(1);
    expect(done).toEqual([0, 2, 3]);
  });

  it("points a frame at a route on the origin it loads from", () => {
    expect(srcFor("http://127.0.0.1:5173/invoices", "/invoices?state=empty")).toBe("http://127.0.0.1:5173/invoices?state=empty");
    expect(srcFor(null, "/x")).toBeNull();
  });

  it("lists the app's states on route frames only, keeping unchanged frames' objects", () => {
    const frames = { s1: facts("route"), d1: facts("draft") };
    const out = withStates(frames, { query: "state", values: ["empty", "error"] });
    expect(out.s1!.states.map((s) => s.id)).toEqual(["", "empty", "error", "loading", "request-error"]);
    expect(out.d1).toBe(frames.d1);
    expect(withStates(out, { query: "state", values: ["empty", "error"] }).s1).toBe(out.s1);
  });

  it("marks the states pending until the app's declaration is known, so the chip's count never jumps (#1450)", () => {
    const frames = { s1: facts("route"), d1: facts("draft") };
    const early = withStates(frames, null, {}, [], true);
    expect(early.s1!.states.map((s) => s.id)).toEqual(["", "loading", "request-error"]);
    expect(early.s1!.statesPending).toBe(true);
    expect(early.d1).toBe(frames.d1);
    expect(withStates(early, null, {}, [], true).s1).toBe(early.s1);
    // Known: the full list, and the mark is gone (not `false`), even when the list didn't change (an app with none).
    const ready = withStates(early, { query: "state", values: ["empty", "error"] });
    expect(ready.s1!.states).toHaveLength(5);
    expect("statesPending" in ready.s1!).toBe(false);
    const none = withStates(early, null);
    expect(none.s1).not.toBe(early.s1);
    expect("statesPending" in none.s1!).toBe(false);
  });

  it("knows what the app declares from the daemon when every page is a picture", () => {
    const state = (value: string) => ({ id: value, name: value, source: { from: "declared", query: "state", value } });
    expect(declaredIn({ states: [{ id: "live", source: { from: "live" } }, state("empty"), state("error")] })).toEqual({
      query: "state",
      values: ["empty", "error"],
    });
    expect(declaredIn({ states: [{ id: "live", source: { from: "live" } }] })).toBeNull();
    expect(declaredIn(null)).toBeNull();
  });

  it("lists a screen's pinned states after its fixtures, from its pinned frames (FR-3, FR-10)", () => {
    const recipe = { version: 1, steps: [] };
    const doc = [
      { id: "s1", name: "Invoices", route: "/invoices" },
      { id: "s1~state-empty", name: "Empty", route: "/invoices", stateOf: "s1" },
      { id: "s1~pin-pin-new-ab12cd", name: "Invoices · New invoice", route: "/invoices", stateOf: "s1", recipe },
      { id: "s2", name: "Customers", route: "/customers" },
    ];
    const pins = pinsOf(doc);
    expect(pins).toEqual({ s1: [{ id: "pin-new-ab12cd", label: "Invoices · New invoice", route: "/invoices", recipe }] });
    const frames = { s1: facts("route"), s2: facts("route"), "s1~pin-pin-new-ab12cd": facts("pinned") };
    const out = withStates(frames, { query: "state", values: ["empty"] }, pins);
    expect(out.s1!.states.map((s) => [s.id, s.kind])).toEqual([
      ["", "fixture"],
      ["empty", "fixture"],
      ["loading", "fixture"],
      ["request-error", "fixture"],
      ["pin-new-ab12cd", "pinned"],
    ]);
    // No thumbnail is made up for it (engine #440): the menu shows it loading.
    expect(out.s1!.states.at(-1)).not.toHaveProperty("thumbnail");
    // Its neighbour has no pins; the pinned frame lists none of its own.
    expect(out.s2!.states.some((s) => s.kind === "pinned")).toBe(false);
    expect(out["s1~pin-pin-new-ab12cd"]).toBe(frames["s1~pin-pin-new-ab12cd"]);
    // Unchanged pins keep the object; a removed pin drops its row.
    expect(withStates(out, { query: "state", values: ["empty"] }, pins).s1).toBe(out.s1);
    expect(withStates(out, { query: "state", values: ["empty"] }, {}).s1!.states.some((s) => s.kind === "pinned")).toBe(false);
  });

  it("puts each of the daemon's pictures on the row with its id, the live one on Normal, and makes none up (#1456, #1873)", () => {
    const pic = (id: string) => `/api/frames/s1/states/${id}/thumb.png?v=1`;
    const live = pic("live");
    const pin = pic("pin-new-ab12cd");
    const report = {
      frameId: "s1",
      route: "/invoices",
      current: "live",
      states: [
        { id: "live", name: "Normal", kind: "data", source: { from: "live" }, thumbnail: live },
        // The app's `?state=` value and a held request, pictured on the route the editor's row loads (#1873).
        { id: "empty", name: "Empty", kind: "empty", source: { from: "declared", value: "empty" }, thumbnail: pic("empty") },
        { id: "loading", name: "Loading", kind: "loading", source: { from: "held" }, thumbnail: pic("loading") },
        // Listed but not pictured yet: no picture.
        { id: "request-error", name: "Request error", kind: "error", source: { from: "held" } },
        // A DA-7 fixtures state, pictured on `__inspa_state=<id>`.
        { id: "signed-out", name: "Signed out", kind: "auth", source: { from: "fixtures", name: "signed-out" }, thumbnail: pic("signed-out") },
        { id: "pin-new-ab12cd", name: "New", kind: "modal", source: { from: "pinned" }, thumbnail: pin },
        { id: "pin-other-00aa11", name: "Other", kind: "modal", source: { from: "pinned" } },
      ],
    };
    const pics = thumbsOf(report);
    expect(pics).toEqual({ "": live, empty: pic("empty"), loading: pic("loading"), "signed-out": pic("signed-out"), "pin-new-ab12cd": pin });
    expect(thumbsOf(null)).toEqual({});
    expect(thumbsOf({ states: "nope" })).toEqual({});
    // Only the daemon's own picture URLs are taken.
    expect(thumbsOf({ states: [{ id: "live", source: { from: "live" }, thumbnail: "https://elsewhere/x.png" }] })).toEqual({});
    expect(thumbsOf({ states: [{ id: "empty", source: { from: "declared" }, thumbnail: "https://elsewhere/x.png" }] })).toEqual({});
    expect(
      thumbsOf({
        states: [
          { id: 3, thumbnail: live },
          { id: "error", thumbnail: 7 },
        ],
      }),
    ).toEqual({});

    const recipe = { version: 1, steps: [] };
    const pins = pinsOf([{ id: "s1~pin-pin-new-ab12cd", name: "New", route: "/invoices", stateOf: "s1", recipe }]);
    const frames = { s1: facts("route"), s2: facts("route") };
    const decl = { query: "state", values: ["empty"] };
    const page = pageReportOf(report);
    const out = withStates(frames, decl, pins, [], false, { s1: page });
    const row = (id: string) => out.s1!.states.find((s) => s.id === id);
    expect(row("")!.thumbnail).toBe(live);
    expect(row("pin-new-ab12cd")!.thumbnail).toBe(pin);
    expect(row("empty")!.thumbnail).toBe(pic("empty"));
    expect(row("loading")!.thumbnail).toBe(pic("loading"));
    // A state the daemon hasn't pictured keeps the loading fill: no picture is made up for it.
    expect(row("request-error")).not.toHaveProperty("thumbnail");
    // A picture for a state the frame doesn't list lands on no row.
    expect(out.s1!.states.some((s) => s.id === "signed-out")).toBe(false);
    expect(out.s2!.states.some((s) => s.thumbnail)).toBe(false);
    // The same pictures keep the object; a new picture is a new one.
    expect(withStates(out, decl, pins, [], false, { s1: page }).s1).toBe(out.s1);
    const newer = withStates(out, decl, pins, [], false, { s1: { ...page, thumbs: { ...pics, "": "/api/frames/s1/states/live/thumb.png?v=2" } } });
    expect(newer.s1).not.toBe(out.s1);
    expect(newer.s2).toBe(out.s2);
  });

  it("lists only the states the daemon says a page has, and marks the ones it has no look for", () => {
    const state = (id: string, name: string, more = {}) => ({ id, name, kind: "data", source: { from: id === "live" ? "live" : "held" }, ...more });
    const page = pageReportOf({
      loads: true,
      states: [
        state("live", "Normal"),
        state("loading", "Loading", { missing: "normal" }),
        state("not-found", "Not found"),
        state("sample-is-status-overdue", "Overdue"),
      ],
    });
    const sample = [
      { id: "sample-empty", label: "Empty" },
      { id: "sample-lots", label: "Lots of data" },
    ];
    const frames = { s1: facts("route"), s2: { ...facts("route"), current: "request-error" } };
    const out = withStates(frames, null, {}, sample, false, { s1: page, s2: pageReportOf({ loads: false, states: [state("live", "Normal")] }) });
    expect(out.s1!.states.map((s) => [s.label, s.missing])).toEqual([
      ["Normal", undefined],
      ["Loading", "normal"],
      ["Not found", undefined],
      ["Overdue", undefined],
    ]);
    // A page that loads nothing has only its normal look, and the one it is showing.
    expect(out.s2!.states.map((s) => s.id)).toEqual(["", "request-error"]);
    expect(out.s2!.loads).toBe(false);
    // Until the pictures are in, no count.
    expect(withStates(frames, null, {}, sample, false, { s1: { ...page, pending: true } }).s1!.statesPending).toBe(true);
  });

  it("reads frames.states.changed off the event socket and ignores every other frame", () => {
    const report = { frameId: "s1", states: [] };
    expect(statesChangedOf(JSON.stringify({ kind: "event", seq: 3, at: "now", event: { type: "frames.states.changed", frameId: "s1", report } }))).toEqual({
      frameId: "s1",
      report,
    });
    expect(statesChangedOf(JSON.stringify({ kind: "hello", boot: "b", seq: 0 }))).toBeNull();
    expect(statesChangedOf(JSON.stringify({ kind: "event", seq: 4, at: "now", event: { type: "step.added" } }))).toBeNull();
    expect(statesChangedOf("not json")).toBeNull();
    expect(statesChangedOf(new ArrayBuffer(2))).toBeNull();
  });
});
