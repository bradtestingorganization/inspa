import ts from "typescript";
import { describe, expect, it } from "vitest";
import { addInspaScript, inspaScriptManual, newPagesApp } from "./nextOverlay.js";

const IMPORT = `import { InspaScript } from "@inspa/next/client";`;
const parses = (source: string, name = "x.tsx") =>
  ((ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.JSX) as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics ?? []).length === 0;

describe("addInspaScript in a root layout (App Router)", () => {
  const LAYOUT = `import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "App" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">
        {children}
      </body>
    </html>
  );
}
`;

  it("adds the import after the last one and the component last inside <body>, touching no other line", () => {
    const r = addInspaScript(LAYOUT, "layout");
    expect(r.changed).toBe(true);
    expect(r.source).toBe(
      LAYOUT.replace(`import "./globals.css";\n`, `import "./globals.css";\n${IMPORT}\n`).replace(`        {children}\n`, `        {children}\n        <InspaScript />\n`),
    );
    expect(r.edits.join(" ")).toContain("<InspaScript />");
  });

  it("is a no-op on its own output, and when the file loads the overlay another way", () => {
    const once = addInspaScript(LAYOUT, "layout").source;
    expect(addInspaScript(once, "layout")).toMatchObject({ changed: false, alreadyConfigured: true, source: once });
    const loader = `import { loadInspaOverlay } from "@inspa/next/client";\n${LAYOUT}`;
    expect(addInspaScript(loader, "layout")).toMatchObject({ changed: false, alreadyConfigured: true });
  });

  it("handles a one-line <body>, single quotes without semicolons, and an arrow component exported by name", () => {
    const src = `import './globals.css'\n\nconst Layout = ({ children }) => <html><body>{children}</body></html>\n\nexport default Layout\n`;
    const r = addInspaScript(src, "layout", "layout.jsx");
    expect(r.source).toBe(`import './globals.css'\nimport { InspaScript } from '@inspa/next/client'\n\nconst Layout = ({ children }) => <html><body>{children}<InspaScript /></body></html>\n\nexport default Layout\n`);
  });

  it("keeps tabs and CRLF line endings", () => {
    const src = `export default function L({ children }) {\r\n\treturn (\r\n\t\t<html>\r\n\t\t\t<body>\r\n\t\t\t\t<Providers>{children}</Providers>\r\n\t\t\t</body>\r\n\t\t</html>\r\n\t);\r\n}\r\n`;
    const r = addInspaScript(src, "layout", "layout.js");
    expect(r.source).toBe(
      `${IMPORT}\r\n\r\n` + src.replace(`\t\t\t\t<Providers>{children}</Providers>\r\n`, `\t\t\t\t<Providers>{children}</Providers>\r\n\t\t\t\t<InspaScript />\r\n`),
    );
  });

  it("puts the import below a \"use client\" directive and a leading comment", () => {
    const r = addInspaScript(`// root layout\n"use client";\n\nexport default function L({ children }) {\n  return <html><body>{children}</body></html>;\n}\n`, "layout", "layout.jsx");
    expect(r.source.startsWith(`// root layout\n"use client";\n${IMPORT}\n`)).toBe(true);
  });

  it("is not fooled by <body> in a comment or a string", () => {
    const src = `// <body>{children}</body>\nconst hint = "</body>";\nexport default function L({ children }) {\n  return (\n    <html>\n      <body>\n        {children}\n      </body>\n    </html>\n  );\n}\n`;
    const r = addInspaScript(src, "layout");
    expect(r.source).toContain(`        {children}\n        <InspaScript />\n      </body>`);
    expect(r.source).toContain(`// <body>{children}</body>\n${IMPORT}\n\nconst hint = "</body>";\n`);
  });

  it("refuses, leaving the file alone, when there is no <body> of its own to add to", () => {
    for (const src of [
      `import Shell from "./shell";\nexport default function L({ children }) {\n  return <Shell>{children}</Shell>;\n}\n`,
      `export default function L({ children }) {\n  return <html><body /></html>;\n}\n`,
      `export default function L({ children, dark }) {\n  if (dark) return <html><body className="dark">{children}</body></html>;\n  return <html><body>{children}</body></html>;\n}\n`,
      `export { default } from "./layout-impl";\n`,
      `export default function L({ children }) {\n  return <html><body>{children}</body></html>\n`,
    ]) {
      const r = addInspaScript(src, "layout");
      expect(r.changed, src).toBe(false);
      expect(r.reason, src).toBeTruthy();
      expect(r.source).toBe(src);
    }
  });
});

