import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AssetError,
  assetImportHint,
  detectAssetsFolder,
  MAX_ASSET_BYTES,
  parseAssetUpload,
  prepareAsset,
  slugifyAssetName,
  svgProblem,
  uniqueAssetName,
  writeAsset,
} from "./assets.js";
import { applyFakeEdit, FakeAgent, setFakeAttr } from "./agent/fake.js";
import { buildClaudePrompt } from "./agent/claude.js";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M0 0h16v16H0z"/></svg>';
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-assets-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("asset folder detection (#296)", () => {
  it("defaults to src/assets, then finds public/, then src/assets", () => {
    expect(detectAssetsFolder(root)).toEqual({ folder: "src/assets", source: "default", kind: "bundled" });
    mkdirSync(join(root, "public"));
    expect(detectAssetsFolder(root)).toEqual({ folder: "public", source: "detected", kind: "public" });
    mkdirSync(join(root, "src", "assets"), { recursive: true });
    expect(detectAssetsFolder(root)).toEqual({ folder: "src/assets", source: "detected", kind: "bundled" });
  });

  it("uses the `assets` key in inspa.config.json, and refuses one outside the project", () => {
    writeFileSync(join(root, "inspa.config.json"), JSON.stringify({ assets: "./src/ui/icons/" }));
    expect(detectAssetsFolder(root)).toEqual({ folder: "src/ui/icons", source: "config", kind: "bundled" });
    writeFileSync(join(root, "inspa.config.json"), JSON.stringify({ assets: "../elsewhere" }));
    expect(() => detectAssetsFolder(root)).toThrow(AssetError);
    writeFileSync(join(root, "inspa.config.json"), JSON.stringify({ assets: 3 }));
    expect(() => detectAssetsFolder(root)).toThrow(/"assets" must be a folder path/);
  });
});

describe("asset naming (#296)", () => {
  it("slugifies the name and uses the type's extension", () => {
    expect(slugifyAssetName("My Logo (final).SVG", "image/svg+xml")).toBe("my-logo-final.svg");
    expect(slugifyAssetName("Café Hero.jpeg", "image/jpeg")).toBe("cafe-hero.jpg");
    expect(slugifyAssetName("../../etc/passwd", "image/png")).toBe("passwd.png");
    expect(slugifyAssetName("", "image/webp")).toBe("asset.webp");
    expect(slugifyAssetName("!!!.png", "image/png")).toBe("asset.png");
  });

  it("never reuses a taken name", () => {
    const taken = new Set(["icon.svg", "icon-2.svg"]);
    expect(uniqueAssetName("logo.svg", (n) => taken.has(n))).toBe("logo.svg");
    expect(uniqueAssetName("icon.svg", (n) => taken.has(n))).toBe("icon-3.svg");
  });

  it("prepareAsset picks a free name in the folder; writeAsset refuses to overwrite", async () => {
    const up = { name: "Star.svg", mediaType: "image/svg+xml" as const, data: b64(SVG) };
    const a = prepareAsset(root, up);
    expect(a.path).toBe("src/assets/star.svg");
    await writeAsset(root, a);
    expect(readFileSync(join(root, a.path), "utf8")).toBe(SVG);
    expect(prepareAsset(root, up).path).toBe("src/assets/star-2.svg");
    await expect(writeAsset(root, { path: a.path, bytes: Buffer.from("x") })).rejects.toThrow(/already exists/);
    expect(readFileSync(join(root, a.path), "utf8")).toBe(SVG);
  });
});

describe("asset size cap and type (#296)", () => {
  it("accepts up to 2 MB and refuses more with a clear message", () => {
    expect(parseAssetUpload({ name: "a.png", mediaType: "image/png", data: b64(Buffer.alloc(MAX_ASSET_BYTES)) }).mediaType).toBe("image/png");
    expect(() => parseAssetUpload({ name: "a.png", mediaType: "image/png", data: b64(Buffer.alloc(MAX_ASSET_BYTES + 1)) })).toThrow(
      /2\.0 MB; assets can be at most 2\.0 MB/,
    );
    expect(() => parseAssetUpload({ name: "a.gif", mediaType: "image/gif", data: "AAAA" })).toThrow(/SVG, PNG, JPEG or WebP/);
    expect(() => parseAssetUpload({ name: "a.png", mediaType: "image/png", data: "not base64!" })).toThrow(/base64/);
  });
});

describe("SVG sanitising (#296)", () => {
  it("accepts a plain SVG", () => {
    expect(svgProblem(SVG)).toBeNull();
    expect(svgProblem('<svg><a href="#x"><text>online</text></a></svg>')).toBeNull();
  });

  it.each([
    ["<svg><script>alert(1)</script></svg>", /<script>/],
    ['<svg onload="alert(1)"></svg>', /event handler/],
    ["<svg><rect ONCLICK='x()'/></svg>", /event handler/],
    ['<svg><a href="javascript:alert(1)"><text>x</text></a></svg>', /javascript:/],
    ["<svg><foreignObject><div>hi</div></foreignObject></svg>", /foreignObject/],
    ['<!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>', /entities/],
    ["<html></html>", /isn't an SVG/],
  ])("rejects %s", (svg, msg) => {
    expect(svgProblem(svg)).toMatch(msg);
    expect(() => prepareAsset(root, { name: "x.svg", mediaType: "image/svg+xml", data: b64(svg) })).toThrow(AssetError);
  });
});

describe("asset import hint and the agents (#296)", () => {
  it("imports a bundled asset relative to the element's file; public assets are URLs", () => {
    expect(assetImportHint("src/assets/my-logo.svg", "src/billing/InvoiceTable.tsx")).toContain(
      'import myLogoUrl from "../assets/my-logo.svg"',
    );
    expect(assetImportHint("src/billing/star.svg", "src/billing/InvoiceTable.tsx")).toContain('from "./star.svg"');
    expect(assetImportHint("public/icons/x.png", "src/App.tsx")).toContain('<img src="/icons/x.png"');
  });

  it("the Claude prompt carries the path and the hint", () => {
    const p = buildClaudePrompt({
      prompt: "use it",
      context: { target: { file: "src/App.tsx", line: 3 } },
      asset: { path: "src/assets/star.svg", importHint: "Import it like so." },
    });
    expect(p).toContain("already added it to the project at src/assets/star.svg");
    expect(p).toContain("Import it like so.");
  });

  it("the FakeAgent puts data-inspa-asset on the element, deterministically", async () => {
    const src = 'export function A() {\n  return <div className="x">hi</div>;\n}\n';
    const once = setFakeAttr(applyFakeEdit(src, { line: 2 }).source, { line: 2 }, "data-inspa-asset", "src/assets/a.svg");
    expect(once).toContain('<div data-inspa-asset="src/assets/a.svg" data-inspa-edit=');
    expect(setFakeAttr(once, { line: 2 }, "data-inspa-asset", "src/assets/b.svg")).toBe(once.replace("a.svg", "b.svg"));

    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/A.tsx"), src);
    const r = await new FakeAgent().run(
      { prompt: "use it", context: { target: { file: "src/A.tsx", line: 2 } }, asset: { path: "src/assets/a.svg", importHint: "" } },
      { cwd: root },
    );
    expect(r.summary).toContain('and data-inspa-asset="src/assets/a.svg"');
    expect(readFileSync(join(root, "src/A.tsx"), "utf8")).toContain('data-inspa-asset="src/assets/a.svg"');
  });
});
