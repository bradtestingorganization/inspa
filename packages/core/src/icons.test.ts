import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectIcons,
  exportedComponents,
  type IconCatalog,
  iconAt,
  iconAtOnDisk,
  iconPreviewSvg,
  IconSwapError,
  iconSwapStepPrompt,
  isIconSpecifier,
  rewriteIconSwap,
  svgComponentName,
  swapIconOnDisk,
} from "./index.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "inspa-icons-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), text);
  }
  return root;
}

function at(code: string, needle: string): { line: number; column: number } {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

function refusal(fn: () => unknown): IconSwapError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(IconSwapError);
    return e as IconSwapError;
  }
  throw new Error("expected a refusal");
}

const pkg = (deps: Record<string, string>) => JSON.stringify({ name: "app", dependencies: deps });
const HELP = `export function HelpIcon(props: { className?: string }) {\n  return (\n    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.5} {...props}>\n      <circle cx="8" cy="8" r="6.5" />\n      <path d="M6 6a2 2 0 1 1 2 2v1" strokeLinecap="round" />\n    </svg>\n  );\n}\n`;
const INFO = `export function InfoIcon(props: { className?: string }) {\n  return <svg viewBox="0 0 16 16" {...props}><path d="M8 7v4" /></svg>;\n}\n`;

describe("detectIcons", () => {
  it("finds nothing in a repo without icon sources", async () => {
    const root = await project({ "package.json": pkg({ react: "^19" }), "src/App.tsx": "export const App = () => null;\n" });
    expect(detectIcons(root)).toEqual({ sources: [], icons: [] });
  });

  it("reads lucide-react's names from the installed package", async () => {
    const root = await project({
      "package.json": pkg({ "lucide-react": "^0.400.0" }),
      "node_modules/lucide-react/dist/lucide-react.d.ts": "declare const Download: LucideIcon;\ndeclare const Plus: LucideIcon;\ndeclare const LucideX: LucideIcon;\ndeclare const Icon: X;\n",
    });
    const c = detectIcons(root);
    expect(c.sources).toEqual([{ kind: "lucide-react", label: "lucide-react", count: 2 }]);
    expect(c.icons).toEqual([
      { name: "Download", from: "lucide-react", source: "lucide-react" },
      { name: "Plus", from: "lucide-react", source: "lucide-react" },
    ]);
  });

  it("falls back to common lucide names (partial) when the package isn't installed", async () => {
    const root = await project({ "package.json": pkg({ "lucide-react": "^0.400.0" }) });
    const c = detectIcons(root);
    expect(c.sources[0]).toMatchObject({ kind: "lucide-react", partial: true });
    expect(c.icons.map((i) => i.name)).toContain("Download");
  });

  it("lists @heroicons/react outline and solid from their module files", async () => {
    const root = await project({
      "package.json": JSON.stringify({ devDependencies: { "@heroicons/react": "^2" } }),
      "node_modules/@heroicons/react/24/outline/ArrowDownTrayIcon.js": "",
      "node_modules/@heroicons/react/24/outline/index.js": "",
      "node_modules/@heroicons/react/24/solid/PlusIcon.js": "",
    });
    const c = detectIcons(root);
    expect(c.sources.map((s) => [s.label, s.count])).toEqual([
      ["@heroicons/react/24/outline", 1],
      ["@heroicons/react/24/solid", 1],
    ]);
    expect(c.icons).toContainEqual({ name: "ArrowDownTrayIcon", from: "@heroicons/react/24/outline", source: "@heroicons/react" });
    expect(c.icons).toContainEqual({ name: "PlusIcon", from: "@heroicons/react/24/solid", source: "@heroicons/react" });
  });

  it("lists @radix-ui/react-icons from its type declarations", async () => {
    const root = await project({
      "package.json": pkg({ "@radix-ui/react-icons": "^1" }),
      "node_modules/@radix-ui/react-icons/dist/index.d.ts": "export { default as Cross2Icon } from './Cross2Icon';\nexport { default as GearIcon } from './GearIcon';\nexport type { IconProps } from './types';\n",
    });
    expect(detectIcons(root).icons.map((i) => i.name)).toEqual(["Cross2Icon", "GearIcon"]);
  });

  it("finds local icon components in components/icons (named and default exports), skipping the barrel and tests", async () => {
    const root = await project({
      "package.json": pkg({ react: "^19" }),
      "src/components/icons/HelpIcon.tsx": HELP,
      "src/components/icons/Star.tsx": "export default function StarIcon() { return <svg />; }\n",
      "src/components/icons/index.ts": 'export { HelpIcon } from "./HelpIcon";\n',
      "src/components/icons/HelpIcon.test.tsx": "export const Nope = 1;\n",
      "src/components/icons/util.ts": "export const size = 16;\n",
    });
    const c = detectIcons(root);
    expect(c.sources).toEqual([{ kind: "local", label: "src/components/icons", count: 2 }]);
    expect(c.icons).toEqual([
      { name: "HelpIcon", from: "src/components/icons/HelpIcon.tsx", source: "local", preview: true },
      { name: "StarIcon", from: "src/components/icons/Star.tsx", source: "local", default: true, preview: true },
    ]);
  });

  it("finds icon components in the assets folder's icons/ and SVG files with SVGR", async () => {
    const root = await project({
      "package.json": pkg({ "vite-plugin-svgr": "^4" }),
      "src/assets/icons/Bell.tsx": "export const BellIcon = () => <svg />;\n",
      "src/assets/arrow-left.svg": "<svg/>",
    });
    const c = detectIcons(root);
    expect(c.icons).toContainEqual({ name: "BellIcon", from: "src/assets/icons/Bell.tsx", source: "local", preview: true });
    expect(c.icons).toContainEqual({ name: "ArrowLeftIcon", from: "src/assets/arrow-left.svg", source: "svg", default: true, preview: true });
  });

  it("ignores SVG files without SVGR (they aren't components)", async () => {
    const root = await project({ "package.json": pkg({}), "src/assets/arrow-left.svg": "<svg/>" });
    expect(detectIcons(root).icons).toEqual([]);
  });

  it("helpers: exported components and SVG names", () => {
    expect(exportedComponents("export function A() {}\nfunction B() {}\nexport { B };\nexport const c = 1;\nconst D = 1;\nexport default D;\n", "x.tsx")).toEqual([
      { name: "A", default: false },
      { name: "B", default: false },
      { name: "D", default: true },
    ]);
    expect(svgComponentName("src/assets/help-circle.svg")).toBe("HelpCircleIcon");
    expect(svgComponentName("src/assets/StarIcon.svg")).toBe("StarIcon");
  });
});

