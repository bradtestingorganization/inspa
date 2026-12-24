/**
 * `next dev` saves prerender-manifest.json without waiting for its last save (15.5 and 16.4 do). The canvas opens many
 * pages at once, and two saves can leave the end of the longer one behind the shorter one: from then on every page
 * answers "Internal Server Error", until `.next` is deleted. A server Inspa starts saves it whole
 * (../next-root.ts). One the person started themselves can't be told to, so the proxy mends the file and asks again.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

/** How many times a page is asked for again, and how long apart. */
export const MANIFEST_RETRIES = 3;
export const MANIFEST_RETRY_MS = 150;

/**
 * Where `next dev` keeps it: Next.js 16, then the versions before.
 * shortcut: an app with a `distDir` of its own is not mended; read it from next.config if one turns up.
 */
const FILES = [".next/dev/prerender-manifest.json", ".next/prerender-manifest.json"];

/** What JSON.parse says of a file with two saves in it, and of one that is being saved. */
const UNREADABLE = /"message":"Unexpected (?:end of JSON input|non-whitespace character after JSON|token )/;

/**
 * Whether Next.js failed for its manifest: a bare 500 with no type, or its error page that names the JSON it could not
 * read. An app that reads bad JSON of its own is asked again as well, and then its error is shown.
 */
export function isManifestError(up: Pick<IncomingMessage, "headers">, body: Buffer): boolean {
  if (up.headers["content-type"] === undefined) return true;
  try {
    const encoding = up.headers["content-encoding"];
    const text = encoding === "gzip" ? gunzipSync(body) : encoding === "br" ? brotliDecompressSync(body) : body;
    return UNREADABLE.test(text.toString());
  } catch {
    return false;
  }
}

/** Whether `root` is an app `next dev` runs in. Its manifest is cut back to the save that was made last, if two were mixed. */
export function mendManifest(root: string): boolean {
  let found = false;
  for (const name of FILES) {
    const file = path.join(root, name);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    found = true;
    const whole = lastSave(text);
    if (whole === undefined || whole === text) continue;
    try {
      const temp = `${file}.${process.pid}.inspa`;
      writeFileSync(temp, whole);
      renameSync(temp, file);
    } catch {
      // Next.js has it open (Windows): the page is asked for again all the same.
    }
  }
  return found;
}

/** The JSON `text` starts with, when only more text follows it; undefined for one that is empty or cut short (a save under way). */
function lastSave(text: string): string | undefined {
  try {
    JSON.parse(text);
    return text;
  } catch (err) {
    const at = /position (\d+)/.exec((err as Error).message);
    const start = at ? text.slice(0, Number(at[1])) : "";
    try {
      JSON.parse(start);
      return start;
    } catch {
      return undefined;
    }
  }
}
