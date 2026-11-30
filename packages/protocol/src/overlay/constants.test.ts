// The zod-free constants (#51): `@inspa/overlay` imports them at run time from `@inspa/protocol/overlay/constants`,
// and its one-file bundle inlines that module into every app frame. So it must import nothing, and it must be the
// one copy: the barrel and the schemas use these very arrays.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as barrel from "../index.js";
import * as constants from "./constants.js";

const source = readFileSync(fileURLToPath(new URL("./constants.ts", import.meta.url)), "utf8");
const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")) as {
  exports: Record<string, { types: string; import: string }>;
};

describe("@inspa/protocol/overlay/constants", () => {
  it("imports nothing, so the overlay's bundle carries no zod", () => {
    const { importedFiles } = ts.preProcessFile(source, true, true);
    expect(importedFiles.map((f) => f.fileName)).toEqual([]);
  });

  it("is a public entry point of the package, built from this file", () => {
    expect(manifest.exports["./overlay/constants"]).toEqual({
      types: "./dist/overlay/constants.d.ts",
      import: "./dist/overlay/constants.js",
    });
  });

  it("is what the package's main entry exports, not a copy", () => {
    const names = Object.keys(constants);
    expect(names.sort()).toEqual([
      "ARIA_STATES",
      "AUDIT_PROPERTIES",
      "FORCED_STATES",
      "FRAME_STATE_PARAM",
      "HOT_UPDATE_MESSAGE",
      "INSPECTED_PROPERTIES",
      "INTERACTION_STATES",
      "OVERLAY_MODES",
      "PROTOCOL_VERSION",
      "REQUEST_HOLD_MODES",
      "STRESS_MODES",
      "TOKEN_USAGE_PROPERTIES",
    ]);
    for (const name of names) expect((barrel as Record<string, unknown>)[name], name).toBe((constants as Record<string, unknown>)[name]);
  });

  it("is what the schemas accept", () => {
    expect(barrel.OverlayModeSchema.options).toEqual([...constants.OVERLAY_MODES]);
    expect(barrel.AuditPropertySchema.options).toEqual([...constants.AUDIT_PROPERTIES]);
    expect(barrel.StressModeSchema.options).toEqual([...constants.STRESS_MODES]);
    expect(barrel.RequestHoldModeSchema.options).toEqual([...constants.REQUEST_HOLD_MODES]);
    expect(barrel.AriaStateSchema.options).toEqual([...constants.ARIA_STATES]);
    expect(barrel.ForcedStateSchema.options).toEqual([...constants.INTERACTION_STATES, ...constants.ARIA_STATES]);
    expect(barrel.InspectedPropertySchema.options).toEqual([...constants.INSPECTED_PROPERTIES]);
    expect(barrel.TokenUsagePropertySchema.options).toEqual([...constants.TOKEN_USAGE_PROPERTIES]);
    expect(barrel.VersionSchema.safeParse(constants.PROTOCOL_VERSION).success).toBe(true);
    expect(barrel.HotUpdateMessageSchema.safeParse({ type: constants.HOT_UPDATE_MESSAGE, version: constants.PROTOCOL_VERSION }).success).toBe(true);
  });
});
