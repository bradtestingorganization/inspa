/**
 * #1614: `POST /__inspa/source-text`, the text a webpack module version was compiled from when its code carries
 * no map (Create React App's `cheap-module-source-map`). Given only while the script the dev server serves now
 * still holds the module's code as the page runs it, and from the map of that same build.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startProxy, type ProxyHandle } from "./index.js";
import { createSourceTextService, fetchFromTarget, projectFileOf, SOURCE_TEXT_PATH, type Fetch } from "./source-text.js";

const ROOT = "/work/app";
const APP = 'export function App() {\n  return <h1>Studio projects</h1>;\n}\n';
const APP_MOVED = `// moved\n${APP}`;
// A module's factory as the page's `Function.prototype.toString` gives it, and as the bundle holds it (in parentheses).
const CODE = "(module, __webpack_exports__, __webpack_require__) => {\n  /* App, as webpack compiled it */\n}";
const CODE_NEXT = "(module, __webpack_exports__, __webpack_require__) => {\n  /* App, compiled again */\n}";
const ID = "./src/App.tsx";
const bundle = (code: string, mapRef = "bundle.js.map") => `/******/ (() => { // webpackBootstrap\nvar __webpack_modules__ = ({ "./src/App.tsx": (${code}) });\n})();\n//# sourceMappingURL=${mapRef}`;
// Real CRA maps name every module by its absolute path; webpack's default names it `webpack://<name>/./src/...`.
const mapOf = (text: string, source = `${ROOT}/src/App.tsx`) =>
  JSON.stringify({ version: 3, sources: [source, `${ROOT}/node_modules/react/index.js`], sourcesContent: [text, "module.exports = {}"], mappings: "AAAA" });

/** A dev server as a function of the request count: what it serves at each path. */
function server(files: Record<string, string | ((n: number) => string | null)>): Fetch & { asked: string[] } {
  const asked: string[] = [];
  const fetch = (async (path: string) => {
    asked.push(path);
    const file = files[path];
    if (file === undefined) return null;
    return typeof file === "function" ? file(asked.filter((p) => p === path).length) : file;
  }) as Fetch & { asked: string[] };
  fetch.asked = asked;
  return fetch;
}