const CATALOG: IconCatalog = {
  sources: [],
  icons: [
    { name: "HelpIcon", from: "src/components/icons/HelpIcon.tsx", source: "local" },
    { name: "InfoIcon", from: "src/components/icons/InfoIcon.tsx", source: "local" },
    { name: "Download", from: "lucide-react", source: "lucide-react" },
    { name: "Plus", from: "lucide-react", source: "lucide-react" },
  ],
};
const FILE = "src/layout/Sidebar.tsx";

describe("isIconSpecifier", () => {
  it("knows the libraries, local icon files (any extension style) and the icons barrel", () => {
    expect(isIconSpecifier("lucide-react", FILE, CATALOG)).toBe(true);
    expect(isIconSpecifier("@heroicons/react/24/solid", FILE, CATALOG)).toBe(true);
    expect(isIconSpecifier("../components/icons/HelpIcon.js", FILE, CATALOG)).toBe(true);
    expect(isIconSpecifier("../components/icons/HelpIcon", FILE, CATALOG)).toBe(true);
    expect(isIconSpecifier("../components/icons", FILE, CATALOG)).toBe(true);
    expect(isIconSpecifier("../components/Button.js", FILE, CATALOG)).toBe(false);
    expect(isIconSpecifier("react", FILE, CATALOG)).toBe(false);
  });
});

