/**
 * Settings › Connections, engine side (#314, C10): `GET /api/mcp/status` (`project.mcpStatus`) says whether
 * `inspa mcp` is running for this project, and `/api/settings` keeps a daily cost cap per agent.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { findCommand, getMcpStatusCommand, getSettingsCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mcpServerEntry } from "../init-agent.js";
import { inspaHere } from "../inspa-command.js";
import { mcpPresenceDir, readMcpPresence, writeMcpPresence } from "../mcp/presence.js";
import { runMcpServer } from "../mcp/server.js";
import { startInspaServer, type InspaServer } from "../server.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));

let dir: string;
let server: InspaServer;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-mcp-status-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }));
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    projectRoot: dir,
  });
});

afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const status = async () => {
  const res = await fetch(new URL("/api/mcp/status", server.url));
  const body = await res.json();
  expect(getMcpStatusCommand.response.safeParse(body).success, JSON.stringify(body)).toBe(true);
  return {
    status: res.status,
    body: body as {
      state: string;
      clients: string[];
      processes: Array<{ pid: number }>;
      configured: string[];
      command: string;
    },
  };
};

/** Start `inspa mcp` in this process over an in-memory transport, and connect a client named `name`. */
async function startMcp(name: string, pid: number) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const done = runMcpServer({
    root: dir,
    transport: serverSide,
    stdin: new PassThrough(),
    log: () => undefined,
    pid,
  });
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(clientSide);
  return { client, done };
}

describe("GET /api/mcp/status (#314, C10)", () => {
  it("is the project.mcpStatus command and says stopped when nothing serves the project", async () => {
    expect(findCommand("GET", "/api/mcp/status")?.name).toBe("project.mcpStatus");
    const { status: code, body } = await status();
    expect(code).toBe(200);
    expect(body).toEqual({
      state: "stopped",
      clients: [],
      processes: [],
      configured: [],
      command: inspaHere("mcp"),
      addCommand: `claude mcp add inspa -- ${inspaHere("mcp")}`,
    });
    expect(
      (
        await fetch(new URL("/api/mcp/status", server.url), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: new URL(server.url).origin,
          },
          body: "{}",
        })
      ).status,
    ).toBe(405);
  });

  it("says running, with the client's name, while inspa mcp serves the project, and stopped once it ends", async () => {
    // This test process stands in for the `inspa mcp` process: its pid is alive.
    const { client, done } = await startMcp("claude-code", process.pid);
    await expect.poll(async () => (await status()).body.clients).toEqual(["claude-code"]);
    const running = (await status()).body;
    expect(running.state).toBe("running");
    expect(running.processes).toEqual([expect.objectContaining({ pid: process.pid, client: "claude-code" })]);

    await client.close();
    await expect(done).resolves.toBe(0);
    expect((await status()).body).toMatchObject({
      state: "stopped",
      clients: [],
      processes: [],
    });
    expect(readdirSync(mcpPresenceDir(dir))).toEqual([]);
  });

  it("drops the record of a process that died without cleaning up", () => {
    mkdirSync(join(dir, ".inspa"), { recursive: true });
    writeMcpPresence(dir, {
      pid: 111,
      startedAt: "2026-11-30T12:00:00.000Z",
      client: "cursor",
    });
    writeMcpPresence(dir, { pid: 222, startedAt: "2026-11-30T11:00:00.000Z" });
    writeFileSync(join(mcpPresenceDir(dir), "333.json"), "{ nope");
    const live = readMcpPresence(dir, (pid) => pid === 222);
    expect(live).toEqual([{ pid: 222, startedAt: "2026-11-30T11:00:00.000Z" }]);
    expect(readdirSync(mcpPresenceDir(dir))).toEqual(["222.json"]);
  });

  it("lists the agent config files that start inspa mcp, as inspa init writes them", async () => {
    const entry = mcpServerEntry();
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { inspa: entry } }));
    mkdirSync(join(dir, ".cursor"));
    writeFileSync(
      join(dir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: { other: { command: "node", args: ["x.js"] } },
      }),
    );
    expect((await status()).body.configured).toEqual([".mcp.json"]);
    writeFileSync(
      join(dir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: { inspa: { command: "inspa", args: ["mcp"] } },
      }),
    );
    expect((await status()).body.configured).toEqual([".mcp.json", ".cursor/mcp.json"]);
  });
});

describe("PUT /api/settings costCaps (#314, C10)", () => {
  const put = async (body: unknown) => {
    const res = await fetch(new URL("/api/settings", server.url), {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        origin: new URL(server.url).origin,
      },
      body: JSON.stringify(body),
    });
    return {
      status: res.status,
      body: (await res.json()) as {
        settings?: { costCaps?: Record<string, number> };
        error?: string;
      },
    };
  };

  it("round-trips a daily cap per agent, and removes one with null", async () => {
    const saved = await put({ costCaps: { claude: 5 } });
    expect(saved.status).toBe(200);
    expect(saved.body.settings?.costCaps).toEqual({ claude: 5 });
    expect(getSettingsCommand.response.safeParse(saved.body).success).toBe(true);

    const res = await fetch(new URL("/api/settings", server.url));
    const got = (await res.json()) as {
      settings: { costCaps?: Record<string, number> };
    };
    expect(got.settings.costCaps).toEqual({ claude: 5 });
    expect(getSettingsCommand.response.safeParse(got).success).toBe(true);

    expect((await put({ costCaps: { openai: 2 } })).body.settings?.costCaps).toEqual({ claude: 5, openai: 2 });
    expect((await put({ costCaps: { claude: null } })).body.settings?.costCaps).toEqual({ openai: 2 });
    expect((await put({ costCaps: null })).body.settings?.costCaps).toBeUndefined();
  });

  it("refuses a cap that isn't a positive amount with a plain reason", async () => {
    const bad = await put({ costCaps: { claude: 0 } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/costCaps/);
    expect(existsSync(join(dir, ".inspa", "settings.json"))).toBe(false);
  });
});
