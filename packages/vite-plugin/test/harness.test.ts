import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, createServer, type InlineConfig, type Plugin, type ResolvedConfig } from "vite";
import { importsOf } from "./generated.js";
import inspa, {
  HARNESS_MODULE,
  HARNESS_PATH,
  MAX_CASES,
  caseLabel,
  casesInSource,
  distinctCases,
  entryStyles,
  exportsName,
  findCases,
  findComponentFile,
  harnessModuleSource,
} from "../src/index.js";
import {
  fallbackChildren,
  findUses,
  parseLibraryProps,
  parseLibraryState,
  safeRelative,
  singleModuleSource,
  STATES_VIRTUAL_ID,
} from "../src/harness.js";

let root: string;

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "inspa-harness-")));
  mkdirSync(path.join(root, "src", "components"), { recursive: true });
  mkdirSync(path.join(root, "src", "billing"), { recursive: true });
  mkdirSync(path.join(root, "node_modules", "lib"), { recursive: true });
  writeFileSync(
    path.join(root, "index.html"),
    `<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`,
  );
  writeFileSync(path.join(root, "src", "tokens.css"), `:root { --color-accent: #2b59ff; }\n`);
  writeFileSync(path.join(root, "src", "main.tsx"), `import "./tokens.css";\nexport const h = (t: unknown, p: unknown) => ({ t, p });\n`);
  writeFileSync(
    path.join(root, "src", "components", "Button.tsx"),
    `import { h } from "../main";\nexport function Button(props: { variant?: "primary" | "secondary" }) {\n  return <button className={props.variant}>x</button>;\n}\n`,
  );
  writeFileSync(
    path.join(root, "src", "billing", "Page.tsx"),
    [
      `import { h } from "../main";`,
      `import { Button } from "../components/Button";`,
      `export function Page({ go }: { go: () => void }) {`,
      `  return <div>`,
      `    <Button onClick={go}>New invoice</Button>`,
      `    <Button variant="secondary" onClick={go}>Export</Button>`,
      `    <Button variant="secondary" disabled>Export all</Button>`,
      `    <Button variant={"secondary"}>Again</Button>`,
      `  </div>;`,
      `}`,
    ].join("\n"),
  );
  // Ignored: tests, node_modules and drafts (#28), whose screens and proposals are not the app.
  writeFileSync(path.join(root, "src", "billing", "Page.test.tsx"), `<Button variant="ghost">t</Button>`);
  writeFileSync(path.join(root, "node_modules", "lib", "X.tsx"), `<Button variant="lib">t</Button>`);
  mkdirSync(path.join(root, "inspa", "drafts", "welcome"), { recursive: true });
  writeFileSync(path.join(root, "inspa", "drafts", "welcome", "A.tsx"), `export default () => <Button variant="draft">t</Button>;\nexport function Nope() { return null; }\n`);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("call-site cases", () => {
  it("reads literal props and plain-text children, skipping expressions, key and ref", () => {
    const code = `const a = <>
      <Button variant="ghost" size={2} block key="k" ref={r} onClick={go} label={\`hi\`}>Save {"now"}</Button>
      <Ui.Button tone={'x'}><b>bold</b></Ui.Button>
      <ButtonGroup variant="no" />
    </>;`;
    expect(casesInSource(code, "a.tsx", "Button")).toEqual([
      { variant: "ghost", size: 2, block: true, label: "hi", children: "Save now" },
      { tone: "x" },
    ]);
  });

  it("dedupes by the props that change the look, defaults first, children kept as content", () => {
    const cases = distinctCases(
      [{ children: "A" }, { variant: "secondary", onClick: true }, { variant: "secondary", children: "B" }, { variant: "secondary", disabled: true }],
      MAX_CASES,
      "Button",
    );
    expect(cases).toEqual([{ children: "Button" }, { variant: "secondary", onClick: true, children: "B" }, { variant: "secondary", disabled: true }]);
    expect(distinctCases([{ variant: "a" }])).toEqual([{}, { variant: "a" }]);
    const many = Array.from({ length: 40 }, (_, i) => ({ n: i }));
    expect(distinctCases(many)).toHaveLength(MAX_CASES);
  });

  it("scans the project (not tests, node_modules or inspa/drafts) for a component's uses", () => {
    const cases = findCases(root, "Button");
    expect(cases.map(caseLabel)).toEqual([
      `children="Button"`,
      `variant="secondary" children="Export"`,
      `variant="secondary" disabled children="Export all"`,
    ]);
  });

  it("finds the file that exports a component", () => {
    expect(findComponentFile(root, "Button")).toBe("src/components/Button.tsx");
    expect(findComponentFile(root, "Nope")).toBeUndefined();
    expect(exportsName("export const Card = () => <div/>", "Card")).toBe(true);
    expect(exportsName("export { Card as default, Card }", "Card")).toBe(true);
    expect(exportsName("export const CardBody = 1", "Card")).toBe(false);
  });

  it("uses the entry module's local CSS imports as global styles", () => {
    expect(entryStyles(root)).toEqual(["src/tokens.css"]);
  });

  it("only accepts paths inside the root that exist", () => {
    expect(safeRelative(root, "src/components/Button.tsx")).toBe("src/components/Button.tsx");
    expect(safeRelative(root, "/src/tokens.css")).toBe("src/tokens.css");
    expect(safeRelative(root, "../etc/passwd")).toBeUndefined();
    expect(safeRelative(root, "src/../../x")).toBeUndefined();
    expect(safeRelative(root, "C:/Windows/win.ini")).toBeUndefined();
    expect(safeRelative(root, "src/missing.tsx")).toBeUndefined();
    expect(safeRelative(root, undefined)).toBeUndefined();
  });

  it("generates a module that imports the styles, the component and the wrapper", () => {
    const src = harnessModuleSource({
      name: "Button",
      file: "src/components/Button.tsx",
      cases: [{}, { variant: "secondary" }],
      styles: ["src/tokens.css"],
      wrapper: "src/Providers.tsx",
    });
    expect(importsOf(src)).toEqual([
      { from: "react", names: ["* as React"] },
      { from: "react-dom/client", names: ["createRoot"] },
      { from: "/src/tokens.css", names: [] },
      { from: "/src/components/Button.tsx", names: ["* as Mod"] },
      { from: "/src/Providers.tsx", names: ["default as Wrapper"] },
    ]);
    expect(src).toContain(`"label":"defaults"`);
    expect(src).toContain(`"label":"variant=\\"secondary\\""`);
    expect(harnessModuleSource({ name: "X", cases: [{}], styles: [] })).toContain("Couldn't find a component named");
  });
});

