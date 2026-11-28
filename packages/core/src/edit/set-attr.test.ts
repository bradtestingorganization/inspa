import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  fileLabel,
  iconLabel,
  inspectAttr,
  labelAttrFor,
  readAttr,
  rewriteAttr,
  SetAttrError,
  setAttrOnDisk,
  setAttrStepPrompt,
  suggestLabelAt,
} from "../index.js";

function at(code: string, needle: string): { line: number; column: number } {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

const set = (code: string, needle: string, name: string, value: string) => rewriteAttr(code, "src/App.tsx", at(code, needle), name, value);

function refusal(fn: () => unknown): SetAttrError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SetAttrError);
    return e as SetAttrError;
  }
  throw new Error("expected a refusal");
}

describe("labelAttrFor", () => {
  it("alt on images, aria-label on everything else", () => {
    expect(labelAttrFor("img")).toBe("alt");
    expect(labelAttrFor("IMG")).toBe("alt");
    for (const t of ["button", "a", "input", "select", "div", "svg"]) expect(labelAttrFor(t)).toBe("aria-label");
  });
});

describe("rewriteAttr", () => {
  it("adds aria-label to an element with children, after the last attribute", () => {
    const code = `export const T = () => (\n  <button className="icon" onClick={remove}>\n    <TrashIcon />\n  </button>\n);\n`;
    expect(set(code, "<button", "aria-label", "Delete")).toBe(code.replace(`onClick={remove}>`, `onClick={remove} aria-label="Delete">`));
  });

  it("adds alt to a self-closing element", () => {
    const code = `const a = <img src={logoUrl} width={24} />;\n`;
    expect(set(code, "<img", "alt", "Acme logo")).toBe(`const a = <img src={logoUrl} width={24} alt="Acme logo" />;\n`);
  });

  it("adds after the tag name when there are no attributes", () => {
    expect(set(`const a = <button><X /></button>;`, "<button", "aria-label", "Close")).toBe(`const a = <button aria-label="Close"><X /></button>;`);
    expect(set(`const a = <input />;`, "<input", "aria-label", "Search")).toBe(`const a = <input aria-label="Search" />;`);
  });

  it("puts it on its own line when attributes are one per line", () => {
    const code = `const a = (\n  <button\n    type="button"\n    onClick={go}\n  >\n    <PlusIcon />\n  </button>\n);\n`;
    expect(set(code, "<button", "aria-label", "Add")).toBe(code.replace(`    onClick={go}\n`, `    onClick={go}\n    aria-label="Add"\n`));
  });

  it("replaces a string literal, keeping quotes and braces", () => {
    expect(set(`const a = <a aria-label='Old' href="/" />;`, "<a", "aria-label", "New")).toBe(`const a = <a aria-label='New' href="/" />;`);
    expect(set(`const a = <img alt={"x"} />;`, "<img", "alt", "Team photo")).toBe(`const a = <img alt={"Team photo"} />;`);
    expect(set(`const a = <img alt="" />;`, "<img", "alt", "Logo")).toBe(`const a = <img alt="Logo" />;`);
  });

  it("escapes quotes in the text", () => {
    expect(set(`const a = <button />;`, "<button", "aria-label", `Say "hi"`)).toBe(`const a = <button aria-label='Say "hi"' />;`);
  });

  it("collapses whitespace and refuses empty text", () => {
    expect(set(`const a = <button />;`, "<button", "aria-label", "  Close \n dialog ")).toBe(`const a = <button aria-label="Close dialog" />;`);
    expect(refusal(() => set(`const a = <button />;`, "<button", "aria-label", "   ")).reason).toBe("invalid");
  });

  it("refuses an expression (no silent overwrite)", () => {
    const e = refusal(() => set(`const a = <button aria-label={t("delete")} />;`, "<button", "aria-label", "Delete"));
    expect(e.reason).toBe("expression");
    expect(e.message).toContain(`{t("delete")}`);
    expect(refusal(() => set(`const a = <img alt={name} />;`, "<img", "alt", "x")).reason).toBe("expression");
  });

  it("refuses the same value, a missing element and a bad name", () => {
    expect(refusal(() => set(`const a = <button aria-label="Close" />;`, "<button", "aria-label", "Close")).reason).toBe("unchanged");
    expect(refusal(() => rewriteAttr(`const a = 1;`, "src/App.tsx", { line: 1, column: 3 }, "aria-label", "x")).reason).toBe("not-found");
    expect(refusal(() => set(`const a = <b />;`, "<b", "1bad", "x")).reason).toBe("invalid");
  });

  it("edits only the element at the location", () => {
    const code = `const a = (\n  <div>\n    <button><XIcon /></button>\n    <button><XIcon /></button>\n  </div>\n);\n`;
    const second = code.lastIndexOf("<button");
    const before = code.slice(0, second).split("\n");
    const out = rewriteAttr(code, "src/App.tsx", { line: before.length, column: before[before.length - 1]!.length + 1 }, "aria-label", "Close");
    expect(out).toBe(`const a = (\n  <div>\n    <button><XIcon /></button>\n    <button aria-label="Close"><XIcon /></button>\n  </div>\n);\n`);
  });
});

describe("readAttr", () => {
  it("reports the current value, editability and a suggestion", () => {
    const code = `const a = <button aria-label="Old"><TrashIcon /></button>;`;
    expect(readAttr(code, "src/App.tsx", at(code, "<button"), "aria-label")).toEqual({
      tag: "button",
      name: "aria-label",
      current: { kind: "string", value: "Old" },
      editable: true,
      suggestion: "Delete",
    });
  });

  it("is not editable for an expression or a dependency", () => {
    const code = `const a = <button aria-label={label}><XIcon /></button>;`;
    const r = readAttr(code, "src/App.tsx", at(code, "<button"), "aria-label");
    expect(r.editable).toBe(false);
    expect(r.reason).toMatch(/computed in the code/);
    const dep = readAttr(`const a = <button />;`, "node_modules/ui/Button.jsx", { line: 1, column: 11 }, "aria-label");
    expect(dep.editable).toBe(false);
    expect(dep.reason).toContain("node_modules/ui/Button.jsx");
  });
});

