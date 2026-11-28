import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adjustFramingHeaders,
  createMetaCspRewriter,
  FRAME_ANCESTORS,
  frameAncestorsFor,
  isLoopbackTarget,
  rewriteMetaCsp,
  rewritePolicy,
  withNonce,
  type HeaderMap,
} from "./headers.js";
import { SCRIPT_TAG, startProxy, type ProxyHandle } from "./index.js";

const TARGET = "http://localhost:5173";
const HOST = "127.0.0.1:4500";
const SRC = `http://${HOST}/__inspa/`;
const ALLOW = { nonce: "Zm9vYmFy", source: SRC };
const fixed = () => "R2VuZXJhdGVk";
const adjust = (headers: HeaderMap) => adjustFramingHeaders(headers, { target: TARGET, proxyHost: HOST, nonce: fixed });

/** helmet 7's default Content-Security-Policy, as it sends it. */
const HELMET_CSP =
  "default-src 'self';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'self';img-src 'self' data:;object-src 'none';script-src 'self';script-src-attr 'none';style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests";

const directives = (policy: string) => policy.split(";").map((d) => d.trim()).filter(Boolean);

describe("isLoopbackTarget", () => {
  it("accepts this machine only", () => {
    for (const t of ["http://localhost:3000", "http://127.0.0.1:5173", "http://127.1.2.3", "http://[::1]:8080", "http://app.localhost:3000"]) expect(isLoopbackTarget(t)).toBe(true);
    for (const t of ["http://10.0.0.5:3000", "http://example.com", "http://localhost.example.com", "http://0.0.0.0:3000", "not a url"]) expect(isLoopbackTarget(t)).toBe(false);
  });

  it("refuses to change headers for anything else", () => {
    const headers: HeaderMap = { "X-Frame-Options": "DENY" };
    expect(() => adjustFramingHeaders(headers, { target: "http://192.168.1.4:3000", proxyHost: HOST })).toThrow(/this machine/);
    expect(headers).toEqual({ "X-Frame-Options": "DENY" });
  });
});

describe("rewritePolicy", () => {
  it("helmet's defaults: frame-ancestors opened to this machine, everything else byte for byte", () => {
    const r = rewritePolicy(HELMET_CSP, ALLOW);
    expect(r.frameAncestors).toBe(true);
    expect(r.scriptSrc).toBe(false); // 'self' already allows the proxy's own /__inspa/ files
    const before = directives(HELMET_CSP);
    const after = directives(r.policy);
    expect(after).toHaveLength(before.length);
    after.forEach((d, i) => expect(d).toBe(d.startsWith("frame-ancestors") ? `frame-ancestors ${FRAME_ANCESTORS}` : before[i]));
  });

  it("frame-ancestors 'none' becomes this machine's pages, never a wildcard", () => {
    const r = rewritePolicy("frame-ancestors 'none'", ALLOW);
    expect(r.policy).toBe(`frame-ancestors ${FRAME_ANCESTORS}`);
    for (const source of r.policy.split(/\s+/).slice(1)) expect(source).toMatch(/^('self'|http:\/\/(localhost|127\.0\.0\.1):\*)$/);
  });

  it("frame-ancestors names the Inspa UI's exact origin when the proxy knows its port", () => {
    expect(frameAncestorsFor(4400)).toBe("http://localhost:4400 http://127.0.0.1:4400");
    expect(frameAncestorsFor(undefined)).toBe(FRAME_ANCESTORS);
    expect(rewritePolicy("frame-ancestors 'none'; img-src 'self'", ALLOW, true, frameAncestorsFor(4400)).policy).toBe("frame-ancestors http://localhost:4400 http://127.0.0.1:4400; img-src 'self'");
  });

  it("a policy that already has the fresh nonce is unchanged", () => {
    const policy = "script-src 'nonce-Zm9vYmFy' 'strict-dynamic'; object-src 'none'";
    expect(rewritePolicy(policy, ALLOW)).toEqual({ policy, frameAncestors: false, scriptSrc: false });
  });

  it("a nonce-based policy gets the fresh nonce next to its own", () => {
    const r = rewritePolicy("script-src 'nonce-b3RoZXI=' 'strict-dynamic'", ALLOW);
    expect(r.policy).toBe("script-src 'nonce-b3RoZXI=' 'strict-dynamic' 'nonce-Zm9vYmFy'");
  });

  it("hashes: the proxy's /__inspa/ URL is added to script-src only", () => {
    const r = rewritePolicy("default-src 'none'; script-src 'sha256-abc=' 'sha384-def='; style-src 'self'", ALLOW);
    expect(r.policy).toBe(`default-src 'none'; script-src 'sha256-abc=' 'sha384-def=' ${SRC}; style-src 'self'`);
  });

  it("hashes with 'strict-dynamic' (where a URL is ignored): a nonce instead", () => {
    const r = rewritePolicy("script-src 'sha256-abc=' 'strict-dynamic'", ALLOW);
    expect(r.policy).toBe("script-src 'sha256-abc=' 'strict-dynamic' 'nonce-Zm9vYmFy'");
  });

  it("script-src-elem governs <script> when present; script-src is then left alone", () => {
    const r = rewritePolicy("script-src https://cdn.test; script-src-elem https://cdn.test", ALLOW);
    expect(r.policy).toBe(`script-src https://cdn.test; script-src-elem https://cdn.test ${SRC}`);
  });

  it("only default-src: a script-src copy gets the source, default-src itself is unchanged", () => {
    const r = rewritePolicy("default-src 'none'; img-src data:", ALLOW);
    expect(r.policy).toBe(`default-src 'none'; img-src data:; script-src ${SRC}`);
  });

  it("no script directive, no frame-ancestors: unchanged", () => {
    const policy = "img-src 'self'; upgrade-insecure-requests";
    expect(rewritePolicy(policy, ALLOW).policy).toBe(policy);
  });
});

