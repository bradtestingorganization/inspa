import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeAgentControls } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import { writeServerInfo } from "../../selection-api.js";
import { EDIT_STYLES_MAX } from "@inspa/protocol";
import { cssPropertyName, editStylesTool, NOT_RUNNING, tool } from "./edit-styles.js";
import type { StyleBrowser } from "./styles.js";
import { lockedRefusal } from "./variants.js";

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("\n");

let stub: Server | undefined;
const tmps: string[] = [];
afterEach(async () => {
  if (stub) await new Promise<void>((r) => stub!.close(() => r()));
  stub = undefined;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmpRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-edit-styles-"));
  tmps.push(root);
  return root;
}

/** A browser whose element computes `computed`; records what it was asked. */
function fakeBrowser(computed: Record<string, string>, opts: { missing?: boolean } = {}) {
  const calls = { launched: 0, goto: [] as string[], selector: [] as string[], props: [] as string[][] };
  const browser: StyleBrowser = {
    async newContext() {
      return {
        async newPage() {
          return {
            async goto(url: string) {
              calls.goto.push(url);
            },
            async waitForLoadState() {},
            locator(selector: string) {
              calls.selector.push(selector);
              return {
                first: () => ({
                  async waitFor() {
                    if (opts.missing) throw new Error("timeout");
                  },
                  async evaluate<R, A>(_fn: (el: unknown, arg: A) => R, arg: A): Promise<R> {
                    const names = arg as unknown as string[];
                    calls.props.push(names);
                    return Object.fromEntries(names.map((n) => [n, computed[n] ?? ""])) as R;
                  },
                }),
              };
            },
          };
        },
      };
    },
    async close() {},
  };
  return {
    calls,
    launch: async () => {
      calls.launched++;
      return browser;
    },
  };
}

interface Seen {
  url?: string;
  token?: string;
  body: unknown;
}

/** A stub Inspa server answering POST /api/style-edit with `status` + `answer`. */
async function stubServer(root: string, status: number, answer: unknown, seen: Seen[]): Promise<void> {
  stub = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ url: req.url, token: req.headers["x-inspa-token"] as string | undefined, body: raw ? JSON.parse(raw) : undefined });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((r) => stub!.listen(0, "127.0.0.1", r));
  await writeServerInfo(root, { url: `http://127.0.0.1:${(stub.address() as AddressInfo).port}/`, pid: process.pid, token: "tok" });
}