describe("suggestions", () => {
  it("names icons by what they do", () => {
    expect(iconLabel("TrashIcon")).toBe("Delete");
    expect(iconLabel("XMarkIcon")).toBe("Close");
    expect(iconLabel("Icons.Pencil")).toBe("Edit");
    expect(iconLabel("ChevronLeftIcon")).toBe("Back");
    expect(iconLabel("ArrowRightIcon")).toBe("Next");
    expect(iconLabel("FiTrash2")).toBe("Delete");
    expect(iconLabel("MagnifyingGlassIcon")).toBe("Search");
    expect(iconLabel("RocketLaunchIcon")).toBe("Rocket launch");
  });

  it("names images by their file", () => {
    expect(fileLabel("/img/team-photo@2x.png")).toBe("Team photo");
    expect(fileLabel("./assets/logo.svg")).toBe("Logo");
    expect(fileLabel("heroBannerUrl")).toBe("Hero banner");
  });

  it("finds the icon child, an icon prop, an image's file, or a title", () => {
    const s = (code: string, needle: string) => suggestLabelAt(code, "src/App.tsx", at(code, needle));
    expect(s(`const a = <button className="x">\n  <span><TrashIcon size={16} /></span>\n</button>;`, "<button")).toBe("Delete");
    expect(s(`const a = <IconButton icon={<PlusIcon />} />;`, "<IconButton")).toBe("Add");
    expect(s(`import heroUrl from "./assets/hero-shot.png";\nconst a = <img src={heroUrl} />;`, "<img")).toBe("Hero shot");
    expect(s(`const a = <img src="/team.jpg" />;`, "<img")).toBe("Team");
    expect(s(`const a = <button title="Remove row"><svg /></button>;`, "<button")).toBe("Remove row");
    expect(s(`const a = <button><svg /></button>;`, "<button")).toBeUndefined();
  });
});

describe("on disk", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = "";
  });

  async function project(code: string): Promise<string> {
    root = await mkdtemp(join(tmpdir(), "inspa-set-attr-"));
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "Toolbar.tsx"), code);
    return root;
  }

  const CODE = `export function Toolbar() {\n  return (\n    <div>\n      <button type="button" onClick={() => {}}>\n        <TrashIcon />\n      </button>\n    </div>\n  );\n}\n`;

  it("writes the attribute and returns a diff and a History line", async () => {
    await project(CODE);
    const info = await inspectAttr(root, "src/Toolbar.tsx:4:7", "aria-label");
    expect(info).toMatchObject({ tag: "button", editable: true, suggestion: "Delete", file: "src/Toolbar.tsx" });
    expect(info.current).toBeUndefined();
    const r = await setAttrOnDisk(root, { target: "src/Toolbar.tsx:4:7", name: "aria-label", value: "Delete", expect: null });
    expect(await readFile(join(root, "src", "Toolbar.tsx"), "utf8")).toBe(CODE.replace(`onClick={() => {}}>`, `onClick={() => {}} aria-label="Delete">`));
    expect(r).toMatchObject({ file: "src/Toolbar.tsx", src: "src/Toolbar.tsx:4:7", tag: "button", name: "aria-label", value: "Delete", files: ["src/Toolbar.tsx"] });
    expect(r.old).toBeUndefined();
    expect(setAttrStepPrompt(r)).toBe(`Added aria-label "Delete" to <button>`);
    expect(r.diff.diff.replace(/^(---|\+\+\+|index|diff) .*\n/gm, "")).toMatchInlineSnapshot(`
      "@@ -1,7 +1,7 @@
       export function Toolbar() {
         return (
           <div>
      -      <button type="button" onClick={() => {}}>
      +      <button type="button" onClick={() => {}} aria-label="Delete">
               <TrashIcon />
             </button>
           </div>"
    `);
    expect(r.diff).toMatchObject({ added: 1, removed: 1 });
  });

  it("replacing says Changed; stale and refusals leave the file alone", async () => {
    await project(CODE.replace(`type="button"`, `type="button" aria-label="Bin"`));
    const before = await readFile(join(root, "src", "Toolbar.tsx"), "utf8");
    const stale = await setAttrOnDisk(root, { target: "src/Toolbar.tsx:4:7", name: "aria-label", value: "Delete", expect: null }).catch((e: unknown) => e);
    expect((stale as SetAttrError).reason).toBe("stale");
    expect(await readFile(join(root, "src", "Toolbar.tsx"), "utf8")).toBe(before);
    const r = await setAttrOnDisk(root, { target: "src/Toolbar.tsx:4:7", name: "aria-label", value: "Delete", expect: "Bin" });
    expect(r.old).toBe("Bin");
    expect(setAttrStepPrompt(r)).toBe(`Changed aria-label to "Delete" on <button>`);
  });

  it("refuses node_modules and missing files", async () => {
    await project(CODE);
    expect(((await setAttrOnDisk(root, { target: "node_modules/ui/B.jsx:1:1", name: "aria-label", value: "x" }).catch((e: unknown) => e)) as SetAttrError).reason).toBe("dependency");
    expect(((await setAttrOnDisk(root, { target: "src/Nope.tsx:1:1", name: "aria-label", value: "x" }).catch((e: unknown) => e)) as SetAttrError).reason).toBe("not-found");
  });
});
