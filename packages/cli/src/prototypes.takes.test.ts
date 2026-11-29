// #138 part 3: GET /api/prototypes carries each screen draft's takes and its pick, more takes in a draft with no
// repo use the wireframe kit like take A, and a more-takes ask keeps its own sketch beside take A's.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrototypeInfoSchema } from "@inspa/protocol";
import { listPrototypes, pickPrototypeTake, prototypePrompt, prototypeTakePrompt, recordPrototypeAsk, SKETCHES_DIR, sketchFile } from "./prototypes.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-proto-takes-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const PAGE = "export default function Page() {\n  return <main>Pricing</main>;\n}\n";
function screenDraft(slug: string, letters: readonly string[]): void {
  const dir = path.join(root, "inspa", "drafts", slug);
  mkdirSync(dir, { recursive: true });
  for (const l of letters) writeFileSync(path.join(dir, `${l}.tsx`), PAGE);
  recordPrototypeAsk(root, slug, { prompt: "A pricing page", by: "Maya", takes: [...letters] });
}

describe("listPrototypes: each screen draft's takes and pick (#138)", () => {
  it("one ask lists take A only, with no pick", () => {
    screenDraft("pricing", ["A"]);
    const [p] = listPrototypes(root);
    expect(p).toEqual({ slug: "pricing", file: "inspa/drafts/pricing/A.tsx", route: "/__inspa/proto/pricing", takes: ["A"] });
  });

  it("after ×3 it lists A, B and C, and after picking B it says so; every take stays", () => {
    screenDraft("pricing", ["A", "B", "C"]);
    expect(listPrototypes(root)[0]?.takes).toEqual(["A", "B", "C"]);
    expect(listPrototypes(root)[0]?.picked).toBeUndefined();
    const r = pickPrototypeTake(root, "pricing", "B", { why: "clearest", rejected: { A: "too busy" } });
    expect(r.ok).toBe(true);
    const [p] = listPrototypes(root);
    expect(p?.takes).toEqual(["A", "B", "C"]);
    expect(p?.picked).toBe("B");
  });

  it("the listed shape matches the protocol's PrototypeInfo", () => {
    screenDraft("pricing", ["A", "B"]);
    pickPrototypeTake(root, "pricing", "A");
    for (const p of listPrototypes(root)) expect(PrototypeInfoSchema.parse(p)).toEqual(p);
  });
});

describe("prototypeTakePrompt: the draft's library reaches every take (#138, #771 follow-up)", () => {
  const file = "inspa/drafts/pricing/B.tsx";
  it("a draft with no repo builds take B from the wireframe kit, like take A", () => {
    const b = prototypeTakePrompt(file, "A pricing page", "B", ["A"], undefined, "kit");
    expect(b).toContain(prototypePrompt(file, "A pricing page", undefined, "kit"));
    expect(b).toMatch(/wireframe kit/);
    expect(b).not.toMatch(/the app's own components/);
    expect(b).toMatch(/take B of this screen/);
  });
  it("a repo draft (the default) still uses the app's own components", () => {
    const b = prototypeTakePrompt(file, "A pricing page", "B", ["A"]);
    expect(b).toMatch(/the app's own components/);
    expect(b).not.toMatch(/wireframe kit/);
  });
});

describe("sketchFile: a later take keeps its own sketch (#138)", () => {
  it("take A keeps <slug>.<ext>; B and C get <slug>.<letter>.<ext>, never the same file", () => {
    expect(sketchFile("pricing", "image/png")).toBe(`${SKETCHES_DIR}/pricing.png`);
    expect(sketchFile("pricing", "image/png", "A")).toBe(`${SKETCHES_DIR}/pricing.png`);
    expect(sketchFile("pricing", "image/jpeg", "B")).toBe(`${SKETCHES_DIR}/pricing.B.jpg`);
    expect(sketchFile("pricing", "image/webp", "C")).toBe(`${SKETCHES_DIR}/pricing.C.webp`);
    // A slug can't hold a dot, so `pricing.B` never names another draft's take A sketch.
    expect(sketchFile("pricing-b", "image/png")).not.toBe(sketchFile("pricing", "image/png", "B"));
  });
});