describe("MCP edit_styles (#143)", () => {
  it("is served from the protocol schema: src and styles required", () => {
    expect(tool.name).toBe("edit_styles");
    expect(tool.inputSchema.required).toEqual(["src", "styles"]);
  });

  it("reads each property's computed value on the page, then writes through Inspa's style edit as one step", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    await stubServer(root, 200, { ok: true, files: ["src/Card.css"], message: "padding-top 8px → var(--space-3) in .card", step: 4 }, seen);
    const fake = fakeBrowser({ "padding-top": "8px", color: "rgb(0, 0, 0)" });
    const r = await editStylesTool({ launch: fake.launch }).run(
      { src: " src/Card.tsx:3:5 ", styles: { paddingTop: "var(--space-3)", color: " var(--color-accent) " } },
      { root },
    );
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe("padding-top 8px → var(--space-3) in .card (src/Card.css). Step 4 in the designer's History; one Undo takes it back.");
    expect(fake.calls.props).toEqual([["padding-top", "color"]]);
    expect(fake.calls.selector[0]).toContain("src/Card.tsx:3:5");
    expect(seen).toEqual([
      {
        url: "/api/style-edit",
        token: "tok",
        body: {
          src: "src/Card.tsx:3:5",
          changes: [
            { prop: "padding-top", value: "var(--space-3)", from: "8px" },
            { prop: "color", value: "var(--color-accent)", from: "rgb(0, 0, 0)" },
          ],
        },
      },
    ]);
  });

  it("sends the element's token, which a project without the build plugin asks for", async () => {
    const root = tmpRoot();
    mkdirSync(path.join(root, "src"));
    writeFileSync(path.join(root, "src/Card.tsx"), "export const Card = () => (\n  <div />\n);\n");
    const seen: Seen[] = [];
    await stubServer(root, 200, { ok: true, files: [], message: "ok" }, seen);
    await editStylesTool({ launch: fakeBrowser({ gap: "16px" }).launch }).run({ src: "src/Card.tsx:2:3", styles: { gap: "8px" } }, { root });
    expect((seen[0]!.body as { src: string }).src).toMatch(/^src\/Card\.tsx:2:3#[0-9a-f]{16}\.[0-9a-f]{16}$/);
  });

  it("reads the page at `url` when given (the dev server), and refuses a non-local one", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    await stubServer(root, 200, { ok: true, files: [], message: "ok" }, seen);
    const fake = fakeBrowser({ gap: "16px" });
    const r = await editStylesTool({ launch: fake.launch }).run(
      { src: "a.tsx:1:1", url: "http://localhost:5173/invoices", styles: { gap: "var(--space-5)" } },
      { root },
    );
    expect(r.isError, text(r)).toBeFalsy();
    expect(fake.calls.goto).toEqual(["http://localhost:5173/invoices"]);
    const remote = await editStylesTool({ launch: fake.launch }).run({ src: "a.tsx:1:1", url: "https://example.com/", styles: { gap: "1px" } }, { root });
    expect(remote.isError).toBe(true);
    expect(fake.calls.launched).toBe(1);
  });

  it("guardrails: refuses a locked element before any browser starts or anything is written", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    await stubServer(root, 200, { ok: true }, seen);
    writeAgentControls(root, { lock: "src/Card.tsx:3" });
    const fake = fakeBrowser({});
    const r = await editStylesTool({ launch: fake.launch }).run({ src: "src/Card.tsx:3:5", styles: { color: "red" } }, { root });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(lockedRefusal("src/Card.tsx:3"));
    expect(fake.calls.launched).toBe(0);
    expect(seen).toEqual([]);
  });

  it("passes Inspa's refusal through with a hint to edit the source, and nothing else", async () => {
    const root = tmpRoot();
    await stubServer(root, 422, { ok: false, reason: "mismatch", agent: true, error: "The color of <p> on the page isn't what its rule sets." }, []);
    const r = await editStylesTool({ launch: fakeBrowser({ color: "red" }).launch }).run({ src: "a.tsx:1:1", styles: { color: "blue" } }, { root });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(
      "Inspa didn't write it directly: The color of <p> on the page isn't what its rule sets. Nothing was changed; edit the source instead, then call record_step.",
    );
  });

  it("says when Inspa is busy, missing, or the element isn't on the page", async () => {
    const root = tmpRoot();
    expect(text(await editStylesTool({ launch: fakeBrowser({}).launch }).run({ src: "a.tsx:1:1", styles: { color: "blue" } }, { root }))).toBe(NOT_RUNNING);
    await stubServer(root, 409, { ok: false, reason: "busy", error: "Another edit" }, []);
    expect(text(await editStylesTool({ launch: fakeBrowser({}).launch }).run({ src: "a.tsx:1:1", styles: { color: "blue" } }, { root }))).toMatch(
      /^Inspa is running another edit/,
    );
    const missing = await editStylesTool({ launch: fakeBrowser({}, { missing: true }).launch }).run({ src: "a.tsx:1:1", styles: { color: "blue" } }, { root });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toMatch(/^No element with data-inspa-src=/);
  });

  it("refuses bad property names and values, and more properties than one write takes", async () => {
    const root = tmpRoot();
    const run = (styles: Record<string, string>) => editStylesTool({ launch: fakeBrowser({}).launch }).run({ src: "a.tsx:1:1", styles }, { root });
    expect(text(await run({ "!x": "1" }))).toBe('Not a CSS property name: "!x"');
    expect(text(await run({ color: "red; background: blue" }))).toMatch(/must be one CSS value/);
    expect(text(await run({ paddingTop: "1px", "padding-top": "2px" }))).toBe('"padding-top" is set twice.');
    const many = Object.fromEntries(Array.from({ length: EDIT_STYLES_MAX + 1 }, (_, i) => [`--x${i}`, "1"]));
    expect(text(await run(many))).toBe("Invalid arguments for edit_styles: `styles`: Set 1-20 properties.");
    expect(cssPropertyName("--space-3")).toBe("--space-3");
    expect(cssPropertyName("borderTopLeftRadius")).toBe("border-top-left-radius");
  });
});