describe("adjustFramingHeaders", () => {
  it("helmet: X-Frame-Options SAMEORIGIN removed, frame-ancestors opened to this machine", () => {
    const headers: HeaderMap = { "Content-Security-Policy": HELMET_CSP, "X-Frame-Options": "SAMEORIGIN", "Cross-Origin-Opener-Policy": "same-origin" };
    const r = adjust(headers);
    expect(headers["X-Frame-Options"]).toBeUndefined();
    expect(headers["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    expect(headers["Content-Security-Policy"]).toBe(HELMET_CSP.replace("frame-ancestors 'self'", `frame-ancestors ${FRAME_ANCESTORS}`));
    expect(r.changes).toEqual(expect.arrayContaining(["X-Frame-Options removed", "Content-Security-Policy frame-ancestors limited to the Inspa canvas"]));
  });

  it("a Next headers() config (X-Frame-Options DENY, nonce + strict-dynamic, frame-ancestors 'none'): a fresh nonce is added, the page's own stays", () => {
    const csp = "default-src 'self'; script-src 'self' 'nonce-TmV4dE5vbmNl' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'";
    const headers: HeaderMap = { "x-frame-options": "DENY", "content-security-policy": csp };
    const r = adjust(headers);
    expect(r.nonce).toBe("R2VuZXJhdGVk");
    expect(headers["x-frame-options"]).toBeUndefined();
    expect(headers["content-security-policy"]).toBe(
      csp.replace("'strict-dynamic'", "'strict-dynamic' 'nonce-R2VuZXJhdGVk'").replace("frame-ancestors 'none'", `frame-ancestors ${FRAME_ANCESTORS}`),
    );
  });

  it("multiple CSP headers and comma-joined policies: each one rewritten on its own", () => {
    const headers: HeaderMap = {
      "Content-Security-Policy": ["script-src 'nonce-Zmlyc3Q=' 'strict-dynamic', frame-ancestors 'none'", "script-src 'sha256-abc='; object-src 'none'"],
    };
    const r = adjust(headers);
    expect(r.nonce).toBe("R2VuZXJhdGVk");
    expect(headers["Content-Security-Policy"]).toEqual([
      `script-src 'nonce-Zmlyc3Q=' 'strict-dynamic' 'nonce-R2VuZXJhdGVk', frame-ancestors ${FRAME_ANCESTORS}`,
      `script-src 'sha256-abc=' ${SRC}; object-src 'none'`,
    ]);
  });

  // #1627 review: a nonce from one policy was copied into others, so the page's scripts ran where they had been blocked.
  it("a report-only policy's nonce never reaches an enforced policy", () => {
    const headers: HeaderMap = { "Content-Security-Policy": "script-src 'sha256-CCC=' 'strict-dynamic'", "Content-Security-Policy-Report-Only": "script-src 'nonce-REPORTONLY'" };
    adjust(headers);
    expect(headers["Content-Security-Policy"]).toBe("script-src 'sha256-CCC=' 'strict-dynamic' 'nonce-R2VuZXJhdGVk'");
    expect(headers["Content-Security-Policy-Report-Only"]).toBe("script-src 'nonce-REPORTONLY' 'nonce-R2VuZXJhdGVk'");
    expect(JSON.stringify(headers["Content-Security-Policy"])).not.toContain("REPORTONLY");
  });

  it("one enforced policy's nonce never reaches another", () => {
    const headers: HeaderMap = { "Content-Security-Policy": ["script-src 'nonce-A1'", "script-src 'sha256-B=' 'strict-dynamic'"] };
    adjust(headers);
    expect(headers["Content-Security-Policy"]).toEqual(["script-src 'nonce-A1' 'nonce-R2VuZXJhdGVk'", "script-src 'sha256-B=' 'strict-dynamic' 'nonce-R2VuZXJhdGVk'"]);
  });

  it("report-only gets the same treatment, and no enforced frame-ancestors means one is added after X-Frame-Options goes", () => {
    const headers: HeaderMap = { "X-Frame-Options": "DENY", "Content-Security-Policy-Report-Only": "script-src 'sha256-abc='; frame-ancestors 'none'; report-uri /csp" };
    const r = adjust(headers);
    expect(headers["Content-Security-Policy-Report-Only"]).toBe(`script-src 'sha256-abc=' ${SRC}; frame-ancestors ${FRAME_ANCESTORS}; report-uri /csp`);
    expect(headers["content-security-policy"]).toBe(`frame-ancestors ${FRAME_ANCESTORS}`);
    expect(r.nonce).toBe("R2VuZXJhdGVk");
    expect(r.changes).toEqual(expect.arrayContaining(["Content-Security-Policy-Report-Only script-src allows the Inspa script"]));
  });

  it("a page with no CSP and no X-Frame-Options: nothing changes", () => {
    const headers: HeaderMap = { "Content-Type": "text/html", "Set-Cookie": ["a=1", "b=2"] };
    const r = adjust(headers);
    expect(headers).toEqual({ "Content-Type": "text/html", "Set-Cookie": ["a=1", "b=2"] });
    expect(r.changes).toEqual([]);
  });
});

describe("meta tags", () => {
  it("withNonce puts the nonce on every script tag, and refuses a value that could break out of the attribute", () => {
    expect(withNonce(`<script src="/a.js"></script>${SCRIPT_TAG}`, "abc")).toBe(`<script nonce="abc" src="/a.js"></script>${SCRIPT_TAG.replace("<script", `<script nonce="abc"`)}`);
    expect(withNonce(SCRIPT_TAG, `x" onload="y`)).toBe(SCRIPT_TAG);
  });

  it("rewriteMetaCsp changes only a CSP meta tag's script directive", () => {
    const html = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'sha256-abc='; frame-ancestors 'none'"><meta name="x" content="script-src 'none'">`;
    const r = rewriteMetaCsp(html, ALLOW);
    expect(r.changed).toBe(true);
    expect(r.html).toBe(html.replace("script-src 'sha256-abc='", `script-src 'sha256-abc=' ${SRC}`));
  });

  it("single-quoted content and entities survive", () => {
    const html = `<META HTTP-EQUIV='content-security-policy' CONTENT='script-src &apos;nonce-b3RoZXI=&apos; &apos;strict-dynamic&apos;'>`;
    expect(rewriteMetaCsp(html, ALLOW).html).toBe(`<META HTTP-EQUIV='content-security-policy' CONTENT="script-src 'nonce-b3RoZXI=' 'strict-dynamic' 'nonce-Zm9vYmFy'">`);
  });

  it("the stream rewriter finds a tag split across chunks and stops at </head>", async () => {
    const chunks = [`<html><head><meta http-equiv="Content-Security-Policy" con`, `tent="script-src 'sha256-a='">`, `</head><body><meta http-equiv="Content-Security-Policy" content="script-src 'sha256-a='"></body>`];
    const out: Buffer[] = [];
    let changed = 0;
    await new Promise<void>((resolve, reject) => {
      Readable.from(chunks.map((c) => Buffer.from(c)))
        .pipe(createMetaCspRewriter(ALLOW, () => changed++))
        .on("data", (b: Buffer) => out.push(b))
        .on("end", resolve)
        .on("error", reject);
    });
    const text = Buffer.concat(out).toString();
    expect(text).toBe(chunks.join("").replace("script-src 'sha256-a='", `script-src 'sha256-a=' ${SRC}`));
    expect(changed).toBe(1);
  });
});

// The proxy in front of a fixture dev server that sends each header form.
const ROUTES: Record<string, { headers: Record<string, string | string[]>; body?: string }> = {
  "/deny": { headers: { "X-Frame-Options": "DENY" } },
  "/sameorigin": { headers: { "X-Frame-Options": "SAMEORIGIN" } },
  "/fa-none": { headers: { "Content-Security-Policy": "frame-ancestors 'none'" } },
  "/nonce": { headers: { "Content-Security-Policy": "script-src 'nonce-UGFnZU5vbmNl' 'strict-dynamic'; object-src 'none'; base-uri 'none'" } },
  "/hashes": { headers: { "Content-Security-Policy": "script-src 'sha256-abc='; img-src 'self'" } },
  "/report-only": { headers: { "Content-Security-Policy-Report-Only": "script-src 'sha256-abc='; frame-ancestors 'none'" } },
  "/meta": { headers: {}, body: `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="script-src 'sha256-abc=' 'strict-dynamic'"></head><body></body></html>` },
  "/multiple": { headers: { "Content-Security-Policy": ["frame-ancestors 'none'", "script-src 'nonce-UGFnZU5vbmNl'"] } },
  "/none": { headers: {} },
  // #1627 review's reproductions.
  "/repro-report-only": { headers: { "Content-Security-Policy": "script-src 'sha256-CCC=' 'strict-dynamic'", "Content-Security-Policy-Report-Only": "script-src 'nonce-REPORTONLY'" } },
  "/repro-two-enforced": { headers: { "Content-Security-Policy": ["script-src 'nonce-A1'", "script-src 'sha256-B=' 'strict-dynamic'"] } },
};
const PAGE = `<!doctype html><html><head><title>t</title></head><body>hi</body></html>`;

describe("the proxy (fixture dev server)", () => {
  let upstream: Server;
  let target: string;
  let proxy: ProxyHandle;
  let kept: ProxyHandle;
  let overlayDir: string;
  const adjusted: string[][] = [];

  const get = (base: string, p: string, headers: Record<string, string> = {}) =>
    new Promise<{ headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
      http
        .get(base + p, { headers, agent: false }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => resolve({ headers: res.headers, body: Buffer.concat(chunks).toString() }));
        })
        .on("error", reject);
    });

  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      const url = req.url ?? "/";
      if (url === "/app.js") {
        res.writeHead(200, { "Content-Type": "text/javascript", "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'" });
        res.end("export {}");
        return;
      }
      const route = ROUTES[url];
      if (!route) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html", ...route.headers });
      res.end(route.body ?? PAGE);
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    target = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    overlayDir = mkdtempSync(path.join(tmpdir(), "inspa-headers-overlay-"));
    mkdirSync(overlayDir, { recursive: true });
    writeFileSync(path.join(overlayDir, "client.js"), "export function installOverlay() {}\n");
    proxy = await startProxy({ target, root: overlayDir, overlayDir, onHeadersAdjusted: (c) => adjusted.push(c) });
    kept = await startProxy({ target, root: overlayDir, overlayDir, keepHeaders: true });
  });

  afterAll(async () => {
    await proxy.close();
    await kept.close();
    await new Promise((r) => upstream.close(r));
    rmSync(overlayDir, { recursive: true, force: true });
  });

  const self = () => `http://127.0.0.1:${proxy.port}/__inspa/`;
  const nonceOf = (body: string) => /<script nonce="([^"]+)" type="module" src="\/__inspa\/client.js">/.exec(body)?.[1];

  it("DENY and SAMEORIGIN: X-Frame-Options removed, framing limited to this machine", async () => {
    for (const p of ["/deny", "/sameorigin"]) {
      const r = await get(proxy.url, p);
      expect(r.headers["x-frame-options"]).toBeUndefined();
      expect(r.headers["content-security-policy"]).toBe(`frame-ancestors ${FRAME_ANCESTORS}`);
      expect(nonceOf(r.body)).toBeTruthy();
    }
    expect(adjusted).toHaveLength(1);
    expect(adjusted[0]).toContain("X-Frame-Options removed");
  });

  it("frame-ancestors 'none' is opened to this machine only", async () => {
    expect((await get(proxy.url, "/fa-none")).headers["content-security-policy"]).toBe(`frame-ancestors ${FRAME_ANCESTORS}`);
  });

  it("a strict nonce CSP: the tag carries a fresh nonce, added next to the page's own", async () => {
    const r = await get(proxy.url, "/nonce");
    const nonce = nonceOf(r.body)!;
    expect(nonce).not.toBe("UGFnZU5vbmNl");
    expect(r.headers["content-security-policy"]).toBe(`script-src 'nonce-UGFnZU5vbmNl' 'strict-dynamic' 'nonce-${nonce}'; object-src 'none'; base-uri 'none'`);
  });

  it("a hash CSP: only the proxy's /__inspa/ URL is added to script-src", async () => {
    expect((await get(proxy.url, "/hashes")).headers["content-security-policy"]).toBe(`script-src 'sha256-abc=' ${self()}; img-src 'self'`);
  });

  it("report-only, multiple headers and a meta tag", async () => {
    const report = await get(proxy.url, "/report-only");
    expect(report.headers["content-security-policy-report-only"]).toBe(`script-src 'sha256-abc=' ${self()}; frame-ancestors ${FRAME_ANCESTORS}`);
    const multiple = await get(proxy.url, "/multiple");
    const fresh = nonceOf(multiple.body)!;
    expect(multiple.headers["content-security-policy"]).toBe(`frame-ancestors ${FRAME_ANCESTORS}, script-src 'nonce-UGFnZU5vbmNl' 'nonce-${fresh}'`);
    const meta = await get(proxy.url, "/meta");
    const nonce = nonceOf(meta.body)!;
    expect(nonce).toMatch(/^[A-Za-z0-9+/=]{20,}$/);
    expect(meta.body).toContain(`content="script-src 'sha256-abc=' 'strict-dynamic' 'nonce-${nonce}'"`);
    // A fresh nonce per response.
    expect(nonceOf((await get(proxy.url, "/meta")).body)).not.toBe(nonce);
  });

  it("#1627 review: no page nonce is copied into another policy (report-only into enforced, enforced into enforced)", async () => {
    const one = await get(proxy.url, "/repro-report-only");
    const n1 = nonceOf(one.body)!;
    expect(one.headers["content-security-policy"]).toBe(`script-src 'sha256-CCC=' 'strict-dynamic' 'nonce-${n1}'`);
    expect(one.headers["content-security-policy-report-only"]).toBe(`script-src 'nonce-REPORTONLY' 'nonce-${n1}'`);
    const two = await get(proxy.url, "/repro-two-enforced");
    const n2 = nonceOf(two.body)!;
    expect(two.headers["content-security-policy"]).toBe(`script-src 'nonce-A1' 'nonce-${n2}', script-src 'sha256-B=' 'strict-dynamic' 'nonce-${n2}'`);
    expect(n2).not.toBe(n1);
  });

  it("with the Inspa UI's port known, frame-ancestors names exactly that origin", async () => {
    let ui: number | undefined;
    const framed = await startProxy({ target, root: overlayDir, overlayDir, uiPort: () => ui });
    try {
      expect((await get(framed.url, "/fa-none")).headers["content-security-policy"]).toBe(`frame-ancestors ${FRAME_ANCESTORS}`);
      ui = 4471;
      expect((await get(framed.url, "/fa-none")).headers["content-security-policy"]).toBe("frame-ancestors http://localhost:4471 http://127.0.0.1:4471");
      expect((await get(framed.url, "/deny")).headers["content-security-policy"]).toBe("frame-ancestors http://localhost:4471 http://127.0.0.1:4471");
    } finally {
      await framed.close();
    }
  });

  it("a page with no CSP keeps its headers", async () => {
    const r = await get(proxy.url, "/none");
    expect(r.headers["content-security-policy"]).toBeUndefined();
    expect(r.body).toContain("/__inspa/client.js");
  });

  it("never touches what is not a page: a script, or HTML fetched by a script", async () => {
    const js = await get(proxy.url, "/app.js");
    expect(js.headers["x-frame-options"]).toBe("DENY");
    expect(js.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
    const fetched = await get(proxy.url, "/deny", { "Sec-Fetch-Dest": "empty" });
    expect(fetched.headers["x-frame-options"]).toBe("DENY");
  });

  it("keepHeaders passes every header through unchanged", async () => {
    expect(kept.adjustsHeaders).toBe(false);
    expect(proxy.adjustsHeaders).toBe(true);
    const r = await get(kept.url, "/deny");
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect((await get(kept.url, "/hashes")).headers["content-security-policy"]).toBe("script-src 'sha256-abc='; img-src 'self'");
  });

  it("a dev server that is not on this machine: headers pass through", async () => {
    const remote = await startProxy({ target: "http://10.255.255.1:3000", root: overlayDir, overlayDir });
    expect(remote.adjustsHeaders).toBe(false);
    await remote.close();
  });
});

