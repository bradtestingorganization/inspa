import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import {
  blankDraftSource,
  blankDraftStyling,
  blankDraftTokens,
  createBlankDraft,
  DRAFT_ARRANGEMENT_FILE,
  readBlankArrangement,
  WIREFRAME_KIT_CSS,
  WIREFRAME_KIT_IMPORT,
  WIREFRAME_KIT_SPACING,
  writeBlankDraft,
} from "./draft-blank.js";
import { checkDraftImports } from "./draft-imports.js";
import { readIntent } from "./draft-intent.js";
import type { DraftPlacement } from "./draft-layout.js";
import { checkDiff } from "./guardrails/offSystem.js";

const REPO_NODE_MODULES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../node_modules");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function write(root: string, rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A small React app with a components index; `kind` picks its styling system. */
function fixture(kind: "tailwind" | "css-vars"): string {
  const root = mkdtempSync(path.join(tmpdir(), `inspa-blank-${kind}-`));
  dirs.push(root);
  symlinkSync(REPO_NODE_MODULES, path.join(root, "node_modules"), "dir");
  const devDependencies: Record<string, string> = { typescript: "^5.0.0", "@types/react": "^18.0.0" };
  if (kind === "css-vars") devDependencies.vite = "^6.0.0";
  else devDependencies.tailwindcss = "^4.0.0";
  write(root, "package.json", JSON.stringify({ name: "app", private: true, dependencies: { react: "^18.0.0" }, devDependencies }, null, 2));
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { jsx: "react-jsx", baseUrl: ".", paths: { "@/*": ["src/*"] } } }, null, 2));
  write(root, "src/components/Button.tsx", "export function Button({ label }: { label: string }) {\n  return <button>{label}</button>;\n}\n");
  write(root, "src/components/Card.tsx", "export function Card({ title }: { title: string }) {\n  return <section>{title}</section>;\n}\n");
  write(
    root,
    "src/components/Heading.tsx",
    'import type { ReactNode } from "react";\nexport function Heading({ children }: { children: ReactNode }) {\n  return <h1>{children}</h1>;\n}\n',
  );
  write(
    root,
    "src/components/Input.tsx",
    "export function Input({ placeholder }: { placeholder?: string }) {\n  return <input placeholder={placeholder} />;\n}\n",
  );
  write(
    root,
    "src/components/index.ts",
    'export { Button } from "./Button";\nexport * from "./Card";\nexport { Heading } from "./Heading";\nexport { Input } from "./Input";\n',
  );
  if (kind === "tailwind") {
    write(root, "src/index.css", '@import "tailwindcss";\n');
  } else {
    write(
      root,
      "src/tokens.css",
      ":root {\n  --space-1: 4px;\n  --space-2: 8px;\n  --space-4: 16px;\n  --space-6: 24px;\n  --space-8: 32px;\n  --color-ink: #1c1b18;\n}\n",
    );
    write(root, "src/css-modules.d.ts", 'declare module "*.module.css" {\n  const classes: Record<string, string>;\n  export default classes;\n}\n');
  }
  return root;
}

/** Heading on top, three cards in a row, then an input beside a button: 6 library components. */
function arrangement(): DraftPlacement[] {
  return [
    { id: "h", component: "Heading", importPath: "@/components/Heading", props: { children: "Welcome back" }, x: 24, y: 24, width: 600, height: 40 },
    { id: "c1", component: "Card", importPath: "src/components/Card", props: { title: "Revenue" }, x: 24, y: 88, width: 184, height: 120 },
    { id: "c2", component: "Card", importPath: "src/components/Card", props: { title: "Users" }, x: 224, y: 88, width: 184, height: 120 },
    { id: "c3", component: "Card", importPath: "src/components/Card", props: { title: "Churn" }, x: 424, y: 88, width: 184, height: 120 },
    { id: "in", component: "Input", importPath: "@/components/Input", props: { placeholder: "Email" }, x: 24, y: 232, width: 300, height: 40 },
    { id: "b", component: "Button", importPath: "@/components/Button", props: { label: "Save" }, x: 340, y: 232, width: 120, height: 40 },
  ];
}

/** TypeScript's diagnostics for the draft's take, against the fixture's own components. */
function typecheck(root: string, file: string): string[] {
  const extra = path.join(root, "src/css-modules.d.ts");
  const program = ts.createProgram({
    rootNames: [file, ...(existsSync(extra) ? [extra] : [])],
    options: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2022,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
    },
  });
  return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

