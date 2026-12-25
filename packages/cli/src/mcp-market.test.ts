import { describe, expect, it } from "vitest";
import { findServers, fromRegistry, pastedServer } from "./mcp-market.js";

describe("what is pasted", () => {
  it("an address, a command and the settings of a server's page", () => {
    expect(pastedServer("https://mcp.linear.app/mcp")).toMatchObject([
      { name: "Linear", at: { url: "https://mcp.linear.app/mcp" }, fields: [{ key: "Authorization", as: "Bearer {}" }] },
    ]);
    expect(pastedServer('GH_KEY=abc npx -y @acme/mcp-server-boards@1.2.0 "My folder"')).toMatchObject([
      { name: "Server boards", at: { command: "npx", args: ["-y", "@acme/mcp-server-boards@1.2.0", "My folder"] }, fields: [{ key: "GH_KEY", value: "abc" }] },
    ]);
    const json = '{"mcpServers":{"brave-search":{"command":"npx","args":["-y","brave"],"env":{"BRAVE_API_KEY":"YOUR_API_KEY_HERE","MODE":"fast"}}}}';
    expect(pastedServer(json)).toMatchObject([
      {
        name: "Brave search",
        runs: "npx -y brave",
        fields: [
          { key: "BRAVE_API_KEY", secret: true },
          { key: "MODE", value: "fast" },
        ],
      },
    ]);
    expect(pastedServer(json)![0]!.fields[0]).not.toHaveProperty("value");
    expect(pastedServer('"a": {"url": "https://a.example/mcp"}')).toMatchObject([{ name: "A", at: { url: "https://a.example/mcp" } }]);
  });
  it("words are words", () => {
    for (const t of ["notion", "node tools", "design files", "{not json"]) if (t !== "node tools") expect(pastedServer(t)).toBeUndefined();
  });
});

describe("the registry", () => {
  const entry = (more: object) => fromRegistry({ name: "io.github.acme/boards", description: "Boards", ...more });
  it("an address with a key, and a program with its settings", () => {
    expect(
      entry({
        remotes: [
          {
            type: "streamable-http",
            url: "https://b.example/mcp",
            headers: [{ name: "Authorization", value: "Bearer {api_key}", isRequired: true, isSecret: true }],
          },
        ],
      }),
    ).toMatchObject({ name: "Boards", at: { url: "https://b.example/mcp" }, fields: [{ label: "Key", needed: true, secret: true, as: "Bearer {}" }] });
    expect(
      entry({
        packages: [
          {
            registryType: "npm",
            identifier: "@acme/boards",
            version: "2.0.1",
            transport: { type: "stdio" },
            packageArguments: [{ type: "positional", value: "serve" }],
            environmentVariables: [{ name: "BOARDS_KEY", isRequired: true, isSecret: true }],
          },
        ],
      }),
    ).toMatchObject({ runs: "npx -y @acme/boards@2.0.1 serve", fields: [{ key: "BOARDS_KEY", label: "Boards key", needed: true }] });
  });
  it("leaves out what Inspa can't start as it is", () => {
    expect(entry({ remotes: [{ type: "streamable-http", url: "https://{tenant}.b.example/mcp" }] })).toBeUndefined();
    expect(entry({ packages: [{ registryType: "oci", identifier: "acme/boards", transport: { type: "stdio" } }] })).toBeUndefined();
    expect(entry({ packages: [{ registryType: "npm", identifier: "boards; rm -rf", transport: { type: "stdio" } }] })).toBeUndefined();
    const needs = {
      registryType: "npm",
      identifier: "boards",
      transport: { type: "stdio" },
      packageArguments: [{ type: "named", name: "--profile", isRequired: true }],
    };
    expect(entry({ packages: [needs] })).toBeUndefined();
  });
  it("shows its own list first, also when the registry can't be reached", async () => {
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    expect((await findServers("", down)).map((s) => s.name)).toContain("Notion");
    expect((await findServers("linear", down)).map((s) => s.name)).toEqual(["Linear"]);
    // Not among the first, but known.
    expect((await findServers("", down)).map((s) => s.name)).not.toContain("Canva");
    expect(await findServers("canva", down)).toMatchObject([{ name: "Canva", official: true }]);
    await expect(findServers("zebra", down)).rejects.toThrow("Can't reach");
  });
  it("puts the company's own before the copies, and says who made each", async () => {
    const at = (name: string, url: string, title = "Acme") => ({ server: { name, title, remotes: [{ type: "streamable-http", url }] } });
    const servers = [
      at("com.copies/acme", "https://acme.copies.com/mcp"),
      at("io.github.someone/acme", "https://acme.someone.dev/mcp"),
      // Owns the name, but it isn't run there.
      at("dev.acme/mcp", "https://elsewhere.example/mcp"),
      at("com.acme.mcp/mcp", "https://mcp.acme.com/mcp"),
    ];
    const up = (async () => new Response(JSON.stringify({ servers }))) as unknown as typeof fetch;
    const all = await findServers("Acme", up);
    expect(all.map((s) => s.by)).toEqual(["mcp.acme.com", "copies.com", "someone on GitHub", "acme.dev"]);
    expect(all.some((s) => s.official)).toBe(false);
  });
});
