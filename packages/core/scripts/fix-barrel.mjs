#!/usr/bin/env node
// Rewrite src/index.ts as a clean barrel: the leading doc comment, then one sorted
// `export * from "./x.js";` line per module that the file mentions anywhere (named
// exports, multi-line export blocks, duplicates left by a union merge).
// Usage: npm run fix-barrel -w packages/core   [or: node scripts/fix-barrel.mjs <file>]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function fixBarrel(source) {
  const header = /^\s*\/\*\*[\s\S]*?\*\/\n/.exec(source)?.[0].trimStart() ?? "";
  const body = source.slice(header ? source.indexOf(header) + header.length : 0);
  const modules = new Set();
  for (const m of body.matchAll(/\bfrom\s+"(\.\/[^"]+)"/g)) modules.add(m[1]);
  const lines = [...modules].sort().map((m) => `export * from "${m}";`);
  return `${header}${header ? "\n" : ""}${lines.join("\n")}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2] ?? fileURLToPath(new URL("../src/index.ts", import.meta.url));
  const before = readFileSync(file, "utf8");
  const after = fixBarrel(before);
  if (after === before) console.log(`${file}: already clean`);
  else {
    writeFileSync(file, after);
    console.log(`${file}: rewritten as ${after.split("\n").filter((l) => l.startsWith("export")).length} sorted export * lines`);
  }
}
