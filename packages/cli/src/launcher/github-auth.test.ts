// GitHub sign-in for the desktop app (#1470) against a local fake GitHub. Nothing here calls real GitHub.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGithubAuth,
  GITHUB_MESSAGES,
  GITHUB_SCOPES,
  GithubAuthError,
  githubAuthPath,
  githubEndpoints,
  readGithubAuth,
  type GithubAuth,
} from "./github-auth.js";
import { githubAuthOf, routes } from "./routes/github.js";
import { fakeSecret } from "../../test-secrets.js";

const TOKEN = fakeSecret("github-oauth", `${"FAKEtoken".repeat(3)}123456`);
const DEVICE_CODE = "devicecode-3584d83530557fdd1f46af8289938c8ef79f9dc5";
const CLIENT_ID = "Iv1.fakeclientid";

type Reply = { status?: number; body: unknown };

interface Fake {
  base: string;
  /** What the next token checks answer, in order (the last one repeats). */
  tokenReplies: Reply[];
  deviceReply: Reply;
  userReply: Reply | null;
  deviceRequests: Record<string, string>[];
  tokenRequests: Record<string, string>[];
  userRequests: number;
  close: () => Promise<void>;
}

const pending: Reply = { body: { error: "authorization_pending", error_description: "The authorization request is still pending." } };
const granted: Reply = { body: { access_token: TOKEN, token_type: "bearer", scope: "repo" } };

async function fakeGithub(): Promise<Fake> {
  const fake: Fake = {
    base: "",
    tokenReplies: [pending],
    deviceReply: {
      body: { device_code: DEVICE_CODE, user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 },
    },
    userReply: null,
    deviceRequests: [],
    tokenRequests: [],
    userRequests: 0,
    close: async () => {},
  };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const form = Object.fromEntries(new URLSearchParams(raw));
    const send = (r: Reply) => {
      res.writeHead(r.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(r.body));
    };
    if (req.method === "POST" && req.url === "/login/device/code") {
      fake.deviceRequests.push(form);
      return send(fake.deviceReply);
    }
    if (req.method === "POST" && req.url === "/login/oauth/access_token") {
      fake.tokenRequests.push(form);
      return send(fake.tokenReplies.length > 1 ? fake.tokenReplies.shift()! : fake.tokenReplies[0]!);
    }
    if (req.method === "GET" && req.url === "/user") {
      fake.userRequests++;
      if (fake.userReply) return send(fake.userReply);
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send({ status: 401, body: { message: "Bad credentials" } });
      return send({ body: { login: "mona", avatar_url: "https://avatars.example.com/u/1", id: 1 } });
    }
    send({ status: 404, body: { message: "Not Found" } });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  fake.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () =>
    new Promise<void>((ok) => {
      server.closeAllConnections();
      server.close(() => ok());
    });
  return fake;
}

let fake: Fake;
let dir: string;
let clock: number;
let env: Record<string, string | undefined>;
/** Everything written to the console or the process streams during a test. */
let printed: string[];

const auth = (over: Record<string, string | undefined> = {}): GithubAuth => createGithubAuth({ env: { ...env, ...over }, now: () => clock });
const tick = (s: number) => (clock += s * 1000);
const tokenFile = () => join(dir, "github.json");

beforeEach(async () => {
  fake = await fakeGithub();
  dir = mkdtempSync(join(tmpdir(), "inspa-github-"));
  clock = Date.parse("2026-11-14T12:00:00Z");
  env = { INSPA_CONFIG_DIR: dir, INSPA_GITHUB_CLIENT_ID: CLIENT_ID, INSPA_GITHUB_API: fake.base };
  printed = [];
  const keep = (...args: unknown[]) => void printed.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(keep);
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    vi.spyOn(stream, "write").mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      printed.push(String(chunk));
      return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stream.write);
  }
});

afterEach(async () => {
  // No test may print the token or the device code, whatever else it checks.
  const out = printed.join("\n");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
  expect(out).not.toContain(TOKEN);
  expect(out).not.toContain(DEVICE_CODE);
});

