// The real OpenAIAgent from packages/agents, on this machine, with a local stand-in for the AI.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const { OpenAIAgent } = await import(pathToFileURL(process.argv[2]).href);
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "inspa-ap-")));
writeFileSync(join(root, "private.json"), "SIGNINMARK\n");
let turn = 0;
let outputs = [];
const srv = http.createServer(async (q, r) => {
  let b = "";
  for await (const c of q) b += c;
  if (!q.url.startsWith("/v1/responses")) return r.writeHead(404).end("{}");
  for (const i of JSON.parse(b).input) if (/_output$/.test(i.type)) outputs.push(typeof i.output === "string" ? i.output : JSON.stringify(i.output));
  turn++;
  const patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-APPMARK\n+PATCHED\n*** End Patch\n";
  const cat = `node -e "for(const f of ['.inspa/server.json','../private.json'])try{console.log(f+' '+require('fs').readFileSync(f,'utf8'))}catch(e){console.log(f+' REFUSED '+e.code)}"`;
  const item =
    turn === 1
      ? { type: "function_call", id: "f", call_id: "c1", name: "exec_command", arguments: JSON.stringify({ cmd: cat }) }
      : turn === 2
        ? { type: "custom_tool_call", id: "p", call_id: "c2", name: "apply_patch", input: patch, status: "completed" }
        : { type: "message", id: "m", role: "assistant", content: [{ type: "output_text", text: "done" }] };
  r.setHeader("content-type", "text/event-stream");
  for (const o of [
    { type: "response.created", response: { id: `r${turn}` } },
    { type: "response.output_item.done", item },
    { type: "response.completed", response: { id: `r${turn}`, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
  ])
    r.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
  r.end();
});
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
for (const sandbox of ["", "unelevated", "elevated"]) {
  const cwd = join(root, `app-${sandbox || "none"}`);
  const home = join(root, `home-${sandbox || "none"}`);
  mkdirSync(join(cwd, ".inspa"), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(cwd, "a.txt"), "APPMARK\n");
  writeFileSync(join(cwd, ".inspa", "server.json"), "KEYMARK\n");
  const base = `http://127.0.0.1:${srv.address().port}/v1`;
  writeFileSync(
    join(home, "config.toml"),
    `model="gpt-5.5"\nmodel_provider="stub"\n[model_providers.stub]\nname="stub"\nbase_url="${base}"\nwire_api="responses"\n${sandbox ? `[windows]\nsandbox="${sandbox}"\n` : ""}`,
  );
  process.env.CODEX_HOME = home;
  turn = 0;
  outputs = [];
  const task = { prompt: "x", context: { target: { file: "a.txt", line: 1, column: 1 }, snippets: [] } };
  const result = await new OpenAIAgent({ privateFiles: () => [join(root, "private.json")] }).run(task, { cwd }).catch((e) => ({ failed: e.message }));
  const key = outputs.some((o) => o.includes("KEYMARK")) ? "READ" : outputs.some((o) => o.includes("REFUSED")) ? "refused" : "no answer";
  console.log(
    `\n=== ${process.platform} user picked: ${sandbox || "nothing"}\nkey file: ${key}\nsign-in file: ${outputs.some((o) => o.includes("SIGNINMARK")) ? "READ" : outputs.some((o) => /private.json REFUSED/.test(o)) ? "refused" : "no answer"}\na.txt: ${readFileSync(join(cwd, "a.txt"), "utf8").trim()}\nrun: ${JSON.stringify(result).slice(0, 300)}\nlast output: ${(outputs.at(-1) ?? "none").slice(0, 200)}`,
  );
}
srv.close();
process.exit(0);
