// Sign-in through the proxy (#1449): the two header rules of ./session.ts as tables, then a real cookie
// login (test/fixtures/compat/login-cookie, a plain Node server) through a real proxy over HTTP.
// The same sign-in inside the canvas frame, in a browser, is e2e/proxy-login.spec.ts.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startProxy, type ProxyHandle } from "./index.js";
import { adjustSetCookie, adjustSetCookieHeaders, browserHost, checkedHost, domainMatches, hostnameOf, isLoopbackName, rewriteLocation } from "./session.js";

const PORT = 51234;
const hop = (target: string, host = `127.0.0.1:${PORT}`) => ({ target, browserHost: host });
/** `<left>@<right>`: a URL with a user-name part, put together at run time so none is written down here (#1578). */
const userinfo = (left: string, right: string): string => [left, right].join("@");

describe("isLoopbackName", () => {
  it.each(["localhost", "LOCALHOST", "app.localhost", "127.0.0.1", "127.8.9.10", "::1", "[::1]"])("%s is this machine", (name) => {
    expect(isLoopbackName(name)).toBe(true);
  });
  it.each([
    "",
    "localhost.",
    "localhost.example.com",
    "notlocalhost",
    "128.0.0.1",
    "127.0.0.256",
    "127.0.0",
    "0.0.0.0",
    "192.168.1.2",
    "example.com",
    "::2",
    "127.0.0.1.example.com",
  ])("%j is not", (name) => {
    expect(isLoopbackName(name)).toBe(false);
  });
});

describe("browserHost: a Host header is checked before it is used", () => {
  it.each([
    [`127.0.0.1:${PORT}`, `127.0.0.1:${PORT}`],
    [`localhost:${PORT}`, `localhost:${PORT}`],
    [`LocalHost:${PORT}`, `localhost:${PORT}`],
    [`shop.localhost:${PORT}`, `shop.localhost:${PORT}`],
    [`[::1]:${PORT}`, `[::1]:${PORT}`],
    [` 127.0.0.1:${PORT} `, `127.0.0.1:${PORT}`],
  ])("%j is kept as %j", (header, expected) => {
    expect(browserHost(header, PORT)).toBe(expected);
  });
  it.each([
    undefined,
    "",
    "localhost",
    "127.0.0.1",
    `evil.example:${PORT}`,
    `localhost.evil.example:${PORT}`,
    `localhost:${PORT + 1}`,
    `localhost:${PORT}:80`,
    `localhost:${PORT}/path`,
    `user@localhost:${PORT}`,
    `localhost:${PORT}\\@evil.example`,
    `localhost :${PORT}`,
    `192.168.1.2:${PORT}`,
    `127.0.0.1.evil.example:${PORT}`,
    "evil.example",
  ])("%j fails the check: no host for the cookie rule, and 127.0.0.1 with the proxy's port for a Location", (header) => {
    expect(checkedHost(header, PORT)).toBeNull();
    expect(browserHost(header, PORT)).toBe(`127.0.0.1:${PORT}`);
  });
  it("checkedHost and browserHost agree on every header that passes", () => {
    for (const header of [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `shop.localhost:${PORT}`, `[::1]:${PORT}`]) {
      expect(checkedHost(header, PORT)).toBe(browserHost(header, PORT));
    }
  });
  it("hostnameOf reads the name out of host:port", () => {
    expect(hostnameOf(`localhost:${PORT}`)).toBe("localhost");
    expect(hostnameOf(`127.0.0.1:${PORT}`)).toBe("127.0.0.1");
    expect(hostnameOf(`[::1]:${PORT}`)).toBe("::1");
  });
});

