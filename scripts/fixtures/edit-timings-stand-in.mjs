// A stand-in for the product's CLI, for scripts/edit-timings.test.mjs (#1701): just enough of its local
// API for the harness to run against, plus what makes cleaning up after it worth testing. It starts a
// second process in its own process group (as the CLI starts a dev server and an agent), and on every
// edit it appends a line to the selected file and (the first time) creates a file, says so in `files`
// like the product does, and never takes anything back itself. A word in the prompt changes one edit:
//   "hold"   it writes, then answers only when it is asked to cancel (POST /api/edit/cancel), with the
//            files it changed, as the product does for a stopped edit.
//   "wait"   the same, but it is still thinking: it has written nothing when it is cancelled.
//   "slow"   it writes and answers 1.5 s later.
//   "stuck"  it writes, then answers nothing ever again, not even a cancel.
//   "crash"  it writes, then exits with code 7.
//   "die"    it exits with code 7 before it writes anything.
//   "link:<folder>" it replaces the selected file's folder with a link to <folder> and reports the file.
//   "secret" it also creates a file it does not report.
// GET /api/session lists one step per finished edit and, like the product, a `manual` step before it
// when the selected file was saved by someone else while that edit ran.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";

const cwd = process.cwd();
const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
mkdirSync(join(cwd, ".stand-in"), { recursive: true });
writeFileSync(join(cwd, ".stand-in", "pids.json"), JSON.stringify([process.pid, helper.pid]));

const body = (req) =>
  new Promise((done) => {
    let text = "";
    req.on("data", (c) => (text += c));
    req.on("end", () => done(text ? JSON.parse(text) : {}));
  });

/** The edit that is being held: how to answer it once it is cancelled. */
let held;
let stuck = false;
/** The session's steps, as GET /api/session lists them. */
const steps = [{ n: 0, kind: "manual", summary: "Session start" }];

const server = createServer(async (req, res) => {
  const send = (status, json) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
  const input = await body(req);
  if (stuck) return; // nothing is answered any more
  if (req.url === "/api/selection") return send(200, { ok: true });
  if (req.url === "/api/session/goto") return send(409, { ok: false }); // it never takes an edit back itself
  if (req.url === "/api/session") return send(200, { session: { id: "stand-in", cur: steps.length - 1, steps } });
  if (req.url === "/api/edit/cancel") {
    held?.();
    held = undefined;
    return send(200, { ok: true });
  }
  if (req.url === "/api/edit") {
    const file = String(input.selection.src).replace(/:\d+:\d+$/, "");
    const files = [file];
    // A test that wants to act while this edit runs waits for this file.
    if (/wait|hold|slow/.test(input.prompt)) setTimeout(() => writeFileSync(join(cwd, ".stand-in", "edit-running"), ""), 20);
    if (/die/.test(input.prompt)) process.exit(7);
    const link = /^link:(.+)$/.exec(input.prompt);
    if (link) {
      const folder = join(cwd, dirname(file));
      rmSync(folder, { recursive: true, force: true });
      symlinkSync(link[1], folder);
      steps.push({ n: steps.length, kind: "prompt", prompt: input.prompt, files });
      return send(200, { ok: true, files });
    }
    if (/wait/.test(input.prompt)) return void (held = () => send(499, { ok: false, reason: "cancelled", error: "Cancelled", files: [] }));
    appendFileSync(join(cwd, file), `// ${input.prompt}\n`);
    const wrote = readFileSync(join(cwd, file), "utf8");
    const finish = () => {
      // Someone else saved the selected file while the edit ran: their save is a step of its own, as in the product.
      if (readFileSync(join(cwd, file), "utf8") !== wrote) steps.push({ n: steps.length, kind: "manual", summary: "Edits made outside Inspa", files: [file] });
      steps.push({ n: steps.length, kind: "prompt", prompt: input.prompt, files });
      send(200, { ok: true, files });
    };
    if (!existsSync(join(cwd, "added-by-an-edit.txt"))) {
      writeFileSync(join(cwd, "added-by-an-edit.txt"), "new\n");
      files.push("added-by-an-edit.txt");
    }
    if (/secret/.test(input.prompt)) writeFileSync(join(cwd, "not-reported.txt"), "new\n");
    if (/stuck/.test(input.prompt)) return void (stuck = true);
    if (/crash/.test(input.prompt)) process.exit(7);
    if (/hold/.test(input.prompt)) return void (held = () => send(499, { ok: false, reason: "cancelled", error: "Cancelled", files }));
    return setTimeout(finish, /slow/.test(input.prompt) ? 1500 : 50);
  }
  send(404, {});
});
server.listen(0, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${server.address().port}/`;
  mkdirSync(join(cwd, ".inspa"), { recursive: true });
  writeFileSync(join(cwd, ".inspa", "server.json"), JSON.stringify({ url, pid: process.pid, token: "stand-in" }));
  process.stdout.write(`Stand-in is running at ${url}\n`);
});
