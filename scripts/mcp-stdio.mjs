// A tiny MCP stdio client for the distribution checks (#1479): start a server command, run the
// `initialize` handshake, ask `tools/list`, return the tool names and stop the server. No SDK, so the
// plugin and .mcpb checks test the exact command a client would run.
import { spawn } from "node:child_process";

const PROTOCOL_VERSION = "2025-06-18";

/**
 * Start `command args` with stdio, list its tools and stop it.
 * @returns {Promise<string[]>} the tool names, sorted
 */
export function listMcpTools(command, args, { cwd, env = process.env, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let buf = "";
    let stderr = "";
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      if (err) reject(new Error(`${err.message}\n--- server stderr ---\n${stderr.slice(-2000)}`));
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`no tools/list answer from \`${command} ${args.join(" ")}\` in ${timeoutMs} ms`)), timeoutMs);
    const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
    child.on("error", (err) => finish(err));
    child.on("exit", (code) => finish(new Error(`\`${command} ${args.join(" ")}\` exited with ${code} before answering tools/list`)));
    child.stderr.on("data", (d) => (stderr += d));
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return finish(new Error(`initialize failed: ${JSON.stringify(msg.error)}`));
          send({ method: "notifications/initialized" });
          send({ id: 2, method: "tools/list", params: {} });
        } else if (msg.id === 2) {
          if (msg.error) return finish(new Error(`tools/list failed: ${JSON.stringify(msg.error)}`));
          finish(null, (msg.result?.tools ?? []).map((t) => t.name).sort());
        }
      }
    });
    send({
      id: 1,
      method: "initialize",
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "inspa-dist-check", version: "0" } },
    });
  });
}

/** The difference between two sorted name lists, for a readable failure. */
export function diffNames(expected, actual) {
  const a = new Set(actual);
  const e = new Set(expected);
  return { missing: expected.filter((n) => !a.has(n)), extra: actual.filter((n) => !e.has(n)) };
}
