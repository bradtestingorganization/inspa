/**
 * `inspa share` (#575): write one self-contained, read-only HTML review file for a
 * design session (prompts, notes, element labels, before/after screenshots inlined).
 * No Cloud, no account: send the file to anyone. The packet is built by
 * `buildReviewPacket` in @inspa/core; this module only parses arguments and writes it.
 *
 * `--dry-run` (#1074) instead writes the Cloud upload payload (share-packet.ts) to a
 * folder for inspection, with no network.
 */
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildReviewPacket, pickShareSession, REVIEW_PACKET_WARN_BYTES, ShareError, type Session } from "@inspa/core";
import { buildPacketUpload, writePacketUpload } from "./share-packet.js";
import { inspaHere } from "./inspa-command.js";

export const SHARE_HELP = `Usage: inspa share [--session <id>] [--out <file>] [--dry-run]

Write ONE self-contained, read-only HTML file that shows a design session to a
reviewer: every step's prompt, element, result and notes, with the before/after
screenshots inlined. No source code or diffs. It makes no network requests and opens
from disk in any browser, so you can email it or drop it in chat. Run it from your
app's folder (where you run \`inspa\`).

Options:
      --session <id>  Share this session (default: the current one, as \`inspa\` picks it)
      --out <file>    Where to write the file (default: inspa-review.html)
      --dry-run       Don't write the HTML file: write what an Inspa Cloud upload would
                      send (manifest.json, the screenshots, upload.json) to a folder
                      (--out, default: inspa-packet/) so you can check it. No network.
  -h, --help          Show this help
`;

export interface ShareOptions {
  help: boolean;
  session?: string;
  /** Default: inspa-review.html, or the inspa-packet/ folder with --dry-run. */
  out?: string;
  dryRun?: boolean;
}

export const SHARE_DEFAULT_OUT = "inspa-review.html";
export const SHARE_DRY_RUN_DEFAULT_OUT = "inspa-packet";

export class ShareUsageError extends Error {}

export function parseShareArgs(argv: readonly string[]): ShareOptions {
  const opts: ShareOptions = { help: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.indexOf("=");
    const name = raw.startsWith("--") && eq > 0 ? raw.slice(0, eq) : raw;
    const inline = raw.startsWith("--") && eq > 0 ? raw.slice(eq + 1) : undefined;
    const value = (): string => {
      const v = inline ?? argv[++i];
      if (v === undefined || v === "" || (inline === undefined && v.startsWith("-"))) throw new ShareUsageError(`Option ${name} needs a value`);
      return v;
    };
    switch (name) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--session":
        opts.session = value();
        break;
      case "--dry-run":
        if (inline !== undefined) throw new ShareUsageError(`Option ${name} takes no value`);
        opts.dryRun = true;
        break;
      case "-o":
      case "--out":
        opts.out = value();
        break;
      default:
        throw new ShareUsageError(name.startsWith("-") ? `Unknown option: ${name}` : `Unexpected argument: ${name}`);
    }
  }
  return opts;
}

function mb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function runShare(argv: readonly string[], io: { out: (t: string) => void; err: (t: string) => void }, cwd: string): Promise<number> {
  let opts: ShareOptions;
  try {
    opts = parseShareArgs(argv);
  } catch (e) {
    if (e instanceof ShareUsageError) {
      io.err(`${e.message}\n\n${SHARE_HELP}`);
      return 1;
    }
    throw e;
  }
  if (opts.help) {
    io.out(SHARE_HELP);
    return 0;
  }
  try {
    const session = await pickShareSession(cwd, opts.session);
    if (opts.dryRun) return await dryRun(session, resolve(cwd, opts.out ?? SHARE_DRY_RUN_DEFAULT_OUT), io);
    const packet = await buildReviewPacket(session);
    const file = resolve(cwd, opts.out ?? SHARE_DEFAULT_OUT);
    await writeFile(file, packet.html, "utf8");
    io.out(
      `Wrote ${file} (${mb(packet.bytes)}): "${session.name}", ${packet.steps} step${packet.steps === 1 ? "" : "s"}, ` +
        `${packet.shots} screenshot${packet.shots === 1 ? "" : "s"}, ${packet.notes} note${packet.notes === 1 ? "" : "s"}.\n`,
    );
    if (packet.steps === 0) io.out("This session has no steps yet, so the file only has its name.\n");
    else if (packet.shots === 0) {
      io.out(
        `This session has no screenshots (they need a screenshot browser: \`${inspaHere("doctor --deep")}\` gets one), ` +
          "so the file lists the steps and notes without pictures.\n",
      );
    }
    if (packet.bytes > REVIEW_PACKET_WARN_BYTES) {
      io.err(`Warning: the file is ${mb(packet.bytes)}, over ${mb(REVIEW_PACKET_WARN_BYTES)}; it may be slow to open or too big to email.\n`);
    }
    io.out("Open it in any browser; it's read-only and makes no network requests.\n");
    return 0;
  } catch (e) {
    if (e instanceof ShareError) {
      io.err(`inspa share: ${e.message}\n`);
      return 2;
    }
    io.err(`inspa share: ${(e as Error).message}\n`);
    return 2;
  }
}

/** `inspa share --dry-run` (#1074): write the Cloud upload payload to a folder; nothing is sent. */
async function dryRun(session: Session, dir: string, io: { out: (t: string) => void; err: (t: string) => void }): Promise<number> {
  const upload = await buildPacketUpload(session);
  await writePacketUpload(dir, upload);
  const { manifest, images } = upload.body;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  io.out(
    `Dry run: nothing was uploaded. Wrote the Inspa Cloud upload for "${manifest.title}" to ${dir}/ (${mb(upload.bytes)}): ` +
      `${plural(manifest.steps.length, "step")}, ${plural(images.length, "screenshot")}, ${plural(manifest.notes.length, "note")}.\n` +
      "  manifest.json  what reviewers will read (prompts, notes, element labels; no source or diffs)\n" +
      "  images/        each screenshot\n" +
      "  upload.json    the exact request body\n",
  );
  if (upload.dropped.length) io.err(`To fit Inspa Cloud's limits, left out or shortened: ${upload.dropped.join("; ")}.\n`);
  return 0;
}
