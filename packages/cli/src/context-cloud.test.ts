import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ContextCloud } from "@inspa/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type FakeCloud, startFakeCloud } from "../../../e2e/fake-cloud.js";
import { createContextApi } from "./context-api.js";

let dir: string;
let cloud: FakeCloud;
let daemon: Server;
let base: string;
const now = Date.now;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-context-cloud-"));
  cloud = await startFakeCloud();
  const api = createContextApi(path.join(dir, "shop"), null, {
    base: "/ctx",
    deps: { env: { INSPA_CONFIG_DIR: path.join(dir, "config"), INSPA_CLOUD_URL: cloud.url } },
  });
  daemon = createServer((req, res) => void api(req, res).then((mine) => mine || res.writeHead(404).end()));
  await new Promise<void>((r) => daemon.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}/ctx`;
});
afterEach(async () => {
  Date.now = now;
  await call("POST", "/cloud", { do: "cancel" });
  daemon.close();
  cloud.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call<T = ContextCloud>(method: string, at = "", body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + at, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: (text.startsWith("{") ? JSON.parse(text) : null) as T & { error?: string; reason?: string } };
}
const items = async () => (await call("GET", "/cloud")).json.items.map((i) => [i.name, i.here]);
const add = (name: string, content: string, more = {}) =>
  call("POST", "", { kind: "file", name, contentBase64: Buffer.from(content).toString("base64"), ...more });

async function signIn() {
  await call("POST", "/cloud", { do: "sign-in" });
  cloud.allowed = true;
  Date.now = () => now() + 5000;
  expect((await call("GET", "/cloud")).json.account).toEqual({ name: "Bo", email: "bo@inspa.invalid" });
  Date.now = now;
}

it("nothing goes to Inspa Cloud but what is picked, and it can be brought back or taken out", async () => {
  await add("Brief.md", "Keep it calm.");
  await add("Walk.mp4", "a video", { stillsBase64: Buffer.from("stills").toString("base64") });
  expect(await call("POST", "/cloud", { do: "keep", name: "Brief.md" })).toMatchObject({ status: 401, json: { reason: "signed-out" } });
  await signIn();
  expect(await items()).toEqual([]);
  expect(cloud.blobs.size).toBe(0);

  expect((await call("POST", "/cloud", { do: "keep", name: "Walk.mp4" })).json).toMatchObject({
    items: [{ name: "Walk.mp4", title: "Walk", kind: "video", here: "same" }],
    limits: { project: 100 * 1024 * 1024 },
  });
  await call("POST", "/cloud", { do: "keep", name: "Brief.md" });
  const file = path.join(dir, "shop/.inspa/context/Brief.md");
  writeFileSync(file, "Keep it calm, please.");
  utimesSync(file, new Date(), new Date(Date.now() + 60_000));
  expect(await items()).toContainEqual(["Brief.md", "newer"]);
  utimesSync(file, new Date(), new Date(Date.now() - 60_000));
  expect(await items()).toContainEqual(["Brief.md", "older"]);
  await call("POST", "/cloud", { do: "bring", name: "Brief.md" });
  expect((await call("GET", "/file?in=project&name=Brief.md")).text).toBe("Keep it calm.");

  await call("DELETE", "?in=project&name=Walk.mp4");
  expect(await items()).toContainEqual(["Walk.mp4", "missing"]);
  await call("POST", "/cloud", { do: "bring", name: "Walk.mp4" });
  expect(readdirSync(path.join(dir, "shop/.inspa/context")).sort()).toEqual(["Brief.md", "Walk.mp4", "Walk.mp4.frames.jpg"]);
  await call("POST", "/cloud", { do: "take-out", name: "Walk.mp4" });
  expect([...cloud.context.keys()]).toEqual(["Brief.md"]);
});

it("a video is answered in the part a player asks for", async () => {
  await add("Walk.mp4", "0123456789");
  const part = await call("GET", "/file?in=project&name=Walk.mp4", undefined, { range: "bytes=2-4" });
  expect([part.status, part.text, part.headers.get("content-range"), part.headers.get("content-type")]).toEqual([206, "234", "bytes 2-4/10", "video/mp4"]);
  expect((await call("GET", "/file?in=project&name=Walk.mp4")).text).toBe("0123456789");
  expect((await call("GET", "/file?in=project&name=Walk.mp4", undefined, { range: "bytes=20-" })).status).toBe(416);
});