describe("the source-text service", () => {
  it("gives the file's text from the map of the build that still has the module's code", async () => {
    const dev = server({ "/static/js/bundle.js": bundle(CODE), "/static/js/bundle.js.map": mapOf(APP) });
    const service = createSourceTextService(ROOT, dev);
    expect(await service.textOf("/static/js/bundle.js", ID, "src/App.tsx", CODE)).toBe(APP);
    // The parsed map is kept for that script text; the script is read again each time (it may have been rebuilt).
    expect(await service.textOf("/static/js/bundle.js", ID, "src/App.tsx", CODE)).toBe(APP);
    expect(dev.asked.filter((p) => p.endsWith(".map"))).toHaveLength(1);
  });

  it("the page's code must be a whole factory of that module in the script: a part of one, or another module's, is not", async () => {
    const dev = server({ "/static/js/bundle.js": bundle(CODE), "/static/js/bundle.js.map": mapOf(APP) });
    const service = createSourceTextService(ROOT, dev);
    expect(await service.textOf("/static/js/bundle.js", ID, "src/App.tsx", "(")).toBeNull();
    expect(await service.textOf("/static/js/bundle.js", ID, "src/App.tsx", CODE.slice(0, -1))).toBeNull();
    expect(await service.textOf("/static/js/bundle.js", "./src/Other.tsx", "src/App.tsx", CODE)).toBeNull();
    expect(await service.textOf("/static/js/bundle.js", ID, "src/App.tsx", CODE)).toBe(APP);
  });

  it("webpack's method shorthand output: the module's whole method is its code", async () => {
    const method = '"./src/App.tsx"\n/*!*** ./src/App.tsx ***!*/\n(module, __webpack_exports__, __webpack_require__) {\n  /* App */\n}';
    const script = `/******/ (() => { // webpackBootstrap\nvar __webpack_modules__ = ({\n${method}\n});\n})();\n//# sourceMappingURL=bundle.js.map`;
    const dev = server({ "/static/js/bundle.js": script, "/static/js/bundle.js.map": mapOf(APP) });
    const service = createSourceTextService(ROOT, dev);
    expect(await service.textOf("/static/js/bundle.js", ID, "src/App.tsx", method)).toBe(APP);
    expect(await service.textOf("/static/js/bundle.js", ID, "src/App.tsx", "(module, __webpack_exports__, __webpack_require__) {\n  /* App */\n}")).toBeNull();
  });

  it("a newer build that no longer has the page's module code: no text (its map would have the new text)", async () => {
    const dev = server({ "/static/js/bundle.js": bundle(CODE_NEXT), "/static/js/bundle.js.map": mapOf(APP_MOVED) });
    expect(await createSourceTextService(ROOT, dev).textOf("/static/js/bundle.js", ID, "src/App.tsx", CODE)).toBeNull();
  });

  it("a build between reading the script and reading its map: no text", async () => {
    const dev = server({ "/static/js/bundle.js": (n) => bundle(n === 1 ? CODE : CODE_NEXT), "/static/js/bundle.js.map": mapOf(APP_MOVED) });
    expect(await createSourceTextService(ROOT, dev).textOf("/static/js/bundle.js", ID, "src/App.tsx", CODE)).toBeNull();
  });

  it("an inline map, and webpack's `webpack://<name>/./src/...` names", async () => {
    const inline = `data:application/json;charset=utf-8;base64,${Buffer.from(mapOf(APP, "webpack://compat-cra5-react18/./src/App.tsx?1c6d")).toString("base64")}`;
    const dev = server({ "/main.js": bundle(CODE, inline) });
    expect(await createSourceTextService(ROOT, dev).textOf("/main.js", ID, "src/App.tsx", CODE)).toBe(APP);
  });

  it("no map, a map that cannot be read, a file the map does not have, or has twice with two texts: no text", async () => {
    const none = server({ "/a.js": `${bundle(CODE)}\n`.replace(/\/\/# sourceMappingURL=.*/, "") });
    expect(await createSourceTextService(ROOT, none).textOf("/a.js", ID, "src/App.tsx", CODE)).toBeNull();
    const broken = server({ "/static/js/bundle.js": bundle(CODE), "/static/js/bundle.js.map": "{ not json" });
    expect(await createSourceTextService(ROOT, broken).textOf("/static/js/bundle.js", ID, "src/App.tsx", CODE)).toBeNull();
    const other = server({ "/static/js/bundle.js": bundle(CODE), "/static/js/bundle.js.map": mapOf(APP) });
    expect(await createSourceTextService(ROOT, other).textOf("/static/js/bundle.js", ID, "src/Other.tsx", CODE)).toBeNull();
    const twice = JSON.stringify({ version: 3, sources: [`${ROOT}/src/App.tsx`, "webpack://x/./src/App.tsx"], sourcesContent: [APP, APP_MOVED], mappings: "" });
    const ambiguous = server({ "/static/js/bundle.js": bundle(CODE), "/static/js/bundle.js.map": twice });
    expect(await createSourceTextService(ROOT, ambiguous).textOf("/static/js/bundle.js", ID, "src/App.tsx", CODE)).toBeNull();
    // A map on another host is not read.
    const elsewhere = server({ "/static/js/bundle.js": bundle(CODE, "http://other.example/bundle.js.map") });
    expect(await createSourceTextService(ROOT, elsewhere).textOf("/static/js/bundle.js", ID, "src/App.tsx", CODE)).toBeNull();
    expect(elsewhere.asked).toEqual(["/static/js/bundle.js"]);
  });

  it("names a map's sources as project files: absolute, webpack://, ./, and nothing outside the project or in node_modules", () => {
    expect(projectFileOf(`${ROOT}/src/App.tsx`, ROOT)).toBe("src/App.tsx");
    expect(projectFileOf("webpack://compat/./src/ui/Badge.tsx?3f1a", ROOT)).toBe("src/ui/Badge.tsx");
    expect(projectFileOf("./src/App.tsx", ROOT)).toBe("src/App.tsx");
    expect(projectFileOf(`file://${ROOT}/src/App.tsx`, ROOT)).toBe("src/App.tsx");
    expect(projectFileOf("C:\\work\\app\\src\\App.tsx", "C:\\work\\app")).toBe("src/App.tsx");
    expect(projectFileOf("/elsewhere/src/App.tsx", ROOT)).toBeNull();
    expect(projectFileOf(`${ROOT}/node_modules/react/index.js`, ROOT)).toBeNull();
    expect(projectFileOf("webpack://x/../outside.tsx", ROOT)).toBeNull();
  });
});

describe("reading from the dev server: bounded in size and time", () => {
  let upstream: http.Server;
  let target: URL;
  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      if (req.url === "/big.js") res.end("x".repeat(2048));
      else if (req.url === "/declared.js") {
        res.writeHead(200, { "content-length": "999999" });
        res.end("x");
      } else if (req.url === "/slow.js") setTimeout(() => res.end("late"), 500);
      else if (req.url === "/ok.js") res.end("fine");
      else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    target = new URL(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);
  });
  afterAll(() => new Promise<void>((r) => upstream.close(() => r())));

  it("over the cap (what came, or what was declared), too slow, or not a 200: null", async () => {
    const fetch = fetchFromTarget(target, 1024, 100);
    expect(await fetch("/ok.js")).toBe("fine");
    expect(await fetch("/big.js")).toBeNull();
    expect(await fetch("/declared.js")).toBeNull();
    expect(await fetch("/slow.js")).toBeNull();
    expect(await fetch("/missing.js")).toBeNull();
  });
});

describe(`${SOURCE_TEXT_PATH} on the proxy`, () => {
  let upstream: http.Server;
  let proxy: ProxyHandle;
  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      if (req.url === "/static/js/bundle.js") res.end(bundle(CODE));
      else if (req.url === "/static/js/bundle.js.map") res.end(mapOf(APP));
      else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    proxy = await startProxy({ target: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, root: ROOT });
  });
  afterAll(async () => {
    await proxy.close();
    await new Promise<void>((r) => upstream.close(() => r()));
  });

  const post = (body: unknown) =>
    fetch(`${proxy.url}${SOURCE_TEXT_PATH}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as { text?: string; reason?: string } }));

  it("answers for a script this proxy served, and only that", async () => {
    expect(await post({ script: `${proxy.url}/static/js/bundle.js`, id: ID, file: "src/App.tsx", code: CODE })).toEqual({ status: 200, body: { text: APP } });
    expect((await post({ script: `${proxy.url}/static/js/bundle.js`, id: ID, file: "src/App.tsx", code: CODE_NEXT })).status).toBe(404);
    expect((await post({ script: "http://elsewhere.example/static/js/bundle.js", id: ID, file: "src/App.tsx", code: CODE })).body).toEqual({ reason: "not-this-proxy" });
    expect((await post({ script: 1 })).status).toBe(400);
    expect((await post({ script: `${proxy.url}/static/js/bundle.js`, id: ID, file: "src/App.tsx", code: "(" })).status).toBe(404);
    expect((await fetch(`${proxy.url}${SOURCE_TEXT_PATH}`)).status).toBe(405);
  });
});