describe("device flow", () => {
  it("starts with the configured client id and the narrowest scope, and answers the code and the link", async () => {
    const started = await auth().start();
    expect(started).toEqual({ userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device", expiresIn: 900, interval: 5 });
    expect(fake.deviceRequests).toEqual([{ client_id: CLIENT_ID, scope: "repo" }]);
    expect(GITHUB_SCOPES).toEqual(["repo"]);
    expect(JSON.stringify(started)).not.toContain(DEVICE_CODE);
  });

  it("polls no faster than GitHub's interval, then signs in and stores the token for the user only", async () => {
    const a = auth();
    await a.start();
    expect(await a.poll()).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: true });
    expect(fake.tokenRequests).toHaveLength(0); // inside the first interval: GitHub is not asked

    tick(5);
    expect(await a.poll()).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: true });
    expect(fake.tokenRequests).toEqual([{ client_id: CLIENT_ID, device_code: DEVICE_CODE, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }]);
    await a.poll();
    await a.poll();
    expect(fake.tokenRequests).toHaveLength(1);

    fake.tokenReplies = [granted];
    tick(5);
    const done = await a.poll();
    expect(done).toEqual({ signedIn: true, login: "mona", avatarUrl: "https://avatars.example.com/u/1", pending: false });
    expect(JSON.stringify(done)).not.toContain(TOKEN);

    const file = githubAuthPath(env);
    expect(file).toBe(tokenFile()); // next to the Cloud credentials (configDir)
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["github.json"]); // no temp file left behind
    expect(readGithubAuth(file)).toEqual({
      token: TOKEN,
      login: "mona",
      avatarUrl: "https://avatars.example.com/u/1",
      scopes: ["repo"],
      api: fake.base,
      createdAt: "2026-11-14T12:00:10.000Z",
    });
    expect(a.token()).toBe(TOKEN);

    // Signed in is read from the file: no more calls to GitHub, and a new process sees it too.
    const calls = fake.tokenRequests.length + fake.userRequests;
    tick(60);
    expect((await auth().poll()).login).toBe("mona");
    expect(fake.tokenRequests.length + fake.userRequests).toBe(calls);
  });

  it("makes the config folder private when it creates it", async () => {
    const nested = join(dir, "fresh", "inspa");
    const a = auth({ INSPA_CONFIG_DIR: nested });
    await a.start();
    fake.tokenReplies = [granted];
    tick(5);
    expect((await a.poll()).signedIn).toBe(true);
    expect(statSync(nested).mode & 0o777).toBe(0o700);
    expect(statSync(join(nested, "github.json")).mode & 0o777).toBe(0o600);
  });

  it("tightens a token file that was left readable by others", async () => {
    writeFileSync(tokenFile(), "{}", { mode: 0o644 });
    const a = auth();
    await a.start();
    fake.tokenReplies = [granted];
    tick(5);
    await a.poll();
    expect(statSync(tokenFile()).mode & 0o777).toBe(0o600);
  });

  it("two polls at once ask GitHub once", async () => {
    const a = auth();
    await a.start();
    tick(5);
    await Promise.all([a.poll(), a.poll(), a.poll()]);
    expect(fake.tokenRequests).toHaveLength(1);
  });

  // Each documented answer, and no network, in plain words (the acceptance table of #1470).
  it.each([
    {
      name: "expired code",
      reply: { body: { error: "expired_token" } },
      pending: false,
      error: "expired",
      message: "The code ran out of time before it was entered. Start sign-in again to get a new code.",
    },
    {
      name: "denied access",
      reply: { body: { error: "access_denied" } },
      pending: false,
      error: "denied",
      message: "Sign-in was cancelled on GitHub. Start again when you are ready.",
    },
    {
      name: "slow_down",
      reply: { body: { error: "slow_down", interval: 10 } },
      pending: true,
      error: "slow-down",
      message: "GitHub asked Inspa to check less often. Still waiting for you to enter the code.",
    },
    { name: "offline", reply: null, pending: true, error: "offline", message: "Can't reach GitHub. Check your internet connection; Inspa will keep trying." },
    {
      name: "an answer GitHub does not document",
      reply: { body: { error: "incorrect_device_code", access_token: "" } },
      pending: false,
      error: "failed",
      message: "GitHub did not accept the sign-in. Start again, and if it keeps happening, update Inspa.",
    },
    { name: "a broken answer", reply: { status: 500, body: "<html>oops</html>" }, pending: false, error: "failed", message: GITHUB_MESSAGES.failed },
  ])("$name → $error, in plain words", async ({ reply, pending: stillPending, error, message }) => {
    const a = auth();
    await a.start();
    if (reply) fake.tokenReplies = [reply];
    else await fake.close();
    tick(5);
    const s = await a.poll();
    expect(s).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: stillPending, error, message });
    expect(message).not.toMatch(/_|token|oauth|http|\d{3}/i); // words a designer knows
    expect(existsSync(tokenFile())).toBe(false);
    // The answer stays until the next sign-in starts, so a UI that polls late still sees it.
    expect(await a.poll()).toEqual(s);
  });

  it("slow_down: waits the longer interval GitHub names, then carries on to sign in", async () => {
    const a = auth();
    await a.start();
    fake.tokenReplies = [{ body: { error: "slow_down", interval: 10 } }, granted];
    tick(5);
    expect((await a.poll()).error).toBe("slow-down");
    tick(9);
    await a.poll();
    expect(fake.tokenRequests).toHaveLength(1); // 9s < 10s: not asked
    tick(1);
    expect(await a.poll()).toMatchObject({ signedIn: true, login: "mona", pending: false });
    expect(fake.tokenRequests).toHaveLength(2);
  });

  it("slow_down without an interval adds 5 seconds", async () => {
    const a = auth();
    await a.start();
    fake.tokenReplies = [{ body: { error: "slow_down" } }, pending];
    tick(5);
    await a.poll();
    tick(9);
    await a.poll();
    expect(fake.tokenRequests).toHaveLength(1);
    tick(1);
    expect(await a.poll()).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: true }); // the notice clears
    expect(fake.tokenRequests).toHaveLength(2);
  });

  it("a code that runs out locally is expired without asking GitHub", async () => {
    const a = auth();
    await a.start();
    tick(901);
    expect(await a.poll()).toMatchObject({ pending: false, error: "expired" });
    expect(fake.tokenRequests).toHaveLength(0);
  });

  it("offline while starting is a plain refusal", async () => {
    await fake.close();
    const e = await auth()
      .start()
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GithubAuthError);
    expect(e).toMatchObject({ status: 502, code: "offline", message: "Can't reach GitHub. Check your internet connection and try again." });
  });

  it.each([
    { name: "an error status", reply: { status: 404, body: { error: "Not Found" } } },
    { name: "no codes", reply: { body: {} } },
    { name: "a link that is not a web page", reply: { body: { device_code: DEVICE_CODE, user_code: "AAAA-BBBB", verification_uri: "javascript:alert(1)" } } },
    {
      name: "a link that opens a file",
      reply: { body: { device_code: DEVICE_CODE, user_code: "AAAA-BBBB", verification_uri: "file:///Applications/Calculator.app" } },
    },
  ])("refuses to start on $name", async ({ reply }) => {
    fake.deviceReply = reply;
    const a = auth();
    const e = (await a.start().catch((x: unknown) => x)) as GithubAuthError;
    expect(e).toMatchObject({ status: 502, code: "failed" });
    expect(e.message).not.toContain(DEVICE_CODE);
    expect(await a.poll()).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: false });
  });

  it("offline right after GitHub granted the token: keeps waiting, then finishes without spending the code twice", async () => {
    const a = auth();
    await a.start();
    fake.tokenReplies = [granted];
    fake.userReply = { status: 503, body: "busy" };
    tick(5);
    // A 503 from /user is not "offline": the sign-in fails rather than store a token with no name.
    expect(await a.poll()).toMatchObject({ signedIn: false, pending: false, error: "failed" });
    expect(existsSync(tokenFile())).toBe(false);

    // Truly unreachable for /user only: the token waits in memory.
    const b = createGithubAuth({
      env,
      now: () => clock,
      fetch: ((url: string, init: RequestInit) =>
        blockUser && String(url).endsWith("/user") ? Promise.reject(new TypeError("fetch failed")) : fetch(url, init)) as typeof fetch,
    });
    let blockUser = true;
    fake.userReply = null;
    await b.start();
    tick(5);
    const before = fake.tokenRequests.length;
    expect(await b.poll()).toMatchObject({ signedIn: false, pending: true, error: "offline" });
    expect(existsSync(tokenFile())).toBe(false);
    blockUser = false;
    expect(await b.poll()).toMatchObject({ signedIn: true, login: "mona", pending: false });
    expect(fake.tokenRequests.length).toBe(before + 1);
  });

  it("an error never repeats what GitHub or the network said", async () => {
    const leaky = createGithubAuth({
      env,
      now: () => clock,
      fetch: (() => Promise.reject(new Error(`connect failed for device_code=${DEVICE_CODE} token=${TOKEN}`))) as typeof fetch,
    });
    const e = (await leaky.start().catch((x: unknown) => x)) as GithubAuthError;
    expect(`${e.message} ${e.stack} ${JSON.stringify(e)}`).not.toContain(TOKEN);
    expect(`${e.message} ${e.stack} ${JSON.stringify(e)}`).not.toContain(DEVICE_CODE);
    expect(e.cause).toBeUndefined();
  });

  it("the auth object shows no secret when printed or serialised", async () => {
    const a = auth();
    await a.start();
    fake.tokenReplies = [granted];
    tick(5);
    await a.poll();
    const { inspect } = await import("node:util");
    const shown = `${inspect(a, { depth: 9, showHidden: true })} ${JSON.stringify(a)}`;
    expect(shown).not.toContain(TOKEN);
    expect(shown).not.toContain(DEVICE_CODE);
  });
});

