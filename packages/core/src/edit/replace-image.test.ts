import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assetBindingName,
  imageSourceAt,
  listImageAssets,
  replaceImageOnDisk,
  ReplaceImageError,
  replaceImageStepPrompt,
  rewriteImageSrc,
} from "../index.js";

function at(code: string, needle: string): { line: number; column: number } {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

function refusal(fn: () => unknown): ReplaceImageError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ReplaceImageError);
    return e as ReplaceImageError;
  }
  throw new Error("expected a refusal");
}

const FILE = "src/Header.tsx";

describe("rewriteImageSrc: string literal", () => {
  const code = `export function Header() {\n  return <img className="logo" src="/logo.svg" alt="Acme" />;\n}\n`;

  it("replaces the literal with a public asset's URL, keeping alt and everything else", () => {
    const r = rewriteImageSrc(code, FILE, at(code, "<img"), { path: "public/brand/new-logo.svg" });
    expect(r.code).toBe(code.replace('"/logo.svg"', '"/brand/new-logo.svg"'));
    expect(r.from).toMatchObject({ kind: "literal", value: "/logo.svg", tag: "img", alt: "Acme" });
    expect(r.to).toBe("/brand/new-logo.svg");
    expect(r.importAdded).toBeUndefined();
  });

  it("keeps single quotes and handles src={'…'}", () => {
    const q = `export const A = () => <img src='/a.png' alt='' />;\n`;
    expect(rewriteImageSrc(q, FILE, at(q, "<img"), { path: "public/b.png" }).code).toContain(`src='/b.png'`);
    const e = `export const A = () => <img src={"/a.png"} alt="" />;\n`;
    expect(rewriteImageSrc(e, FILE, at(e, "<img"), { path: "public/b.png" }).code).toContain(`src={"/b.png"}`);
  });

  it("imports a bundled asset and points src at it", () => {
    const withImport = `import { useState } from "react";\n${code}`;
    const r = rewriteImageSrc(withImport, FILE, at(withImport, "<img"), { path: "src/assets/new-logo.svg" });
    expect(r.code).toBe(
      `import { useState } from "react";\nimport newLogoUrl from "./assets/new-logo.svg";\n` +
        `export function Header() {\n  return <img className="logo" src={newLogoUrl} alt="Acme" />;\n}\n`,
    );
    expect(r.importAdded).toBe(`import newLogoUrl from "./assets/new-logo.svg";`);
    expect(r.to).toBe("newLogoUrl");
    // The element moved down one line; the reported start follows it.
    expect(r.line).toBe(4);
    expect(r.code.split("\n")[r.line - 1]!.slice(r.column - 1).startsWith("<img")).toBe(true);
  });

  it("refuses when it already is that image", () => {
    expect(refusal(() => rewriteImageSrc(code, FILE, at(code, "<img"), { path: "public/logo.svg" })).reason).toBe("same");
  });
});

describe("rewriteImageSrc: imported asset", () => {
  const single = `import logoUrl from "./assets/logo.svg";\n\nexport function Header() {\n  return <img src={logoUrl} alt="Acme" />;\n}\n`;
  const shared = `import logoUrl from "./assets/logo.svg";\n\nexport function Header() {\n  return (\n    <div>\n      <img src={logoUrl} alt="Acme" />\n      <img src={logoUrl} alt="" className="small" />\n    </div>\n  );\n}\n`;

  it("updates the import path when only this element uses it", () => {
    const r = rewriteImageSrc(single, FILE, at(single, "<img"), { path: "src/assets/new-logo.svg" });
    expect(r.code).toBe(single.replace("./assets/logo.svg", "./assets/new-logo.svg"));
    expect(r.importUpdated).toBe("./assets/logo.svg → ./assets/new-logo.svg");
    expect(r.from).toMatchObject({ kind: "import", binding: "logoUrl", shared: false });
  });

  it("adds a new import when the binding is shared, leaving the other element alone", () => {
    const r = rewriteImageSrc(shared, FILE, at(shared, "<img"), { path: "src/assets/new-logo.svg" });
    expect(r.from.shared).toBe(true);
    expect(r.code).toContain(`import logoUrl from "./assets/logo.svg";\nimport newLogoUrl from "./assets/new-logo.svg";`);
    expect(r.code).toContain(`<img src={newLogoUrl} alt="Acme" />`);
    expect(r.code).toContain(`<img src={logoUrl} alt="" className="small" />`);
    expect(r.importRemoved).toBeUndefined();
  });

  it("swaps to a public URL and drops the import nothing else uses", () => {
    const r = rewriteImageSrc(single, FILE, at(single, "<img"), { path: "public/logo.png" });
    expect(r.code).toBe(`\nexport function Header() {\n  return <img src="/logo.png" alt="Acme" />;\n}\n`);
    expect(r.importRemoved).toBe(`import logoUrl from "./assets/logo.svg";`);
  });

  it("reuses an existing import of the new asset", () => {
    const code = `import a from "./a.png";\nimport b from "./b.png";\nexport const X = () => <><img src={a} alt="" /><img src={b} alt="" /></>;\n`;
    const r = rewriteImageSrc(code, "src/X.tsx", at(code, "<img"), { path: "src/b.png" });
    expect(r.code).toBe(`import b from "./b.png";\nexport const X = () => <><img src={b} alt="" /><img src={b} alt="" /></>;\n`);
  });

  it("picks a binding that doesn't clash", () => {
    const code = `const newLogoUrl = 1;\nexport const X = () => <img src="/a.png" alt="" />;\n`;
    const r = rewriteImageSrc(code, FILE, at(code, "<img"), { path: "src/new-logo.svg" });
    expect(r.to).toBe("newLogo2Url");
    expect(r.code).toContain(`src={newLogo2Url}`);
  });
});

