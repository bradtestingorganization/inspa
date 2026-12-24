import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createVariantsApi } from "./api.js";
import { createGithubAccount } from "./github-account.js";
import { createEditRoutes, EDIT_ROUTES } from "./edit-routes.js";
import { startProxy, type ProxyHandle } from "./proxy/index.js";
import {
  fileRev,
  hashSource,
  headerTokens,
  makeSelectionToken,
  noteRuntimeSession,
  readProjectFile,
  SELECTION_TOKENS_HEADER,
  SELECTION_UPDATE_HEADER,
  takeTokens,
} from "./source-rev.js";

let root: string;
let outside: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });

const PAIR = "src/qa/MemoPair.tsx";
const PAIR_TEXT = `import { Tile } from "./Tile";

export function MemoPair() {
  return (
    <div>
      <Tile title="first card" />
      <Tile title="second card" />
      <p className="lede">plain a</p>
      <p className="lede">plain b</p>
    </div>
  );
}
`;
const TWINS = "src/qa/Twins.tsx";
const LI = `<li className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">`;
const TWINS_TEXT = `export function Twins() {
  return (
    <ul>
      ${LI}one</li>
      ${LI}two</li>
      ${LI}three</li>
    </ul>
  );
}
`;
const withLine = (text: string) => `// a line added at the top\n${text}`;
const tokenIn = (text: string, location: string) => {
  const [, , line, column] = /^(.+):(\d+):(\d+)$/.exec(location)!;
  return makeSelectionToken(location, text, Number(line), Number(column))!;
};

let server: Server;
let base: string;
let endSession: (() => void) | undefined;
const runtimeSession = () => void (endSession = noteRuntimeSession(root));