describe("cancel and sign out", () => {
  it("cancel forgets a waiting sign-in", async () => {
    const a = auth();
    await a.start();
    a.cancel();
    fake.tokenReplies = [granted];
    tick(5);
    expect(await a.poll()).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: false });
    expect(fake.tokenRequests).toHaveLength(0);
    expect(existsSync(tokenFile())).toBe(false);
  });

  it("cancel while GitHub is answering throws the token away", async () => {
    const a = auth();
    await a.start();
    fake.tokenReplies = [granted];
    tick(5);
    const polling = a.poll();
    a.cancel();
    expect(await polling).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: false });
    expect(existsSync(tokenFile())).toBe(false);
    expect(a.token()).toBeNull();
  });

  it("starting again replaces the waiting sign-in and clears the last error", async () => {
    const a = auth();
    await a.start();
    fake.tokenReplies = [{ body: { error: "access_denied" } }];
    tick(5);
    expect((await a.poll()).error).toBe("denied");
    fake.deviceReply = {
      body: { device_code: "second-device-code", user_code: "SECO-ND22", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 },
    };
    expect((await a.start()).userCode).toBe("SECO-ND22");
    expect(await a.poll()).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: true });
    fake.tokenReplies = [granted];
    tick(5);
    await a.poll();
    expect(fake.tokenRequests.at(-1)?.device_code).toBe("second-device-code");
  });

  it("logout deletes the token and cancels a waiting sign-in", async () => {
    const a = auth();
    await a.start();
    fake.tokenReplies = [granted];
    tick(5);
    await a.poll();
    expect(existsSync(tokenFile())).toBe(true);
    await a.start();
    a.logout();
    expect(existsSync(tokenFile())).toBe(false);
    expect(a.token()).toBeNull();
    expect(await a.poll()).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: false });
    a.logout(); // twice is fine
  });
});

