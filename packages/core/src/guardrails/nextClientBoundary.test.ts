import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkNextClientBoundary, clientOnlyUse } from "./nextClientBoundary.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "inspa-next-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(files: Record<string, string>) {
  for (const [f, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, f)), { recursive: true });
    await writeFile(join(root, f), text);
  }
}

const SERVER_WITH_STATE = `import { useState } from "react";

export default function Page() {
  const [n, setN] = useState(0);
  return <p>{n}</p>;
}
`;

describe("checkNextClientBoundary (#1174)", () => {
  it("flags a Server Component that gained useState, with the line", async () => {
    await put({ "next.config.mjs": "export default {};\n", "app/page.tsx": SERVER_WITH_STATE });
    const findings = await checkNextClientBoundary({ root, files: ["app/page.tsx"] });
    expect(findings).toEqual([
      {
        file: "app/page.tsx",
        line: 4,
        kind: "client-boundary",
        value: "useState",
        message:
          'This file is a Server Component; `useState` needs "use client" at the top of the file (or move it into a client component).',
      },
    ]);
  });

  it("skips the same file marked \"use client\"", async () => {
    await put({ "next.config.js": "module.exports = {};\n", "app/page.tsx": `"use client";\n${SERVER_WITH_STATE}` });
    expect(await checkNextClientBoundary({ root, files: ["app/page.tsx"] })).toEqual([]);
  });

  it("flags onClick on a host element in app/page.tsx", async () => {
    await put({
      "next.config.ts": "export default {};\n",
      "app/page.tsx": `export default function Page() {\n  return (\n    <button onClick={() => alert("hi")}>Hi</button>\n  );\n}\n`,
    });
    expect(await checkNextClientBoundary({ root, files: ["app/page.tsx"] })).toEqual([
      expect.objectContaining({ file: "app/page.tsx", line: 3, value: "onClick" }),
    ]);
  });

  it("reports the first use and checks src/app too", async () => {
    await put({
      "next.config.mjs": "",
      "src/app/x/page.tsx": `import * as React from "react";\nconst w = window.innerWidth;\nexport default function P() { React.useEffect(() => {}); return null; }\n`,
    });
    expect(await checkNextClientBoundary({ root, files: ["src/app/x/page.tsx"] })).toEqual([
      expect.objectContaining({ line: 2, value: "window" }),
    ]);
  });

  it("ignores the pages router and files outside app/", async () => {
    await put({ "next.config.mjs": "", "pages/index.tsx": SERVER_WITH_STATE, "components/Thing.tsx": SERVER_WITH_STATE });
    expect(await checkNextClientBoundary({ root, files: ["pages/index.tsx", "components/Thing.tsx"] })).toEqual([]);
  });

  it("returns [] for a non-Next project without reading files", async () => {
    await put({ "app/page.tsx": SERVER_WITH_STATE });
    const read = vi.fn(async () => SERVER_WITH_STATE);
    expect(await checkNextClientBoundary({ root, files: ["app/page.tsx"], read })).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it("does not throw on a file that doesn't parse", async () => {
    await put({ "next.config.mjs": "", "app/page.tsx": "import { useState } from 'react';\nexport default function (( {\n  useState(\n" });
    await expect(checkNextClientBoundary({ root, files: ["app/page.tsx"] })).resolves.toEqual([]);
  });

  it("uses the read hook when given and skips deleted files", async () => {
    await put({ "next.config.mjs": "" });
    const findings = await checkNextClientBoundary({
      root,
      files: ["app/a/page.tsx", "app/gone/page.tsx"],
      read: async (f) => (f === "app/a/page.tsx" ? SERVER_WITH_STATE : undefined),
    });
    expect(findings.map((f) => f.file)).toEqual(["app/a/page.tsx"]);
  });
});

describe("clientOnlyUse", () => {
  it("ignores typeof window guards, custom hooks, handlers on components, and type-only imports", () => {
    const text = `import type { useState } from "react";
import { useThing } from "./thing";
import Form from "./Form";
export default function P() {
  if (typeof window === "undefined") useThing();
  return <Form onSubmit={undefined} />;
}
`;
    expect(clientOnlyUse("app/page.tsx", text)).toBeUndefined();
  });

  it("flags next/navigation hooks and aliased react hooks", () => {
    expect(clientOnlyUse("app/page.tsx", `import { useRouter } from "next/navigation";\nexport default function P() { useRouter(); return null; }\n`))
      .toEqual({ name: "useRouter", line: 2 });
    expect(clientOnlyUse("app/page.tsx", `import { useEffect as fx } from "react";\nfx(() => {});\n`)).toEqual({ name: "fx", line: 2 });
  });

  it("skips \"use server\" action modules", () => {
    expect(clientOnlyUse("app/actions.ts", `"use server";\nexport async function go() { document.title = "x"; }\n`)).toBeUndefined();
  });
});
