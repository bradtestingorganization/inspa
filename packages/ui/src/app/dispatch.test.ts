import { describe, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION } from "../protocol.js";
import { collectSlices, dispatchMessage, frameReadyHandlers, mergeSlices, runShortcutHandler, type MessageFrom, type MessageHandlers, type ShortcutHandlers } from "./dispatch.js";

const FROM: MessageFrom = { source: null, idx: -1, wins: [], fromActive: true, sender: null };

describe("mergeSlices", () => {
  it("merges slices with different keys into one object", () => {
    const merged = mergeSlices("shortcut", { undo: () => true }, { redo: () => false }, {});
    expect(Object.keys(merged)).toEqual(["undo", "redo"]);
    expect(merged.undo()).toBe(true);
    expect(merged.redo()).toBe(false);
  });

  it("throws when two slices own the same key, naming it", () => {
    const a: ShortcutHandlers = { undo: () => true };
    const b: ShortcutHandlers = { undo: () => true };
    // Widened types hide the clash from the type checker; the run-time check still catches it.
    expect(() => mergeSlices("shortcut", a as { undo: () => boolean }, b as { redo: () => boolean })).toThrow('Two feature slices both have the shortcut "undo"');
  });

  it("makes a duplicate key a type error when the slices keep their keys", () => {
    const one = { "inspa:tree": () => {} } satisfies MessageHandlers;
    const two = { "inspa:tree": () => {} } satisfies MessageHandlers;
    // @ts-expect-error both slices handle inspa:tree
    expect(() => mergeSlices("message", one, two)).toThrow('Two feature slices both have the message "inspa:tree"');
  });

  it("keeps a key whose value is undefined as owned", () => {
    expect(() => mergeSlices("command field", { a: undefined } as { a: undefined }, { a: 1 } as unknown as { b: number })).toThrow('"a"');
  });
});

describe("collectSlices", () => {
  const notes = {
    onMessage: { "inspa:page-srcs": () => {} } satisfies MessageHandlers,
    shortcuts: { note: () => true } satisfies ShortcutHandlers,
    commands: { notesEnabled: true },
  };
  const pages = { onMessage: { "inspa:route": () => {} } satisfies MessageHandlers, commands: { canBack: false } };
  const quiet = { onFrameReady: () => {} };

  it("merges one kind of slice from the features that have it", () => {
    const features = [notes, pages, quiet];
    expect(Object.keys(collectSlices(features, "onMessage", "message"))).toEqual(["inspa:page-srcs", "inspa:route"]);
    expect(Object.keys(collectSlices(features, "shortcuts", "shortcut"))).toEqual(["note"]);
    const commands: { notesEnabled: boolean; canBack: boolean } = collectSlices(features, "commands", "palette context field");
    expect(commands).toEqual({ notesEnabled: true, canBack: false });
    expect(collectSlices(features, "onAnyFrameMessage", "any-frame message")).toEqual({});
  });

  it("throws when two features own the same message type, shortcut or palette field", () => {
    const other = {
      onMessage: { "inspa:route": () => {} } satisfies MessageHandlers,
      shortcuts: { note: () => false } satisfies ShortcutHandlers,
      commands: { canBack: true },
    };
    const features = [notes, pages, other];
    expect(() => collectSlices(features, "onMessage", "message")).toThrow('Two feature slices both have the message "inspa:route"');
    expect(() => collectSlices(features, "shortcuts", "shortcut")).toThrow('Two feature slices both have the shortcut "note"');
    expect(() => collectSlices(features, "commands", "palette context field")).toThrow('Two feature slices both have the palette context field "canBack"');
  });
});

describe("frameReadyHandlers", () => {
  it("lists the features' handlers in the features' order", () => {
    const a = () => {};
    const b = () => {};
    expect(frameReadyHandlers([{ onFrameReady: a }, { shortcuts: {} }, { onFrameReady: b }])).toEqual([a, b]);
  });
});

describe("dispatchMessage", () => {
  it("calls the handler of the message's type with the message and where it came from", () => {
    const tree = vi.fn();
    const route = vi.fn();
    const handlers: MessageHandlers = { "inspa:tree": tree, "inspa:route": route };
    const msg = { type: "inspa:route", version: PROTOCOL_VERSION, url: "http://localhost:5173/a" } as const;
    expect(dispatchMessage(handlers, msg, FROM)).toBe(true);
    expect(route).toHaveBeenCalledWith(msg, FROM);
    expect(tree).not.toHaveBeenCalled();
  });

  it("ignores a message no feature handles", () => {
    expect(dispatchMessage({}, { type: "inspa:deselect", version: PROTOCOL_VERSION }, FROM)).toBe(false);
  });
});

describe("runShortcutHandler", () => {
  it("returns what the handler returns, and false without one", () => {
    const handlers: ShortcutHandlers = { undo: () => true, redo: () => false };
    expect(runShortcutHandler(handlers, "undo")).toBe(true);
    expect(runShortcutHandler(handlers, "redo")).toBe(false);
    expect(runShortcutHandler(handlers, "palette")).toBe(false);
  });
});
