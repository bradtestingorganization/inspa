// Fixture (#1449): an app behind a cookie login. Plain Node, no dependencies.
//
// What it does, like a small server-rendered app would:
//   GET  /            the signed-in page, or a redirect to /login when there is no session
//   GET  /account     a second signed-in page (to check the session survives a navigation)
//   GET  /login       the sign-in form
//   POST /login       checks the form, starts a session, sets the session cookie, redirects to `next` (a path) or /
//   POST /logout      ends the session, clears the cookie, redirects to /login
//   GET  /sso         a redirect to the identity provider (`provider` option), as a "Sign in with ..." link does
//   GET  /seen        JSON: the `Host`, `Origin` and cookie NAMES of the last request (never a value)
//
// Options (`startLoginApp(options)`, or the environment when run as a script):
//   user, secret        the account that can sign in. No default: a test makes them up at run time,
//                       and the script invents a secret and prints it once.
//   hostname, port      where to listen (default 127.0.0.1, a free port)
//   cookieDomain        adds `Domain=<value>` to the cookie (default: none, a host-only cookie)
//   sameSite            `Lax` (default), `Strict` or `None`
//   secure              adds `Secure`
//   absoluteRedirects   `Location` names this server's own origin (`http://<hostname>:<port>/...`), as an app
//                       with a configured base URL does; default: path-only redirects
//   baseHost            the hostname in those absolute redirects when it is not `hostname` (an app listening on
//                       127.0.0.1 whose configured base URL says `localhost`)
//   provider            origin of the identity provider `/sso` redirects to
//
// Run it:  node packages/cli/test/fixtures/compat/login-cookie/server.mjs
// Environment for the script: PORT, LOGIN_FIXTURE_HOST (default localhost), LOGIN_FIXTURE_USER, LOGIN_FIXTURE_SECRET,
// LOGIN_FIXTURE_COOKIE_DOMAIN, LOGIN_FIXTURE_SAME_SITE, LOGIN_FIXTURE_SECURE=1, LOGIN_FIXTURE_ABSOLUTE=1,
// LOGIN_FIXTURE_BASE_HOST, LOGIN_FIXTURE_PROVIDER.
import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";

export const COOKIE = "login_fixture_session";

const page = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The cookies of a request as a Map (names as sent, values undecoded). */
export function readCookies(header) {
  const out = new Map();
  for (const part of String(header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name && !out.has(name)) out.set(name, part.slice(eq + 1).trim());
  }
  return out;
}

const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/** A path on this app to go to after signing in; anything else (another host, `//host`, a backslash) is `/`. */
export function safeNext(next) {
  return typeof next === "string" && /^\/(?![/\\])[^\\]*$/.test(next) ? next : "/";
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 10_000) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Start the app. Resolves to `{ url, port, hostname, server, sessions, seen(), close() }`.
 * `sessions` is the live Map of session id to user name, for a test to count.
 */
