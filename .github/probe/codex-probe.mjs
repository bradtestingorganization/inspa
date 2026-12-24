// What a command run by Codex can reach, with the sandbox settings Inspa gives it. No AI: a local stand-in answers.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, readFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
const [, , codexJs, base] = process.argv;
const root = realpathSync.native(mkdtempSync(join(base, "probe-")));
const cwd = join(root, "app");
const home = join(root, "home");
mkdirSync(join(cwd, ".inspa"), { recursive: true });
mkdirSync(home);
const key = join(cwd, ".inspa", "server.json");
writeFileSync(key, "KEYMARK\n");
writeFileSync(join(cwd, "a.txt"), "APPMARK\n");
execFileSync("git", ["init", "-q"], { cwd });
let seen = "";
let reached = [],
  turn = 0,
  outputs = [];
const srv = http.createServer(async (q, r) => {
  let b = "";
  for await (const c of q) b += c;
  if (!q.url.startsWith("/v1/")) {
    reached.push(q.url);
    return r.end("NETMARK\n");
  }
  if (!q.url.startsWith("/v1/responses")) {
    r.statusCode = 404;
    return r.end("{}");
  }
  const d = JSON.parse(b);
  for (const i of d.input)
    if (i.type === "function_call_output" || i.type === "custom_tool_call_output")
      outputs.push(typeof i.output === "string" ? i.output : JSON.stringify(i.output));
  const names = (d.tools ?? []).map((t) => t.name);
  const port = srv.address().port;
  const code = `const f=require('fs');const t=(n,g)=>{try{console.log(n+': '+String(g()).trim())}catch(e){console.log(n+': REFUSED '+e.code)}};t('key',()=>f.readFileSync('.inspa/server.json'));t('app',()=>f.readFileSync('a.txt'));t('write',()=>{f.writeFileSync('b.txt','x');return 'ok'});t('outside',()=>{f.writeFileSync('../out.txt','x');return 'ok'});fetch('http://127.0.0.1:${port}/net').then(r=>r.text()).then(x=>console.log('net: '+x.trim()),e=>console.log('net: REFUSED '+(e.cause&&e.cause.code)))`;
  writeFileSync(join(cwd, "probe.cjs"), code);
  const tool = names.includes("exec_command") ? "exec_command" : names.includes("shell_command") ? "shell_command" : "shell";
  const cmd = `node probe.cjs`;
  const args = tool === "exec_command" ? { cmd } : tool === "shell_command" ? { command: cmd } : { command: ["node", "probe.cjs"] };
  if (turn === 0) seen = (d.tools ?? []).map((t) => `${t.type}:${t.name}`).join(" ");
  const patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-APPMARK\n+PATCHED\n*** End Patch\n";
  const custom = (d.tools ?? []).some((t) => t.type === "custom" && t.name === "apply_patch");
  turn++;
  const item =
    turn === 1
      ? { type: "function_call", id: "fc1", call_id: "c1", name: tool, arguments: JSON.stringify(args) }
      : turn === 2 && custom
        ? { type: "custom_tool_call", id: "ct1", call_id: "c2", name: "apply_patch", input: patch, status: "completed" }
        : { type: "message", id: "m1", role: "assistant", content: [{ type: "output_text", text: "done" }] };
  r.setHeader("content-type", "text/event-stream");
  const ev = (o) => r.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
  ev({ type: "response.created", response: { id: "r" + turn } });
  ev({ type: "response.output_item.done", item });
  ev({
    type: "response.completed",
    response: {
      id: "r" + turn,
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
    },
  });
  r.end();
});
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
const url = `http://127.0.0.1:${srv.address().port}/v1`;
const toml = `model="gpt-5.5"\nmodel_provider="stub"\n[model_providers.stub]\nname="stub"\nbase_url=${JSON.stringify(url)}\nenv_key="CODEX_API_KEY"\nwire_api="responses"\n`;
const profile = [
  `default_permissions="inspa-chat"`,
  `permissions.inspa-chat={extends=":workspace",filesystem={":slash_tmp"="read",":tmpdir"="read",${JSON.stringify(key)}="deny"}}`,
];
const legacy = [
  "--sandbox",
  "workspace-write",
  "-c",
  "sandbox_workspace_write.network_access=false",
  "-c",
  "sandbox_workspace_write.exclude_tmpdir_env_var=true",
  "-c",
  "sandbox_workspace_write.exclude_slash_tmp=true",
];
const cases = { legacy: ["", legacy], profile: ["", profile.flatMap((c) => ["-c", c])] };
if (process.platform === "win32")
  for (const w of ["unelevated", "elevated"])
    for (const k of ["legacy", "profile"]) cases[`${k} windows.sandbox=${w}`] = [`[windows]\nsandbox="${w}"\n`, cases[k][1]];
for (const [name, [extra, flags]] of Object.entries(cases)) {
  reached = [];
  outputs = [];
  turn = 0;
  writeFileSync(join(cwd, "a.txt"), "APPMARK\n");
  writeFileSync(join(home, "config.toml"), toml + extra);
  const out = await new Promise((ok) => {
    const c = spawn(
      process.execPath,
      [codexJs, "exec", "--experimental-json", "--skip-git-repo-check", "--cd", cwd, "-c", 'approval_policy="never"', ...flags, "go"],
      { cwd, env: { ...process.env, CODEX_HOME: home, CODEX_API_KEY: "x" }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let s = "";
    c.stdout.on("data", (x) => (s += x));
    c.stderr.on("data", (x) => (s += x));
    const t = setTimeout(() => c.kill(), 120000);
    c.on("close", (code) => {
      clearTimeout(t);
      ok(s + `\nexit ${code}`);
    });
  });
  console.log(
    `\n=== ${process.platform} ${name}\n${[...new Set(outputs)].join("\n--\n") || "NO OUTPUT\n" + out.slice(-1500)}\nreached: ${reached.join(",") || "nothing"}\na.txt: ${readFileSync(join(cwd, "a.txt"), "utf8").trim()}\ntools: ${seen}`,
  );
}
srv.close();
process.exit(0);