describe("addInspaScript in a custom App (Pages Router)", () => {
  it("wraps a bare returned element in a fragment with the component after it", () => {
    const src = `import type { AppProps } from "next/app";\nimport "../styles.css";\n\nexport default function App({ Component, pageProps }: AppProps) {\n  return <Component {...pageProps} />;\n}\n`;
    const r = addInspaScript(src, "app");
    expect(r.source).toBe(
      `import type { AppProps } from "next/app";\nimport "../styles.css";\n${IMPORT}\n\nexport default function App({ Component, pageProps }: AppProps) {\n  return (\n    <>\n      <Component {...pageProps} />\n      <InspaScript />\n    </>\n  );\n}\n`,
    );
    expect(addInspaScript(r.source, "app").alreadyConfigured).toBe(true);
  });

  it("wraps a parenthesised multi-line root, one step deeper, keeping the file's 4-space indent", () => {
    const src = `import Layout from "../components/Layout";\n\nfunction MyApp({ Component, pageProps }) {\n    return (\n        <Layout>\n            <Component {...pageProps} />\n        </Layout>\n    );\n}\n\nexport default MyApp;\n`;
    const r = addInspaScript(src, "app", "_app.js");
    expect(r.source).toContain(
      `    return (\n        <>\n            <Layout>\n                <Component {...pageProps} />\n            </Layout>\n            <InspaScript />\n        </>\n    );\n`,
    );
    expect(parses(r.source, "_app.js")).toBe(true);
  });

  it("adds to a fragment that is already the root", () => {
    const src = `export default function App({ Component, pageProps }) {\n  return (\n    <>\n      <Nav />\n      <Component {...pageProps} />\n    </>\n  );\n}\n`;
    const r = addInspaScript(src, "app", "_app.jsx");
    expect(r.source).toContain(`      <Component {...pageProps} />\n      <InspaScript />\n    </>`);
  });

  it("finds the component behind a wrapper, an arrow with an expression body, and a class", () => {
    const wrapped = `import { appWithTranslation } from "next-i18next";\nconst MyApp = ({ Component, pageProps }) => <Component {...pageProps} />;\nexport default appWithTranslation(MyApp);\n`;
    const a = addInspaScript(wrapped, "app", "_app.js");
    expect(a.source).toContain(`const MyApp = ({ Component, pageProps }) => (\n  <>\n    <Component {...pageProps} />\n    <InspaScript />\n  </>\n);`);

    const cls = `import App from "next/app";\n\nexport default class MyApp extends App {\n  render() {\n    const { Component, pageProps } = this.props;\n    return <Component {...pageProps} />;\n  }\n}\n`;
    const c = addInspaScript(cls, "app", "_app.js");
    expect(c.source).toContain(`    return (\n      <>\n        <Component {...pageProps} />\n        <InspaScript />\n      </>\n    );`);
    expect(parses(c.source, "_app.js")).toBe(true);
  });

  it("does not count a return inside a nested callback", () => {
    const src = `export default function App({ Component, pageProps }) {\n  const title = useMemo(() => {\n    return "x";\n  }, []);\n  return <Component {...pageProps} title={title} />;\n}\n`;
    expect(addInspaScript(src, "app", "_app.js").changed).toBe(true);
  });

  it("refuses what it cannot place safely, leaving the file alone", () => {
    for (const src of [
      // two returns
      `export default function App({ Component, pageProps }) {\n  if (pageProps.bare) return <Component {...pageProps} />;\n  return <Layout><Component {...pageProps} /></Layout>;\n}\n`,
      // not JSX
      `export default function App({ Component, pageProps }) {\n  return createElement(Component, pageProps);\n}\n`,
      // a template literal that spans lines would change if it were re-indented
      "export default function App({ Component, pageProps }) {\n  return (\n    <Layout css={`\n  color: red;\n`}>\n      <Component {...pageProps} />\n    </Layout>\n  );\n}\n",
      // the name is taken
      `const InspaScript = () => null;\nexport default function App({ Component, pageProps }) {\n  return <Component {...pageProps} />;\n}\n`,
      // a component from another file
      `import App from "../app-impl";\nexport default App;\n`,
    ]) {
      const r = addInspaScript(src, "app", "_app.js");
      expect(r.changed, src).toBe(false);
      expect(r.reason, src).toBeTruthy();
      expect(r.source).toBe(src);
    }
  });
});

describe("what init writes or prints when there is no file to edit", () => {
  it("a new custom App is Next's default plus the component, typed only for TypeScript", () => {
    expect(newPagesApp(true)).toContain(`import type { AppProps } from "next/app";`);
    expect(newPagesApp(false)).not.toContain("AppProps");
    for (const [source, name] of [
      [newPagesApp(true), "_app.tsx"],
      [newPagesApp(false), "_app.js"],
    ] as const) {
      expect(source).toContain("<Component {...pageProps} />\n      <InspaScript />");
      expect(parses(source, name)).toBe(true);
      expect(addInspaScript(source, "app", name).alreadyConfigured).toBe(true);
    }
  });

  it("the lines to paste name the file, the import and where the component goes", () => {
    expect(inspaScriptManual("layout", "src/app/layout.tsx")).toContain(`// src/app/layout.tsx\n${IMPORT}`);
    expect(inspaScriptManual("layout", "app/layout.tsx")).toContain("inside <body>");
    expect(inspaScriptManual("app", "pages/_app.tsx")).toContain("<Component {...pageProps} />\n  <InspaScript />");
  });
});