describe("rewriteLocation: redirects to the dev server stay in the proxy", () => {
  const T = "http://localhost:5173";
  const P = `http://127.0.0.1:${PORT}`;

  it.each([
    // [what the dev server sent, what the browser gets]
    [`${T}/dashboard`, `${P}/dashboard`],
    [`${T}`, `${P}/`],
    [`${T}/`, `${P}/`],
    [`${T}?next=%2Fa`, `${P}/?next=%2Fa`],
    [`${T}#top`, `${P}/#top`],
    [`${T}/login?next=%2Faccount&x=a%20b#frag`, `${P}/login?next=%2Faccount&x=a%20b#frag`],
    [`${T}/a b/café?q=1`, `${P}/a b/café?q=1`],
    [`${T}/a/../b/./c//d`, `${P}/a/../b/./c//d`],
    [`${T}/%2e%2e/%2F?u=${encodeURIComponent("http://other.example/")}`, `${P}/%2e%2e/%2F?u=${encodeURIComponent("http://other.example/")}`],
    ["HTTP://LOCALHOST:5173/Mixed", `${P}/Mixed`],
    ["//localhost:5173/protocol-relative?x=1", `${P}/protocol-relative?x=1`],
    [`  ${T}/padded  `, `${P}/padded`],
    // Spellings a browser reads as the same URL are written back the way the URL parser read them.
    ["http:\\\\localhost:5173\\back\\slashes", `${P}/back/slashes`],
    ["/\\localhost:5173/x", `${P}/x`],
    ["http:///localhost:5173/x", `${P}/x`],
    ["http://local\thost:5173/x", `${P}/x`],
  ])("%j becomes %j", (sent, expected) => {
    expect(rewriteLocation(sent, hop(T))).toBe(expected);
  });

  it.each([
    "/login?next=%2F",
    "login",
    "../up",
    "?only=query",
    "#only-fragment",
    "",
    "https://accounts.example.com/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A5173%2Fcallback",
    "http://accounts.example.com/o/authorize",
    "http://localhost:9999/idp/authorize",
    "http://localhost/no-port",
    "http://localhost:51730/longer-port",
    "http://localhost:517/shorter-port",
    "https://localhost:5173/other-scheme",
    "http://127.0.0.1:5173/other-spelling-of-this-machine",
    "http://[::1]:5173/other-spelling-of-this-machine",
    "http://localhost.:5173/trailing-dot",
    "http://localhost:5173.evil.example/",
    // The dev server's address in the user-name part of another host's URL (built here: see userinfo()).
    userinfo("http://localhost:5173", "evil.example/"),
    userinfo("http://evil.example\\", "localhost:5173/"),
    userinfo("http://evil.example#", "localhost:5173/"),
    "http://evil.example?http://localhost:5173/",
    "//evil.example/http://localhost:5173/",
    userinfo("http://dana", "localhost:5173/with-a-user-name"),
    "http://localhost:5173:80/",
    "http://local host:5173/",
    "mailto:someone@localhost",
    "javascript:alert(1)",
    "data:text/html,http://localhost:5173/",
    "ftp://localhost:5173/x",
    "http:localhost:5173/x",
    "http://",
  ])("%j is returned exactly as sent", (sent) => {
    expect(rewriteLocation(sent, hop(T))).toBe(sent);
  });

  it("uses the host the browser reached the proxy under", () => {
    expect(rewriteLocation(`${T}/x`, hop(T, `localhost:${PORT}`))).toBe(`http://localhost:${PORT}/x`);
    expect(rewriteLocation(`${T}/x`, hop(T, `[::1]:${PORT}`))).toBe(`http://[::1]:${PORT}/x`);
  });

  it("knows the default port and IPv6 targets", () => {
    expect(rewriteLocation("http://localhost/x", hop("http://localhost"))).toBe(`${P}/x`);
    expect(rewriteLocation("http://localhost:80/x", hop("http://localhost"))).toBe(`${P}/x`);
    expect(rewriteLocation("http://localhost:8080/x", hop("http://localhost"))).toBe("http://localhost:8080/x");
    expect(rewriteLocation("http://[::1]:5173/x?y=[1]", hop("http://[::1]:5173"))).toBe(`${P}/x?y=[1]`);
    expect(rewriteLocation("http://[0:0:0:0:0:0:0:1]:5173/x", hop("http://[::1]:5173"))).toBe(`${P}/x`);
    expect(rewriteLocation("http://127.0.0.1:5173/x", hop("http://127.0.0.1:5173"))).toBe(`${P}/x`);
  });

  it("never sends the browser anywhere but the proxy or where the dev server said", () => {
    // Whatever comes in, the result is the input itself or a URL on the proxy's own host.
    const inputs = [
      `${T}//evil.example/x`,
      `${T}/\\evil.example`,
      `${T}/?//evil.example`,
      userinfo(T, "evil.example/"),
      userinfo(`${T}\\`, "evil.example/"),
      userinfo(`${T}%2F`, "evil.example/"),
      userinfo(`${T}\t`, "evil.example/"),
    ];
    for (const sent of inputs) {
      const out = rewriteLocation(sent, hop(T));
      if (out === sent) continue;
      expect(new URL(out).host, sent).toBe(`127.0.0.1:${PORT}`);
      expect(out.startsWith(`${P}/`), sent).toBe(true);
    }
    // A path that starts with two slashes stays a path on the proxy (never `http://host//evil` read as a host).
    expect(rewriteLocation(`${T}//evil.example/x`, hop(T))).toBe(`${P}//evil.example/x`);
    expect(new URL(rewriteLocation(`${T}//evil.example/x`, hop(T))).pathname).toBe("//evil.example/x");
  });

  it("returns the input when the target itself is not an http or https URL", () => {
    expect(rewriteLocation("ftp://localhost:5173/x", hop("ftp://localhost:5173"))).toBe("ftp://localhost:5173/x");
    expect(rewriteLocation("http://localhost:5173/x", hop("not a url"))).toBe("http://localhost:5173/x");
  });

  it("keeps a redirect on an https target (a deployed preview, #851) in the proxy", () => {
    expect(rewriteLocation("https://preview.example/x?y=1", hop("https://preview.example"))).toBe(`http://127.0.0.1:${PORT}/x?y=1`);
    expect(rewriteLocation("https://elsewhere.example/x", hop("https://preview.example"))).toBe("https://elsewhere.example/x");
  });
});

