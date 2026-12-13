import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseIntent, ScreenshotsUnavailableError, type ScreenshotRequest, type Screenshotter } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  afterPrototypeRun,
  blankDraftLibrary,
  DRAFT_IMPORT_SENTENCE,
  draftImportWarning,
  nameFromPrompt,
  parseBlankPlacements,
  parseMakePage,
  prototypeImportWarning,
  queuePrototypeShot,
  recordPrototypeAsk,
  WIREFRAME_IMPORT,
  WIREFRAME_KIT,
  wireframeKitOptIn,
} from "./prototypes.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-proto-shots-"));
  mkdirSync(path.join(root, "inspa/drafts/pricing"), { recursive: true });
  writeFileSync(path.join(root, "inspa/drafts/pricing/A.tsx"), "export default function P() { return null; }\n");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("nameFromPrompt (#1604)", () => {
  it("takes the first words and never ends on one that leaves the name hanging", () => {
    expect(nameFromPrompt("a pricing page for a tea shop")).toBe("a pricing page");
    expect(nameFromPrompt("  A habit   tracker with a daily view")).toBe("A habit tracker");
    expect(nameFromPrompt("Settings page for billing and plans")).toBe("Settings page for billing");
    expect(nameFromPrompt("the")).toBe("the");
    expect(nameFromPrompt("   ")).toBe("New screen");
  });
});

describe("queuePrototypeShot (#305)", () => {
  it("shoots the prototype's take from its hidden route into shots/A.png, in the background", async () => {
    const calls: ScreenshotRequest[] = [];
    const shoot: Screenshotter = async (requests) => {
      calls.push(...requests);
      for (const r of requests) writeFileSync(r.pageFile, PNG);
      return requests.map((r) => r.pageFile);
    };
    const queue = queuePrototypeShot(root, "pricing", "http://127.0.0.1:5173/", shoot);
    expect(calls).toHaveLength(0);
    await queue.idle();
    expect(calls.map((c) => c.url)).toEqual(["http://127.0.0.1:5173/__inspa/proto/pricing"]);
    expect(readFileSync(path.join(root, "inspa/drafts/pricing/shots/A.png"))).toEqual(PNG);
  });

  it("without a screenshot browser, the draft stays and nothing throws", async () => {
    const unavailable: Screenshotter = async () => {
      throw new ScreenshotsUnavailableError("no browser");
    };
    await expect(queuePrototypeShot(root, "pricing", "http://127.0.0.1:5173", unavailable).idle()).resolves.toBeUndefined();
    expect(existsSync(path.join(root, "inspa/drafts/pricing/A.tsx"))).toBe(true);
    expect(existsSync(path.join(root, "inspa/drafts/pricing/shots/A.png"))).toBe(false);
  });

  it("ignores a slug that isn't a draft name", async () => {
    let called = false;
    await queuePrototypeShot(root, "../x", "http://127.0.0.1:5173", async () => {
      called = true;
      return [];
    }).idle();
    expect(called).toBe(false);
  });
});

