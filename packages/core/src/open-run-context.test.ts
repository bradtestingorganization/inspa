import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { entryFiles, openRunContext } from "./open-run-context.js";

const LEDGERLY = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));

let tmp: string | undefined;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

describe("openRunContext (#1133)", () => {
  it("gives the demo's screens their page files, and the app shell", () => {
    const { openRun, anchor } = openRunContext(LEDGERLY, { visible: ["/invoices"], focus: "/invoices" });
    expect(anchor).toBe("src/main.tsx:1");
    expect(openRun.screens.find((s) => s.route === "/invoices")).toMatchObject({ file: "src/billing/InvoicesPage.tsx" });
    expect(openRun.shell).toEqual(["src/App.tsx"]);
    expect(openRun.focus).toBe("/invoices");
    expect(openRun.entry).toBeUndefined();
  });

  it("walks a router-less app's entry and what it imports", () => {
    tmp = mkdtempSync(join(tmpdir(), "inspa-open-ctx-"));
    mkdirSync(join(tmp, "src"));
    writeFileSync(join(tmp, "src/main.tsx"), 'import { App } from "./App.js";\nimport "./index.css";\nimport { createRoot } from "react-dom/client";\n');
    writeFileSync(join(tmp, "src/App.tsx"), 'import { Counter } from "./Counter";\nexport const App = () => <Counter />;\n');
    writeFileSync(join(tmp, "src/Counter.tsx"), "export const Counter = () => <button>0</button>;\n");
    writeFileSync(join(tmp, "src/index.css"), "body{}\n");
    expect(entryFiles(tmp)).toEqual(["src/main.tsx", "src/App.tsx", "src/Counter.tsx"]);
    const { openRun, anchor } = openRunContext(tmp);
    expect(openRun).toEqual({ screens: [], entry: ["src/main.tsx", "src/App.tsx", "src/Counter.tsx"] });
    expect(anchor).toBe("src/main.tsx:1");
  });
});
