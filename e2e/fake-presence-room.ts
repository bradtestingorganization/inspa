// A local stand-in for Inspa Cloud's editor-presence room (#724), for e2e only. It speaks the room's side of what the
// inspa server's relay expects (packages/cli/src/presence-relay.ts): `GET /api/w/:slug/editor-presence?project=` is an
// event stream that starts with `hello` {you, token, members, heartbeatMs, idleMs} and then carries the others'
// `join` / `update` {member} and `leave` {id, reason}; `POST` the same path with {id, token, cursor?, view?, focus?}
// updates that member and tells everyone else. Every connection is a new person, so two tabs on one inspa server are
// two teammates.
//
// The relay finds Cloud through `inspa login`'s credentials file (INSPA_CONFIG_DIR) and the workspace through
// INSPA_CLOUD_WORKSPACE, so pointing it here needs no change to packages/cli: `env` below is what to start inspa
// with. No real Cloud and no real credential: the token is random hex made at run time, and the room checks nothing
// but that a member's room token matches the one its hello gave out.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Member {
  id: string;
  name: string;
  color: string;
  cursor: unknown;
  view: unknown;
  focus: unknown;
}

export interface FakePresenceRoom {
  /** The room's base URL (what the credentials file names as `cloud`). */
  url: string;
  /** Env for `startInspa`: the credentials dir and the workspace, so the relay joins this room. */
  env: NodeJS.ProcessEnv;
  /** People in the room now. */
  members: () => number;
  close: () => Promise<void>;
}

const PEOPLE: Array<[string, string]> = [
  ["Maya", "#0e9f6e"],
  ["Dev", "#0e7490"],
  ["Ana", "#b45309"],
  ["Sam", "#6d28d9"],
];

export async function startFakePresenceRoom(workspace = "e2e"): Promise<FakePresenceRoom> {
  const room = new Map<string, { member: Member; token: string; res: ServerResponse }>();
  let n = 0;
  const tell = (except: string, event: string, data: unknown) => {
    for (const [id, c] of room) if (id !== except && !c.res.writableEnded) c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://room");
    if (req.method === "GET" && u.pathname === "/api/me") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ workspaces: [{ slug: workspace }] }));
      return;
    }
    if (!/^\/api\/w\/[^/]+\/editor-presence$/.test(u.pathname)) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === "GET") {
      const [name, color] = PEOPLE[n % PEOPLE.length]!;
      const member: Member = { id: `m${++n}`, name, color, cursor: null, view: null, focus: null };
      const token = randomBytes(12).toString("hex");
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.flushHeaders();
      const members = [...room.values()].map((c) => c.member);
      res.write(`event: hello\ndata: ${JSON.stringify({ you: member, token, members, heartbeatMs: 10_000, idleMs: 10_000 })}\n\n`);
      room.set(member.id, { member, token, res });
      tell(member.id, "join", { member });
      req.on("close", () => {
        room.delete(member.id);
        tell(member.id, "leave", { id: member.id, reason: "left" });
      });
      return;
    }
    if (req.method === "POST") {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        let b: Record<string, unknown> = {};
        try {
          b = JSON.parse(body) as Record<string, unknown>;
        } catch {
          // An empty body is a heartbeat with nothing in it.
        }
        const c = typeof b.id === "string" ? room.get(b.id) : undefined;
        if (!c || c.token !== b.token) {
          res.writeHead(410, { "content-type": "application/json" }).end(JSON.stringify({ error: "not in the room" }));
          return;
        }
        for (const k of ["cursor", "view", "focus"] as const) if (k in b) c.member[k] = b[k];
        tell(c.member.id, "update", { member: c.member });
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      });
      return;
    }
    res.writeHead(405).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // `inspa login`'s file, pointing at this room. The token is random hex made now, nothing shaped like a real one.
  const dir = mkdtempSync(join(tmpdir(), "inspa-e2e-room-"));
  writeFileSync(
    join(dir, "credentials.json"),
    JSON.stringify({
      cloud: url,
      token: randomBytes(16).toString("hex"),
      tokenId: "e2e",
      tokenName: "e2e fake room",
      user: { id: "e2e", name: "E2E", email: null },
      createdAt: new Date().toISOString(),
    }),
  );
  return {
    url,
    env: { INSPA_CONFIG_DIR: dir, INSPA_CLOUD_WORKSPACE: workspace },
    members: () => room.size,
    close: async () => {
      for (const c of room.values()) c.res.end();
      room.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