describe("afterPrototypeRun (#305)", () => {
  const recorder = () => {
    const calls: ScreenshotRequest[] = [];
    const shoot: Screenshotter = async (requests) => {
      calls.push(...requests);
      for (const r of requests) writeFileSync(r.pageFile, PNG);
      return requests.map((r) => r.pageFile);
    };
    return { calls, shoot };
  };

  it("a finished run on a server that takes shots writes shots/A.png from the app URL", async () => {
    const { calls, shoot } = recorder();
    const queue = afterPrototypeRun(root, "pricing", "done", { url: "http://127.0.0.1:5173", screenshot: shoot });
    expect(queue).toBeDefined();
    await queue!.idle();
    expect(calls.map((c) => c.url)).toEqual(["http://127.0.0.1:5173/__inspa/proto/pricing"]);
    expect(readFileSync(path.join(root, "inspa/drafts/pricing/shots/A.png"))).toEqual(PNG);
  });

  it("a more-takes run shoots each new take from its own ?take= page (#138)", async () => {
    for (const l of ["B", "C"]) writeFileSync(path.join(root, `inspa/drafts/pricing/${l}.tsx`), "export default () => null;\n");
    const { calls, shoot } = recorder();
    const queue = afterPrototypeRun(
      root,
      "pricing",
      "done",
      { url: "http://127.0.0.1:5173/", screenshot: shoot },
      { prompt: "Pricing page", by: "T", takes: ["B", "C"] },
    );
    await queue!.idle();
    expect(calls.map((c) => c.url)).toEqual(["http://127.0.0.1:5173/__inspa/proto/pricing?take=B", "http://127.0.0.1:5173/__inspa/proto/pricing?take=C"]);
    expect(existsSync(path.join(root, "inspa/drafts/pricing/shots/B.png"))).toBe(true);
    expect(existsSync(path.join(root, "inspa/drafts/pricing/shots/A.png"))).toBe(false);
  });

  it("a failed, stopped or unfinished run, or a server without shots, queues nothing", () => {
    const { calls, shoot } = recorder();
    for (const status of ["error", "stopped", "running", undefined]) {
      expect(afterPrototypeRun(root, "pricing", status, { url: "http://127.0.0.1:5173", screenshot: shoot })).toBeUndefined();
    }
    expect(afterPrototypeRun(root, "pricing", "done", undefined)).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(existsSync(path.join(root, "inspa/drafts/pricing/shots"))).toBe(false);
  });

  it("without a screenshot browser, the run's draft stays and nothing throws", async () => {
    const unavailable: Screenshotter = async () => {
      throw new ScreenshotsUnavailableError("no browser");
    };
    await expect(afterPrototypeRun(root, "pricing", "done", { url: "http://127.0.0.1:5173", screenshot: unavailable })!.idle()).resolves.toBeUndefined();
    expect(existsSync(path.join(root, "inspa/drafts/pricing/A.tsx"))).toBe(true);
    expect(existsSync(path.join(root, "inspa/drafts/pricing/shots/A.png"))).toBe(false);
  });
});

