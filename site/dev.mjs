// Builds the site and serves it on this computer, at the same path GitHub Pages uses. Builds again when a file changes.
import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "dist");
const PORT = Number(process.env.PORT || 4321);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".woff2": "font/woff2",
  ".xml": "application/xml",
};
const build = () => spawnSync(process.execPath, [join(HERE, "build.mjs")], { stdio: "inherit" });
build();

let timer;
for (const dir of ["src", "docs", "media"]) {
  watch(join(HERE, dir), () => {
    clearTimeout(timer);
    timer = setTimeout(build, 150);
  });
}

createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (!path.startsWith("/inspa/")) {
    res.writeHead(302, { location: "/inspa/" }).end();
    return;
  }
  let file = join(OUT, normalize(path.slice("/inspa".length)));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  const found = existsSync(file);
  if (!found) file = join(OUT, "404.html");
  const { size } = statSync(file);
  const headers = { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "accept-ranges": "bytes" };
  // Safari only plays a film that is served in parts.
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && Number(range[1]) < size) {
    const start = Number(range[1]);
    const end = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1);
    res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(found ? 200 : 404, { ...headers, "content-length": size });
  createReadStream(file).pipe(res);
}).listen(PORT, "127.0.0.1", () => console.log(`http://127.0.0.1:${PORT}/inspa/`));
