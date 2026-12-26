// A stand-in for Inspa Cloud (its server is the inspa-cloud repo), for the specs about sharing and context, and the
// cli's tests of both: a sign-in that waits for `allowed`, one link with one comment, the context kept there, and what it
// was sent.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** What Inspa Cloud was asked, and a stand-in for its answers. */
export interface FakeCloud {
  url: string;
  close: () => void;
  allowed: boolean;
  off: boolean;
  token: string;
  blobs: Map<string, Buffer>;
  versions: Array<Record<string, unknown>>;
  published: Array<Record<string, unknown>>;
  comments: Array<Record<string, unknown>>;
  changed: Array<Record<string, unknown>>;
  /** What is kept of a project's context, by its name. */
  context: Map<string, Record<string, unknown> & { sha: string; size: number }>;
}

export const LINK = "abcdefgh234567abcdef";

export async function startFakeCloud(): Promise<FakeCloud> {
  const cloud = {
    allowed: false,
    off: false,
    token: `t-${Date.now()}`,
    blobs: new Map(),
    versions: [],
    published: [],
    comments: [],
    changed: [],
    context: new Map(),
  } as unknown as FakeCloud;
  const detail = () => ({
    id: LINK,
    url: `${cloud.url}/p/${LINK}`,
    project: "shop",
    title: "Shop",
    password: false,
    comments: true,
    expiresAt: null,
    off: cloud.off,
    history: true,
    version: cloud.published.length,
    createdAt: 1,
    updatedAt: 1,
    views: 0,
    openComments: 1,
    good: 1,
    changes: 0,
    versions: cloud.published.map((p, i) => ({ number: i + 1, bytes: 1, note: p.note ?? null, at: 1, current: i === cloud.published.length - 1 })).reverse(),
    verdicts: [{ name: "Theo", good: true, version: 1, at: 1 }],
    thread: [
      {
        id: "c1",
        version: 1,
        parent: null,
        author: "Ana",
        body: "Bigger",
        page: "/invoices",
        place: { el: "h1", x: 0, y: 0, what: "Shop" },
        resolved: false,
        at: 1,
      },
    ],
  });
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const send = (status: number, body?: unknown) =>
      res.writeHead(status, { "content-type": "application/json" }).end(body === undefined ? "" : JSON.stringify(body));
    const at = `${req.method} ${req.url!.split("?")[0]}`;
    if (at.startsWith("PUT /api/blobs/")) {
      cloud.blobs.set(at.slice("PUT /api/blobs/".length), raw);
      return send(204);
    }
    const body = raw.length ? (JSON.parse(raw.toString()) as Record<string, unknown>) : {};
    if (at === "POST /api/cli/login/start")
      return send(201, { code: "c", url: `${cloud.url}/allow`, expiresAt: new Date(Date.now() + 60_000).toISOString(), interval: 1 });
    if (at === "POST /api/cli/login/poll")
      return cloud.allowed
        ? send(200, { status: "approved", secret: cloud.token, token: { id: "1", name: "x" }, user: { id: "1", name: "Bo", email: "bo@inspa.invalid" } })
        : send(200, { status: "pending" });
    if (req.headers.authorization !== `Bearer ${cloud.token}`) return send(401, { message: "Sign in." });
    if (at === "GET /api/me") return send(200, { user: {}, filesOrigin: "https://files.invalid" });
    if (at === "POST /api/versions") {
      cloud.versions.push(body);
      return send(201, { missing: (body.files as Array<{ sha: string }>).map((f) => f.sha).filter((s) => !cloud.blobs.has(s)) });
    }
    if (at.endsWith("/publish")) {
      cloud.published.push(body);
      return send(201, detail());
    }
    if (at === `PATCH /api/shares/${LINK}`) {
      cloud.changed.push(body);
      if (typeof body.off === "boolean") cloud.off = body.off;
    }
    const named = new URL(req.url!, "http://cloud").searchParams.get("name") ?? "";
    if (at === "GET /api/context/file") return res.writeHead(200).end(cloud.blobs.get(cloud.context.get(named)!.sha));
    if (at === "DELETE /api/context") {
      cloud.context.delete(named);
      cloud.context.delete(`${named}.frames.jpg`);
      return send(204);
    }
    if (at === "POST /api/context") {
      const { name, sha, size, title, kind } = body as { name: string; sha: string; size: number; title: string; kind: string };
      cloud.context.set(name, { name, sha, size, title, kind, at: Date.now() });
      return send(201, { missing: !cloud.blobs.has(sha) });
    }
    if (at === "GET /api/context") {
      const items = [...cloud.context.values()];
      const MB = 1024 * 1024;
      return send(200, { items, used: items.reduce((n, i) => n + i.size, 0), limits: { file: 25 * MB, project: 100 * MB, items: 200 } });
    }
    if (at === "GET /api/shares") return send(200, { shares: cloud.published.length ? [detail()] : [] });
    if (at === `POST /api/shares/${LINK}/comments`) cloud.comments.push(body);
    if (at.startsWith("GET /api/shares/zz")) return send(404, { message: "This link is gone." });
    return send(200, detail());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cloud.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cloud.close = () => server.close();
  return cloud;
}