describe("draftImportWarning: the on-write draft import check (#392)", () => {
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  beforeEach(() => {
    put("package.json", JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" } }));
    put("src/components/Button.tsx", "export function Button() { return null; }\n");
    put("src/App.tsx", 'import { Button } from "./components/Button";\nexport const App = Button;\n');
  });

  it("a clean take gives no warning", () => {
    put("inspa/drafts/pricing/A.tsx", 'import { useState } from "react";\nimport { Button } from "../../../src/components/Button";\nexport default Button;\n');
    expect(draftImportWarning(root, "pricing")).toBeUndefined();
    expect(prototypeImportWarning(root, "pricing", "done")).toBeUndefined();
  });

  it("a take importing a package the app doesn't declare gives a warning: file:line specifier and the rule; Simple has no path", () => {
    put("inspa/drafts/pricing/A.tsx", 'import { useState } from "react";\nimport pad from "left-pad";\nexport default pad;\n');
    const w = draftImportWarning(root, "pricing");
    expect(w?.findings).toEqual([{ file: "inspa/drafts/pricing/A.tsx", line: 2, specifier: "left-pad", rule: "draft-imports-outside" }]);
    expect(w?.lines).toEqual([
      "inspa/drafts/pricing/A.tsx:2 left-pad (draft-imports-outside: a draft imports only what the app could: its own files and declared packages)",
    ]);
    expect(w?.sentence).toBe(DRAFT_IMPORT_SENTENCE.outside);
    expect(w?.sentence).not.toMatch(/\/|\.tsx|left-pad/);
  });

  it("src/App.tsx importing the draft gives a warning", () => {
    put("src/App.tsx", 'import { Button } from "./components/Button";\nimport A from "../inspa/drafts/pricing/A";\nexport const App = A ?? Button;\n');
    const w = draftImportWarning(root, "pricing");
    expect(w?.findings).toEqual([{ file: "src/App.tsx", line: 2, specifier: "../inspa/drafts/pricing/A", rule: "app-imports-draft" }]);
    expect(w?.sentence).toBe(DRAFT_IMPORT_SENTENCE.appImports);
  });

  it("both rules at once: one sentence for both", () => {
    put("inspa/drafts/pricing/A.tsx", 'import pad from "left-pad";\nexport default pad;\n');
    put("src/App.tsx", 'import A from "../inspa/drafts/pricing/A";\nexport const App = A;\n');
    const w = draftImportWarning(root, "pricing");
    expect(w?.findings.map((f) => f.rule)).toEqual(["draft-imports-outside", "app-imports-draft"]);
    expect(w?.sentence).toBe(DRAFT_IMPORT_SENTENCE.both);
  });

  it("only the written draft: another draft's findings, and the app's imports of it, are not this draft's", () => {
    put("inspa/drafts/welcome/A.tsx", 'import pad from "left-pad";\nexport default pad;\n');
    put("src/App.tsx", 'import W from "../inspa/drafts/welcome/A";\nexport const App = W;\n');
    expect(draftImportWarning(root, "pricing")).toBeUndefined();
    expect(draftImportWarning(root, "welcome")?.findings.map((f) => f.file)).toEqual(["inspa/drafts/welcome/A.tsx", "src/App.tsx"]);
  });

  it("a new screen's run: only a finished run with a draft-name slug is checked", () => {
    put("inspa/drafts/pricing/A.tsx", 'import pad from "left-pad";\nexport default pad;\n');
    expect(prototypeImportWarning(root, "pricing", "done")?.findings).toHaveLength(1);
    for (const status of ["error", "stopped", "running", undefined]) expect(prototypeImportWarning(root, "pricing", status)).toBeUndefined();
    expect(prototypeImportWarning(root, "../x", "done")).toBeUndefined();
  });
});

describe("+ New screen writes the draft's intent.md (#564)", () => {
  const intent = () => readFileSync(path.join(root, "inspa/drafts/pricing/intent.md"), "utf8");

  it("records the typed prompt as ## Asked, take A, by, and the sketch as a reference", () => {
    const r = recordPrototypeAsk(root, "pricing", {
      prompt: "A pricing page with three tiers",
      by: "Maya, with Claude Code",
      sketch: ".inspa/sketches/pricing.png",
    });
    expect(r?.status).toBe("draft");
    const text = intent();
    expect(text).toMatch(/^status: draft$/m);
    expect(text).toMatch(/^by: Maya, with Claude Code$/m);
    expect(text).toMatch(/^references: \[\.inspa\/sketches\/pricing\.png\]$/m);
    const back = parseIntent(text);
    expect(back.asked).toBe("A pricing page with three tiers");
    expect(back.takes).toEqual([{ letter: "A", summary: "A pricing page with three tiers" }]);
    expect(back.references).toEqual([".inspa/sketches/pricing.png"]);
  });

  it("by comes from git's user name and the agent when no one is given", () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["config", "user.name", "Maya"], { cwd: root });
    const r = recordPrototypeAsk(root, "pricing", { prompt: "Pricing", agent: "Claude Code" });
    expect(r?.by).toBe("Maya, with Claude Code");
    expect(r?.references).toEqual([]);
  });

  it("afterPrototypeRun records the ask (even when no shot is taken); a missing draft folder records nothing", () => {
    expect(afterPrototypeRun(root, "pricing", "error", undefined, { prompt: "Pricing page", by: "T" })).toBeUndefined();
    expect(parseIntent(intent()).asked).toBe("Pricing page");
    afterPrototypeRun(root, "gone", "done", undefined, { prompt: "Nothing", by: "T" });
    expect(existsSync(path.join(root, "inspa/drafts/gone"))).toBe(false);
  });

  it("an intent.md that can't be written leaves the draft as it was and does not throw", () => {
    mkdirSync(path.join(root, "inspa/drafts/pricing/intent.md"));
    expect(recordPrototypeAsk(root, "pricing", { prompt: "Pricing", by: "T" })).toBeUndefined();
    expect(readFileSync(path.join(root, "inspa/drafts/pricing/A.tsx"), "utf8")).toContain("export default function P()");
    expect(recordPrototypeAsk(root, "../x", { prompt: "Pricing" })).toBeUndefined();
    expect(recordPrototypeAsk(root, "pricing", { prompt: " " })).toBeUndefined();
  });
});

