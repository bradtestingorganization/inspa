// The protocol barrel (#960): `overlay/protocol.ts` re-exports the feature files
// under `overlay/protocol/`, and the message unions are unchanged by the split.
import { describe, expect, expectTypeOf, it } from "vitest";
import * as constants from "@inspa/protocol/overlay/constants";
import * as barrel from "../src/protocol.js";
import {
  isInspaMessage,
  modeOf,
  PROTOCOL_VERSION,
  type A11yMessage,
  type HelloMessage,
  type InspaMessage,
  type OverlayToUiMessage,
  type ReadyMessage,
  type SelectMessage,
  type StylePreviewMessage,
  type TokenUsageResultMessage,
  type TreeMessage,
  type UiToOverlayMessage,
} from "../src/protocol.js";
import * as core from "../src/protocol/core.js";
import * as states from "../src/protocol/states.js";
import * as audit from "../src/protocol/audit.js";
import * as tokens from "../src/protocol/tokens.js";

/** Every `type` the protocol had before the split. */
type KnownType =
  | "inspa:a11y"
  | "inspa:audit"
  | "inspa:clear"
  | "inspa:clear-order"
  | "inspa:click"
  | "inspa:computed-style"
  | "inspa:deselect"
  | "inspa:discard-preview"
  | "inspa:edit-details"
  | "inspa:edits"
  | "inspa:eyedropper"
  | "inspa:eyedropper-sample"
  | "inspa:file-drag"
  | "inspa:file-drop"
  | "inspa:focus-order"
  | "inspa:force-state"
  | "inspa:force-theme"
  | "inspa:get-a11y"
  | "inspa:get-audit"
  | "inspa:get-tree"
  | "inspa:get-view"
  | "inspa:goto"
  | "inspa:grid"
  | "inspa:hello"
  | "inspa:highlight"
  | "inspa:hover"
  | "inspa:hover-node"
  | "inspa:insert-begin"
  | "inspa:insert-cancel"
  | "inspa:insert-drop"
  | "inspa:inspect"
  | "inspa:key"
  | "inspa:mark-edits"
  | "inspa:measure"
  | "inspa:mode"
  | "inspa:move-selection"
  | "inspa:navigate"
  | "inspa:note-markers"
  | "inspa:page-srcs"
  | "inspa:pin"
  | "inspa:present"
  | "inspa:ready"
  | "inspa:reorder-preview"
  | "inspa:reorder-room"
  | "inspa:request-hold"
  | "inspa:requests"
  | "inspa:route"
  | "inspa:route-go"
  | "inspa:select"
  | "inspa:select-matching"
  | "inspa:select-missing"
  | "inspa:select-node"
  | "inspa:select-src"
  | "inspa:selection-colours"
  | "inspa:selection-colours-result"
  | "inspa:selection-lost"
  | "inspa:stress"
  | "inspa:stress-result"
  | "inspa:stress-select"
  | "inspa:style-preview"
  | "inspa:styles"
  | "inspa:text-ask"
  | "inspa:text-begin"
  | "inspa:text-cancel"
  | "inspa:text-commit"
  | "inspa:text-request"
  | "inspa:text-revert"
  | "inspa:themes"
  | "inspa:token-preview"
  | "inspa:token-usage"
  | "inspa:token-usage-result"
  | "inspa:tree"
  | "inspa:view"
  | "inspa:watch-view";

describe("overlay protocol barrel (#960)", () => {
  it("keeps the message unions unchanged", () => {
    expectTypeOf<InspaMessage["type"]>().toEqualTypeOf<KnownType>();
    expectTypeOf<InspaMessage>().toEqualTypeOf<OverlayToUiMessage | UiToOverlayMessage>();
    expectTypeOf<ReadyMessage>().toMatchTypeOf<OverlayToUiMessage>();
    expectTypeOf<SelectMessage>().toMatchTypeOf<OverlayToUiMessage>();
    expectTypeOf<TreeMessage>().toMatchTypeOf<OverlayToUiMessage>();
    expectTypeOf<A11yMessage>().toMatchTypeOf<OverlayToUiMessage>();
    expectTypeOf<TokenUsageResultMessage>().toMatchTypeOf<OverlayToUiMessage>();
    expectTypeOf<HelloMessage>().toMatchTypeOf<UiToOverlayMessage>();
    expectTypeOf<StylePreviewMessage>().toMatchTypeOf<UiToOverlayMessage>();
    expectTypeOf<StylePreviewMessage>().toMatchTypeOf<OverlayToUiMessage>();
  });

  it("re-exports every runtime value of the feature files", () => {
    for (const mod of [core, states, audit, tokens]) {
      for (const [name, value] of Object.entries(mod)) {
        expect((barrel as Record<string, unknown>)[name], name).toBe(value);
      }
    }
    expect(barrel.PROTOCOL_VERSION).toBe(1);
  });

  it("re-exports @inspa/protocol's own constants, not copies (#51)", () => {
    const names = Object.keys(constants);
    expect(names.length).toBe(12);
    for (const name of names) {
      expect((barrel as Record<string, unknown>)[name], name).toBe((constants as Record<string, unknown>)[name]);
    }
  });

  it("keeps isInspaMessage and modeOf working", () => {
    expect(isInspaMessage({ type: "inspa:hello", version: PROTOCOL_VERSION })).toBe(true);
    expect(isInspaMessage({ type: "other", version: PROTOCOL_VERSION })).toBe(false);
    expect(modeOf({ on: true })).toBe("edit");
    expect(modeOf({ on: true, mode: "design" })).toBe("design");
  });
});
