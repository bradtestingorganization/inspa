/**
 * Zips a folder with `node:zlib` alone. Entries are written one at a time, so a large project never sits in memory.
 * Symlinks stay symlinks and scripts stay runnable. No zip64: more than 65,535 files or 4 GB is refused.
 */
import { constants, lstat, open, readdir, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { crc32, deflateRaw } from "node:zlib";

const deflate = promisify(deflateRaw);
const MAX = 0xffffffff;
const LINK = 0o120777;

/** Says why nothing was exported, in a sentence for the person. */
export class ExportError extends Error {
  override name = "ExportError";
}

const tooLarge = () => new ExportError("This project is too large for a zip. Save it to a folder instead.");

/** The files and symlinks under `dir`, `/`-separated and sorted. */
export async function filesUnder(dir: string): Promise<string[]> {
  const all = await readdir(dir, { recursive: true, withFileTypes: true });
  return all
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join("/"))
    .sort();
}

/** Writes everything in `dir` to the new file `out`, inside one folder called `name`. */
export async function zipFolder(dir: string, name: string, out: string): Promise<void> {
  const files = await filesUnder(dir);
  if (files.length > 0xffff) throw tooLarge();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const zip = await open(out, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    const central: Buffer[] = [];
    let at = 0;
    for (const file of files) {
      const abs = path.join(dir, file);
      const info = await lstat(abs);
      if (info.size > MAX) throw tooLarge();
      const link = info.isSymbolicLink();
      const raw = link ? Buffer.from(await readlink(abs)) : await readFile(abs);
      const small = await deflate(raw);
      const body = small.length < raw.length ? small : raw;
      const entry = Buffer.from(`${name}/${file}`, "utf8");
      // What the local header and the central directory both hold: version 2.0, UTF-8 names, then the sizes.
      const both = Buffer.alloc(26);
      both.writeUInt16LE(20, 0);
      both.writeUInt16LE(0x0800, 2);
      both.writeUInt16LE(body === raw ? 0 : 8, 4);
      both.writeUInt16LE(time, 6);
      both.writeUInt16LE(date, 8);
      both.writeUInt32LE(crc32(raw), 10);
      both.writeUInt32LE(body.length, 14);
      both.writeUInt32LE(raw.length, 18);
      both.writeUInt16LE(entry.length, 22);
      const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), both, entry, body]);

      const head = Buffer.alloc(14);
      head.writeUInt32LE(((link ? LINK : info.mode & 0o111 ? 0o100755 : 0o100644) << 16) >>> 0, 6);
      head.writeUInt32LE(at, 10);
      central.push(Buffer.from("PK\x01\x02\x14\x03", "latin1"), both, head, entry);
      at += local.length;
      if (at > MAX) throw tooLarge();
      await zip.write(local);
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.write("PK\x05\x06", 0, "latin1");
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(at, 16);
    await zip.write(directory);
    await zip.write(end);
  } finally {
    await zip.close();
  }
}
