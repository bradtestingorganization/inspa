/**
 * The program that is the stand-in database: Postgres compiled to run inside Node (PGlite), listening where a real one
 * would, plus a small local address through which Inspa itself looks at it and fills it.
 *
 * It is handed to `node -e` as text, so it can use nothing from this package. It ends when the process that started it
 * does (its stdin closes).
 *
 *   POST /   { sql, params? }  -> { rows, fields, affected } | { error }     with the header `x-stand-in: <key>`
 */
export const DATABASE_HELPER = String.raw`
const { createServer } = await import("node:http");
const { pathToFileURL } = await import("node:url");
const path = await import("node:path");
const fs = await import("node:fs");
const { tools, data, state, key, tls } = JSON.parse(process.env.INSPA_STAND_IN);
const load = (file) => import(pathToFileURL(path.join(tools, "node_modules", "@electric-sql", file)).href);
const { PGlite } = await load("pglite/dist/index.js");
const { PGLiteSocketServer } = await load("pglite-socket/dist/index.js");
const extensions = {};
for (const [name, file, id] of [
  ["uuid_ossp", "pglite/dist/contrib/uuid_ossp.js"], ["pgcrypto", "pglite/dist/contrib/pgcrypto.js"], ["citext", "pglite/dist/contrib/citext.js"],
  ["pg_trgm", "pglite/dist/contrib/pg_trgm.js"], ["hstore", "pglite/dist/contrib/hstore.js"], ["unaccent", "pglite/dist/contrib/unaccent.js"],
  ["btree_gin", "pglite/dist/contrib/btree_gin.js"], ["btree_gist", "pglite/dist/contrib/btree_gist.js"], ["vector", "pglite-pgvector/dist/index.js"],
]) try { extensions[name] = (await load(file))[name]; } catch {}
const open = () => PGlite.create({ dataDir: data, extensions });
let db;
try { db = await open(); }
catch { // Left half-written by a computer that went off: it only ever held made-up data.
  fs.rmSync(data, { recursive: true, force: true });
  db = await open();
}
const free = () => new Promise((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
// The port it had: an app that is still running keeps its address.
const taken = (p) => new Promise((ok) => { const s = createServer().once("error", () => ok(true)).listen(p, "127.0.0.1", () => s.close(() => ok(false))); });
let port = 0;
try { port = JSON.parse(fs.readFileSync(state, "utf8")).port; } catch {}
if (!port || (await taken(port))) port = await free();
const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: 200 });
// Every connection shares the one session there is. The library's own queue lets one connection's message in between
// another's "prepare" and "bind", so pages that load side by side break each other. Here a connection keeps the session
// from its first message to the end of its batch, and of its transaction.
const text = new TextDecoder(), bytes = new TextEncoder();
/** The message with the statement and portal names of its connection: two connections may both call theirs "s0". */
const named = (id, m) => {
  const kind = String.fromCharCode(m[0]);
  if (!"PBDCE".includes(kind)) return m;
  const from = kind === "D" || kind === "C" ? 6 : 5;
  let at = from;
  const parts = [];
  for (let n = kind === "B" ? 2 : 1; n > 0; n--) {
    const end = m.indexOf(0, at);
    parts.push(end > at ? "c" + id + "_" + text.decode(m.subarray(at, end)) + "\0" : "\0");
    at = end + 1;
  }
  const names = bytes.encode(parts.join(""));
  const out = new Uint8Array(from + names.length + m.length - at);
  out.set(m.subarray(0, from)); out.set(names, from); out.set(m.subarray(at), from + names.length);
  new DataView(out.buffer).setInt32(1, out.length - 1);
  return out;
};
const waiting = [];
let batch = null, transaction = null, used = 0, running = false;
const next = () => {
  if (batch !== null) return waiting.findIndex((w) => w.id === batch);
  if (transaction === null) return waiting.length ? 0 : -1;
  const own = waiting.findIndex((w) => w.id === transaction);
  // A transaction that waits for another connection of the same app would wait forever.
  return own >= 0 || Date.now() - used < 1500 ? own : waiting.length ? 0 : -1;
};
const run = async () => {
  if (running) return;
  running = true;
  for (let i; (i = next()) >= 0; ) {
    const [w] = waiting.splice(i, 1);
    const kind = w.message ? String.fromCharCode(w.message[0]) : "";
    try {
      if (w.work) w.ok(await w.work());
      else if (kind === "X") w.ok(0);
      else {
        let sent = 0;
        const message = named(w.id, w.message);
        await db.runExclusive(() => db.execProtocolRawStream(message, { onRawData: (d) => { sent += d.length; w.onData(d); } }));
        w.ok(sent);
      }
    } catch (e) { w.no(e); }
    if (!w.work) {
      batch = "PBDCEH".includes(kind) && kind ? w.id : null;
      if (batch === null && kind && (transaction === null || transaction === w.id)) transaction = db.isInTransaction() ? w.id : null;
      if (transaction === w.id) used = Date.now();
    }
  }
  running = false;
  if (waiting.length) setTimeout(run, 250);
};
const enqueue = (one) => new Promise((ok, no) => { waiting.push({ ...one, ok, no }); void run(); });
server.queryQueue = {
  enqueue: (id, message, onData) => enqueue({ id, message, onData }),
  getQueueLength: () => waiting.length,
  clearQueueForHandler: (id) => { for (let i = waiting.length; i--; ) if (waiting[i].id === id) waiting.splice(i, 1)[0].no(new Error("closed")); },
  // A connection that went away in the middle.
  clearTransactionIfNeeded: async (id) => {
    if (batch === id) { batch = null; await db.runExclusive(() => db.execProtocolRawStream(new Uint8Array([83, 0, 0, 0, 4]), { onRawData() {} })).catch(() => {}); }
    if (transaction === id) { transaction = null; if (db.isInTransaction()) await db.exec("ROLLBACK").catch(() => {}); }
    void run();
  },
};
await server.start();
// In front of it: the library has no secure connections, which some apps insist on.
const { TLSSocket, createSecureContext } = await import("node:tls");
const secure = createSecureContext(tls);
const net = await import("node:net");
const front = net.createServer((s) => {
  s.on("error", () => {});
  s.once("data", (d) => {
    s.pause();
    if (d.length !== 8 || d.readInt32BE(4) !== 80877103) { s.unshift(d); void server.handleConnection(s); s.resume(); return; }
    s.write("S");
    const over = new TLSSocket(s, { isServer: true, secureContext: secure });
    over.on("error", () => {});
    void server.handleConnection(over);
  });
});
await new Promise((ok, no) => front.once("error", no).listen(port, "127.0.0.1", ok));
const alone = (work) => enqueue({ id: 0, work });
const http = createServer(async (req, res) => {
  const answer = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body, (_, v) => typeof v === "bigint" ? String(v) : v)); };
  if (req.headers["x-stand-in"] !== key) return answer(403, { error: "no" });
  let text = "";
  for await (const c of req) text += c;
  try {
    const { sql, params, raw } = JSON.parse(text);
    if (params) { const r = await alone(() => db.query(sql, params, raw ? { parsers: Object.fromEntries(Object.keys(db.parsers).map((k) => [k, (v) => v])) } : undefined)); answer(200, { rows: r.rows, fields: r.fields, affected: r.affectedRows ?? 0 }); }
    else { const all = await alone(() => db.exec(sql)); const r = all.at(-1); answer(200, { rows: r?.rows ?? [], fields: r?.fields ?? [], affected: r?.affectedRows ?? 0 }); }
  } catch (e) { answer(200, { error: String(e?.message ?? e) }); }
});
await new Promise((ok) => http.listen(0, "127.0.0.1", ok));
fs.writeFileSync(state, JSON.stringify({ pid: process.pid, port, http: http.address().port, key }), { mode: 0o600 });
console.log("ready");
let ending;
const end = () => (ending ??= (async () => { try { front.close(); await server.stop(); await db.close(); } catch {} process.exit(0); })());
process.stdin.resume(); process.stdin.on("end", end); process.stdin.on("close", end);
process.on("SIGTERM", end); process.on("SIGINT", end);
process.on("uncaughtException", () => {});
`;
