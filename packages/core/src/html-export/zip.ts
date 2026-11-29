/**
 * A plain zip writer for the HTML/CSS export (#301): no dependency, `node:zlib` only.
 *
 * Deterministic: entries are written in path order, every entry has the same timestamp (1980-01-01 00:00, the
 * earliest a zip can say), and nothing about the machine (owner, mode, extra fields) goes in. So two exports of the
 * same tree are byte-identical, and a host that keys versions by hash sees "no change" for a re-export.
 *
 * Each entry is deflated, or stored when deflate would not make it smaller. Names are UTF-8 (flag bit 11). No zip64:
 * a site past 65,535 files or 4 GiB is refused with an error.
 */
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

export interface ZipEntry {
  /** POSIX path inside the zip, no leading slash. */
  path: string;
  data: Buffer | Uint8Array | string;
}

/** DOS date for 1980-01-01 (day 1, month 1, year 0) and time 00:00:00. */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const DOS_TIME = 0;
const UTF8_FLAG = 0x0800;
const VERSION = 20;
const STORE = 0;
const DEFLATE = 8;
const MAX_U32 = 0xffffffff;

function checkPath(p: string): void {
  if (!p || p.startsWith("/") || p.includes("\\") || p.includes("\0") || p.split("/").some((s) => s === "" || s === "." || s === "..")) {
    throw new Error(`Not a zip entry path: ${JSON.stringify(p)}`);
  }
}

/** A zip archive holding `entries`, sorted by path. Throws on a duplicate or unsafe path. */
export function writeZip(entries: readonly ZipEntry[]): Buffer {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (sorted.length > 0xffff) throw new Error(`Too many files for a zip without zip64 (${sorted.length}).`);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  let previous: string | undefined;
  for (const entry of sorted) {
    checkPath(entry.path);
    if (entry.path === previous) throw new Error(`Duplicate zip entry: ${entry.path}`);
    previous = entry.path;
    const raw = typeof entry.data === "string" ? Buffer.from(entry.data, "utf8") : Buffer.from(entry.data);
    const deflated = deflateRawSync(raw, { level: 9 });
    const method = deflated.length < raw.length ? DEFLATE : STORE;
    const body = method === DEFLATE ? deflated : raw;
    const crc = crc32(raw) >>> 0;
    const name = Buffer.from(entry.path, "utf8");
    if (raw.length > MAX_U32 || offset > MAX_U32) throw new Error("The site is too large for a zip without zip64.");

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(VERSION, 4); // made by: MS-DOS / FAT, so unzip applies no Unix owner or mode
    central.writeUInt16LE(VERSION, 6);
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    // extra length, comment length, disk number, internal and external attributes: all 0
    central.writeUInt32LE(offset, 42);

    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  if (offset > MAX_U32 || centralSize > MAX_U32) throw new Error("The site is too large for a zip without zip64.");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

export interface ReadZipEntry {
  path: string;
  data: Buffer;
  /** 0 stored, 8 deflate. */
  method: number;
  /** DOS date and time fields, as written. */
  date: number;
  time: number;
}

/**
 * The entries of a zip {@link writeZip} wrote (no zip64, no encryption), read back from its central directory with
 * each CRC checked. For tests and for checking an export before it is hosted; not a general unzip.
 */
export function readZip(zip: Buffer): ReadZipEntry[] {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("no end of central directory");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const out: ReadZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("bad central header");
    const method = zip.readUInt16LE(at + 10);
    const time = zip.readUInt16LE(at + 12);
    const date = zip.readUInt16LE(at + 14);
    const crc = zip.readUInt32LE(at + 16);
    const size = zip.readUInt32LE(at + 20);
    const nameLen = zip.readUInt16LE(at + 28);
    const extraLen = zip.readUInt16LE(at + 30);
    const commentLen = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    const dataAt = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const body = zip.subarray(dataAt, dataAt + size);
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    if (crc32(data) >>> 0 !== crc) throw new Error(`crc mismatch for ${name}`);
    out.push({ path: name, data, method, date, time });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
