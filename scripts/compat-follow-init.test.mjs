// The follow-init check's pure parts (scripts/compat/follow-init.mjs, #1618). The check itself needs a
// fixture's install and a browser: `node scripts/compat/follow-init.mjs next-app-client --bundler turbopack`.
import { describe, expect, it } from "vitest";
import { commandsFromInit, devScript, parseArgs, peerWarnings } from "./compat/follow-init.mjs";
import { UsageError } from "./compat/run.mjs";

describe("follow-init check: do exactly what `inspa init` prints", () => {
  it("takes the install commands from under the install line, in order, as a reader would copy them", () => {
    const linked = "Updated next.config.mjs:\n  - wrapped the default export\n\nIf you haven't yet, install it:\n\n  npm install -D /checkout/packages/next\n\nThis links the folder of your Inspa checkout.\n\nThen run `npx inspa` from this folder.\n";
    expect(commandsFromInit(linked)).toEqual(["npm install -D /checkout/packages/next"]);
    const packed = "If you haven't yet, install it:\n\n  npm pack /c/packages/vite-plugin /c/packages/next\n  npm install -D ./inspa-vite-plugin-0.0.0.tgz ./inspa-next-0.0.0.tgz\n\nTwo commands, because this app runs on Turbopack.\n";
    expect(commandsFromInit(packed)).toEqual(["npm pack /c/packages/vite-plugin /c/packages/next", "npm install -D ./inspa-vite-plugin-0.0.0.tgz ./inspa-next-0.0.0.tgz"]);
    // The edits listed under "Updated ...:" are indented too, and are not commands.
    expect(commandsFromInit("Updated app/layout.tsx:\n  - added `<InspaScript />`\n")).toEqual([]);
  });

  it("writes the dev script that runs each Next version on the bundler under test", () => {
    expect(devScript("14.2.35", "turbopack")).toBe("next dev --turbo");
    expect(devScript("15.5.29", "turbopack")).toBe("next dev --turbopack");
    expect(devScript("15.5.29", "webpack")).toBe("next dev");
    expect(devScript("16.0.1", "webpack")).toBe("next dev --webpack");
  });

  it("sees npm's peer-dependency complaints and nothing else", () => {
    expect(peerWarnings("added 7 packages in 2s\n3 packages are looking for funding\n")).toEqual([]);
    expect(peerWarnings('npm error code ERESOLVE\nnpm error peerOptional @types/node@"^20.19.0 || >=22.12.0" from vite@8.3.8\n')).toHaveLength(2);
    expect(peerWarnings("npm warn ERESOLVE overriding peer dependency\n")).toHaveLength(1);
  });

  it("parses its arguments", () => {
    expect(parseArgs(["next-app-client"])).toMatchObject({ fixture: "next-app-client", bundler: "webpack" });
    expect(parseArgs(["next-app-client", "--bundler", "turbopack"]).bundler).toBe("turbopack");
    expect(() => parseArgs([])).toThrow(UsageError);
    expect(() => parseArgs(["a", "--bundler", "rollup"])).toThrow(UsageError);
  });
});