describe("rewriteIconSwap", () => {
  const code = [
    'import { useState } from "react";',
    'import { HelpIcon } from "../components/icons/HelpIcon.js";',
    'import "./Sidebar.css";',
    "",
    "export function Sidebar() {",
    "  return (",
    '    <button type="button" className="toggle">',
    '      <HelpIcon className="sidebar__icon" aria-hidden="true" width={16} />',
    "      Help",
    "    </button>",
    "  );",
    "}",
    "",
  ].join("\n");

  it("swaps a local icon for another, keeping every prop; the old import goes, the new one takes its place", () => {
    const r = rewriteIconSwap(code, FILE, at(code, "<HelpIcon"), CATALOG.icons[1]!, CATALOG);
    expect(r.code).toBe(
      code.replace('import { HelpIcon } from "../components/icons/HelpIcon.js";', 'import { InfoIcon } from "../components/icons/InfoIcon.js";').replace("<HelpIcon className", "<InfoIcon className"),
    );
    expect(r.importAdded).toBe('import { InfoIcon } from "../components/icons/InfoIcon.js";');
    expect(r.importRemoved).toBe("HelpIcon");
    expect(r.from).toMatchObject({ name: "HelpIcon", wrapped: false });
    expect({ line: r.line, column: r.column }).toEqual(at(r.code, "<InfoIcon"));
  });

  it("swaps the icon a selected element directly wraps; the wrapper keeps its position", () => {
    const r = rewriteIconSwap(code, FILE, at(code, "<button"), CATALOG.icons[2]!, CATALOG);
    expect(r.code).toContain('      <Download className="sidebar__icon" aria-hidden="true" width={16} />');
    expect(r.code).toContain('import { Download } from "lucide-react";');
    expect(r.code).not.toContain("HelpIcon");
    expect(r.from.wrapped).toBe(true);
    expect({ line: r.line, column: r.column }).toEqual(at(r.code, "<button"));
  });

  it("keeps the old import while something else in the file still uses it", () => {
    const two = code.replace("      Help\n", "      Help\n      <HelpIcon />\n");
    const r = rewriteIconSwap(two, FILE, at(two, '<HelpIcon className'), CATALOG.icons[2]!, CATALOG);
    expect(r.code).toContain('import { HelpIcon } from "../components/icons/HelpIcon.js";');
    expect(r.code).toContain('import { Download } from "lucide-react";');
    expect(r.importRemoved).toBeUndefined();
    expect(r.code).toContain("<HelpIcon />");
  });

  it("swaps a children-bearing icon's closing tag too, and adds a named import next to the library's", () => {
    const lib = 'import { Download } from "lucide-react";\n\nexport const A = () => <Download size={20}></Download>;\n';
    const r = rewriteIconSwap(lib, "src/A.tsx", at(lib, "<Download"), CATALOG.icons[3]!, CATALOG);
    expect(r.code).toBe('import { Plus } from "lucide-react";\n\nexport const A = () => <Plus size={20}></Plus>;\n');
  });

  it("refuses an element that isn't (and doesn't wrap) an icon, a same-icon swap, and two wrapped icons", () => {
    expect(refusal(() => rewriteIconSwap(code, FILE, { line: 99, column: 1 }, CATALOG.icons[1]!, CATALOG)).reason).toBe("not-found");
    const plain = 'import { Button } from "../components/Button.js";\nexport const A = () => <Button>Go</Button>;\n';
    const e = refusal(() => rewriteIconSwap(plain, FILE, at(plain, "<Button"), CATALOG.icons[1]!, CATALOG));
    expect(e.reason).toBe("not-icon");
    expect(e.message).toMatch(/isn't an icon/);
    expect(refusal(() => rewriteIconSwap(code, FILE, at(code, "<HelpIcon"), CATALOG.icons[0]!, CATALOG)).reason).toBe("same");
    const both = code.replace("      Help\n", "      <HelpIcon />\n");
    expect(refusal(() => iconAt(both, FILE, at(both, "<button"), CATALOG)).reason).toBe("not-icon");
  });

  it("refuses a name that the file already binds to something else", () => {
    const clash = code.replace('import "./Sidebar.css";', 'import "./Sidebar.css";\nconst Download = 1;');
    expect(refusal(() => rewriteIconSwap(clash, FILE, at(clash, "<HelpIcon"), CATALOG.icons[2]!, CATALOG)).reason).toBe("name-clash");
  });
});

describe("on disk", () => {
  const SIDEBAR = 'import { HelpIcon } from "../components/icons/HelpIcon.js";\n\nexport function Sidebar() {\n  return <HelpIcon className="i" aria-hidden="true" />;\n}\n';

  it("swaps, previews and refuses an icon the repo doesn't have", async () => {
    const root = await project({
      "package.json": pkg({ react: "^19" }),
      "src/components/icons/HelpIcon.tsx": HELP,
      "src/components/icons/InfoIcon.tsx": INFO,
      "src/layout/Sidebar.tsx": SIDEBAR,
    });
    const found = await iconAtOnDisk(root, `${FILE}:4:10`);
    expect(found).toMatchObject({ name: "HelpIcon", from: "../components/icons/HelpIcon.js", src: `${FILE}:4:10` });

    await expect(swapIconOnDisk(root, { target: `${FILE}:4:10`, icon: { name: "Nope", from: "lucide-react" } })).rejects.toMatchObject({ reason: "unknown-icon" });

    const r = await swapIconOnDisk(root, { target: `${FILE}:4:10`, icon: { name: "InfoIcon", from: "src/components/icons/InfoIcon.tsx" } });
    expect(await readFile(join(root, FILE), "utf8")).toBe(SIDEBAR.replace(/HelpIcon/g, "InfoIcon"));
    expect(r).toMatchObject({ file: FILE, src: `${FILE}:4:10`, files: [FILE] });
    expect(r.diff.diff).toContain("+import { InfoIcon }");
    expect(iconSwapStepPrompt(r.from.name, r.to.name)).toBe("Swapped icon HelpIcon → InfoIcon");

    const svg = iconPreviewSvg(root, { name: "HelpIcon", from: "src/components/icons/HelpIcon.tsx" });
    expect(svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6.5"/><path d="M6 6a2 2 0 1 1 2 2v1" stroke-linecap="round"/></svg>',
    );
    expect(iconPreviewSvg(root, { name: "Download", from: "lucide-react" })).toBeNull();
  });
});
