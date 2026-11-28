// Regenerates src/tokens.json from the custom properties in src/tokens.css.
// Usage: npm run tokens -w examples/invoices
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseTokens } from "../src/parseTokens.js";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const tokens = parseTokens(readFileSync(join(src, "tokens.css"), "utf8"));
writeFileSync(join(src, "tokens.json"), JSON.stringify(tokens, null, 2) + "\n");
console.log(`wrote ${Object.keys(tokens).length} tokens to src/tokens.json`);