const base = (extra: InlineConfig = {}): InlineConfig => ({
  root,
  configFile: false,
  logLevel: "silent",
  oxc: { jsx: { runtime: "classic", pragma: "h" } },
  ...extra,
});

async function listen(handler: Parameters<typeof createHttpServer>[1]): Promise<{ http: Server; url: string }> {
  const http = createHttpServer(handler);
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  return { http, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}` };
}

describe("harness route (dev server)", () => {
  it("serves the page with the overlay client, and a module rendering each case", async () => {
    const server = await createServer(base({ plugins: [inspa()], server: { middlewareMode: true, hmr: false } }));
    const { http, url } = await listen(server.middlewares);
    try {
      const res = await fetch(`${url}${HARNESS_PATH}?name=Button&file=src/components/Button.tsx`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("/@inspa/client"); // the overlay works on the harness too
      const script = /src="(\/@inspa\/harness\?[^"]+)"/.exec(html)![1]!.replace(/&amp;/g, "&");
      expect(script).toContain("name=Button");
      // The raw module (the fixture has no React installed, so it can't be fully transformed).
      const load = async (u: string) => {
        const id = (await server.pluginContainer.resolveId(u))!.id;
        const out = await server.pluginContainer.load(id);
        return { code: typeof out === "string" ? out : (out?.code ?? "") };
      };
      const mod = await load(script);
      expect(mod?.code).toContain(`/src/components/Button.tsx`);
      expect(mod?.code).toContain(`/src/tokens.css`);
      expect(mod?.code).toContain(`"props":{"variant":"secondary","children":"Export"}`);
      expect((await fetch(`${url}${HARNESS_PATH}?name=../x`)).status).toBe(400);
      // A file outside the root is ignored: the component is looked up by name instead.
      const evil = await load(`${HARNESS_MODULE}?name=Button&file=../../etc/passwd`);
      expect(evil?.code).toContain(`/src/components/Button.tsx`);
      expect(evil?.code).not.toContain("passwd");
    } finally {
      http.close();
      await server.close();
    }
  });

  it("componentHarness: false turns the page off", async () => {
    const server = await createServer(
      base({ plugins: [inspa({ componentHarness: false })], server: { middlewareMode: true, hmr: false } }),
    );
    const { http, url } = await listen(server.middlewares);
    try {
      const html = await (await fetch(`${url}${HARNESS_PATH}?name=Button`)).text();
      expect(html).not.toContain("@inspa/harness");
    } finally {
      http.close();
      await server.close();
    }
  });
});

describe("library single render (#338)", () => {
  it("accepts only literal props and the four forced states", () => {
    expect(parseLibraryProps(`{"variant":"secondary","disabled":true,"n":2,"x":{"a":1},"bad key":1,"ref":"r"}`)).toEqual({
      variant: "secondary",
      disabled: true,
      n: 2,
    });
    expect(parseLibraryProps("nope")).toEqual({});
    expect(parseLibraryProps("[1]")).toEqual({});
    expect(parseLibraryState("hover")).toBe("hover");
    expect(parseLibraryState("focus-visible")).toBe("focus-visible");
    expect(parseLibraryState("visited")).toBeUndefined();
  });

  it("takes children text from the first real call site", () => {
    expect(fallbackChildren(findUses(root, "Button"))).toBe("New invoice");
    expect(fallbackChildren([{ variant: "a" }])).toBeUndefined();
  });

  it("generates a module that renders one instance, forces the state and reports tokens", () => {
    const code = singleModuleSource({
      name: "Button",
      file: "src/components/Button.tsx",
      props: { variant: "secondary" },
      state: "hover",
      children: "Export",
      styles: ["src/tokens.css"],
    });
    expect(importsOf(code)).toEqual([
      { from: "react", names: ["* as React"] },
      { from: "react-dom/client", names: ["createRoot"] },
      { from: STATES_VIRTUAL_ID, names: ["forcedCss"] },
      { from: "/src/tokens.css", names: [] },
      { from: "/src/components/Button.tsx", names: ["* as Mod"] },
    ]);
    expect(code).toContain(`const PROPS = Object.assign({}, {"variant":"secondary"});`);
    expect(code).toContain(`const KIDS = ["Export"];`);
    expect(code).toContain(`const STATE = "hover";`);
    expect(code).toContain("inspa-library:render");
    expect(code).toContain("needs props to render on its own");
    expect(singleModuleSource({ name: "Button", props: {}, styles: [] })).toContain(`const KIDS = [];`);
  });

  it("serves the single page without the overlay client, and resolves the states helper", async () => {
    const server = await createServer(base({ plugins: [inspa()], server: { middlewareMode: true, hmr: false } }));
    const { http, url } = await listen(server.middlewares);
    try {
      const props = encodeURIComponent(JSON.stringify({ variant: "secondary" }));
      const html = await (await fetch(`${url}${HARNESS_PATH}?name=Button&single=1&props=${props}&state=hover`)).text();
      expect(html).not.toContain("/@inspa/client");
      const script = /src="(\/@inspa\/harness\?[^"]+)"/.exec(html)![1]!.replace(/&amp;/g, "&");
      expect(script).toContain("single=1");
      expect(script).toContain("state=hover");
      const id = (await server.pluginContainer.resolveId(script))!.id;
      const out = await server.pluginContainer.load(id);
      const code = typeof out === "string" ? out : (out?.code ?? "");
      expect(code).toContain(`{"variant":"secondary"}`);
      expect(code).toContain(`const KIDS = ["New invoice"];`);
      const states = (await server.pluginContainer.resolveId(STATES_VIRTUAL_ID))!.id;
      expect(states).toMatch(/overlay[\\/](dist|src)[\\/]states\.(ts|js)$/); // in @inspa/overlay (#140)
      // The normal harness page still gets the overlay.
      expect(await (await fetch(`${url}${HARNESS_PATH}?name=Button`)).text()).toContain("/@inspa/client");
    } finally {
      http.close();
      await server.close();
    }
  });
});

describe("harness in production builds", () => {
  it("is never resolved by a build, even a preview build", () => {
    for (const opts of [{}, { preview: true }]) {
      const plugin = inspa(opts) as Plugin & {
        configResolved: (c: Partial<ResolvedConfig>) => void;
        resolveId: (id: string) => unknown;
      };
      plugin.configResolved({ root, command: "build" });
      expect(plugin.resolveId(`${HARNESS_MODULE}?name=Button`)).toBeNull();
    }
  });

  it("leaves no harness code in a preview build's output", async () => {
    const outDir = path.join(root, "dist-preview");
    await build(base({ plugins: [inspa({ preview: true })], build: { outDir, minify: false } }));
    const assets = path.join(outDir, "assets");
    const js = readdirSync(assets)
      .filter((f) => f.endsWith(".js"))
      .map((f) => readFileSync(path.join(assets, f), "utf8"))
      .join("\n");
    expect(js).toContain("data-inspa-overlay"); // the preview build has the overlay…
    expect(js).not.toContain(HARNESS_PATH); // …but not the component harness
    expect(js).not.toContain("ip-harness");
  });
});