const agentBefore = process.env.INSPA_AGENT;
beforeAll(async () => {
  // A route that starts an agent's job (a new screen) must never start a real one from here.
  process.env.INSPA_AGENT = "fake";
  root = mkdtempSync(path.join(tmpdir(), "inspa-source-rev-"));
  outside = mkdtempSync(path.join(tmpdir(), "inspa-source-rev-outside-"));
  writeFileSync(path.join(outside, "secret.txt"), "secret");
  write(PAIR, PAIR_TEXT);
  write(TWINS, TWINS_TEXT);
  write("src/qa/Tile.tsx", `export function Tile({ title }: { title: string }) { return <address>{title}</address>; }\n`);
  write("package.json", `{ "name": "app", "private": true }\n`);
  write(".gitignore", "node_modules\n.inspa\n");
  write("node_modules/lib/index.js", "x");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.email=a@b", "-c", "user.name=t", "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  // The real registry, as the server builds it.
  const handle = createEditRoutes({ root });
  server = http.createServer((req, res) => {
    if (handle(req, res, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname))) return;
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(`{"error":"no edit route"}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  if (agentBefore === undefined) delete process.env.INSPA_AGENT;
  else process.env.INSPA_AGENT = agentBefore;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
afterEach(() => {
  endSession?.();
  endSession = undefined;
  write(PAIR, PAIR_TEXT);
  write(TWINS, TWINS_TEXT);
});

interface Answer {
  status: number;
  body: { ok?: boolean; reason?: string; why?: string; at?: string; error?: string; src?: string };
  update: Record<string, string> | null;
}
const post = async (route: string, body: unknown): Promise<Answer> => {
  const res = await fetch(base + route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  }).catch((error: Error) => {
    throw new Error(`POST ${route}: ${error.message}`);
  });
  const header = res.headers.get(SELECTION_UPDATE_HEADER);
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as Answer["body"],
    update: header ? (JSON.parse(decodeURIComponent(header)) as Record<string, string>) : null,
  };
};
const refused = (answer: Answer) => [answer.status, answer.body.reason, answer.body.why];

describe("the transport", () => {
  it("takes each token out of its location string and binds it to exactly that string", () => {
    const tokens = new Map<string, string>();
    const clashes = new Set<string>();
    const a = tokenIn(PAIR_TEXT, `${PAIR}:9:7`);
    const b = tokenIn(TWINS_TEXT, `${TWINS}:5:7`);
    expect(takeTokens({ src: a, deep: { list: [{ any: b }, "plain", 3, null] }, text: "10:30:00 #abc" }, tokens, clashes)).toEqual({
      src: `${PAIR}:9:7`,
      deep: { list: [{ any: `${TWINS}:5:7` }, "plain", 3, null] },
      text: "10:30:00 #abc",
    });
    expect(Object.fromEntries(tokens)).toEqual({ [`${PAIR}:9:7`]: a, [`${TWINS}:5:7`]: b });
    expect(clashes.size).toBe(0);
    // Two tokens for one location string cannot both be meant.
    takeTokens([a, tokenIn(withLine(PAIR_TEXT), `${PAIR}:9:7`)], tokens, clashes);
    expect([...clashes]).toEqual([`${PAIR}:9:7`]);
  });
});

describe("through the real edit routes, in a runtime session", () => {
  const plainB = `${PAIR}:9:7`;

  it("an edit whose token holds is applied, to the element it names, and the route sees the plain location", async () => {
    runtimeSession();
    const answer = await post("/api/text-edit", { src: tokenIn(PAIR_TEXT, plainB), text: "CHANGED" });
    expect([answer.status, answer.body.ok]).toEqual([200, true]);
    expect(answer.body.src).toBe(plainB); // no token in what the route says back
    expect(read(PAIR)).toBe(PAIR_TEXT.replace("plain b", "CHANGED"));
    // The place did not move: the server says its new token, and the next edit with it goes through.
    expect(answer.update).toEqual({ [plainB]: tokenIn(read(PAIR), plainB) });
    expect((await post("/api/text-edit", { src: answer.update![plainB], text: "AGAIN" })).status).toBe(200);
    expect(read(PAIR)).toContain(">AGAIN</p>");
    expect(read(PAIR)).toContain(">plain a</p>");
  });

  it("QA round 3, defect 1: no spelling of a location gets past without its token; plain a is neither rewritten nor deleted", async () => {
    runtimeSession();
    write(PAIR, withLine(PAIR_TEXT)); // the page holds "plain b" at 9:7; line 9 is "plain a" now
    const before = read(PAIR);
    const spellings = [
      plainB,
      `./${plainB}`,
      `${path.join(root, PAIR)}:9:7`,
      `${PAIR}:9`,
      `${plainB} `,
      ` ${plainB}`,
      `${plainB}\n`,
      "src/qa/../qa/MemoPair.tsx:9:7",
      "src//qa/MemoPair.tsx:9:7",
      "src\\qa\\MemoPair.tsx:9:7",
    ];
    for (const src of spellings) {
      expect([src, ...refused(await post("/api/text-edit", { src, text: "CHANGED" }))]).toEqual([src, 409, "stale-source", "no-token"]);
      expect([src, ...refused(await post("/api/structure", { op: "delete", srcs: [src] }))]).toEqual([src, 409, "stale-source", "no-token"]);
      expect([src, ...refused(await post("/api/prop-edit", { src, name: "className", value: { kind: "string", value: "x" } }))]).toEqual([
        src,
        409,
        "stale-source",
        "no-token",
      ]);
    }
    expect(read(PAIR)).toBe(before);
    // The held token (read in the text from before the line was added) is refused too.
    expect(refused(await post("/api/text-edit", { src: tokenIn(PAIR_TEXT, plainB), text: "CHANGED" }))).toEqual([409, "stale-source", "rev"]);
    expect(read(PAIR)).toBe(before);
  });

  it("QA round 3, defect 2: delete one, then at once edit the held two: refused, three is untouched; a repeated delete removes nothing more", async () => {
    runtimeSession();
    const one = tokenIn(TWINS_TEXT, `${TWINS}:4:7`);
    const two = tokenIn(TWINS_TEXT, `${TWINS}:5:7`);
    const deleted = await post("/api/structure", { op: "delete", srcs: [one] });
    expect(deleted.status).toBe(200);
    expect(deleted.update).toBeNull(); // the place moved: no token is handed out for it
    const after = read(TWINS);
    expect(after).toBe(TWINS_TEXT.replace(`      ${LI}one</li>\n`, ""));
    expect(refused(await post("/api/text-edit", { src: two, text: "CHANGED" }))).toEqual([409, "stale-source", "rev"]);
    expect(refused(await post("/api/structure", { op: "delete", srcs: [one] }))).toEqual([409, "stale-source", "rev"]);
    expect(read(TWINS)).toBe(after);
    // What the page says once it has caught up: "two" at 4:7 of the new text. That edit lands on "two".
    expect((await post("/api/text-edit", { src: tokenIn(after, `${TWINS}:4:7`), text: "CHANGED" })).status).toBe(200);
    expect(read(TWINS)).toBe(after.replace(">two</li>", ">CHANGED</li>"));
  });

  it("QA round 3, defect 3: identical opening tags. The token held for two is refused once the file has a new text", async () => {
    runtimeSession();
    const two = tokenIn(TWINS_TEXT, `${TWINS}:5:7`);
    write(TWINS, withLine(TWINS_TEXT)); // "one" is at 5:7 now
    const before = read(TWINS);
    expect(refused(await post("/api/text-edit", { src: two, text: "CHANGED" }))).toEqual([409, "stale-source", "rev"]);
    expect(read(TWINS)).toBe(before);
  });

  it("a multi-selection across two files, one of them changed: refused whole, neither file is written", async () => {
    runtimeSession();
    const pair = tokenIn(PAIR_TEXT, plainB);
    const twin = tokenIn(TWINS_TEXT, `${TWINS}:5:7`);
    write(TWINS, withLine(TWINS_TEXT));
    const answer = await post("/api/structure", { op: "delete", srcs: [pair, twin] });
    expect(refused(answer)).toEqual([409, "stale-source", "rev"]);
    expect(answer.body.at).toBe(`${TWINS}:5:7`);
    expect(read(PAIR)).toBe(PAIR_TEXT);
    expect(read(TWINS)).toBe(withLine(TWINS_TEXT));
  });

  it("two edits from the same text at the same time (two tabs): one is applied, the other refused, and nothing is lost", async () => {
    runtimeSession();
    const answers = await Promise.all([
      post("/api/text-edit", { src: tokenIn(PAIR_TEXT, `${PAIR}:8:7`), text: "FROM TAB ONE" }),
      post("/api/text-edit", { src: tokenIn(PAIR_TEXT, plainB), text: "FROM TAB TWO" }),
    ]);
    const applied = answers.filter((a) => a.status === 200);
    expect(applied).toHaveLength(1);
    expect(answers.filter((a) => a.status === 409)).toHaveLength(1);
    const text = read(PAIR);
    expect([text.includes("FROM TAB ONE"), text.includes("FROM TAB TWO")].filter(Boolean)).toHaveLength(1);
    expect(text.includes("plain a") || text.includes("plain b")).toBe(true);
  });

  it("the agent is not told about an element whose location is not proven: POST /api/edit is refused before a job starts", async () => {
    runtimeSession();
    const plain = await post("/api/edit", { selection: { src: plainB }, prompt: "make it blue" });
    expect(refused(plain)).toEqual([409, "stale-source", "no-token"]);
    write(PAIR, withLine(PAIR_TEXT));
    const stale = await post("/api/edit", {
      selection: { src: `${TWINS}:4:7#${hashSource(TWINS_TEXT)}.0000000000000000`, also: [{ src: tokenIn(PAIR_TEXT, plainB) }] },
      prompt: "make it blue",
    });
    expect(stale.status).toBe(409);
    expect(stale.body.reason).toBe("stale-source");
  });

  it("a read by location needs its token as well", async () => {
    runtimeSession();
    const get = async (src: string) => (await fetch(`${base}/api/text?src=${encodeURIComponent(src)}`)).status;
    expect(await get(plainB)).toBe(409);
    expect(await get(tokenIn(PAIR_TEXT, plainB))).toBe(200);
  });
});