describe("rewriteImageSrc: refusals", () => {
  it.each([
    ["a prop", `export const A = ({ src }: { src: string }) => <img src={src} alt="" />;\n`],
    ["a template", "export const A = ({ id }: { id: string }) => <img src={`/img/${id}.png`} alt=\"\" />;\n"],
    ["a call", `export const A = () => <img src={pick()} alt="" />;\n`],
    ["a named import", `import { logo } from "./brand.js";\nexport const A = () => <img src={logo} alt="" />;\n`],
  ])("refuses a computed src (%s) and changes nothing", (_, code) => {
    const e = refusal(() => rewriteImageSrc(code, FILE, at(code, "<img"), { path: "public/x.png" }));
    expect(e.reason).toBe("computed");
    expect(e.message).toMatch(/computed/);
    expect(refusal(() => imageSourceAt(code, FILE, at(code, "<img"))).reason).toBe("computed");
  });

  it("refuses an element without src, a missing element, and a non-image asset", () => {
    const code = `export const A = () => <div><img alt="" /></div>;\n`;
    expect(refusal(() => rewriteImageSrc(code, FILE, at(code, "<img"), { path: "public/x.png" })).reason).toBe("no-src");
    expect(refusal(() => rewriteImageSrc(code, FILE, { line: 9, column: 1 }, { path: "public/x.png" })).reason).toBe("not-found");
    const ok = `export const A = () => <img src="/a.png" alt="" />;\n`;
    expect(refusal(() => rewriteImageSrc(ok, FILE, at(ok, "<img"), { path: "src/App.tsx" })).reason).toBe("invalid");
  });
});

describe("helpers", () => {
  it("names bindings and steps", () => {
    expect(assetBindingName("src/assets/My logo (final).svg")).toBe("myLogoFinalUrl");
    expect(assetBindingName("public/2x.png")).toBe("_2xUrl");
    expect(replaceImageStepPrompt({ kind: "import", value: "./assets/logo.svg", tag: "img" }, "src/assets/new.svg")).toBe("Replaced image logo.svg → new.svg");
  });
});

describe("on disk", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function project() {
    dir = await mkdtemp(join(tmpdir(), "inspa-replace-image-"));
    await mkdir(join(dir, "src/assets/icons"), { recursive: true });
    await mkdir(join(dir, "public"), { recursive: true });
    await writeFile(join(dir, "src/assets/logo.svg"), `<svg xmlns="http://www.w3.org/2000/svg"/>`);
    await writeFile(join(dir, "src/assets/icons/star.png"), "png");
    await writeFile(join(dir, "src/assets/notes.txt"), "not an image");
    await writeFile(join(dir, "public/hero.webp"), "webp");
    await writeFile(join(dir, "src/Header.tsx"), `import logoUrl from "./assets/logo.svg";\nexport const Header = () => <img src={logoUrl} alt="Acme" />;\n`);
    return dir;
  }

  it("lists the images in the assets folders", async () => {
    const root = await project();
    const list = listImageAssets(root);
    expect(list.folder).toBe("src/assets");
    expect(list.assets.map((a) => a.path)).toEqual(["public/hero.webp", "src/assets/icons/star.png", "src/assets/logo.svg"]);
  });

  it("replaces with a repo asset", async () => {
    const root = await project();
    const r = await replaceImageOnDisk(root, { target: "src/Header.tsx:2:29", asset: "src/assets/icons/star.png" });
    expect(await readFile(join(root, "src/Header.tsx"), "utf8")).toContain(`import logoUrl from "./assets/icons/star.png";`);
    expect(r).toMatchObject({ file: "src/Header.tsx", src: "src/Header.tsx:2:29", asset: "src/assets/icons/star.png", added: false, files: ["src/Header.tsx"] });
    expect(r.diff.diff).toContain("+import logoUrl from \"./assets/icons/star.png\";");
  });

  it("uploads a new asset (Asset drop's checks) and uses it", async () => {
    const root = await project();
    const data = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`).toString("base64");
    const r = await replaceImageOnDisk(root, { target: "src/Header.tsx:2:29", upload: { name: "New Logo.svg", mediaType: "image/svg+xml", data } });
    expect(r.asset).toBe("src/assets/new-logo.svg");
    expect(r.added).toBe(true);
    expect(r.files).toEqual(["src/Header.tsx", "src/assets/new-logo.svg"]);
    expect(existsSync(join(root, "src/assets/new-logo.svg"))).toBe(true);
  });

  it("refuses an unsafe SVG upload and a missing asset without writing anything", async () => {
    const root = await project();
    const before = await readFile(join(root, "src/Header.tsx"), "utf8");
    const bad = Buffer.from(`<svg><script>alert(1)</script></svg>`).toString("base64");
    await expect(replaceImageOnDisk(root, { target: "src/Header.tsx:2:29", upload: { name: "x.svg", mediaType: "image/svg+xml", data: bad } })).rejects.toMatchObject({
      reason: "invalid",
      message: expect.stringMatching(/script/),
    });
    await expect(replaceImageOnDisk(root, { target: "src/Header.tsx:2:29", asset: "src/assets/nope.png" })).rejects.toMatchObject({ reason: "invalid" });
    await expect(replaceImageOnDisk(root, { target: "src/Header.tsx:2:29", asset: "../outside.png" })).rejects.toMatchObject({ reason: "invalid" });
    expect(await readFile(join(root, "src/Header.tsx"), "utf8")).toBe(before);
    expect(existsSync(join(root, "src/assets/x.svg"))).toBe(false);
  });
});