describe("configuration", () => {
  it("is not configured without a client id, and refuses to start", async () => {
    for (const id of [undefined, "", "   "]) {
      const a = auth({ INSPA_GITHUB_CLIENT_ID: id });
      expect(a.configured).toBe(false);
      await expect(a.start()).rejects.toMatchObject({ status: 503, code: "not-configured", message: "GitHub sign-in is not set up in this build of Inspa." });
    }
    expect(fake.deviceRequests).toHaveLength(0);
    expect(auth().configured).toBe(true);
  });

  it("talks to github.com by default, and only to an API base a token may be sent to", () => {
    expect(githubEndpoints({})).toEqual({
      api: "https://api.github.com",
      web: "https://github.com",
      deviceCode: "https://github.com/login/device/code",
      accessToken: "https://github.com/login/oauth/access_token",
      user: "https://api.github.com/user",
    });
    expect(githubEndpoints({ INSPA_GITHUB_API: "https://ghe.example.com/api/" })?.user).toBe("https://ghe.example.com/api/user");
    expect(githubEndpoints({ INSPA_GITHUB_API: "http://localhost:9/" })?.deviceCode).toBe("http://localhost:9/login/device/code");
    for (const bad of ["http://github.example.com", "ftp://127.0.0.1", "not a url", "file:///etc"]) {
      expect(githubEndpoints({ INSPA_GITHUB_API: bad })).toBeNull();
      expect(auth({ INSPA_GITHUB_API: bad }).configured).toBe(false);
    }
  });

  it("reads a damaged or foreign token file as signed out", async () => {
    for (const text of ["", "{", "[]", '{"token":5,"login":"x"}', '{"token":"","login":"x"}', '{"token":"t"}']) {
      writeFileSync(tokenFile(), text, { mode: 0o600 });
      expect(readGithubAuth(tokenFile())).toBeNull();
      expect((await auth().poll()).signedIn).toBe(false);
      expect(auth().token()).toBeNull();
    }
  });
});