describe("the wireframe kit in blank drafts (#639, master doc › Decisions › Wireframe kit)", () => {
  const ledgerly = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));
  const wf = (component: string, x: number) => ({ id: component, component, importPath: WIREFRAME_IMPORT, x, y: 0, width: 96, height: 32 });

  it("lists the kit's export names, in the kit manifest's order", async () => {
    const { WIREFRAME_COMPONENTS } = await import("@inspa/kit/wireframe");
    expect(WIREFRAME_KIT).toEqual(WIREFRAME_COMPONENTS.map((c) => ({ id: c.id, name: c.name })));
  });

  it("a draft with no repo library takes WF-* placements, each from @inspa/kit/wireframe", () => {
    const library = blankDraftLibrary(root);
    expect(library.map((c) => c.id)).toEqual(WIREFRAME_KIT.map((c) => c.id));
    expect(library.every((c) => c.file === "@inspa/kit/wireframe")).toBe(true);
    const placements = [wf("WFNav", 0), wf("WFInput", 120), wf("WFButton", 240)];
    expect(parseBlankPlacements({ placements }, library)).toEqual(placements);
    // A kit name from anywhere else, or a name the kit doesn't have, is still not in the library.
    expect(() => parseBlankPlacements({ placements: [{ ...wf("WFBox", 0), importPath: "src/WFBox.tsx" }] }, library)).toThrow(/not a component/);
    expect(() => parseBlankPlacements({ placements: [wf("WFNope", 0)] }, library)).toThrow(/not a component/);
  });

  it("a project with its own library refuses WF-* placements unless inspa.config.json opts in", () => {
    const own = blankDraftLibrary(ledgerly);
    expect(own.some((c) => c.file === WIREFRAME_IMPORT)).toBe(false);
    expect(() => parseBlankPlacements({ placements: [wf("WFBox", 0)] }, own)).toThrow(/Placement 1 is not a component in this project's library/);

    mkdirSync(path.join(root, "src/components"), { recursive: true });
    writeFileSync(
      path.join(root, "src/components/Button.tsx"),
      "export function Button(props: { children?: string }) {\n  return <button>{props.children}</button>;\n}\n",
    );
    expect(blankDraftLibrary(root).map((c) => c.name)).toEqual(["Button"]);
    expect(wireframeKitOptIn(root)).toBe(false);
    writeFileSync(path.join(root, "inspa.config.json"), JSON.stringify({ wireframeKit: true }));
    expect(wireframeKitOptIn(root)).toBe(true);
    const both = blankDraftLibrary(root);
    expect(both.map((c) => c.name)).toEqual(["Button", ...WIREFRAME_KIT.map((c) => c.name)]);
    expect(parseBlankPlacements({ placements: [wf("WFBox", 0)] }, both)).toHaveLength(1);
    writeFileSync(path.join(root, "inspa.config.json"), "{ not json");
    expect(wireframeKitOptIn(root)).toBe(false);
  });
});

describe("parseMakePage (SR-6, #1462)", () => {
  it("passes existing through and needs the route with it", () => {
    expect(parseMakePage({ name: "Settings", route: "/settings", existing: true })).toEqual({ name: "Settings", route: "/settings", existing: true });
    expect(parseMakePage({ name: "Pricing", existing: false })).toEqual({ name: "Pricing" });
    expect(() => parseMakePage({ name: "Settings", existing: true })).toThrow(expect.objectContaining({ status: 400, reason: "invalid" }));
    expect(() => parseMakePage({ route: "/settings", existing: "yes" })).toThrow(expect.objectContaining({ status: 400, reason: "invalid-request" }));
  });
});
