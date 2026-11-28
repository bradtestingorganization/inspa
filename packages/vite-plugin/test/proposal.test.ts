import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type InlineConfig, type Plugin, type ResolvedConfig } from "vite";
import { importsOf } from "./generated.js";
import inspa from "../src/index.js";
import { PROPOSAL_MODULE, PROPOSAL_PATH, isProposalName, proposalModuleFile, proposalModuleSource, proposalNameFromPath } from "../src/proposal.js";

let root: string;

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "inspa-proposal-")));
  mkdirSync(path.join(root, "src"), { recursive: true });
  mkdirSync(path.join(root, "inspa", "drafts", "status-cell"), { recursive: true });
  writeFileSync(path.join(root, "index.html"), `<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`);
  writeFileSync(path.join(root, "src", "tokens.css"), `:root { --color-accent: #2b59ff; }\n`);
  writeFileSync(path.join(root, "src", "main.tsx"), `import "./tokens.css";\nexport const h = (t: unknown, p: unknown) => ({ t, p });\n`);
  writeFileSync(
    path.join(root, "inspa", "drafts", "status-cell", "StatusCell.tsx"),
    `import { h } from "../../../src/main";\nexport function StatusCell({ status }: { status: string }) {\n  return <td>{status}</td>;\n}\nexport const proposalVariants = { Default: { status: "paid" } };\n`,
  );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const base = (extra: InlineConfig = {}): InlineConfig => ({ root, configFile: false, logLevel: "silent", oxc: { jsx: { runtime: "classic", pragma: "h" } }, ...extra });

async function listen(handler: Parameters<typeof createHttpServer>[1]): Promise<{ http: Server; url: string }> {
  const http = createHttpServer(handler);
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  return { http, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}` };
}

describe("component proposal sheet", () => {
  it("checks names and paths, and renders every variant from the module", () => {
    expect(isProposalName("StatusCell")).toBe(true);
    for (const bad of ["", "statusCell", "../x", "A-b", null]) expect(isProposalName(bad)).toBe(false);
    expect(proposalNameFromPath(`${PROPOSAL_PATH}/StatusCell/`)).toBe("StatusCell");
    expect(proposalNameFromPath("/__inspa/proto/x")).toBeNull();
    expect(proposalModuleFile("StatusCell")).toBe("inspa/drafts/status-cell/StatusCell.tsx");
    expect(proposalModuleFile("HTMLBox")).toBe("inspa/drafts/html-box/HTMLBox.tsx");
    // A name whose folder would be over 64 characters has no draft folder, so no file.
    expect(proposalModuleFile(`A${"b".repeat(64)}`)).toBeUndefined();
    expect(proposalModuleFile("../x")).toBeUndefined();
    const code = proposalModuleSource({ name: "StatusCell", file: "inspa/drafts/status-cell/StatusCell.tsx", styles: ["src/tokens.css"] });
    expect(importsOf(code).map((i) => i.from)).toEqual(["react", "react-dom/client", "/src/tokens.css", "/inspa/drafts/status-cell/StatusCell.tsx"]);
    expect(code).toContain("proposalVariants");
    expect(proposalModuleSource({ name: "Gone", styles: [] })).toContain(`No proposal named \\"Gone\\"`);
  });

  it("serves /__inspa/proposal/<Name> on the dev server with the overlay, stamping the proposal", async () => {
    const server = await createServer(base({ plugins: [inspa()], server: { middlewareMode: true, hmr: false } }));
    const { http, url } = await listen(server.middlewares);
    try {
      const res = await fetch(`${url}${PROPOSAL_PATH}/StatusCell`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("/@inspa/client");
      const script = /src="(\/@inspa\/proposal\?[^"]+)"/.exec(html)![1]!.replace(/&amp;/g, "&");
      const id = (await server.pluginContainer.resolveId(script))!.id;
      const out = await server.pluginContainer.load(id);
      expect(typeof out === "string" ? out : out?.code).toContain("/inspa/drafts/status-cell/StatusCell.tsx");
      const mod = await server.transformRequest("/inspa/drafts/status-cell/StatusCell.tsx");
      expect(mod?.code).toContain("inspa/drafts/status-cell/StatusCell.tsx:3");
      expect((await fetch(`${url}${PROPOSAL_PATH}/Missing`)).status).toBe(404);
      expect((await fetch(`${url}${PROPOSAL_PATH}/..%2Fx`)).status).toBe(404);
    } finally {
      http.close();
      await server.close();
    }
  });

  it("is never resolved by a build", () => {
    const plugin = inspa({ preview: true }) as Plugin & { configResolved: (c: Partial<ResolvedConfig>) => void; resolveId: (id: string) => unknown };
    plugin.configResolved({ root, command: "build" });
    expect(plugin.resolveId(`${PROPOSAL_MODULE}?name=StatusCell`)).toBeNull();
  });
});
