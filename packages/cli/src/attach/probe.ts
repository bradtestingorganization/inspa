/** One HTTP GET against a local server, for the attach module (#1427). Never throws. */
import http from "node:http";

export interface ProbeResponse {
  status: number;
  contentType: string;
  location: string | null;
  /** The first `maxBytes` of the body, as text. */
  body: string;
  /** The address the connection reached (tells which listener answered for "localhost"). */
  remoteAddress: string | null;
  remoteFamily: 4 | 6 | null;
}

export type Probe = (url: string, opts?: { timeoutMs?: number; maxBytes?: number }) => Promise<ProbeResponse | null>;

/** The hosts a dev server on this machine can be bound to, in the order they are tried. */
export const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"] as const;

export function originOf(host: string, port: number): string {
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** GET `url`; null when nothing answers HTTP there within `timeoutMs` (default 1500). */
export const httpProbe: Probe = (url, opts = {}) =>
  new Promise((resolve) => {
    const maxBytes = opts.maxBytes ?? 256 * 1024;
    let settled = false;
    const done = (value: ProbeResponse | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
      req.destroy();
    };
    const req = http.get(url, { agent: false, headers: { accept: "text/html,*/*;q=0.8", "accept-encoding": "identity" } }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () =>
        done({
          status: res.statusCode ?? 0,
          contentType: String(res.headers["content-type"] ?? "").toLowerCase(),
          location: res.headers.location ?? null,
          body: Buffer.concat(chunks).toString("utf8"),
          remoteAddress: res.socket.remoteAddress ?? null,
          remoteFamily: res.socket.remoteFamily === "IPv6" ? 6 : res.socket.remoteFamily === "IPv4" ? 4 : null,
        });
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= maxBytes) finish();
      });
      res.on("end", finish);
      res.on("error", finish);
      res.on("close", finish);
    });
    const timer = setTimeout(() => done(null), opts.timeoutMs ?? 1500);
    req.on("error", () => done(null));
  });