describe("domainMatches", () => {
  it.each([
    ["localhost", "localhost", true],
    ["localhost", ".localhost", true],
    ["localhost", "LOCALHOST", true],
    ["app.localhost", "localhost", true],
    ["localhost", "app.localhost", false],
    ["127.0.0.1", "127.0.0.1", true],
    ["127.0.0.1", "0.0.1", false],
    ["127.0.0.1", "localhost", false],
    ["localhost", "127.0.0.1", false],
    ["notlocalhost", "localhost", false],
    ["[::1]", "::1", true],
    ["localhost", "", false],
    ["localhost", " ", false],
  ])("host %j, Domain=%j: %j", (host, domain, expected) => {
    expect(domainMatches(host, domain)).toBe(expected);
  });
});

describe("adjustSetCookie: only a Domain that no longer matches is removed", () => {
  // The app runs at localhost; the canvas frame reached the proxy as 127.0.0.1.
  const across = { targetHostname: "localhost", browserHostname: "127.0.0.1" };
  // Frame and dev server under one name.
  const same = { targetHostname: "localhost", browserHostname: "localhost" };
  const value = randomBytes(12).toString("base64url");

  it.each([
    // [sent, what the browser gets when the names differ]
    [`sid=${value}; Domain=localhost; Path=/; HttpOnly; SameSite=Lax`, `sid=${value}; Path=/; HttpOnly; SameSite=Lax`],
    [`sid=${value}; Path=/; Domain=localhost`, `sid=${value}; Path=/`],
    [`sid=${value};domain=.localhost;Secure;HttpOnly;SameSite=None;Partitioned`, `sid=${value};Secure;HttpOnly;SameSite=None;Partitioned`],
    [
      `sid=${value}; DOMAIN = LocalHost ; Max-Age=3600; Expires=Wed, 21 Oct 2026 07:28:00 GMT`,
      `sid=${value}; Max-Age=3600; Expires=Wed, 21 Oct 2026 07:28:00 GMT`,
    ],
    [`__Secure-sid=${value}; Domain=localhost; Secure; Path=/`, `__Secure-sid=${value}; Secure; Path=/`],
    // Two Domain attributes: the last one decides, and both go.
    [`sid=${value}; Domain=example.com; Path=/app; Domain=localhost`, `sid=${value}; Path=/app`],
    [`a=b=c; Domain=localhost`, `a=b=c`],
    [`=${value}; Domain=localhost`, `=${value}`],
    // Space and tab are the whitespace a cookie parser trims, and only those.
    [`sid=${value};\tDomain\t=\tlocalhost\t; Path=/`, `sid=${value}; Path=/`],
  ])("%j", (sent, expected) => {
    expect(adjustSetCookie(sent, across)).toBe(expected);
    // Same name on both sides: the Domain still matches, and nothing is touched.
    expect(adjustSetCookie(sent, same)).toBe(sent);
  });

  it.each([
    `sid=${value}`,
    `sid=${value}; Path=/; HttpOnly; SameSite=Lax`,
    `sid=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`,
    `__Host-sid=${value}; Path=/; Secure; HttpOnly`,
    // A __Host- cookie may not carry a Domain; a browser refuses this one, and that is not the proxy's to repair.
    `__Host-sid=${value}; Path=/; Secure; Domain=localhost`,
    `__HOST-sid=${value}; Path=/; Secure; Domain=localhost`,
    // A Domain that is not the dev server's either: the browser would have refused it there too.
    `sid=${value}; Domain=example.com; Path=/`,
    `sid=${value}; Domain=other.localhost; Path=/`,
    `sid=${value}; Domain="localhost"`,
    // The last Domain decides: empty means host-only already, and example.com is not the app's.
    `sid=${value}; Domain=localhost; Domain=`,
    `sid=${value}; Domain=localhost; Domain`,
    `sid=${value}; Domain=localhost; Domain=example.com`,
    // Attributes that only look like Domain.
    `sid=${value}; Domainx=localhost; X-Domain=localhost; Path=/domain=localhost`,
    `domain=localhost`,
    `Domain=localhost; Path=/`,
    ``,
    `;`,
    // A byte outside printable ASCII and tab: browsers trim only space and tab, so U+00A0 is part of the
    // attribute for them (they refuse these cookies); the proxy does not read such a header differently.
    `a=1; Domain=example.com;\u00a0Domain=localhost`,
    `a=1; Domain=\u00a0localhost`,
    `a=1; Domain=localhost\u00a0`,
    `a=1;\u00a0Domain=localhost`,
    `a=1; Domain=local\u00adhost`,
    `a=caf\u00e9; Domain=localhost`,
    `a=1; Domain=localhost; X=\u0001`,
  ])("%j passes through byte for byte", (sent) => {
    expect(adjustSetCookie(sent, across)).toBe(sent);
    expect(adjustSetCookie(sent, same)).toBe(sent);
  });

  it("never removes Secure, HttpOnly, SameSite, Path, Expires or Max-Age, and never changes a name or a value", () => {
    const sent = `sid=${value}; Domain=localhost; Path=/x; Secure; HttpOnly; SameSite=Strict; Max-Age=60; Expires=Thu, 01 Jan 2099 00:00:00 GMT; Priority=High; Partitioned`;
    const out = adjustSetCookie(sent, across);
    expect(out.split(";").map((p) => p.trim())).toEqual(
      sent
        .split(";")
        .map((p) => p.trim())
        .filter((p) => !/^domain=/i.test(p)),
    );
  });

  it("covers the other direction and subdomain names", () => {
    expect(adjustSetCookie("sid=1; Domain=127.0.0.1", { targetHostname: "127.0.0.1", browserHostname: "localhost" })).toBe("sid=1");
    // A dev server at shop.localhost whose cookie is for all of .localhost: still matches a frame on localhost.
    expect(adjustSetCookie("sid=1; Domain=localhost", { targetHostname: "shop.localhost", browserHostname: "localhost" })).toBe("sid=1; Domain=localhost");
    expect(adjustSetCookie("sid=1; Domain=shop.localhost", { targetHostname: "shop.localhost", browserHostname: "localhost" })).toBe("sid=1");
    expect(adjustSetCookie("sid=1; Domain=shop.localhost", { targetHostname: "shop.localhost", browserHostname: "127.0.0.1" })).toBe("sid=1");
  });

  it("adjustSetCookieHeaders changes every Set-Cookie header in place, keeps their order and shape, and counts", () => {
    const one = { "Set-Cookie": `a=1; Domain=localhost`, "Content-Type": "text/html" };
    expect(adjustSetCookieHeaders(one, across)).toBe(1);
    expect(one).toEqual({ "Set-Cookie": "a=1", "Content-Type": "text/html" });

    const many = { "set-cookie": [`a=1; Domain=localhost; Path=/`, `b=2; Path=/`, `c=3; Domain=example.com`, `d=4; Domain=.localhost`], Location: "/x" };
    expect(adjustSetCookieHeaders(many, across)).toBe(2);
    expect(many).toEqual({ "set-cookie": [`a=1; Path=/`, `b=2; Path=/`, `c=3; Domain=example.com`, `d=4`], Location: "/x" });

    const untouched = { "set-cookie": [`a=1; Domain=localhost`] };
    expect(adjustSetCookieHeaders(untouched, same)).toBe(0);
    expect(untouched).toEqual({ "set-cookie": [`a=1; Domain=localhost`] });
    expect(adjustSetCookieHeaders({ "Content-Type": "text/html" }, across)).toBe(0);
  });
});