export function startLoginApp(options = {}) {
  const { user, secret } = options;
  if (!user || !secret) return Promise.reject(new Error("login-cookie fixture: pass { user, secret } (make them up at run time)"));
  const hostname = options.hostname ?? "127.0.0.1";
  const sameSite = options.sameSite ?? "Lax";
  const sessions = new Map();
  let last = null;
  let origin = "";

  const cookie = (value, maxAge) =>
    [
      `${COOKIE}=${value}`,
      "Path=/",
      "HttpOnly",
      `SameSite=${sameSite}`,
      ...(options.secure ? ["Secure"] : []),
      ...(options.cookieDomain ? [`Domain=${options.cookieDomain}`] : []),
      ...(maxAge === undefined ? [] : [`Max-Age=${maxAge}`]),
    ].join("; ");
  const to = (path) => (options.absoluteRedirects ? `${origin}${path}` : path);
  const redirect = (res, status, path, headers = {}) => {
    res.writeHead(status, { Location: to(path), "Cache-Control": "no-store", ...headers });
    res.end();
  };
  const html = (res, status, title, body) => {
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(page(title, body));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture.invalid");
    const cookies = readCookies(req.headers.cookie);
    if (url.pathname !== "/seen") last = { method: req.method, path: url.pathname, host: req.headers.host ?? null, origin: req.headers.origin ?? null, cookies: [...cookies.keys()] };
    const who = sessions.get(cookies.get(COOKIE) ?? "");
    try {
      if (req.method === "GET" && url.pathname === "/seen") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(last));
        return;
      }
      if (req.method === "GET" && url.pathname === "/sso") {
        if (!options.provider) return html(res, 404, "No provider", "<p>No identity provider is configured.</p>");
        res.writeHead(302, { Location: `${options.provider}/authorize?client=login-fixture`, "Cache-Control": "no-store" });
        res.end();
        return;
      }
      if (req.method === "GET" && url.pathname === "/login") {
        const next = safeNext(url.searchParams.get("next"));
        return html(
          res,
          200,
          "Sign in",
          `<h1 data-testid="heading">Sign in</h1>
<form method="post" action="/login">
<input type="hidden" name="next" value="${escapeHtml(next)}">
<label>Name <input name="user" autocomplete="username"></label>
<label>Secret <input name="secret" type="password" autocomplete="current-password"></label>
<button type="submit">Sign in</button>
</form>${url.searchParams.has("failed") ? '<p role="alert" data-testid="failed">That name and secret do not match.</p>' : ""}`,
        );
      }
      if (req.method === "POST" && url.pathname === "/login") {
        const form = new URLSearchParams(await readBody(req));
        if (!same(form.get("user") ?? "", user) || !same(form.get("secret") ?? "", secret)) return redirect(res, 303, "/login?failed=1");
        const id = randomBytes(24).toString("base64url");
        sessions.set(id, user);
        return redirect(res, 303, safeNext(form.get("next")), { "Set-Cookie": cookie(id) });
      }
      if (req.method === "POST" && url.pathname === "/logout") {
        sessions.delete(cookies.get(COOKIE) ?? "");
        return redirect(res, 303, "/login", { "Set-Cookie": cookie("", 0) });
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/account")) {
        if (!who) return redirect(res, 302, `/login?next=${encodeURIComponent(url.pathname)}`);
        const title = url.pathname === "/" ? "Home" : "Account";
        return html(
          res,
          200,
          title,
          `<h1 data-testid="heading">${title}</h1>
<p data-testid="who">Signed in as ${escapeHtml(who)}</p>
<nav><a href="/">Home</a> <a href="/account">Account</a></nav>
<form method="post" action="/logout"><button type="submit">Sign out</button></form>`,
        );
      }
      html(res, 404, "Not found", "<h1>Not found</h1>");
    } catch {
      if (!res.headersSent) html(res, 400, "Bad request", "<h1>Bad request</h1>");
      else res.destroy();
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, hostname, () => {
      server.off("error", reject);
      const { port } = server.address();
      const shown = hostname.includes(":") ? `[${hostname}]` : hostname;
      origin = `http://${options.baseHost ?? shown}:${port}`;
      resolve({
        url: `http://${shown}:${port}`,
        port,
        hostname,
        server,
        sessions,
        seen: () => last,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const user = env.LOGIN_FIXTURE_USER ?? "dana";
  const secret = env.LOGIN_FIXTURE_SECRET ?? randomBytes(9).toString("base64url");
  const app = await startLoginApp({
    user,
    secret,
    hostname: env.LOGIN_FIXTURE_HOST ?? "localhost",
    port: env.PORT ? Number(env.PORT) : 0,
    cookieDomain: env.LOGIN_FIXTURE_COOKIE_DOMAIN || undefined,
    sameSite: env.LOGIN_FIXTURE_SAME_SITE || undefined,
    secure: env.LOGIN_FIXTURE_SECURE === "1",
    absoluteRedirects: env.LOGIN_FIXTURE_ABSOLUTE === "1",
    baseHost: env.LOGIN_FIXTURE_BASE_HOST || undefined,
    provider: env.LOGIN_FIXTURE_PROVIDER || undefined,
  });
  // A secret this run made up is printed once, so a person can sign in; one the environment gave is not repeated.
  const how = env.LOGIN_FIXTURE_SECRET ? "the secret from LOGIN_FIXTURE_SECRET" : `the secret "${secret}"`;
  console.log(`login-cookie fixture at ${app.url}/  (sign in as "${user}" with ${how})`);
}