/**
 * A small model of CSP's script checks (CSP3, for one `<script>` element), enough to compare a policy before
 * and after the rewrite: nonces, hashes, 'strict-dynamic' (which turns off URL sources and 'unsafe-inline'),
 * 'self', '*', scheme and host/path sources, 'unsafe-inline' (off when a nonce or hash is present), 'none'.
 */
interface Script {
  nonce?: string;
  hash?: string;
  /** External script URL; absent for an inline script. */
  url?: string;
}
const PROXY_ORIGIN = `http://${HOST}`;

function governing(policy: string): string[] | null {
  const dirs = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean);
    if (name && !dirs.has(name.toLowerCase())) dirs.set(name.toLowerCase(), sources);
  }
  return dirs.get("script-src-elem") ?? dirs.get("script-src") ?? dirs.get("default-src") ?? null;
}

function allows(policy: string, script: Script): boolean {
  const sources = governing(policy);
  if (!sources) return true;
  const lower = sources.map((x) => x.toLowerCase());
  if (script.nonce && sources.includes(`'nonce-${script.nonce}'`)) return true;
  if (script.hash && sources.includes(`'${script.hash}'`)) return true;
  const strictDynamic = lower.includes("'strict-dynamic'");
  const hasNonceOrHash = sources.some((x) => /^'(nonce|sha256|sha384|sha512)-/i.test(x));
  if (!script.url) return !strictDynamic && !hasNonceOrHash && lower.includes("'unsafe-inline'");
  if (strictDynamic) return false;
  const url = new URL(script.url);
  return sources.some((src) => {
    const l = src.toLowerCase();
    if (l === "'self'") return url.origin === PROXY_ORIGIN;
    if (l === "*") return url.protocol === "http:" || url.protocol === "https:";
    if (/^[a-z]+:$/.test(l)) return url.protocol === l;
    if (l.startsWith("'")) return false;
    const m = /^(https?):\/\/([^/]+)(\/.*)?$/.exec(l);
    if (!m) return false;
    if (`${m[1]}://${m[2]}` !== url.origin) return false;
    const pathPart = m[3] ?? "/";
    return pathPart.endsWith("/") ? url.pathname.startsWith(pathPart) : url.pathname === pathPart;
  });
}

const SCRIPT_FORMS = [
  "script-src 'nonce-A1'",
  "script-src 'nonce-A1' 'strict-dynamic'",
  "script-src 'nonce-B2' 'strict-dynamic' 'unsafe-inline' https:",
  "script-src 'sha256-H1=' 'strict-dynamic'",
  "script-src 'sha256-H1='",
  "script-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "script-src 'unsafe-inline' https://cdn.test",
  "script-src 'none'",
  "script-src https://cdn.test/js/",
  "default-src 'none'",
  "default-src 'self' 'nonce-A1'",
  "script-src-elem 'nonce-B2'; script-src 'none'",
  "img-src 'self'",
  "frame-ancestors 'none'",
];
const EXTRAS = ["", "; object-src 'none'", "; frame-ancestors 'self'", "; base-uri 'none'; report-uri /csp"];

/** Every script the page itself could carry: the page's nonces, a hash, inline, and URLs (none under the proxy's reserved prefix, which only the proxy serves). */
const PAGE_SCRIPTS: Script[] = [];
for (const nonce of [undefined, "A1", "B2", "REPORTONLY"]) {
  for (const hash of [undefined, "sha256-H1="]) {
    for (const url of [undefined, `${PROXY_ORIGIN}/src/main.tsx`, "https://cdn.test/js/a.js", "https://evil.test/x.js", "http://127.0.0.1:9999/x.js"]) {
      PAGE_SCRIPTS.push({ ...(nonce ? { nonce } : {}), ...(hash ? { hash } : {}), ...(url ? { url } : {}) });
    }
  }
}
const INJECTED: Script = { nonce: "R2VuZXJhdGVk", url: `${PROXY_ORIGIN}/__inspa/client.js` };

/** A tiny seeded PRNG, so a failure is reproducible. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

describe("every rewritten policy allows exactly what it allowed before, plus the injected script (#1627 review)", () => {
  it("over 400 random combinations of headers, report-only and comma-joined policies", () => {
    const rand = rng(1448);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!;
    for (let round = 0; round < 400; round++) {
      const headerValue = () => Array.from({ length: 1 + Math.floor(rand() * 2) }, () => pick(SCRIPT_FORMS) + pick(EXTRAS)).join(", ");
      const enforced = Array.from({ length: Math.floor(rand() * 3) }, headerValue);
      const reportOnly = Array.from({ length: Math.floor(rand() * 2) }, headerValue);
      const headers: HeaderMap = {};
      if (enforced.length) headers["Content-Security-Policy"] = enforced.length === 1 ? enforced[0]! : enforced;
      if (reportOnly.length) headers["Content-Security-Policy-Report-Only"] = reportOnly.length === 1 ? reportOnly[0]! : reportOnly;
      if (rand() < 0.3) headers["X-Frame-Options"] = "DENY";
      const before = { csp: enforced.flatMap((v) => v.split(",")), report: reportOnly.flatMap((v) => v.split(",")) };
      adjust(headers);
      const outCsp = ([] as string[]).concat(headers["Content-Security-Policy"] ?? []).flatMap((v) => v.split(","));
      const outReport = ([] as string[]).concat(headers["Content-Security-Policy-Report-Only"] ?? []).flatMap((v) => v.split(","));
      // An added frame-ancestors policy (X-Frame-Options gone) restricts no script.
      for (const extra of outCsp.slice(before.csp.length)) expect(extra.trim()).toMatch(/^frame-ancestors /);
      for (const [was, now] of [
        [before.csp, outCsp.slice(0, before.csp.length)],
        [before.report, outReport],
      ] as const) {
        expect(now).toHaveLength(was.length);
        was.forEach((policy, i) => {
          const context = `${JSON.stringify(policy)} -> ${JSON.stringify(now[i])}`;
          for (const script of PAGE_SCRIPTS) expect(allows(now[i]!, script), `${context} for ${JSON.stringify(script)}`).toBe(allows(policy, script));
          expect(allows(now[i]!, INJECTED), context).toBe(true);
        });
      }
    }
  });
});
