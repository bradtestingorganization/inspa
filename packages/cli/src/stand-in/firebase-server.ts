/**
 * Firebase for an app's own server, a program of its own: it answers as Google's emulators do, which the app's library
 * (`firebase-admin`, or the web one in Node) goes to when the environment says where they are. The documents are the page's
 * (`firebase.ts`): one file, that both read and write.
 */
import { readFileSync, watchFile, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { accounts, Store } from "./firebase.js";
import { firestoreServer } from "./firestore-wire.js";

const { state, key, dir } = JSON.parse(process.env.INSPA_STAND_IN ?? "{}") as { state: string; key: string; dir: string };

async function main() {
  const store = new Store(dir);
  // Written by the page's side, or filled anew.
  watchFile(path.join(dir, "firebase.json"), { interval: 700 }, () => store.tell());
  const web = createServer((req, res) => {
    req.resume().on("end", () => {
      const said = accounts(new URL(req.url ?? "/", "http://localhost").pathname, Date.now());
      res.writeHead(said ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(said ?? { error: { code: 404, message: "Not here" } }));
    });
  });
  const had = (() => {
    try {
      return JSON.parse(readFileSync(state, "utf8")) as { port: number; http: number };
    } catch {
      return null; // The first time.
    }
  })();
  const at = (port: number) =>
    new Promise<number>((done, no) => {
      web.once("error", no).listen(port, "127.0.0.1", () => done((web.address() as { port: number }).port));
    });
  const port = await firestoreServer(store, had?.port).catch(() => firestoreServer(store));
  const http = await at(had?.http ?? 0).catch(() => at(0));
  writeFileSync(state, JSON.stringify({ pid: process.pid, port, http, key }), { mode: 0o600 });
  process.stdout.write("ready\n");
  const end = () => process.exit(0);
  process.on("SIGTERM", end);
  process.stdin.resume().once("end", end).once("close", end);
}

void main();
