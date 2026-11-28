// A stand-in for `vite`: serves a page and prints a Vite-style banner (with ANSI colors).
// Writes its pid to $FAKE_DEV_PID_FILE so tests can check it gets killed.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

const server = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<h1>fake app</h1>");
});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  if (process.env.FAKE_DEV_PID_FILE) writeFileSync(process.env.FAKE_DEV_PID_FILE, String(process.pid));
  process.stdout.write("\n  \u001b[32m\u001b[1mVITE\u001b[22m v8.0.0\u001b[39m  ready in 42 ms\n\n");
  process.stdout.write(`  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m${port}\u001b[22m/\u001b[39m\n`);
});