/** The design check on the draft's files as new files: every line counts as added. */
function designCheck(root: string, files: string[]): ReturnType<typeof checkDiff> {
  const after: Record<string, string> = {};
  for (const f of files) if (/\.(tsx|css)$/.test(f)) after[f] = readFileSync(path.join(root, f), "utf8");
  return checkDiff({ before: {}, after, tokens: blankDraftTokens(root) });
}

describe.each(["tailwind", "css-vars"] as const)("blank draft in a %s project", (kind) => {
  it("writes on-system flex/grid code that typechecks, imports only what the app can and has 0 off-token values", async () => {
    const root = fixture(kind);
    expect(blankDraftStyling(root)).toBe(kind === "tailwind" ? "tailwind" : "css-modules");
    const out = await writeBlankDraft(root, "welcome", arrangement());

    expect(out.offToken).toEqual([]);
    const take = path.join(root, "inspa/drafts/welcome/A.tsx");
    const code = readFileSync(take, "utf8");
    expect(code).toContain('import { Button, Card, Heading, Input } from "../../../src/components";');
    expect(code).toContain("export default function WelcomeDraft()");
    expect(code).toContain("<Heading>Welcome back</Heading>");
    expect(code).toContain('<Card title="Revenue" />');
    expect(code).toContain('<Button label="Save" />');
    expect(code).not.toMatch(/style=|\d+px|#[0-9a-f]{3,6}\b/i);

    if (kind === "tailwind") {
      expect(out.files).toEqual(["inspa/drafts/welcome/A.tsx", "inspa/drafts/welcome/arrangement.json"]);
      expect(code).toContain('<div className="flex flex-col gap-6 p-6 items-start justify-start">');
      expect(code).toContain('<div className="flex flex-row gap-4 items-start justify-start">');
    } else {
      expect(out.files).toEqual(["inspa/drafts/welcome/A.module.css", "inspa/drafts/welcome/A.tsx", "inspa/drafts/welcome/arrangement.json"]);
      expect(code).toContain('import styles from "./A.module.css";');
      expect(code).toContain("<div className={styles.root}>");
      const css = readFileSync(path.join(root, "inspa/drafts/welcome/A.module.css"), "utf8");
      expect(css).toContain(".root {\n  display: flex;\n  flex-direction: column;\n  gap: var(--space-6);\n  padding: var(--space-6);");
      expect(css).toContain("gap: var(--space-4);");
      expect(css).not.toMatch(/\d+px|#[0-9a-f]{3,6}\b/i);
    }

    expect(typecheck(root, take)).toEqual([]);
    expect(checkDraftImports(root)).toEqual([]);
    expect(designCheck(root, out.files)).toEqual([]);

    expect(readBlankArrangement(root, "welcome")).toEqual(arrangement());
    expect(readIntent(root, "welcome")).toMatchObject({ draft: "welcome", status: "sketch", asked: "blank canvas" });
  });

  it("re-writing with a moved component changes only the layout", async () => {
    const root = fixture(kind);
    const first = await writeBlankDraft(root, "welcome", arrangement());
    const before = readFileSync(path.join(root, "inspa/drafts/welcome/A.tsx"), "utf8");
    // The button moves from beside the input to the top-right, next to the heading.
    const moved = arrangement().map((p) => (p.id === "b" ? { ...p, x: 640, y: 24 } : p.id === "h" ? { ...p, width: 400 } : p));
    const second = await writeBlankDraft(root, "welcome", moved);
    const after = readFileSync(path.join(root, "inspa/drafts/welcome/A.tsx"), "utf8");

    expect(after).not.toBe(before);
    expect(JSON.stringify(second.layout.root)).not.toBe(JSON.stringify(first.layout.root));
    const imports = (t: string) => t.split("\n").filter((l) => l.startsWith("import "));
    const components = (t: string) =>
      t
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => /^<[A-Z]/.test(l))
        .sort();
    const shell = (t: string) => t.split("\n").filter((l) => /^(export|\s{2}return|\s{2}\);|\})/.test(l));
    expect(imports(after)).toEqual(imports(before));
    expect(components(after)).toEqual(components(before));
    expect(shell(after)).toEqual(shell(before));
    // Every other line is a layout container.
    for (const l of after.split("\n").map((x) => x.trim())) {
      if (!l || imports(l).length || /^<[A-Z]/.test(l) || shell(l).length || /^(export|return|\);|\})/.test(l)) continue;
      expect(l).toMatch(/^<\/?div\b/);
    }
    expect(typecheck(root, path.join(root, "inspa/drafts/welcome/A.tsx"))).toEqual([]);
    expect(checkDraftImports(root)).toEqual([]);
    expect(designCheck(root, second.files)).toEqual([]);
  });

  it("an empty arrangement gives a valid empty component", async () => {
    const root = fixture(kind);
    const out = await createBlankDraft(root, "blank");
    const take = path.join(root, "inspa/drafts/blank/A.tsx");
    const code = readFileSync(take, "utf8");
    expect(code).toMatch(/^export default function BlankDraft\(\) \{\n {2}return <div className=/m);
    expect(code).not.toContain("../../../src/components");
    expect(typecheck(root, take)).toEqual([]);
    expect(checkDraftImports(root)).toEqual([]);
    expect(designCheck(root, out.files)).toEqual([]);
    expect(readBlankArrangement(root, "blank")).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(root, "inspa/drafts/blank", DRAFT_ARRANGEMENT_FILE), "utf8"))).toEqual({ placements: [] });
    const intent = readFileSync(path.join(root, "inspa/drafts/blank/intent.md"), "utf8");
    expect(intent).toContain("status: sketch");
    expect(intent).toMatch(/## Asked\n"blank canvas"/);
    await expect(createBlankDraft(root, "blank")).rejects.toThrow(/already exists/);
  });
});