describe("a session with the plugin, or opened directly", () => {
  it("a plain location is taken as it always was, and a concurrent change to the file is still not written over", async () => {
    const answer = await post("/api/text-edit", { src: `${PAIR}:9:7`, text: "CHANGED" });
    expect(answer.status).toBe(200);
    expect(read(PAIR)).toBe(PAIR_TEXT.replace("plain b", "CHANGED"));
  });

  /** POST with the selection's tokens in their header, as the UI sends every request (#1754). */
  const postWith = async (route: string, body: unknown, selected: Record<string, string>): Promise<Answer> => {
    const res = await fetch(base + route, {
      method: "POST",
      headers: { "content-type": "application/json", [SELECTION_TOKENS_HEADER]: encodeURIComponent(JSON.stringify(selected)) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
    const header = res.headers.get(SELECTION_UPDATE_HEADER);
    return {
      status: res.status,
      body: (await res.json().catch(() => ({}))) as Answer["body"],
      update: header ? (JSON.parse(decodeURIComponent(header)) as Record<string, string>) : null,
    };
  };

  it("#1754: the ticket's repro. A save the page could not apply (two lines above), the designer selects plain b in the stale page: the edit is refused, nothing lands on the element now at 9:7", async () => {
    const stale = tokenIn(PAIR_TEXT, `${PAIR}:9:7`); // what the stale page's token says: the old text
    write(PAIR, `// one\n// two\n${PAIR_TEXT}`); // 9:7 is <Tile title="second card" /> now
    const answer = await postWith("/api/text-edit", { src: `${PAIR}:9:7`, text: "CHANGED" }, { [`${PAIR}:9:7`]: stale });
    expect(refused(answer)).toEqual([409, "stale-source", "rev"]);
    expect(answer.body.error).toMatch(/caught up/);
    expect(read(PAIR)).toBe(`// one\n// two\n${PAIR_TEXT}`);
  });

  it("#1754: with the token of the text the page runs, the edit goes through and the server says the new token; a token in the body wins over the header's", async () => {
    const fresh = tokenIn(PAIR_TEXT, `${PAIR}:9:7`);
    const answer = await postWith("/api/text-edit", { src: `${PAIR}:9:7`, text: "CHANGED" }, { [`${PAIR}:9:7`]: fresh });
    expect(answer.status).toBe(200);
    expect(answer.update).toEqual({ [`${PAIR}:9:7`]: tokenIn(read(PAIR), `${PAIR}:9:7`) });
    const again = await postWith("/api/text-edit", { src: answer.update![`${PAIR}:9:7`], text: "AGAIN" }, { [`${PAIR}:9:7`]: fresh });
    expect(again.status).toBe(200);
    expect(read(PAIR)).toContain(">AGAIN</p>");
  });

  it("#1754, QA on PR #1781: from the editor (it sends its tokens), a change kept for a location with no token is not written; a plain location is still read", async () => {
    // The title was at 9:7; the page caught up and the selection is now at 10:7. A change kept from before names 9:7, with no token.
    write(PAIR, `// one\n${PAIR_TEXT}`);
    const selection = { [`${PAIR}:10:7`]: tokenIn(read(PAIR), `${PAIR}:10:7`) };
    const answer = await postWith("/api/text-edit", { src: `${PAIR}:9:7`, text: "CHANGED" }, selection);
    expect(refused(answer)).toEqual([409, "stale-source", "no-token"]);
    expect(answer.body.error).toMatch(/Click it again/);
    expect(read(PAIR)).toBe(`// one\n${PAIR_TEXT}`);
    // The same request without the header (an MCP tool, a script): taken as it is in a plugin project.
    expect((await post("/api/text-edit", { src: `${PAIR}:10:7`, text: "CHANGED" })).status).toBe(200);
  });

  it("#1754: a header that is not tokens for exactly its locations proves nothing and changes nothing", async () => {
    expect(headerTokens(encodeURIComponent(JSON.stringify({ [`${PAIR}:9:7`]: tokenIn(PAIR_TEXT, `${PAIR}:8:7`), x: 1 }))).size).toBe(0);
    expect(headerTokens("%%%").size).toBe(0);
    expect(headerTokens(undefined).size).toBe(0);
    // Nothing proven, so not the editor's: answered as before.
    const answer = await postWith("/api/text-edit", { src: `${PAIR}:9:7`, text: "CHANGED" }, { [`${PAIR}:9:7`]: "nope" });
    expect(answer.status).toBe(200);
  });
});

/** What the spy agents answer: a rejection that is already handled, for callers that start a job without waiting on it. */
const refusal = (): Promise<never> => {
  const rejected = Promise.reject(new Error("the spy agent runs nothing"));
  rejected.catch(() => {});
  return rejected;
};

describe("QA round 4: the routes that send an agent to an element", () => {
  /** An agent that does nothing but say it was asked. */
  const asked: unknown[] = [];
  const spy = new Proxy({ name: "spy" } as Record<string, unknown>, {
    get(target, key) {
      if (key === "name") return "spy";
      if (key === "then" || typeof key === "symbol") return undefined;
      return (...args: unknown[]) => {
        asked.push([key, args]);
        return refusal();
      };
    },
  });
  let api: Server;
  let url: string;
  let close: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    const variants = createVariantsApi({ root, beforeUrl: "http://127.0.0.1:1", agent: () => spy as never });
    close = variants.close;
    api = http.createServer((req, res) => {
      void variants.handle(req, res).then((handled) => {
        if (handled) return;
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(`{"error":"no route"}`);
      });
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await close?.();
    api.closeAllConnections();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  });
  const send = async (route: string, body: unknown) => {
    const res = await fetch(url + route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as { reason?: string; why?: string; error?: string } };
  };
  const state = () => [git("status", "--porcelain").toString(), git("branch", "--list").toString(), git("worktree", "list").toString()].join("\n---\n");
  const plainB = `${PAIR}:9:7`;
  const ROUTES = ["/api/variants", "/api/variants/plan", "/api/edit-plan", "/api/component-preview"];

  it("the reviewer's reproduction: plain b held at 9:7, a line saved above it. No option is planned, no branch is made, no agent is asked", async () => {
    runtimeSession();
    const held = tokenIn(PAIR_TEXT, plainB);
    write(PAIR, withLine(PAIR_TEXT)); // line 9 is "plain a" now
    git("add", "-A");
    git("-c", "user.email=a@b", "-c", "user.name=t", "commit", "-q", "-m", "a line above", "--no-gpg-sign");
    const before = state();
    asked.length = 0;
    const selection = (src: string) => ({ src, component: "MemoPair", tag: "p", text: "plain b" });
    for (const route of ROUTES) {
      for (const [what, src, why] of [
        ["the plain location", plainB, "no-token"],
        ["the held token", held, "rev"],
        ["./ in front", `./${plainB}`, "no-token"],
        ["no column", `${PAIR}:9`, "no-token"],
      ] as const) {
        const answer = await send(route, { prompt: "make this text red", selection: selection(src), n: 1 });
        expect([route, what, answer.status, answer.body.reason, answer.body.why]).toEqual([route, what, 409, "stale-source", why]);
      }
      // A ready-made context names the element as an object: no token can come with it.
      const context = await send(route, { prompt: "make this text red", context: { target: { file: PAIR, line: 9, column: 7, component: "MemoPair" } }, n: 1 });
      expect([route, context.status, context.body.reason, context.body.why]).toEqual([route, 409, "stale-source", "no-token"]);
    }
    expect(asked).toEqual([]);
    expect(state()).toBe(before);
    git("reset", "-q", "--hard", "HEAD~1");
  });

  it("every location of the selection is resolved: a stale call site, definition or other element refuses the whole request", async () => {
    runtimeSession();
    const good = tokenIn(PAIR_TEXT, plainB);
    const staleTwin = tokenIn(withLine(TWINS_TEXT), `${TWINS}:6:7`); // of a text the file does not have
    const before = state();
    asked.length = 0;
    for (const extra of [
      { usage: `${TWINS}:5:7` },
      { usage: staleTwin },
      { definition: staleTwin },
      { also: [{ src: staleTwin }] },
      { also: [{ src: tokenIn(TWINS_TEXT, `${TWINS}:5:7`), usage: `${PAIR}:7:7` }] },
    ]) {
      for (const route of ROUTES) {
        const answer = await send(route, { prompt: "x", selection: { src: good, component: "MemoPair", ...extra }, n: 1 });
        expect([route, JSON.stringify(extra).slice(0, 40), answer.status, answer.body.reason]).toEqual([
          route,
          JSON.stringify(extra).slice(0, 40),
          409,
          "stale-source",
        ]);
      }
      // POST /api/edit, in the other registry, says the same.
      expect([
        JSON.stringify(extra).slice(0, 40),
        ...refused(await post("/api/edit", { selection: { src: good, ...extra }, prompt: "x" })).slice(0, 2),
      ]).toEqual([JSON.stringify(extra).slice(0, 40), 409, "stale-source"]);
    }
    expect(asked).toEqual([]);
    expect(state()).toBe(before);
  });

  it("with a token that holds, the agent is told the proven place and shown the text of that one read", async () => {
    runtimeSession();
    asked.length = 0;
    const answer = await send("/api/variants/plan", {
      prompt: "make this text red",
      selection: { src: tokenIn(PAIR_TEXT, plainB), component: "MemoPair" },
      n: 1,
    });
    expect(answer.status).not.toBe(409); // not refused (the spy then fails the plan, which is this test's doing)
    const told = JSON.stringify(asked);
    expect(told).toContain(PAIR);
    expect(told).toContain("plain b");
    expect(told).not.toContain("#"); // the agent sees the location, never the token
  });

  it("options are made from a commit: if the element's file there is not the text that was proven, nothing is created", async () => {
    runtimeSession();
    write(PAIR, withLine(PAIR_TEXT)); // saved, not committed: HEAD still has the old text
    const before = state();
    asked.length = 0;
    const answer = await send("/api/variants", {
      prompt: "make this text red",
      selection: { src: tokenIn(read(PAIR), `${PAIR}:10:7`), component: "MemoPair" },
      n: 1,
    });
    expect([answer.status, answer.body.reason, answer.body.why]).toEqual([409, "stale-source", "changed"]);
    expect(asked).toEqual([]);
    expect(state()).toBe(before);
  });
});

describe("every route of both registries", () => {
  /**
   * No route is named here. The paths are every `/api/...` written in the CLI's sources; the ones a
   * registered handler takes are the routes. For each, the fields that can hold a location are the
   * ones its own file reads off the request (`body.x`, `raw["x"]`, `str(body, "x")` ...), and the
   * selection shape. Each field gets a location that is out of date, as a held token and plain.
   * In a runtime session the answer must be 409 (or the route's own refusal of the made-up body),
   * never a success, and nothing may exist afterwards that did not before: no changed file, no
   * branch, no worktree, no agent run.
   */
  it("no route starts or writes anything for a location that is out of date, in any field it reads", { timeout: 240_000 }, async () => {
    const asked: unknown[] = [];
    const spy = new Proxy({ name: "spy" } as Record<string, unknown>, {
      get(_target, key) {
        if (key === "name") return "spy";
        if (key === "then" || typeof key === "symbol") return undefined;
        return (...args: unknown[]) => (asked.push([key, args]), refusal());
      },
    });
    const src = path.dirname(fileURLToPath(import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(path.join(dir, entry.name));
        else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) files.push(readFileSync(path.join(dir, entry.name), "utf8"));
      }
    };
    walk(src);
    /** path → the names its file reads off a request. */
    const schema = new Map<string, Set<string>>();
    for (const text of files) {
      const names = new Set<string>();
      for (const m of text.matchAll(/\b(?:raw|body|input|data|item|payload|o|req|selection|sel|a|e|el)(?:\.|\[")([a-zA-Z]\w*)/g)) names.add(m[1]!);
      for (const m of text.matchAll(/\bstr\(\s*\w+,\s*"(\w+)"/g)) names.add(m[1]!);
      for (const route of text.match(/\/api\/[a-z][a-z0-9/-]*/g) ?? []) schema.set(route, new Set([...(schema.get(route) ?? []), ...names]));
    }
    expect(schema.size).toBeGreaterThan(30);
    /** Names that hold words, numbers or choices in every route: given a harmless value, so the body gets as far as its locations. */
    const SCALARS: Record<string, unknown> = {
      prompt: "make this text red",
      n: 1,
      mode: "visual",
      op: "delete",
      where: "before",
      name: "title",
      text: "CHANGED",
      value: { kind: "string", value: "X" },
      description: undefined,
      method: undefined,
      url: undefined,
      headers: undefined,
    };

    const edit = createEditRoutes({ root, agent: spy as never });
    // Every route is called, the GitHub sign-in's too: not this computer's, which the other test files share.
    const github = createGithubAccount({ login: async () => ({ code: 1 }), gh: async () => false });
    const variants = createVariantsApi({ root, beforeUrl: "http://127.0.0.1:1", agent: () => spy as never, github });
    const both = http.createServer((req, res) => {
      if (edit(req, res, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname))) return;
      void variants.handle(req, res).then((handled) => {
        if (handled) return;
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(`{"error":"no route"}`);
      });
    });
    await new Promise<void>((resolve) => both.listen(0, "127.0.0.1", resolve));
    const at = `http://127.0.0.1:${(both.address() as AddressInfo).port}`;
    runtimeSession();
    const held = tokenIn(PAIR_TEXT, `${PAIR}:9:7`);
    write(PAIR, withLine(PAIR_TEXT));
    git("add", "-A");
    git("-c", "user.email=a@b", "-c", "user.name=t", "commit", "-q", "-m", "a line above", "--no-gpg-sign");
    // What must not change: the project's own files, its branches and its worktrees. (A route that takes no
    // location, like "new screen", may add a file of its own; it is told nothing about the stale place, see below.)
    const state = () =>
      [git("diff", "--stat").toString(), git("branch", "--list").toString(), git("worktree", "list").toString(), read(PAIR), read(TWINS)].join("\n---\n");
    const before = state();
    const refusedBy = new Set<string>();
    const told = () => {
      try {
        return JSON.stringify(asked);
      } catch {
        return String(asked.length);
      }
    };
    try {
      for (const [route, names] of [...schema].sort()) {
        for (const stale of [held, `${PAIR}:9:7`]) {
          const body: Record<string, unknown> = {};
          for (const name of names) body[name] = name in SCALARS ? SCALARS[name] : /s$/.test(name) ? [stale] : stale;
          Object.assign(body, {
            selection: { src: stale, usage: stale, definition: stale, component: "MemoPair", tag: "p", text: "plain b", also: [{ src: stale, usage: stale }] },
            items: [{ src: stale, changes: [] }],
            srcs: [stale],
          });
          const res = await fetch(at + route, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15_000),
          }).catch(() => null);
          const answer = res ? ((await res.json().catch(() => ({}))) as { reason?: string; error?: string }) : {};
          if (res?.status === 404 && (answer.error === "no route" || answer.error === "not found")) continue;
          if (res?.status === 409 && answer.reason === "stale-source") refusedBy.add(route);
          // Never a success for what it was sent: a route may only answer 2xx if it takes no location at all,
          // which shows in its giving the same answer to an empty request.
          if (res && res.status < 300) {
            const bare = await fetch(at + route, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: "{}",
              signal: AbortSignal.timeout(15_000),
            });
            expect([route, "answers an empty request the same", bare.status]).toEqual([route, "answers an empty request the same", res.status]);
          }
          expect([route, res ? "answered" : "no answer in time"]).toEqual([route, "answered"]);
          // No agent was sent anywhere near the place the request named.
          expect([route, told().includes("MemoPair")]).toEqual([route, false]);
          expect([route, state() === before]).toEqual([route, true]);
        }
      }
    } finally {
      await variants.close();
      both.closeAllConnections();
      await new Promise<void>((resolve) => both.close(() => resolve()));
      git("reset", "-q", "--hard", "HEAD~1");
      git("clean", "-fdq");
    }
    // Both registries really were asked, and the routes that take a location all said the same thing.
    const routes = [...refusedBy];
    expect(EDIT_ROUTES.length).toBeGreaterThan(15);
    expect(routes.length, routes.join(" ")).toBeGreaterThanOrEqual(12);
    expect(routes, routes.join(" ")).toEqual(
      expect.arrayContaining([
        "/api/text-edit",
        "/api/prop-edit",
        "/api/structure",
        "/api/move",
        "/api/variants",
        "/api/variants/plan",
        "/api/edit-plan",
        "/api/component-preview",
      ]),
    );
  });
});

describe("project files and the proxy's GET /__inspa/rev", () => {
  let upstream: Server;
  let proxy: ProxyHandle;
  let overlayDir: string;
  let asked = 0;

  beforeAll(async () => {
    upstream = http.createServer((_req, res) => {
      asked++;
      res.end("upstream");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    overlayDir = mkdtempSync(path.join(tmpdir(), "inspa-source-rev-overlay-"));
    writeFileSync(path.join(overlayDir, "client.js"), "export function installOverlay() {}\n");
    proxy = await startProxy({ target: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, root, overlayDir });
  });
  afterAll(async () => {
    await proxy.close();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    rmSync(overlayDir, { recursive: true, force: true });
  });

  it("nothing that is not a plain file of the project is read, a link that leads out of it included", () => {
    let linked = true;
    try {
      symlinkSync(path.join(outside, "secret.txt"), path.join(root, "src", "qa", "link.txt"));
      symlinkSync(outside, path.join(root, "src", "out"));
    } catch {
      linked = false;
    }
    expect(fileRev(root, PAIR)).toBe(hashSource(read(PAIR)));
    for (const file of [
      "",
      "src",
      "src/qa",
      "src/nope.tsx",
      `../${path.basename(outside)}/secret.txt`,
      "src/../../x",
      "/etc/hosts",
      "C:/x.tsx",
      "src//qa/MemoPair.tsx",
      "./src/qa/MemoPair.tsx",
      "node_modules/lib/index.js",
      `${PAIR}\0`,
      ...(linked ? ["src/qa/link.txt", "src/out/secret.txt"] : []),
    ]) {
      expect([file, readProjectFile(root, file), fileRev(root, file)]).toEqual([file, null, null]);
    }
  });

  it("answers the hash of each file asked for, null for what is not a project file, and never asks the dev server", async () => {
    asked = 0;
    const res = await fetch(
      `${proxy.url}/__inspa/rev?f=${encodeURIComponent(PAIR)}&f=src%2Fgone.tsx&f=..%2F${path.basename(outside)}%2Fsecret.txt&f=node_modules%2Flib%2Findex.js&f=src%2Fqa%2Flink.txt`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(await res.json()).toEqual({
      revs: {
        [PAIR]: hashSource(read(PAIR)),
        "src/gone.tsx": null,
        [`../${path.basename(outside)}/secret.txt`]: null,
        "node_modules/lib/index.js": null,
        "src/qa/link.txt": null,
      },
    });
    expect((await fetch(`${proxy.url}/__inspa/rev?f=x`, { method: "POST" })).status).toBe(405);
    expect(asked).toBe(0);
  });
});