// The route file, called the way the launcher server (#1464) calls a route: `handle({ launcher, ... })`.
describe("launcher routes", () => {
  interface TestLauncher {
    state: Map<string, unknown>;
    closers: Array<() => void | Promise<void>>;
    onClose(fn: () => void | Promise<void>): void;
  }
  const newLauncher = (): TestLauncher => {
    const closers: TestLauncher["closers"] = [];
    return { state: new Map(), closers, onClose: (fn) => void closers.push(fn) };
  };
  const call = async (launcher: TestLauncher, method: string, path: string) => {
    const route = routes.find((r) => r.method === method && r.path === path);
    if (!route) throw new Error(`no route ${method} ${path}`);
    const reply = await route.handle({ launcher });
    return { status: reply.status ?? 200, body: reply.body };
  };
  /** Move the launcher's own clock: the routes use the real one, so the test moves Date.now. */
  const useEnv = () => {
    vi.stubEnv("INSPA_CONFIG_DIR", dir);
    vi.stubEnv("INSPA_GITHUB_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("INSPA_GITHUB_API", fake.base);
    vi.spyOn(Date, "now").mockImplementation(() => clock);
  };

  it("serves exactly the documented routes", () => {
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /api/launcher/github/login",
      "GET /api/launcher/github/login",
      "DELETE /api/launcher/github/login",
      "POST /api/launcher/github/logout",
    ]);
  });

  it("login → poll → signed in → logout, and no reply carries the token", async () => {
    useEnv();
    const launcher = newLauncher();
    const replies = [];

    const started = await call(launcher, "POST", "/api/launcher/github/login");
    replies.push(started);
    expect(started).toEqual({ status: 200, body: { userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device", expiresIn: 900, interval: 5 } });

    replies.push(await call(launcher, "GET", "/api/launcher/github/login"));
    expect(replies.at(-1)).toEqual({ status: 200, body: { signedIn: false, login: null, avatarUrl: null, pending: true } });

    fake.tokenReplies = [granted];
    tick(5);
    replies.push(await call(launcher, "GET", "/api/launcher/github/login"));
    expect(replies.at(-1)).toEqual({ status: 200, body: { signedIn: true, login: "mona", avatarUrl: "https://avatars.example.com/u/1", pending: false } });
    expect(statSync(tokenFile()).mode & 0o777).toBe(0o600);
    expect(readFileSync(tokenFile(), "utf8")).toContain(TOKEN);

    // A second launcher (the app restarted) is signed in from the file.
    replies.push(await call(newLauncher(), "GET", "/api/launcher/github/login"));
    expect(replies.at(-1)?.body).toMatchObject({ signedIn: true, login: "mona" });

    replies.push(await call(launcher, "POST", "/api/launcher/github/logout"));
    expect(replies.at(-1)).toEqual({ status: 200, body: { signedIn: false, login: null, avatarUrl: null, pending: false } });
    expect(existsSync(tokenFile())).toBe(false);
    replies.push(await call(launcher, "GET", "/api/launcher/github/login"));
    expect(replies.at(-1)?.body).toMatchObject({ signedIn: false, pending: false });

    const sent = JSON.stringify(replies);
    expect(sent).not.toContain(TOKEN);
    expect(sent).not.toContain(DEVICE_CODE);
    expect(sent).not.toMatch(/gho_|access_token|device_code/);
  });

  it.each([
    { name: "expired code", reply: { body: { error: "expired_token" } }, error: "expired" },
    { name: "denied access", reply: { body: { error: "access_denied" } }, error: "denied" },
    { name: "slow_down", reply: { body: { error: "slow_down", interval: 10 } }, error: "slow-down" },
  ] as const)("GET login reports $name with its plain-words message", async ({ reply, error }) => {
    useEnv();
    const launcher = newLauncher();
    await call(launcher, "POST", "/api/launcher/github/login");
    fake.tokenReplies = [reply];
    tick(5);
    const r = await call(launcher, "GET", "/api/launcher/github/login");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ signedIn: false, error, message: GITHUB_MESSAGES[error] });
  });

  it("offline: POST login answers 502 offline in plain words", async () => {
    useEnv();
    await fake.close();
    expect(await call(newLauncher(), "POST", "/api/launcher/github/login")).toEqual({
      status: 502,
      body: { error: "offline", message: "Can't reach GitHub. Check your internet connection and try again." },
    });
  });

  it("DELETE login cancels a waiting sign-in and keeps a stored token", async () => {
    useEnv();
    const launcher = newLauncher();
    await call(launcher, "POST", "/api/launcher/github/login");
    fake.tokenReplies = [granted];
    tick(5);
    await call(launcher, "GET", "/api/launcher/github/login");

    await call(launcher, "POST", "/api/launcher/github/login"); // sign in again as someone else, then think better of it
    expect((await call(launcher, "DELETE", "/api/launcher/github/login")).body).toEqual({
      signedIn: true,
      login: "mona",
      avatarUrl: "https://avatars.example.com/u/1",
      pending: false,
    });
    expect(existsSync(tokenFile())).toBe(true);
  });

  it("with no client id: 503 not-configured on both login routes, and logout still deletes a token", async () => {
    useEnv();
    const launcher = newLauncher();
    await call(launcher, "POST", "/api/launcher/github/login");
    fake.tokenReplies = [granted];
    tick(5);
    await call(launcher, "GET", "/api/launcher/github/login");
    expect(existsSync(tokenFile())).toBe(true);

    vi.stubEnv("INSPA_GITHUB_CLIENT_ID", "");
    const refused = { status: 503, body: { error: "not-configured", message: "GitHub sign-in is not set up in this build of Inspa." } };
    expect(await call(launcher, "POST", "/api/launcher/github/login")).toEqual(refused);
    expect(await call(launcher, "GET", "/api/launcher/github/login")).toEqual(refused);
    expect(await call(newLauncher(), "GET", "/api/launcher/github/login")).toEqual(refused);
    expect((await call(launcher, "DELETE", "/api/launcher/github/login")).status).toBe(200);
    expect((await call(launcher, "POST", "/api/launcher/github/logout")).status).toBe(200);
    expect(existsSync(tokenFile())).toBe(false);
  });

  it("keeps one sign-in per launcher and cancels it when the launcher closes", async () => {
    useEnv();
    const launcher = newLauncher();
    await call(launcher, "POST", "/api/launcher/github/login");
    expect(githubAuthOf(launcher)).toBe(githubAuthOf(launcher));
    expect(launcher.closers).toHaveLength(1);
    await launcher.closers[0]!();
    fake.tokenReplies = [granted];
    tick(5);
    expect((await call(launcher, "GET", "/api/launcher/github/login")).body).toEqual({ signedIn: false, login: null, avatarUrl: null, pending: false });
    expect(existsSync(tokenFile())).toBe(false);
  });
});
