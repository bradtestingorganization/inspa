#!/usr/bin/env node
// Writes the GitHub sign-in's client id into the CLI's dist (dist/github-client.json, read by
// src/launcher/github-auth.ts), from INSPA_GITHUB_CLIENT_ID when the build has it. A client id is public; the OAuth
// app's client secret is never needed and never belongs here. Without one, GitHub sign-in is off in this build.
//
//   node scripts/write-github-client.mjs [to]
//
// Runs after `tsc` in the CLI's `build` script; turbo.json names the variable in that task's cache key.
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const to = process.argv[2] ?? fileURLToPath(new URL("../dist/github-client.json", import.meta.url));
const clientId = process.env.INSPA_GITHUB_CLIENT_ID?.trim();
if (!clientId) rmSync(to, { force: true });
else if (/^[A-Za-z0-9.]{10,40}$/.test(clientId)) writeFileSync(to, `${JSON.stringify({ clientId })}\n`);
else {
  // The value itself is not printed: it may be a secret pasted by mistake.
  console.error("write-github-client: INSPA_GITHUB_CLIENT_ID is not a GitHub client id (it looks like Ov23li followed by letters and digits).");
  process.exit(1);
}