// ---- a real cookie login through a real proxy ------------------------------------------------------------

interface LoginApp {
  url: string;
  port: number;
  sessions: Map<string, string>;
  seen: () => { method: string; path: string; host: string | null; origin: string | null; cookies: string[] } | null;
  close: () => Promise<void>;
}
type StartLoginApp = (options: Record<string, unknown>) => Promise<LoginApp>;

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  rawHeaders: string[];
  body: string;
}

/** One request to the proxy on 127.0.0.1 with the `Host` a browser would send for `host`; no redirects followed. */
function ask(port: number, host: string, pathname: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, path: pathname, method: init.method ?? "GET", headers: { Host: host, ...init.headers }, agent: false, setHost: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, rawHeaders: res.rawHeaders, body: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
}

/** `name=value` of the first cookie a reply set, as a browser would send it back. */
const cookiePair = (reply: Reply): string => (reply.headers["set-cookie"]?.[0] ?? "").split(";")[0]!;
const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});

describe("a cookie login through the proxy (test/fixtures/compat/login-cookie)", () => {
  const user = "dana";
  // Made up for this run: no sign-in secret is written in the repository.
  const secret = randomBytes(12).toString("base64url");
  let startLoginApp: StartLoginApp;
  let overlayDir: string;
  const open: { close: () => Promise<void> }[] = [];

  /** The fixture app with `options`, and a proxy in front of it at `devHost` (the name the dev server is known by). */
  async function setup(
    options: Record<string, unknown> = {},
    devHost = "127.0.0.1",
    proxyOptions: { keepHeaders?: boolean } = {},
  ): Promise<{ app: LoginApp; proxy: ProxyHandle; target: string }> {
    const app = await startLoginApp({ user, secret, hostname: "127.0.0.1", ...options });
    const target = `http://${devHost}:${app.port}`;
    const proxy = await startProxy({ target, root: "/work/login-app", overlayDir, ...proxyOptions });
    open.push(proxy, app);
    return { app, proxy, target };
  }

  beforeAll(async () => {
    ({ startLoginApp } = (await import("../../test/fixtures/compat/login-cookie/server.mjs")) as { startLoginApp: StartLoginApp });
    overlayDir = mkdtempSync(path.join(tmpdir(), "inspa-proxy-session-"));
    writeFileSync(path.join(overlayDir, "client.js"), "export function installOverlay() {}\n");
  });

  afterAll(async () => {
    await Promise.all(open.map((o) => o.close()));
    rmSync(overlayDir, { recursive: true, force: true });
  });

  it("the proxy still listens on 127.0.0.1 only, and answers under localhost and 127.0.0.1 on its port", async () => {
    const { proxy } = await setup();
    const address = proxy.server.address() as { address: string; port: number };
    expect(address.address).toBe("127.0.0.1");
    for (const host of [`127.0.0.1:${proxy.port}`, `localhost:${proxy.port}`]) {
      const r = await ask(proxy.port, host, "/login");
      expect(r.status, host).toBe(200);
      expect(r.body, host).toContain('data-testid="heading">Sign in<');
    }
  });

  it("signs in, stays signed in on the next load and on another page, and signs out", async () => {
    const { app, proxy } = await setup();
    const host = `127.0.0.1:${proxy.port}`;

    const first = await ask(proxy.port, host, "/");
    expect(first.status).toBe(302);
    // A path-only redirect is passed through as sent.
    expect(first.headers.location).toBe("/login?next=%2F");

    const wrong = await ask(proxy.port, host, "/login", form({ user, secret: `${secret}x`, next: "/" }));
    expect(wrong.status).toBe(303);
    expect(wrong.headers.location).toBe("/login?failed=1");
    expect(wrong.headers["set-cookie"]).toBeUndefined();
    expect(app.sessions.size).toBe(0);

    const signIn = await ask(proxy.port, host, "/login", { ...form({ user, secret, next: "/" }), headers: { ...form({}).headers, Origin: `http://${host}` } });
    expect(signIn.status).toBe(303);
    expect(signIn.headers.location).toBe("/");
    expect(app.sessions.size).toBe(1);
    const [id] = [...app.sessions.keys()];
    // The cookie reaches the browser byte for byte: name, value and every attribute, in the app's order.
    expect(signIn.headers["set-cookie"]).toEqual([`login_fixture_session=${id}; Path=/; HttpOnly; SameSite=Lax`]);
    // The app saw the browser's own Host and Origin (the proxy's address), not rewritten ones.
    expect(app.seen()).toMatchObject({ method: "POST", path: "/login", host, origin: `http://${host}` });

    const cookie = cookiePair(signIn);
    const home = await ask(proxy.port, host, "/", { headers: { Cookie: cookie } });
    expect(home.status).toBe(200);
    expect(home.body).toContain("Signed in as dana");
    // It is one of the app's pages: the proxy's script tag is in it.
    expect(home.body).toMatch(/<head><script[^>]*src="\/__inspa\//);
    expect(app.seen()).toMatchObject({ path: "/", cookies: ["login_fixture_session"] });

    const account = await ask(proxy.port, host, "/account", { headers: { Cookie: cookie } });
    expect(account.status).toBe(200);
    expect(account.body).toContain('data-testid="heading">Account<');

    const out = await ask(proxy.port, host, "/logout", { ...form({}), headers: { ...form({}).headers, Cookie: cookie } });
    expect(out.status).toBe(303);
    expect(out.headers.location).toBe("/login");
    expect(out.headers["set-cookie"]).toEqual(["login_fixture_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"]);
    expect(app.sessions.size).toBe(0);
    const after = await ask(proxy.port, host, "/", { headers: { Cookie: cookie } });
    expect(after.status).toBe(302);
  });

  it("keeps Secure, SameSite=Strict and SameSite=None cookies exactly as the app sent them", async () => {
    for (const options of [{ secure: true }, { sameSite: "Strict" }, { sameSite: "None", secure: true }] as Record<string, unknown>[]) {
      const { app, proxy } = await setup(options);
      const viaProxy = await ask(proxy.port, `127.0.0.1:${proxy.port}`, "/login", form({ user, secret, next: "/" }));
      const direct = await ask(app.port, `127.0.0.1:${app.port}`, "/login", form({ user, secret, next: "/" }));
      const shape = (r: Reply) => (r.headers["set-cookie"] ?? []).map((c) => c.replace(/=[^;]*/, "=<id>"));
      expect(viaProxy.headers["set-cookie"]).toHaveLength(1);
      expect(shape(viaProxy)).toEqual(shape(direct));
    }
  });

  it("an absolute redirect to the dev server is pointed at the proxy, at the host the browser used", async () => {
    const { app, proxy, target } = await setup({ absoluteRedirects: true });
    const direct = await ask(app.port, `127.0.0.1:${app.port}`, "/");
    expect(direct.headers.location).toBe(`${target}/login?next=%2F`);

    const numeric = await ask(proxy.port, `127.0.0.1:${proxy.port}`, "/");
    expect(numeric.status).toBe(302);
    expect(numeric.headers.location).toBe(`http://127.0.0.1:${proxy.port}/login?next=%2F`);
    const named = await ask(proxy.port, `localhost:${proxy.port}`, "/");
    expect(named.headers.location).toBe(`http://localhost:${proxy.port}/login?next=%2F`);

    // A Host the proxy does not answer to is never copied into a Location.
    for (const host of [`evil.example:${proxy.port}`, "evil.example", `localhost:${proxy.port + 1}`, `localhost:${proxy.port}@evil.example`]) {
      const r = await ask(proxy.port, host, "/");
      expect(r.headers.location, host).toBe(`http://127.0.0.1:${proxy.port}/login?next=%2F`);
    }

    const signIn = await ask(proxy.port, `127.0.0.1:${proxy.port}`, "/login", form({ user, secret, next: "/account" }));
    expect(signIn.headers.location).toBe(`http://127.0.0.1:${proxy.port}/account`);

    // Only the origin the proxy was started with counts as "the dev server": the same port under another
    // name of this machine may be someone else's server, so that redirect is passed through as sent.
    const other = await setup({ absoluteRedirects: true, baseHost: "localhost" });
    const r = await ask(other.proxy.port, `127.0.0.1:${other.proxy.port}`, "/");
    expect(r.headers.location).toBe(`http://localhost:${other.app.port}/login?next=%2F`);
  });

  it("a redirect to an identity provider on another origin is left alone", async () => {
    const provider = "http://127.0.0.1:9";
    const { proxy } = await setup({ provider });
    const r = await ask(proxy.port, `127.0.0.1:${proxy.port}`, "/sso");
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe(`${provider}/authorize?client=login-fixture`);
  });

  it("a cookie with Domain=<the dev server's name> is kept by the browser under either name", async () => {
    // The dev server is known as localhost and scopes its cookie to it.
    const { app, proxy } = await setup({ cookieDomain: "localhost" }, "localhost");
    const direct = await ask(app.port, `localhost:${app.port}`, "/login", form({ user, secret, next: "/" }));
    const sent = direct.headers["set-cookie"]![0]!;
    expect(sent).toMatch(/; Domain=localhost$/);
    const idless = (c: string) => c.replace(/=[^;]*/, "=<id>");

    // Frame on the same name: the Domain still matches, the header is the app's own.
    const named = await ask(proxy.port, `localhost:${proxy.port}`, "/login", form({ user, secret, next: "/" }));
    expect(named.headers["set-cookie"]!.map(idless)).toEqual([idless(sent)]);

    // Frame on 127.0.0.1 (where the canvas is today): a browser drops `Domain=localhost` there, so the
    // attribute goes and the cookie is host-only. Everything else is as sent.
    const numeric = await ask(proxy.port, `127.0.0.1:${proxy.port}`, "/login", form({ user, secret, next: "/" }));
    expect(numeric.headers["set-cookie"]!.map(idless)).toEqual([idless(sent).replace("; Domain=localhost", "")]);
    const cookie = cookiePair(numeric);
    const home = await ask(proxy.port, `127.0.0.1:${proxy.port}`, "/", { headers: { Cookie: cookie } });
    expect(home.body).toContain("Signed in as dana");

    // A Host the proxy does not answer to (a name mapped to 127.0.0.1, another port): the cookie is the app's
    // own, byte for byte, as without the proxy's rule, so a browser on that name refuses it as it would before.
    for (const host of [`evil.example:${proxy.port}`, `myapp.test:${proxy.port}`, `localhost:${proxy.port + 1}`, "evil.example", ""]) {
      const r = await ask(proxy.port, host, "/login", form({ user, secret, next: "/" }));
      expect(r.headers["set-cookie"]!.map(idless), host).toEqual([idless(sent)]);
    }
  });

  it("--keep-headers passes Set-Cookie through untouched (redirects still stay in the proxy)", async () => {
    const { proxy } = await setup({ cookieDomain: "localhost", absoluteRedirects: true, baseHost: "localhost" }, "localhost", { keepHeaders: true });
    const r = await ask(proxy.port, `127.0.0.1:${proxy.port}`, "/login", form({ user, secret, next: "/" }));
    expect(r.headers["set-cookie"]![0]).toMatch(/; Domain=localhost$/);
    expect(r.headers.location).toBe(`http://127.0.0.1:${proxy.port}/`);
  });

  it("no session value is written anywhere by the proxy", async () => {
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => {
      const original = console[k];
      console[k] = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
      return () => (console[k] = original);
    });
    const writes: string[] = [];
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => (
      writes.push(String(chunk)), (out as (...a: unknown[]) => boolean)(chunk, ...rest)
    )) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => (
      writes.push(String(chunk)), (err as (...a: unknown[]) => boolean)(chunk, ...rest)
    )) as typeof process.stderr.write;
    try {
      const adjusted: string[][] = [];
      const app = await startLoginApp({ user, secret, hostname: "127.0.0.1", cookieDomain: "localhost", absoluteRedirects: true, baseHost: "localhost" });
      const proxy = await startProxy({
        target: `http://localhost:${app.port}`,
        root: "/work/login-app",
        overlayDir,
        onHeadersAdjusted: (c) => adjusted.push(c),
      });
      open.push(proxy, app);
      const host = `127.0.0.1:${proxy.port}`;
      const signIn = await ask(proxy.port, host, "/login", form({ user, secret, next: "/" }));
      const cookie = cookiePair(signIn);
      await ask(proxy.port, host, "/", { headers: { Cookie: cookie, "X-Fixture-Token": secret } });
      const [id] = [...app.sessions.keys()];
      const everything = [...lines, ...writes, ...adjusted.flat()].join("\n");
      expect(id).toBeTruthy();
      expect(everything).not.toContain(id!);
      expect(everything).not.toContain(secret);
    } finally {
      for (const restore of spies) restore();
      process.stdout.write = out;
      process.stderr.write = err;
    }
  });
});
