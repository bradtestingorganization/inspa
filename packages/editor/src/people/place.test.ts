import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { frameOfNote, noteRouteOf } from "./place.js";

const APP = "http://127.0.0.1:5173";
const frame = (id: string, route: string, src: string | null, extra: Partial<Frame> = {}): Frame => ({
  id,
  name: id,
  route,
  x: 0,
  y: 0,
  w: 400,
  h: 300,
  src,
  ...extra,
});

// Three takes of one screen draft share the draft's file; each shows its own harness page (DX-3, #1197).
const takes = ["A", "B", "C"].map((l) =>
  frame(`invoices·${l}`, "inspa/drafts/invoices/A.tsx", `${APP}/__inspa/proto/invoices${l === "A" ? "" : `?take=${l}`}`),
);
const screen = frame("home", "/", `${APP}/`);
const explore = frame("explore:dense", "inspa/drafts/dense/A.tsx", `${APP}/__inspa/component?name=Dense`);
const blank = frame("bd:1", "", null, { draft: true });
const frames = [screen, ...takes, explore, blank];

describe("noteRouteOf", () => {
  it("is a screen's route", () => {
    expect(noteRouteOf(screen)).toBe("/");
  });
  it("is a draft frame's own harness page, so takes of one draft differ", () => {
    expect(takes.map(noteRouteOf)).toEqual(["/__inspa/proto/invoices", "/__inspa/proto/invoices?take=B", "/__inspa/proto/invoices?take=C"]);
    expect(noteRouteOf(explore)).toBe("/__inspa/component?name=Dense");
  });
  it("falls back to the route when the frame shows no harness page", () => {
    expect(noteRouteOf(blank)).toBe("");
    expect(noteRouteOf(frame("x", "inspa/drafts/x/A.tsx", "not a url"))).toBe("inspa/drafts/x/A.tsx");
  });
});

describe("frameOfNote", () => {
  it("brings a note on option B's element back onto B's frame, not A's", () => {
    expect(frameOfNote(frames, { route: noteRouteOf(takes[1]!) })?.id).toBe("invoices·B");
    expect(frameOfNote(frames, { route: noteRouteOf(explore) })?.id).toBe("explore:dense");
  });
  it("still finds a screen by its route, and a draft note made before by its file", () => {
    expect(frameOfNote(frames, { route: "/" })?.id).toBe("home");
    expect(frameOfNote(frames, { route: "inspa/drafts/dense/A.tsx" })?.id).toBe("explore:dense");
  });
  it("puts a note with no route on the first screen, never on a draft", () => {
    expect(frameOfNote([...takes, screen], {})?.id).toBe("home");
    expect(frameOfNote(takes, {})).toBeUndefined();
  });
  it("finds nothing for a route no frame shows", () => {
    expect(frameOfNote(frames, { route: "/gone" })).toBeUndefined();
  });
});