describe("blankDraftSource", () => {
  it("aliases two components that share a name, and quotes props that aren't plain strings", () => {
    const root = fixture("css-vars");
    write(root, "src/legacy/Card.tsx", "export function Card() {\n  return null;\n}\n");
    const placements: DraftPlacement[] = [
      { id: "a", component: "Card", importPath: "src/components/Card", props: { title: 'Say "hi"' }, x: 0, y: 0, width: 10, height: 10 },
      { id: "b", component: "Card", importPath: "src/legacy/Card", props: { open: true, count: 3 }, x: 0, y: 20, width: 10, height: 10 },
    ];
    const tree = {
      kind: "flex",
      direction: "column",
      gap: "--space-4",
      align: "start",
      justify: "start",
      children: placements.map((placement) => ({ kind: "item", placement })),
    } as const;
    const out = blankDraftSource(root, tree, { name: "cards", styling: "tailwind" });
    expect(out.code).toContain('import { Card } from "../../../src/components";');
    expect(out.code).toContain('import { Card as Card2 } from "../../../src/legacy/Card";');
    expect(out.code).toContain('<Card title={"Say \\"hi\\""} />');
    expect(out.code).toContain("<Card2 open count={3} />");
    expect(out.code).toContain('className="flex flex-col gap-[var(--space-4)] items-start justify-start"');
  });

  it("writes a grid as grid columns in both styling systems", () => {
    const root = fixture("css-vars");
    const tiles: DraftPlacement[] = [0, 1, 2, 3, 4, 5].map((i) => ({
      id: `t${i}`,
      component: "Card",
      importPath: "@/components/Card",
      props: { title: `T${i}` },
      x: (i % 3) * 120,
      y: Math.floor(i / 3) * 120,
      width: 100,
      height: 100,
    }));
    const tree = { kind: "grid", columns: 3, gap: "--spacing-4", children: tiles.map((placement) => ({ kind: "item", placement })) } as const;
    expect(blankDraftSource(root, tree, { styling: "tailwind" }).code).toContain('<div className="grid grid-cols-3 gap-4">');
    const css = blankDraftSource(root, { ...tree, gap: "--space-4" }, { styling: "css" });
    expect(css.cssFile).toBe("A.css");
    expect(css.code).toContain('import "./A.css";');
    expect(css.code).toContain('<div className="inspa-draft-draft__root">');
    expect(css.css).toBe(".inspa-draft-draft__root {\n  display: grid;\n  grid-template-columns: repeat(3, minmax(0, 1fr));\n  gap: var(--space-4);\n}\n");
  });

  it("refuses a component whose module can't be found, writing nothing", async () => {
    const root = fixture("tailwind");
    await expect(
      writeBlankDraft(root, "broken", [{ id: "x", component: "Missing", importPath: "@/components/Missing", x: 0, y: 0, width: 1, height: 1 }]),
    ).rejects.toThrow(/can't find Missing/);
    expect(existsSync(path.join(root, "inspa/drafts/broken"))).toBe(false);
  });
});

describe("blank drafts on the wireframe kit (#649, master doc › Decisions › Wireframe kit)", () => {
  const KIT = WIREFRAME_KIT_IMPORT;
  /** A nav, an input and a button stacked with 16 px and 24 px between them. */
  const three = (): DraftPlacement[] => [
    { id: "nav", component: "WFNav", importPath: KIT, x: 0, y: 0, width: 640, height: 48 },
    { id: "email", component: "WFInput", importPath: KIT, x: 0, y: 64, width: 280, height: 56, props: { label: "Email" } },
    { id: "save", component: "WFButton", importPath: KIT, x: 0, y: 144, width: 96, height: 32, props: { label: "Save" } },
  ];
  const emptyFolder = (): string => {
    const root = mkdtempSync(path.join(tmpdir(), "inspa-blank-wf-"));
    dirs.push(root);
    return root;
  };

  it("copies the kit's spacing scale exactly (WIREFRAME_SPACING in @inspa/kit/wireframe)", async () => {
    const { WIREFRAME_SPACING } = await import("@inspa/kit/wireframe");
    expect(WIREFRAME_KIT_SPACING.map((t) => ({ ...t }))).toEqual(WIREFRAME_SPACING.map((t) => ({ name: t.name, value: t.value })));
    const css = readFileSync(path.resolve(REPO_NODE_MODULES, "@inspa/kit/wireframe.css"), "utf8");
    for (const t of WIREFRAME_KIT_SPACING) expect(css).toContain(`${t.name}: ${t.value};`);
  });

  it("a folder with no tokens snaps a kit draft to the kit's scale: 0 off-token, the kit's sheet imported once", async () => {
    const root = emptyFolder();
    expect(blankDraftTokens(root)).toEqual([]);
    expect(blankDraftTokens(root, "css", three())).toEqual(WIREFRAME_KIT_SPACING.map((t) => ({ ...t })));

    const out = await writeBlankDraft(root, "signup", three());
    expect(out.offToken).toEqual([]);
    expect(out.source.styling).toBe("css");
    const code = readFileSync(path.join(root, "inspa/drafts/signup/A.tsx"), "utf8");
    expect(code).toContain('import { WFButton, WFInput, WFNav } from "@inspa/kit/wireframe";');
    expect(code.match(/import "@inspa\/kit\/wireframe\.css";/g)).toHaveLength(1);
    // The kit's sheet comes before the draft's own, so the draft's rules win.
    expect(code.indexOf(`import "${WIREFRAME_KIT_CSS}";`)).toBeLessThan(code.indexOf('import "./A.css";'));
    const css = readFileSync(path.join(root, "inspa/drafts/signup/A.css"), "utf8");
    expect(css).toMatch(/gap: var\(--wf-space-\d\);/);
    expect(css).not.toMatch(/\d+px/);
    // The design check passes the take too: with the draft's own tokens, and with the project's alone (none).
    const after = { "inspa/drafts/signup/A.tsx": code, "inspa/drafts/signup/A.css": css };
    expect(checkDiff({ before: {}, after, tokens: blankDraftTokens(root, "css", three()) })).toEqual([]);
    expect(checkDiff({ before: {}, after, tokens: blankDraftTokens(root) })).toEqual([]);
  });

  it("without a kit part nothing changes: no kit sheet, no kit scale", async () => {
    const root = emptyFolder();
    write(root, "Box.tsx", "export function Box() {\n  return <div />;\n}\n");
    const plain = three().map((p) => ({ ...p, component: "Box", importPath: "./Box" }));
    expect(blankDraftTokens(root, "css", plain)).toEqual([]);
    const out = await writeBlankDraft(root, "plain", plain);
    expect(out.offToken.length).toBeGreaterThan(0);
    expect(out.source.code).not.toContain("@inspa/kit");
    const empty = await createBlankDraft(root, "empty");
    expect(empty.source.code).not.toContain("@inspa/kit");
  });

  it("a project with its own spacing scale keeps it, even with kit parts", async () => {
    const root = fixture("css-vars");
    expect(blankDraftTokens(root, "css-modules", three()).some((t) => t.name.startsWith("--wf-space-"))).toBe(false);
    const out = await writeBlankDraft(root, "kit-in-app", three());
    expect(out.offToken).toEqual([]);
    expect(out.source.css).toMatch(/var\(--space-\d\)/);
    expect(out.source.css).not.toContain("--wf-space-");
    expect(out.source.code.match(/import "@inspa\/kit\/wireframe\.css";/g)).toHaveLength(1);
  });

  it("a Tailwind project snaps to its own scale and still imports the kit's sheet once", () => {
    const root = fixture("tailwind");
    expect(blankDraftTokens(root, "tailwind", three()).every((t) => t.name.startsWith("--spacing-"))).toBe(true);
    const children = three().map((placement) => ({ kind: "item" as const, placement }));
    const tree = { kind: "flex", direction: "column", gap: "--spacing-4", align: "start", justify: "start", children } as const;
    const out = blankDraftSource(root, tree, { styling: "tailwind" });
    expect(out.code.match(/import "@inspa\/kit\/wireframe\.css";/g)).toHaveLength(1);
  });
});
